import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/lib/api'
import { alarmWorkbenchResponse } from '@/lib/alarm-json'
import { beijingInput, canonicalAlarmInstant, compileAlarmDraft, emptyAlarmDraft, emptyAlarmFilters, validateAlarmWorkbench } from '@/lib/alarm-workbench'
import { useSession } from '@/lib/store'
import { defaultReviewReasons } from '@/lib/alarm-conclusions'
import type { Alarm, AlarmWorkbench, AlarmWorkbenchFilters } from '@/lib/types'
import { AlarmsPage } from '@/pages/alarms'
import { alarm, management, customer, response } from './fixtures'
import { AuthorizedReadScope } from '@/components/authorized-read-scope'
const literal = '%_!<script>literal</script>', asOf = '2026-10-23T09:00:00.123456Z'
const definitions = { scope: 'FILTERED_ALL_PAGES', time_field: 'ALARM_OCCURRED_AT', time_bounds: 'FROM_INCLUSIVE_TO_EXCLUSIVE', unhandled: 'RESPONSE_UNHANDLED', unrecovered: 'PHYSICAL_FIRE', true_fire: 'CURRENT_CONCLUSION_TRUE_FIRE' } as const
type OwnedAlarm = Alarm & { tenant_id: string }
function dataset(): OwnedAlarm[] { return Array.from({ length: 9 }, (_, i) => ({ ...alarm, tenant_id: 'tenant-a', id: `a-${i}`, device_id: `device-${i}`, device_name: i < 6 ? `旧名称 ${literal} ${i}` : `改名后快照 ${i}`, address: `报警固有地址 ${i}`, occurred_at: `2026-10-23T0${i}:00:00.100000Z`, physical_state: [0, 2, 3, 5, 7].includes(i) ? 'FIRE' : 'NORMAL', response_state: i < 3 ? 'UNHANDLED' : 'HANDLED', conclusion: i < 3 ? null : i === 3 || i === 7 ? 'TRUE_FIRE' : i === 5 ? 'TEST' : i === 6 ? 'DEVICE_ALARM' : 'FALSE_ALARM', revision: 0 })) }
function queryOf(url: string): AlarmWorkbenchFilters { const q = new URL(url, 'http://local').searchParams; const time = (key: string) => q.has(key) ? canonicalAlarmInstant(q.get(key)!) : null; return { keyword: (q.get('keyword') ?? '').trim(), physical_state: (q.get('physical_state') || null) as AlarmWorkbenchFilters['physical_state'], response_state: (q.get('response_state') || null) as AlarmWorkbenchFilters['response_state'], conclusion: (q.get('conclusion') || null) as AlarmWorkbenchFilters['conclusion'], occurred_from: time('occurred_from'), occurred_to: time('occurred_to') } }
function workbench(rows: Alarm[], url = '/api/management/alarm-workbench?page=1'): AlarmWorkbench {
  const q = new URL(url, 'http://local').searchParams, filters = queryOf(url), page = Number(q.get('page') ?? 1), size = Number(q.get('size') ?? 5)
  const items = rows.filter(row => (!filters.keyword || [row.id, row.device_name, row.address].some(value => (value ?? '').toLowerCase().includes(filters.keyword.toLowerCase()))) && (!filters.physical_state || row.physical_state === filters.physical_state) && (!filters.response_state || row.response_state === filters.response_state) && (!filters.conclusion || (filters.conclusion === 'UNREVIEWED' ? row.conclusion === null : row.conclusion === filters.conclusion)) && (!filters.occurred_from || !!row.occurred_at && canonicalAlarmInstant(row.occurred_at) >= filters.occurred_from) && (!filters.occurred_to || !!row.occurred_at && canonicalAlarmInstant(row.occurred_at) < filters.occurred_to)).sort((a, b) => (b.occurred_at ?? '').localeCompare(a.occurred_at ?? '') || a.id.localeCompare(b.id))
  const total = items.length, unhandled = items.filter(row => row.response_state === 'UNHANDLED').length, unrecovered = items.filter(row => row.physical_state === 'FIRE').length
  return { items: items.slice((page - 1) * size, page * size), page, size, total, filters, as_of: asOf, timezone: 'Asia/Shanghai', metrics: { alarm_total: total, unhandled, handled: total - unhandled, unrecovered, recovered: total - unrecovered, true_fire: items.filter(row => row.conclusion === 'TRUE_FIRE').length }, metric_definitions: { ...definitions } }
}
function login(audience: 'management' | 'customer' = 'management', permissions = ['alarm:read']) { useSession.getState().login({ ...(audience === 'management' ? management : customer), permissions }, audience); if (audience === 'management') useSession.getState().setScope(['tenant-a'], [], true) }
function setup(rows = dataset(), audience: 'management' | 'customer' = 'management', permissions = ['alarm:read']) { login(audience, permissions); const fetcher = vi.fn().mockImplementation((url: string) => { if (url.endsWith('/alarm-review-reasons')) return response(defaultReviewReasons); if (url.includes('/alarm-workbench?')) return response(workbench(rows, url)); if (url.includes('/alarms/')) { const id = decodeURIComponent(url.split('/').at(-1)!); const row = rows.find(row => row.id === id); if (row) return response(row) } throw new Error(`Unexpected synthetic workbench endpoint: ${url}`) }); vi.stubGlobal('fetch', fetcher); render(<AlarmsPage/>); return fetcher }
const metric = (key: string) => document.querySelector(`[data-workbench-metric="${key}"]`) as HTMLElement
const field = (label: string, value: string) => { const input = screen.getByLabelText(label), panel = input.closest('details'); if (panel && !panel.open) fireEvent.click(panel.querySelector('summary')!); fireEvent.change(input, { target: { value } }) }
const calls = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.filter(call => String(call[0]).includes('/alarm-workbench?'))
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value))
beforeEach(() => { useSession.getState().clear(); localStorage.clear(); sessionStorage.clear() })

describe('P6a2明确UTC+08输入与规范查询', () => {
  it('空筛选无今天/enum默认，分钟字面补+08，UTC/异zone等价且精确微秒不舍入', () => {
    expect(compileAlarmDraft({ ...emptyAlarmDraft })).toEqual(emptyAlarmFilters); expect(beijingInput('')).toBeNull(); expect(beijingInput('2026-10-23T08:30')).toBe('2026-10-23T08:30:00+08:00')
    vi.stubEnv('TZ', 'Pacific/Honolulu'); try { const time = beijingInput('2026-10-23T08:00:00.123456')!; expect(canonicalAlarmInstant(time)).toBe('2026-10-23T00:00:00.123456000Z'); expect(canonicalAlarmInstant('2026-10-23T01:00:00.123456+01:00')).toBe(canonicalAlarmInstant(time)); expect(canonicalAlarmInstant('2026-10-23T00:00:00.123456000Z')).toBe(canonicalAlarmInstant(time)) } finally { vi.unstubAllEnvs() }
  })
  it('不猜offset/非法日历/年界/细于微秒，不自动交换或接受相等边界', () => {
    for (const value of ['2026-10-23T00:00:00', '2026-02-29T00:00:00Z', '1900-02-29T00:00:00Z', '2026-13-01T00:00:00Z', '2026-04-31T00:00:00Z', '2026-10-23T24:00:00Z', '2026-10-23T00:00:60Z', '0000-01-01T00:00:00Z', '10000-01-01T00:00:00Z', '0001-01-01T00:00:00+08:00', '9999-12-31T23:59:59-18:00', '2026-10-23T00:00:00+18:01', '2026-10-23T00:00:00.123456001Z']) expect(() => canonicalAlarmInstant(value)).toThrow()
    expect(canonicalAlarmInstant('2000-02-29T00:00:00Z')).toContain('2000-02-29')
    for (const end of ['2026-10-23T08:00', '2026-10-23T07:00']) expect(() => compileAlarmDraft({ ...emptyAlarmDraft, occurred_from: '2026-10-23T08:00', occurred_to: end })).toThrow('开始时间必须早于结束时间')
    expect(compileAlarmDraft({ ...emptyAlarmDraft, occurred_to: '2026-10-23T08:00' }).occurred_from).toBeNull(); expect(() => compileAlarmDraft({ ...emptyAlarmDraft, physical_state: 'UNKNOWN' })).toThrow('枚举未确认')
  })
  it('规范filters用UTC Z与+08精确等价，from含to排且允许只有单侧', () => {
    const rows = dataset(), url = '/alarm-workbench?page=1&occurred_from=2026-10-23T08:00:00.100000%2B08:00&occurred_to=2026-10-23T09:00:00.100000%2B08:00', data = workbench(rows, url)
    const applied = { ...emptyAlarmFilters, occurred_from: '2026-10-23T08:00:00.100000+08:00', occurred_to: '2026-10-23T09:00:00.100000+08:00' }; expect(data.total).toBe(1); expect(data.items[0].id).toBe('a-0'); expect(validateAlarmWorkbench(data, applied, 1)).toBeNull()
    const atEnd = clone(data); atEnd.items[0] = rows[1]; expect(validateAlarmWorkbench(atEnd, applied, 1)).not.toBeNull()
  })
  it('API只有8个允许query、最小alarm:read、双端正确头、未知额外字段不进入安全DTO', async () => {
    login(); const rows = dataset(), filters = { ...emptyAlarmFilters, keyword: literal }; const fetcher = vi.fn().mockImplementation((url: string) => { const data = workbench(rows, url); return response({ ...data, actor_name: 'forbidden', payload: 'forbidden', filters: { ...data.filters, tenant_id: 'forbidden' }, metrics: { ...data.metrics, actor_id: 'forbidden' }, metric_definitions: { ...data.metric_definitions, raw_event: 'forbidden' }, items: data.items.map(item => ({ ...item, internal_note: 'forbidden', actor_id: 'forbidden', actor_name: 'forbidden' })) }) }); vi.stubGlobal('fetch', fetcher)
    const data = await api.alarmWorkbench({ ...filters, sort: 'DROP TABLE'} as AlarmWorkbenchFilters, 1); expect(JSON.stringify(data)).not.toContain('forbidden'); const query = new URL(fetcher.mock.calls[0][0], 'http://local').searchParams; expect(query.get('keyword')).toBe(literal); login('customer'); const grouped = await api.alarmWorkbench(emptyAlarmFilters, 1, undefined, undefined, undefined, undefined, 'PENDING'); expect(fetcher.mock.calls[1][0]).toMatch(/^\/api\/customer\/alarm-workbench/); expect(new URL(fetcher.mock.calls[1][0], 'http://local').searchParams.get('group_view')).toBe('PENDING'); expect(Object.hasOwn(grouped.filters, 'group_view')).toBe(false); expect((fetcher.mock.calls[1][1]!.headers as Headers).has('X-Tenant-Id')).toBe(false); expect(() => api.alarmWorkbench(emptyAlarmFilters, 0)).toThrow(); expect(() => api.alarmWorkbench(emptyAlarmFilters, 1, 0.5)).toThrow()
  })
})

describe('P6a2严格元数据、所有页与独立口径', () => {
  it('历史补传计入匹配总数，但不计入可复核待办', () => {
    const data = workbench(dataset().slice(0, 3))
    data.items[0].history_only = true
    data.metrics.history_only = 1
    data.metrics.unhandled = 2
    expect(validateAlarmWorkbench(data, emptyAlarmFilters, 1)).toBeNull()
    data.metrics.unhandled = 3
    expect(validateAlarmWorkbench(data, emptyAlarmFilters, 1)).not.toBeNull()
  })
  it('9条全页聚合而非5条当前页，真火警只当前结论，HANDLED/FALSE_ALARM仍可FIRE', () => {
    const data = workbench(dataset()); expect(data.items).toHaveLength(5); expect(data.metrics).toEqual({ alarm_total: 9, unhandled: 3, handled: 6, unrecovered: 5, recovered: 4, true_fire: 2 }); expect(validateAlarmWorkbench(data, { ...emptyAlarmFilters }, 1)).toBeNull(); expect(data.total).not.toBe(data.items.length)
    const row = { ...dataset()[3], conclusion: 'FALSE_ALARM' }; const changed = workbench([row]); expect(changed.metrics).toEqual({ alarm_total: 1, unhandled: 0, handled: 1, unrecovered: 1, recovered: 0, true_fire: 0 }); expect(validateAlarmWorkbench(changed, { ...emptyAlarmFilters }, 1)).toBeNull()
  })
  it('合法空结果与页外空items区别：页外total仍9，不能自动改成0', () => {
    const out = workbench(dataset(), '/alarm-workbench?page=4'); expect(out.items).toHaveLength(0); expect(out.total).toBe(9); expect(validateAlarmWorkbench(out, { ...emptyAlarmFilters }, 4)).toBeNull()
    const zero = workbench(dataset(), '/alarm-workbench?page=1&response_state=HANDLED&conclusion=UNREVIEWED'); expect(zero.total).toBe(0); expect(validateAlarmWorkbench(zero, { ...emptyAlarmFilters, response_state: 'HANDLED', conclusion: 'UNREVIEWED' }, 1)).toBeNull()
  })
  it('缺省/unsafe/负数/坏时间/口径/filters/总量失配全部未确认，不以HTTP200或Number当证据', () => {
    const good = workbench(dataset()); const mutations: ((data: AlarmWorkbench) => void)[] = [d => { d.total = -1 }, d => { d.page = 2 }, d => { d.size = 0 }, d => { d.as_of = '2026-10-23T00:00:00' }, d => { d.as_of = 'not-time' }, d => { d.timezone = 'UTC' as AlarmWorkbench['timezone'] }, d => { d.metrics.alarm_total = 8 }, d => { d.metrics.unhandled = 9 }, d => { d.metrics.recovered = 0 }, d => { d.metrics.true_fire = 7 }, d => { d.metrics.handled = Number.MAX_SAFE_INTEGER + 1 }, d => { d.metric_definitions.scope = 'CURRENT_PAGE' as typeof definitions.scope }, d => { d.metric_definitions.time_bounds = 'BOTH_INCLUSIVE' as typeof definitions.time_bounds }, d => { d.filters.keyword = 'another-query' }, d => { d.filters.physical_state = 'UNKNOWN' as 'FIRE' }, d => { d.items[0].id = '' }, d => { d.items[0].revision = 0.5 }, d => { d.items[0].physical_state = 'ONLINE' }, d => { d.items[0].response_state = 'NORMAL' }, d => { d.items[0].conclusion = 'NORMAL' }, d => { d.items[0].occurred_at = 'bad-time' }, d => { d.items[1].id = d.items[0].id }, d => { d.items.pop() }]
    for (const mutate of mutations) { const invalid = clone(good); mutate(invalid); expect(validateAlarmWorkbench(invalid, { ...emptyAlarmFilters }, 1)).not.toBeNull() }
    const offset = workbench(dataset(), '/alarm-workbench?page=1&occurred_from=2026-10-23T08:00:00%2B08:00'); offset.filters.occurred_from = '2026-10-23T08:00:00+08:00'; expect(validateAlarmWorkbench(offset, { ...emptyAlarmFilters, occurred_from: offset.filters.occurred_from }, 1)).not.toBeNull()
  })
  it('已知页计数不能超过全量；全量可见须exact；已应用enum在空页也约束全量', () => {
    const single = workbench([dataset()[3]]); single.metrics = { alarm_total: 1, unhandled: 1, handled: 0, unrecovered: 1, recovered: 0, true_fire: 0 }; expect(validateAlarmWorkbench(single, { ...emptyAlarmFilters }, 1)).not.toBeNull()
    const echo = workbench([dataset()[3]], '/alarm-workbench?page=1&response_state=HANDLED&conclusion=TRUE_FIRE'); echo.metrics = { ...single.metrics }; expect(validateAlarmWorkbench(echo, { ...emptyAlarmFilters, response_state: 'HANDLED', conclusion: 'TRUE_FIRE' }, 1)).not.toBeNull()
    const overreported = workbench([dataset()[4]]); overreported.metrics.true_fire = 1; expect(validateAlarmWorkbench(overreported, { ...emptyAlarmFilters }, 1)).not.toBeNull()
    const partialPage = workbench(dataset(), '/alarm-workbench?page=1&size=1'); partialPage.metrics.recovered = 0; partialPage.metrics.unrecovered = 9; expect(validateAlarmWorkbench(partialPage, { ...emptyAlarmFilters }, 1, 1)).not.toBeNull()
    for (const query of ['response_state=HANDLED', 'response_state=UNHANDLED', 'physical_state=FIRE', 'physical_state=NORMAL', 'conclusion=TRUE_FIRE', 'conclusion=UNREVIEWED', 'conclusion=FALSE_ALARM', 'conclusion=TEST', 'conclusion=DEVICE_ALARM']) {
      const url = `/alarm-workbench?page=9&${query}`, invalid = workbench(dataset(), url), expected = queryOf(url)
      if (query === 'response_state=HANDLED') { invalid.metrics.unhandled = 1; invalid.metrics.handled-- }
      else if (query === 'response_state=UNHANDLED') { invalid.metrics.handled = 1; invalid.metrics.unhandled-- }
      else if (query === 'physical_state=FIRE') { invalid.metrics.recovered = 1; invalid.metrics.unrecovered-- }
      else if (query === 'physical_state=NORMAL') { invalid.metrics.unrecovered = 1; invalid.metrics.recovered-- }
      else if (query === 'conclusion=TRUE_FIRE') invalid.metrics.true_fire--
      else { if (invalid.metrics.handled === 0) { invalid.metrics.handled = 1; invalid.metrics.unhandled-- }; invalid.metrics.true_fire = 1 }
      expect(validateAlarmWorkbench(invalid, expected, 9)).not.toBeNull()
    }
    const realZero = workbench(dataset(), '/alarm-workbench?page=1&response_state=HANDLED&conclusion=UNREVIEWED'); expect(validateAlarmWorkbench(realZero, queryOf('/alarm-workbench?response_state=HANDLED&conclusion=UNREVIEWED'), 1)).toBeNull(); expect(realZero.metrics.alarm_total).toBe(0)
  })
  it('UNREVIEWED与四种具体结论空页也锁定人工分区，每行HANDLED iff结论非null', () => {
    for (const conclusion of ['UNREVIEWED', 'TRUE_FIRE', 'FALSE_ALARM', 'TEST', 'DEVICE_ALARM']) {
      const url = `/alarm-workbench?page=999&conclusion=${conclusion}`, data = workbench(dataset(), url), filters = queryOf(url)
      if (conclusion === 'UNREVIEWED') { data.metrics.unhandled--; data.metrics.handled++ }
      else { data.metrics.handled--; data.metrics.unhandled++; if (data.metrics.true_fire > data.metrics.handled) data.metrics.true_fire = data.metrics.handled }
      expect(validateAlarmWorkbench(data, filters, 999)).not.toBeNull()
    }
    for (const index of [3, 4, 5, 6]) {
      const row = { ...dataset()[index], response_state: 'UNHANDLED' }, invalid = workbench([row]); expect(validateAlarmWorkbench(invalid, { ...emptyAlarmFilters }, 1)).not.toBeNull()
      expect(validateAlarmWorkbench(workbench([dataset()[index]]), { ...emptyAlarmFilters }, 1)).toBeNull()
    }
    const handledNull = workbench([{ ...dataset()[0], response_state: 'HANDLED', conclusion: null }]); expect(validateAlarmWorkbench(handledNull, { ...emptyAlarmFilters }, 1)).not.toBeNull(); expect(validateAlarmWorkbench(workbench([dataset()[0]]), { ...emptyAlarmFilters }, 1)).toBeNull()
  })
  it('decoder逐层白名单，canonical比较不受JSON成员顺序影响', () => {
    const raw = workbench(dataset()); const parsed = alarmWorkbenchResponse(JSON.stringify({ ...raw, actor_id: 'hidden', filters: { occurred_to: null, keyword: '', occurred_from: null, conclusion: null, physical_state: null, response_state: null, secret: 'hidden' }, metrics: { ...raw.metrics, payload: 'hidden' } })); expect(JSON.stringify(parsed)).not.toContain('hidden'); expect(validateAlarmWorkbench(parsed, { ...emptyAlarmFilters }, 1)).toBeNull()
  })
})

describe('P6a2真实工作台草稿/应用/分页与失败', () => {
  it('最小read初始all无日期/enum/size，当前页面5条而6卡展示所有9条', async () => {
    const fetcher = setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); for (const label of ['物理状态筛选', '人工处置筛选', '复核结论筛选', '开始时间（北京时间）', '结束时间（北京时间）', '每页报警条数']) expect(screen.getByLabelText(label)).toHaveValue(''); expect(metric('unhandled')).toHaveTextContent('3'); expect(metric('handled')).toHaveTextContent('6'); expect(metric('unrecovered')).toHaveTextContent('5'); expect(metric('recovered')).toHaveTextContent('4'); expect(metric('true_fire')).toHaveTextContent('2'); expect(document.querySelectorAll('[data-alarm-id]')).toHaveLength(5); const query = new URL(calls(fetcher)[0][0], 'http://local').searchParams; expect(query.get('page')).toBe('1'); expect(query.get('group_view')).toBe('PENDING'); expect([...query.keys()].every(key => ['page', 'group_view', 'scope_tenant_ids', 'scope_place_ids', 'scope_selected'].includes(key))).toBe(true); expect(calls(fetcher).every(call => String(call[0]).includes('/alarm-workbench?'))).toBe(true)
  })
  it('草稿不请求；literal显式应用跨页统计6，翻页仍旧applied不偷用新草稿', async () => {
    const fetcher = setup(); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('关键字（报警ID/名称/地址快照）', literal); expect(calls(fetcher)).toHaveLength(1); await user.click(screen.getByRole('button', { name: '应用筛选' })); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('6')); expect(document.querySelectorAll('[data-alarm-id]')).toHaveLength(5); field('关键字（报警ID/名称/地址快照）', '新的未提交草稿'); expect(calls(fetcher)).toHaveLength(2); await user.click(document.querySelector<HTMLButtonElement>('.ant-pagination-next button')!); await waitFor(() => expect(document.querySelectorAll('[data-alarm-id]')).toHaveLength(1)); const query = new URL(calls(fetcher).at(-1)![0], 'http://local').searchParams; expect(query.get('page')).toBe('2'); expect(query.get('keyword')).toBe(literal); expect(metric('alarm_total')).toHaveTextContent('6'); expect(screen.getByLabelText('关键字（报警ID/名称/地址快照）')).toHaveValue('新的未提交草稿'); expect(document.querySelector('script')).toBeNull()
  }, 20_000)
  it('UTC浏览器输入仍发+08，from含/to不含筛出精确1条，不猜本地zone', async () => {
    vi.stubEnv('TZ', 'UTC'); try { const fetcher = setup(); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('开始时间（北京时间）', '2026-10-23T08:00:00.100'); field('结束时间（北京时间）', '2026-10-23T09:00:00.100'); expect(calls(fetcher)).toHaveLength(1); await user.click(screen.getByRole('button', { name: '应用筛选' })); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('1')); const query = new URL(calls(fetcher).at(-1)![0], 'http://local').searchParams; expect(query.get('occurred_from')).toMatch(/\+08:00$/); expect(query.get('occurred_to')).toMatch(/\+08:00$/); expect(canonicalAlarmInstant(query.get('occurred_from')!)).toBe('2026-10-23T00:00:00.100000000Z'); expect(document.querySelector('[data-alarm-id="a-0"]')).not.toBeNull() } finally { vi.unstubAllEnvs() }
  })
  it('clear清草稿/已应用条件回全量page1，无隐式日期与硬编码默认size', async () => {
    const fetcher = setup(); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('关键字（报警ID/名称/地址快照）', literal); await user.click(screen.getByRole('button', { name: '应用筛选' })); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('6')); await user.click(document.querySelector<HTMLButtonElement>('.ant-pagination-next button')!); await waitFor(() => expect(document.querySelectorAll('[data-alarm-id]')).toHaveLength(1)); await user.click(screen.getByRole('button', { name: '清空筛选' })); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); expect(screen.getByLabelText('关键字（报警ID/名称/地址快照）')).toHaveValue(''); const query = new URL(calls(fetcher).at(-1)![0], 'http://local').searchParams; expect(query.get('page')).toBe('1'); expect(query.get('group_view')).toBe('PENDING'); expect([...query.keys()].every(key => ['page', 'group_view', 'scope_tenant_ids', 'scope_place_ids', 'scope_selected'].includes(key))).toBe(true)
  })
  it('HANDLED+UNREVIEWED不互相覆盖，真实空结果可0但不写入conclusion', async () => {
    const fetcher = setup(); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); await user.click(screen.getByText(/^筛选报警/)); await user.selectOptions(screen.getByLabelText('人工处置筛选'), 'HANDLED'); await user.selectOptions(screen.getByLabelText('复核结论筛选'), 'UNREVIEWED'); await user.click(screen.getByRole('button', { name: '应用筛选' })); await screen.findByText('当前条件无匹配报警'); expect(metric('alarm_total')).toHaveTextContent('0'); const query = new URL(calls(fetcher).at(-1)![0], 'http://local').searchParams; expect(query.get('response_state')).toBe('HANDLED'); expect(query.get('conclusion')).toBe('UNREVIEWED'); expect(fetcher.mock.calls.every(call => call[1]?.method === undefined)).toBe(true)
  })
  it('初载/刷新期间隐藏旧指标，HTTP错误与失配200均未确认不补0或旧行', async () => {
    login(); let mode: 'ok' | 'error' | 'mismatch' = 'ok'
    const fetcher = vi.fn().mockImplementation((url: string) => mode === 'error' ? response({ code: 'WORKBENCH_FAILED', message: '查询失败', request_id: 'query-error' }, 500) : response({ ...workbench(dataset(), url), ...(mode === 'mismatch' ? { filters: { ...emptyAlarmFilters, keyword: 'not-current-query' } } : {}) })); vi.stubGlobal('fetch', fetcher); render(<AlarmsPage/>); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); mode = 'error'; await user.click(screen.getByRole('button', { name: '刷新数据' })); await screen.findByText(/query-error/); expect(metric('alarm_total')).toHaveTextContent('未确认'); expect(document.querySelector('[data-alarm-id]')).toBeNull(); mode = 'mismatch'; await user.click(screen.getByRole('button', { name: '刷新数据' })); await screen.findByText('本次查询统计未确认'); expect(metric('alarm_total')).toHaveTextContent('未确认'); expect(screen.queryByText('not-current-query')).not.toBeInTheDocument(); expect(document.querySelector('[data-alarm-id]')).toBeNull()
  })
  it('坏草稿边界/伪造enum不发查询，仍明确显示之前已应用条件，不默认为all', async () => {
    const fetcher = setup(); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('开始时间（北京时间）', '2026-10-23T09:00'); field('结束时间（北京时间）', '2026-10-23T08:00'); await user.click(screen.getByRole('button', { name: '应用筛选' })); expect(screen.getByText(/开始时间必须早于结束时间/)).toBeInTheDocument(); expect(calls(fetcher)).toHaveLength(1); expect(metric('alarm_total')).toHaveTextContent('9'); field('开始时间（北京时间）', ''); field('结束时间（北京时间）', ''); const select = screen.getByLabelText('物理状态筛选') as HTMLSelectElement; select.add(new Option('伪选', 'UNKNOWN')); fireEvent.change(select, { target: { value: 'UNKNOWN' } }); await user.click(screen.getByRole('button', { name: '应用筛选' })); expect(screen.getByText(/筛选枚举未确认/)).toBeInTheDocument(); expect(calls(fetcher)).toHaveLength(1)
  })
  it('显式选页大小才发送size，仍沿applied而非草稿，服务端默认可切回', async () => {
    const fetcher = setup(); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('关键字（报警ID/名称/地址快照）', '尚未应用'); await user.selectOptions(screen.getByLabelText('每页报警条数'), '20'); await waitFor(() => expect(document.querySelectorAll('[data-alarm-id]')).toHaveLength(9)); let q = new URL(calls(fetcher).at(-1)![0], 'http://local').searchParams; expect(q.get('size')).toBe('20'); expect(q.has('keyword')).toBe(false); await user.selectOptions(screen.getByLabelText('每页报警条数'), ''); await waitFor(() => expect(document.querySelectorAll('[data-alarm-id]')).toHaveLength(5)); q = new URL(calls(fetcher).at(-1)![0], 'http://local').searchParams; expect(q.has('size')).toBe(false)
  })
})

describe('P6a2迟到响应、复核与scope/客户', () => {
  it('旧query晚结果被取消，新条件数据不被旧0覆盖，请求期间旧9隐藏', async () => {
    login(); let resolve!: (value: Response) => void
    const fetcher = vi.fn().mockImplementation((url: string) => new URL(url, 'http://local').searchParams.get('keyword') === 'old-pending' ? new Promise<Response>(r => { resolve = r }) : response(workbench(dataset(), url))); vi.stubGlobal('fetch', fetcher); render(<AlarmsPage/>); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('关键字（报警ID/名称/地址快照）', 'old-pending'); await user.click(screen.getByRole('button', { name: '应用筛选' })); expect(metric('alarm_total')).toHaveTextContent('未确认'); const old = calls(fetcher).at(-1)!; field('关键字（报警ID/名称/地址快照）', literal); await user.click(screen.getByRole('button', { name: '应用筛选' })); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('6')); expect(old[1]!.signal!.aborted).toBe(true); await act(async () => resolve(response(workbench(dataset(), old[0])))); expect(metric('alarm_total')).toHaveTextContent('6'); expect(screen.getByLabelText('关键字（报警ID/名称/地址快照）')).toHaveValue(literal); expect(screen.queryByText('old-pending')).not.toBeInTheDocument()
  })
  it('切单位取消旧查询但保留同权限草稿与已应用条件；登出销毁敏感状态', async () => {
    login(); useSession.getState().navigate('alarms'); let resolve!: (value: Response) => void
    const fetcher = vi.fn().mockImplementation((url: string) => { const query = new URL(url, 'http://local').searchParams, tenantIds = query.get('scope_tenant_ids'); if (tenantIds === 'tenant-a' && query.has('keyword')) return new Promise<Response>(r => { resolve = r }); const rows = tenantIds === 'tenant-b' ? dataset().slice(0, 2).map(row => ({ ...row, tenant_id: 'tenant-b' })) : dataset(); return response(workbench(rows, url)) }); vi.stubGlobal('fetch', fetcher); render(<AuthorizedReadScope><AlarmsPage/></AuthorizedReadScope>); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('关键字（报警ID/名称/地址快照）', '旧单位私有条件'); await user.click(screen.getByRole('button', { name: '应用筛选' })); const old = calls(fetcher).at(-1)!; act(() => useSession.getState().setScope(['tenant-b'], [], true)); expect(old[1]!.signal!.aborted).toBe(true); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('0')); expect(screen.getByLabelText('关键字（报警ID/名称/地址快照）')).toHaveValue('旧单位私有条件'); await act(async () => { resolve(response(workbench(dataset(), old[0]))) }); expect(metric('alarm_total')).toHaveTextContent('0'); act(() => useSession.getState().clear()); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(document.body.textContent).not.toContain('旧单位私有条件'); expect(JSON.stringify(useSession.getState())).not.toContain('旧单位私有条件'); expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0)
  })
  it('直接复核后重读查询统计，移出筛选不表示删除或恢复且详情保持实际状态', async () => {
    const rows = dataset(); login('management', ['alarm:read', 'alarm:review'])
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => { if (url.includes('/alarm-workbench?')) return response(workbench(rows, url)); if (url.endsWith('/review')) { const body = JSON.parse(String(init!.body)); rows[0] = { ...rows[0], response_state: 'HANDLED', conclusion: body.conclusion, revision: rows[0].revision + 1 }; return response(rows[0]) } if (url.endsWith('/alarms/a-0')) return response(rows[0]); throw new Error(`Unexpected synthetic endpoint ${url}`) }); vi.stubGlobal('fetch', fetcher); render(<AlarmsPage/>); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); field('关键字（报警ID/名称/地址快照）', 'a-0'); await user.selectOptions(screen.getByLabelText('人工处置筛选'), 'UNHANDLED'); await user.click(screen.getByRole('button', { name: '应用筛选' })); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('1')); await user.click(screen.getByRole('button', { name: '查看详情' })); const dialog = await screen.findByRole('dialog'); const currentState = () => within(dialog).getByRole('group', { name: '当前报警状态' }); await waitFor(() => expect(within(currentState()).getByText('火警')).toBeInTheDocument()); await user.click(screen.getByRole('button', { name: '开始人工复核' })); await user.selectOptions(screen.getByLabelText('复核结论'), 'TEST'); field('现场情况 / 处置备注', '明确测试，但物理仍FIRE'); await user.click(screen.getByRole('button', { name: '提交复核结论' })); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('0')); await waitFor(() => expect(within(currentState()).getByText('已处理')).toBeInTheDocument()); expect(within(currentState()).getByText('火警')).toBeInTheDocument(); expect(screen.getByLabelText('关键字（报警ID/名称/地址快照）')).toHaveValue('a-0'); expect(screen.getByLabelText('人工处置筛选')).toHaveValue('UNHANDLED'); const q = new URL(calls(fetcher).at(-1)![0], 'http://local').searchParams; expect(q.get('keyword')).toBe('a-0'); expect(q.get('response_state')).toBe('UNHANDLED'); expect(rows[0].physical_state).toBe('FIRE'); expect(fetcher.mock.calls.some(call => call[0].includes('/history'))).toBe(false); const write = fetcher.mock.calls.find(call => call[0].endsWith('/review'))!; expect(JSON.parse(String(write[1]!.body))).toEqual({ expected_revision: 0, conclusion: 'TEST', remark: '明确测试，但物理仍FIRE' }); expect(fetcher.mock.calls.some(call => /claim|lease|notification|command/.test(call[0]))).toBe(false)
  }, 20_000)
  it('报警复核返回原行；提交后原行不再匹配则保持原筛选和页码并返回相邻行', async () => {
    login('management', ['alarm:read', 'alarm:review'])
    const rows = dataset().map<OwnedAlarm>(item => ({ ...item, response_state: 'UNHANDLED', conclusion: null }))
    const fetcher = vi.fn((url: string) => {
      if (url.includes('/alarm-workbench?')) return response(workbench(rows, url))
      if (url.endsWith('/alarms/a-3/review')) {
        rows[3] = { ...rows[3], response_state: 'HANDLED', conclusion: 'TEST', revision: 1 }
        return response(rows[3])
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetcher); render(<AlarmsPage/>)
    const user = userEvent.setup()
    field('人工处置筛选', 'UNHANDLED')
    await user.click(screen.getByRole('button', { name: '应用筛选' }))
    await screen.findByText('共 9 条 · 第 1 页')
    await user.click(document.querySelector<HTMLButtonElement>('.ant-pagination-next button')!)
    const open = () => within(screen.getByRole('row', { name: /报警固有地址 3/ })).getByRole('button', { name: '查看' })
    await screen.findByText('共 9 条 · 第 2 页')
    await user.click(open())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(open()).toHaveFocus())
    await user.keyboard('{Enter}')
    await user.selectOptions(await screen.findByLabelText('复核结论'), 'TEST')
    field('现场情况 / 处置备注', '现场确认测试')
    await user.click(screen.getByRole('button', { name: '提交复核结论' }))
    await screen.findByText('共 8 条 · 第 2 页')
    await waitFor(() => expect(within(screen.getByRole('row', { name: /报警固有地址 2/ })).getByRole('button', { name: '查看' })).toHaveFocus())
    expect(screen.getByLabelText('人工处置筛选')).toHaveValue('UNHANDLED')
    expect(screen.queryByRole('row', { name: /报警固有地址 3/ })).not.toBeInTheDocument()
  })
  it('ALL树范围内保留record owner：清除冲突全局单位后列表详情仍按报警单位读取', async () => {
    login('management', ['alarm:read', 'alarm:history', 'alarm:review']); useSession.getState().setScope(['tenant-a', 'tenant-b'], [], true)
    const rows = dataset(), fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => { if (url.includes('/alarm-workbench?')) return response(workbench(rows, url)); if (url.endsWith('/review')) { const id = decodeURIComponent(url.split('/').at(-2)!); const row = rows.find(item => item.id === id)!; return response({ ...row, response_state: 'HANDLED', conclusion: JSON.parse(String(init!.body)).conclusion, revision: row.revision + 1 }) } const id = decodeURIComponent(url.split('/').at(-1)!); const row = rows.find(item => item.id === id); if (row) return response(row); throw new Error(`Unexpected owner detail endpoint: ${url}`) })
    vi.stubGlobal('fetch', fetcher); render(<AlarmsPage/>); const user = userEvent.setup(); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); await user.click(screen.getAllByRole('button', { name: '查看详情' })[0]); await within(await screen.findByRole('dialog')).findByText('火警')
    const current = fetcher.mock.calls.find(([url]) => String(url).includes('/alarms/'))!; expect(current[0]).toContain('/alarms/a-8'); expect((current[1]!.headers as Headers).get('X-Tenant-Id')).toBe('tenant-a')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' })); await user.click(screen.getByText(/^筛选报警/)); await user.selectOptions(screen.getByLabelText('每页报警条数'), '20'); await waitFor(() => expect(document.querySelector('[data-alarm-id="a-0"]')).toBeInTheDocument()); const row = document.querySelector('[data-alarm-id="a-0"]') as HTMLElement; await user.click(within(row).getByRole('button', { name: '查看' })); await user.selectOptions(screen.getByLabelText('复核结论'), 'TEST'); field('现场情况 / 处置备注', '按报警单位显式复核'); await user.click(screen.getByRole('button', { name: '提交复核结论' })); await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/review'))).toBe(true)); const write = fetcher.mock.calls.find(([url]) => String(url).endsWith('/review'))!; expect((write[1]!.headers as Headers).get('X-Tenant-Id')).toBe('tenant-a')
  })
  it('最小客户无目录/history权限仍查工作台及详情，200未知敏感字段被剪裁', async () => {
    const fetcher = setup(dataset(), 'customer'); await waitFor(() => expect(metric('alarm_total')).toHaveTextContent('9')); const user = userEvent.setup(); await user.click(screen.getAllByRole('button', { name: '查看详情' })[0]); await within(await screen.findByRole('dialog')).findByText('火警'); expect(screen.queryByRole('button', { name: '查看业务轨迹' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '开始人工复核' })).not.toBeInTheDocument(); expect(fetcher.mock.calls.every(call => call[0].startsWith('/api/customer/'))).toBe(true); expect(fetcher.mock.calls.every(call => !(call[1]!.headers as Headers).has('X-Tenant-Id'))).toBe(true); expect(fetcher.mock.calls.some(call => /\/devices|\/products|\/history|\/raw/.test(call[0]))).toBe(false)
  })
  it('无read权限/客户未改密均不请求，history或review不替代read', () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher); login('management', ['alarm:history', 'alarm:review']); const a = render(<AlarmsPage/>); expect(fetcher).not.toHaveBeenCalled(); a.unmount(); useSession.getState().login({ ...customer, permissions: ['alarm:read'], user: { ...customer.user, must_change_password: true } }, 'customer'); render(<AlarmsPage/>); expect(fetcher).not.toHaveBeenCalled()
  })
})
