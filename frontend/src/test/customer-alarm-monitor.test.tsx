import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConfigProvider } from 'antd'
import { CustomerAlarmMonitor } from '@/components/customer-alarm-monitor'
import { useSession } from '@/lib/store'
import { expectedMetricDefinitions } from '@/lib/alarm-workbench'
import { changeSemantics } from '@/lib/alarm-changes'
import { channelSemantics } from '@/lib/alarm-change-channel'
import { defaultReviewReasons } from '@/lib/alarm-conclusions'
import type { Alarm, AlarmWorkbenchFilters } from '@/lib/types'
import { alarm, customer, management, response } from './fixtures'

const stream = '11111111-1111-4111-8111-111111111111', session = 'a'.repeat(64), at = '2026-11-16T07:00:00Z'
const cursor = (sequence = '0') => btoa(JSON.stringify({ v: 1, tenant_id: 'tenant-a', audience: 'customer', session, stream_id: stream, sequence })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const frame = (sequence: string) => JSON.stringify({ v: 1, type: 'ALARM_CHANGE_SIGNAL', head_cursor: cursor(sequence), semantics: channelSemantics })
class Socket {
  static instances: Socket[] = []
  readyState = 0; protocol = ''
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  constructor() { Socket.instances.push(this) }
  open() { this.readyState = 1; this.protocol = 'alarm-changes.v1'; this.onopen?.(new Event('open')); this.message('0') }
  message(sequence: string) { this.onmessage?.({ data: frame(sequence) } as MessageEvent) }
  drop() { this.readyState = 3; this.onclose?.({ code: 1006, reason: 'NETWORK_LOST' } as CloseEvent) }
  revoke() { this.readyState = 3; this.onclose?.({ code: 1008, reason: 'AUTHORIZATION_CHANGED' } as CloseEvent) }
  close() { this.readyState = 3 }
}
function fire(overrides: Partial<Alarm> = {}): Alarm {
  return {
    ...alarm, id: 'g-1', tenant_id: 'tenant-a', device_id: 'd-1', device_eui: 'SMOKE-1', device_name: '一号烟感', address: '一号楼二层走廊',
    event_type: 'FIRE', occurred_at: null, time_quality: 'SOURCE_TIME_MISSING', reported_at: '2026-11-16T06:59:58Z', received_at: '2026-11-16T07:00:01Z',
    physical_state: 'FIRE', response_state: 'UNHANDLED', conclusion: null, remark: null, revision: 1,
    group_id: 'g-1', group_head: true, group_count: 1, group_first_at: '2026-11-16T07:00:01Z', group_last_at: '2026-11-16T07:00:01Z',
    reminder_due: true, history_only: false, reminder_round: 1, review_round: 1, continuing: false,
    ...overrides,
  }
}
function snapshot(rows: Alarm[], url: string) {
  const query = new URL(url, 'http://local').searchParams, page = Number(query.get('page') ?? 1), size = Number(query.get('size') ?? 100)
  const physical = query.get('physical_state'), responseState = query.get('response_state'), conclusion = query.get('conclusion'), keyword = (query.get('keyword') ?? '').trim()
  const filters: AlarmWorkbenchFilters = { keyword, physical_state: (physical || null) as AlarmWorkbenchFilters['physical_state'], response_state: (responseState || null) as AlarmWorkbenchFilters['response_state'], conclusion: (conclusion || null) as AlarmWorkbenchFilters['conclusion'], occurred_from: query.get('occurred_from') || null, occurred_to: query.get('occurred_to') || null }
  const matched = rows.filter(row => (!physical || row.physical_state === physical) && (!responseState || row.response_state === responseState) && (!conclusion || (conclusion === 'UNREVIEWED' ? row.conclusion === null : row.conclusion === conclusion)) && (!keyword || [row.id, row.device_name, row.address].some(value => (value ?? '').toLowerCase().includes(keyword.toLowerCase()))))
  const total = matched.length, unhandled = matched.filter(row => row.response_state === 'UNHANDLED').length, unrecovered = matched.filter(row => row.physical_state === 'FIRE').length
  return { items: matched.slice((page - 1) * size, page * size), page, size, total, filters, as_of: at, timezone: 'Asia/Shanghai', metrics: { alarm_total: total, unhandled, handled: total - unhandled, unrecovered, recovered: total - unrecovered, true_fire: matched.filter(row => row.conclusion === 'TRUE_FIRE').length }, metric_definitions: expectedMetricDefinitions }
}
function setup(initial: Alarm[] = [], channelAvailable = true) {
  const sessionState = useSession.getState(); sessionState.login(customer, 'customer')
  const state = { rows: initial, reviewBodies: [] as Record<string, unknown>[], detailCalls: [] as string[] }
  const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (url.endsWith('/alarm-review-reasons')) return response(defaultReviewReasons)
    if (!channelAvailable && url.includes('/alarm-changes')) return response({ code: 'CHANNEL_UNAVAILABLE', message: '通道未启用' }, 503)
    if (url.includes('/alarm-workbench?')) return response(snapshot(state.rows, url))
    if (url.includes('/alarm-changes')) return response({ mode: 'BASELINE', as_of: at, timezone: 'Asia/Shanghai', scope: { tenant_id: 'tenant-a', audience: 'customer', stream_id: stream }, size: 20, items: [], next_cursor: cursor(), through_cursor: cursor(), has_more: false, pending_count: '0', semantics: { ...changeSemantics, order: 'PER_ACTOR_VISIBLE_PUBLICATION_RANK' } })
    if (url.endsWith('/alarm-change-channel')) return response({ v: 1, scope: { tenant_id: 'tenant-a', audience: 'customer', session }, ticket: 'T'.repeat(43), connect_timeout_ms: 10000, silence_timeout_ms: 15000 })
    if (url.endsWith('/review') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)); state.reviewBodies.push(body)
      const id = decodeURIComponent(url.split('/').slice(-2)[0])
      const index = state.rows.findIndex(row => row.id === id)
      if (index < 0) return response({ code: 'NOT_FOUND', message: '不存在' }, 404)
      state.rows[index] = { ...state.rows[index], response_state: 'HANDLED', conclusion: body.conclusion, remark: body.remark, revision: state.rows[index].revision + 1 }
      return response(state.rows[index])
    }
    if (url.includes('/alarms/')) {
      const id = decodeURIComponent(url.split('/').at(-1)!); state.detailCalls.push(id)
      const row = state.rows.find(item => item.id === id)
      if (row) return response(row)
      return response({ code: 'NOT_FOUND', message: '不存在' }, 404)
    }
    throw new Error('Unexpected monitor endpoint: ' + url)
  })
  vi.stubGlobal('fetch', fetcher)
  render(<ConfigProvider theme={{ token: { motion: false } }}><CustomerAlarmMonitor/></ConfigProvider>)
  return { state, fetcher }
}
async function connect() { await waitFor(() => expect(Socket.instances).toHaveLength(1)); act(() => Socket.instances[0].open()); return Socket.instances[0] }
const dialog = () => screen.queryByRole('dialog', { name: '火灾报警提醒' })
beforeEach(() => { useSession.getState().clear(); Socket.instances = []; vi.stubGlobal('WebSocket', Socket) })
afterEach(() => { vi.useRealTimers() })

describe('客户全局报警即时提醒', () => {
  it('登录/刷新时已有待复核报警只更新列表，不补弹窗；无权限或管理端不启动读取', async () => {
    const { state } = setup([fire()]); await connect()
    state.rows = [fire({ group_count: 4, revision: 2 })]
    act(() => Socket.instances[0].message('1'))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(dialog()).not.toBeInTheDocument()
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher); useSession.getState().login(management, 'management')
    const view = render(<CustomerAlarmMonitor/>)
    act(() => useSession.getState().login({ ...customer, permissions: ['device:read'] }, 'customer'))
    view.rerender(<CustomerAlarmMonitor/>)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('收到新 head 后仅对新的有效实时组弹窗，并展示来源时间缺失与平台接收时间（065）', async () => {
    const { state } = setup(); await connect()
    expect(dialog()).not.toBeInTheDocument()
    state.rows = [
      fire({ id: 'g-new', group_id: 'g-new', device_name: '新实时烟感', group_count: 3 }),
      fire({ id: 'g-history', group_id: 'g-history', device_name: '历史补传烟感', history_only: true, reminder_due: false }),
      fire({ id: 'g-noremind', group_id: 'g-noremind', device_name: '无提醒资格烟感', reminder_due: false }),
    ]
    act(() => Socket.instances[0].message('1'))
    const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
    expect(within(popup).getByText('新实时烟感')).toBeInTheDocument()
    expect(within(popup).getByText('一号楼二层走廊')).toBeInTheDocument()
    expect(within(popup).getByText('累计上报 / 最近').nextElementSibling).toHaveTextContent('3 次')
    expect(within(popup).getByText('平台接收时间').nextElementSibling).toHaveTextContent('2026')
    expect(popup).toHaveTextContent('来源时间不可信/缺失')
    expect(popup).toHaveTextContent('原始设备时间')
    expect(within(popup).getByText(/待复核 1 组/)).toBeInTheDocument()
    expect(popup).not.toHaveTextContent('历史补传烟感')
    expect(popup).not.toHaveTextContent('无提醒资格烟感')
  })
  it('多组同时暂存：新组不抢占当前选择、不覆盖已填复核草稿，同组重复上报只更新原条目（031-4）', async () => {
    const { state } = setup(); await connect(); const user = userEvent.setup()
    state.rows = [fire()]; act(() => Socket.instances[0].message('1'))
    const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' }); await within(popup).findByText('一号烟感')
    await user.selectOptions(within(popup).getByLabelText('复核结论'), 'OTHER')
    fireEvent.change(within(popup).getByLabelText('现场情况 / 处置备注'), { target: { value: '草稿保持不动' } })
    state.rows = [fire({ id: 'g-1-rep2', revision: 2, group_count: 2, group_last_at: '2026-11-16T07:03:00Z' }), fire({ id: 'g-2', group_id: 'g-2', device_name: '二号烟感', device_id: 'd-2', address: '二号楼走廊' })]
    act(() => Socket.instances[0].message('2'))
    await waitFor(() => expect(within(popup).getByText(/待复核 2 组/)).toBeInTheDocument())
    const list = within(popup).getByRole('navigation', { name: '待复核报警组列表' })
    expect(within(list).getAllByRole('button')).toHaveLength(2)
    expect(within(list).getAllByRole('button').find(button => button.getAttribute('data-alarm-group') === 'g-1')).toHaveAttribute('aria-pressed', 'true')
    expect(within(list).getByText(/累计 2 次/)).toBeInTheDocument()
    expect(within(popup).getByLabelText('复核结论')).toHaveValue('OTHER')
    expect(within(popup).getByLabelText('现场情况 / 处置备注')).toHaveValue('草稿保持不动')
    expect(within(list).getAllByRole('button').filter(button => button.getAttribute('data-alarm-group') === 'g-1')).toHaveLength(1)
  })
  it('手动关闭后同一提醒轮次不重弹，新的一轮有效实时上报才重新弹窗（031-3）', async () => {
    const { state } = setup(); await connect(); const user = userEvent.setup()
    state.rows = [fire()]; act(() => Socket.instances[0].message('1'))
    await screen.findByRole('dialog', { name: '火灾报警提醒' })
    await user.click(screen.getByRole('button', { name: '稍后处理' }))
    expect(dialog()).not.toBeInTheDocument()
    state.rows = [fire({ revision: 2, group_count: 2 })]
    act(() => Socket.instances[0].message('2'))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(dialog()).not.toBeInTheDocument()
    state.rows = [fire({ revision: 3, reminder_round: 2, group_count: 3 })]
    act(() => Socket.instances[0].message('3'))
    const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
    expect(within(popup).getByText(/待复核 1 组/)).toBeInTheDocument()
  })
  it('OTHER 等必填备注结论未填不发请求；提交用代表行 revision 且客户不带单位头（008-4）', async () => {
    const { state, fetcher } = setup(); await connect(); const user = userEvent.setup()
    state.rows = [fire({ revision: 3 })]; act(() => Socket.instances[0].message('1'))
    const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
    const select = within(popup).getByLabelText('复核结论') as HTMLSelectElement
    expect([...select.options].map(option => option.value)).not.toContain('FALSE_ALARM')
    await user.selectOptions(select, 'OTHER')
    await user.click(within(popup).getByRole('button', { name: '提交复核结论' }))
    expect(await within(popup).findByRole('alert')).toHaveTextContent('必须填写备注')
    expect(state.reviewBodies).toHaveLength(0)
    fireEvent.change(within(popup).getByLabelText('现场情况 / 处置备注'), { target: { value: '烧纸引燃垃圾' } })
    await user.click(within(popup).getByRole('button', { name: '提交复核结论' }))
    await waitFor(() => expect(state.reviewBodies).toHaveLength(1))
    expect(state.reviewBodies[0]).toEqual({ expected_revision: 3, conclusion: 'OTHER', remark: '烧纸引燃垃圾' })
    const call = fetcher.mock.calls.find(entry => String(entry[0]).endsWith('/review'))!
    expect(call[0]).toBe('/api/customer/alarms/g-1/review')
    expect((call[1]!.headers as Headers).has('Idempotency-Key')).toBe(true)
    expect((call[1]!.headers as Headers).has('X-Tenant-Id')).toBe(false)
  })
  it('本机复核后保留已复核状态与结论、待复核计数下降，其他组仍待复核可手动关闭（031-2/031-5）', async () => {
    const { state } = setup(); await connect(); const user = userEvent.setup()
    state.rows = [fire(), fire({ id: 'g-2', group_id: 'g-2', device_name: '二号烟感', device_id: 'd-2' })]; act(() => Socket.instances[0].message('1'))
    const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
    await waitFor(() => expect(within(popup).getByText(/待复核 2 组/)).toBeInTheDocument())
    await user.selectOptions(within(popup).getByLabelText('复核结论'), 'TEST')
    await user.click(within(popup).getByRole('button', { name: '提交复核结论' }))
    await waitFor(() => expect(within(popup).getByText(/待复核 1 组/)).toBeInTheDocument())
    expect(within(popup).getByText(/已复核：测试/)).toBeInTheDocument()
    await user.click(within(within(popup).getByRole('navigation', { name: '待复核报警组列表' })).getByRole('button', { name: /二号烟感/ }))
    expect(within(popup).getByLabelText('复核结论')).toHaveValue('')
    await user.click(within(popup).getByRole('button', { name: '关闭弹窗' }))
    expect(dialog()).not.toBeInTheDocument()
  })
  it('其他终端复核后保留该组显示已复核和结果，待复核计数减少且不覆盖本机草稿（031-5）', async () => {
    const { state } = setup(); await connect(); const user = userEvent.setup()
    state.rows = [fire(), fire({ id: 'g-2', group_id: 'g-2', device_name: '二号烟感', device_id: 'd-2' })]; act(() => Socket.instances[0].message('1'))
    const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
    const list = await within(popup).findByRole('navigation', { name: '待复核报警组列表' })
    await user.click(within(list).getByRole('button', { name: /二号烟感/ }))
    fireEvent.change(within(popup).getByLabelText('现场情况 / 处置备注'), { target: { value: '正在核查二号' } })
    state.rows = [
      fire({ response_state: 'HANDLED', conclusion: 'COOKING', remark: '厨房油烟', revision: 2 }),
      fire({ id: 'g-2', group_id: 'g-2', device_name: '二号烟感', device_id: 'd-2' }),
    ]
    act(() => Socket.instances[0].message('2'))
    await waitFor(() => expect(within(popup).getByText(/待复核 1 组/)).toBeInTheDocument())
    const updatedList = within(popup).getByRole('navigation', { name: '待复核报警组列表' })
    expect(within(updatedList).getByRole('button', { name: /一号烟感/ })).toHaveTextContent('已复核 · 做饭')
    expect(within(popup).getByLabelText('现场情况 / 处置备注')).toHaveValue('正在核查二号')
    await user.click(within(updatedList).getByRole('button', { name: /一号烟感/ }))
    expect(within(popup).getByText(/已复核：做饭/)).toHaveTextContent('厨房油烟')
  })
  it('断网重连不补弹断网期间错过的报警，重连后新的实时组才弹（031-6）', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { state } = setup(); await connect()
      state.rows = [fire()]; act(() => Socket.instances[0].message('1'))
      const first = await screen.findByRole('dialog', { name: '火灾报警提醒' })
      await userEvent.click(within(first).getByRole('button', { name: '稍后处理' }))
      state.rows = [fire({ revision: 2 }), fire({ id: 'g-missed', group_id: 'g-missed', device_name: '断网期间烟感', device_id: 'd-missed' })]
      act(() => Socket.instances[0].drop())
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      await waitFor(() => expect(Socket.instances.length).toBeGreaterThan(1))
      act(() => Socket.instances.at(-1)!.open())
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(dialog()).not.toBeInTheDocument()
      state.rows = [...state.rows, fire({ id: 'g-after', group_id: 'g-after', device_name: '重连后新烟感', device_id: 'd-after' })]
      act(() => Socket.instances.at(-1)!.message('9'))
      const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
      expect(within(popup).getByText('重连后新烟感')).toBeInTheDocument()
      expect(popup).not.toHaveTextContent('断网期间烟感')
    } finally { vi.useRealTimers() }
  })
  it('即时通道持续不可用时，成功的补查仍提醒新组；补查中断恢复不追弹', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { state, fetcher } = setup([fire()], false)
    await act(async () => { await vi.advanceTimersByTimeAsync(5100) })
    expect(dialog()).not.toBeInTheDocument()
    const read = fetcher.getMockImplementation()!
    fetcher.mockImplementation((url: string, init?: RequestInit) => url.includes('/alarm-workbench?')
      ? response({ code: 'UNAVAILABLE', message: '读取中断' }, 503) : read(url, init))
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    fetcher.mockImplementation(read)
    state.rows.push(fire({ id: 'missed', group_id: 'missed', device_name: '中断期间烟感' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(dialog()).not.toBeInTheDocument()
    state.rows.push(fire({ id: 'new', group_id: 'new', device_name: '补查新烟感' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
    await waitFor(() => expect(within(popup).getByText('补查新烟感')).toBeVisible())
    expect(popup).not.toHaveTextContent('中断期间烟感')
    expect(popup).not.toHaveTextContent('一号烟感')
  })
  it('即时通道保持ready但没有新head时仍按5秒补查并显示真实新报警', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { state } = setup(); await connect()
      state.rows = [fire({ device_name: '无head新烟感' })]
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      const popup = await screen.findByRole('dialog', { name: '火灾报警提醒' })
      expect(within(popup).getByText('无head新烟感')).toBeInTheDocument()
    } finally { vi.useRealTimers() }
  })
  it('服务端失权关闭后清理弹窗与读取，晚成功不补弹', async () => {
    const { state } = setup(); const socket = await connect()
    state.rows = [fire({ device_name: '撤销前烟感' })]; act(() => socket.message('1'))
    await screen.findByRole('dialog', { name: '火灾报警提醒' })
    act(() => socket.revoke())
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
    state.rows = [fire({ id: 'x', group_id: 'x', device_name: '失权后烟感' })]
    expect(dialog()).not.toBeInTheDocument()
  })
})
