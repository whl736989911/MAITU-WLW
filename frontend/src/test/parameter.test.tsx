/// <reference lib="es2024.promise" />
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from '@/lib/api'
import { integerToken, definedInteger, policyResponse, definitionsResponse, targetsResponse, effectiveResponse } from '@/lib/parameter-json'
import { useSession } from '@/lib/store'
import type { Device, EffectiveParameter, ParameterChange, ParameterDefinition, ParameterPolicy, ParameterScope } from '@/lib/types'
import { ParametersPage } from '@/pages/parameters'
import { SettingsPage } from '@/pages/settings'
import { OfflinePolicy } from '@/components/offline-policy'
import { customer, management, response } from './fixtures'
const key = 'offline_threshold_minutes', grants = ['parameters:read', 'parameters:write'], admin = { ...management, permissions: grants }
const definition: ParameterDefinition = { key, name: '离线读取阈值', unit: '分钟', min: 4, max: 9, value_type: 'INTEGER', allowed_scopes: ['GLOBAL', 'TENANT', 'DEVICE'], consumer: 'CONNECTIVITY_AND_OFFLINE_EVENTS', effect: 'LOCAL_DERIVATION', global_value: 7, global_revision: 2 }
const globalOnly: ParameterDefinition = { ...definition, key: 'default_page_size', name: '默认列表条数', min: 1, max: 100, allowed_scopes: ['GLOBAL'], consumer: 'QUERY_PAGINATION_ONLY', effect: 'QUERY_ONLY', global_value: 20 }
const target = { id: 'device-one', name: '最小目标设备', tenant_id: 'tenant-a' }
const batteryView = { device_id: target.id, tenant_id: target.tenant_id, parameter_key: 'battery_low_threshold_percent', metric_key: 'battery_percent', unit: '%', consumer: 'BATTERY_OBSERVATION_ONLY', override: { has_value: false, comparator: null, threshold: null, revision: 0 }, effective: { parameter_key: 'battery_low_threshold_percent', metric_key: 'battery_percent', unit: '%', configured: false, comparator: null, threshold: null, source_scope: 'NONE', source_id: null, source_revision: 0, evaluated_at: '2026-10-23T03:00:00Z' }, product_version: null }
const batteryDefinitions = { items: [{ key: 'battery_low_threshold_percent', metric_key: 'battery_percent', name: '电量低阈值', unit: '%', min: 0, max: 100, scale: 36, comparators: ['LT', 'LTE'], allowed_scopes: ['PRODUCT_VERSION', 'DEVICE'], consumer: 'BATTERY_OBSERVATION_ONLY', effect: 'QUERY_ONLY' }] }
const effective: EffectiveParameter = { key, value: 7, unit: '分钟', source_scope: 'GLOBAL', source_id: null, source_revision: 2, evaluated_at: '2026-10-23T03:00:00Z' }
function policy(scope: ParameterScope = 'TENANT', scopeId = 'tenant-a', value: number | null = null, revision = 0, parent: number | null = null, parentRevision = 0): ParameterPolicy {
  const has = value !== null, fromTenant = scope === 'DEVICE' && parent !== null
  return { key, scope, scope_id: scopeId, tenant_id: 'tenant-a', has_override: has, value, revision, consumer: 'CONNECTIVITY_AND_OFFLINE_EVENTS', effective: { ...effective, value: has ? value : fromTenant ? parent! : effective.value, source_scope: has ? scope : fromTenant ? 'TENANT' : 'GLOBAL', source_id: has ? scopeId : fromTenant ? 'tenant-a' : null, source_revision: has ? revision : fromTenant ? parentRevision : effective.source_revision }, chain: [{ scope: 'GLOBAL', scope_id: null, has_override: true, value: 7, revision: 2, is_effective: !has && !fromTenant }, { scope: 'TENANT', scope_id: 'tenant-a', has_override: scope === 'TENANT' ? has : parent !== null, value: scope === 'TENANT' ? value : parent, revision: scope === 'TENANT' ? revision : parentRevision, is_effective: scope === 'TENANT' ? has : !has && fromTenant }, ...(scope === 'DEVICE' ? [{ scope: 'DEVICE' as const, scope_id: scopeId, has_override: has, value, revision, is_effective: has }] : [])] }
}
const page = (items: unknown[], current = 1, size = 20, total = items.length) => ({ items, page: current, size, total })
const change = (p: ParameterPolicy, action: 'SET' | 'CLEAR', previous_value: number | null = null): ParameterChange => ({ id: `change-${p.revision}`, key, scope: p.scope, scope_id: p.scope_id, tenant_id: p.tenant_id, action, previous_value, value: p.value, revision_before: p.revision - 1, revision_after: p.revision, actor_id: 'actor-one', reason: '明确参数变更', created_at: effective.evaluated_at })
function login(permissions = grants) { useSession.getState().login({ ...admin, permissions }, 'management'); useSession.getState().setScope(['tenant-a'], []) }
function fill(label: string, value: string) { fireEvent.change(screen.getByLabelText(label), { target: { value } }) }
function basicFetch(url: string): Response {
  if (url === '/api/management/parameter-definitions') return response({ items: [definition, globalOnly] })
  if (url === '/api/management/scope-tree') return response([{ id: 'tenant-a', name: '单位A', places: [] }])
  if (url.includes('/parameter-targets?')) return response(page([target]))
  if (url === '/api/management/metric-parameter-definitions') return response(batteryDefinitions)
  if (url.includes('/parameter-values/') && url.includes('/history?')) return response(page([]))
  if (url.includes(`/parameter-values/DEVICE/${target.id}/`)) return response(policy('DEVICE', target.id))
  if (url.includes('/parameter-values/TENANT/')) return response(policy())
  if (url.includes('/battery-low-threshold/history?')) return response(page([]))
  if (url.includes('/battery-low-threshold')) return response(batteryView)
  throw new Error(`Unexpected synthetic parameter endpoint: ${url}`)
}
async function choosePolicy(user: ReturnType<typeof userEvent.setup>, scope: ParameterScope = 'TENANT') {
  await screen.findByRole('option', { name: /离线读取阈值/ }); await user.selectOptions(screen.getByLabelText('覆盖层级'), scope)
  if (scope === 'DEVICE') { await screen.findByRole('option', { name: /最小目标设备/ }); await user.selectOptions(screen.getByLabelText('参数目标设备'), target.id) }
  else { await screen.findByRole('option', { name: /单位A · tenant-a/ }); await user.selectOptions(screen.getByLabelText('目标单位'), 'tenant-a') }
  await user.selectOptions(screen.getByLabelText('覆盖参数'), key); await screen.findByText('本层revision')
}
async function confirm(user: ReturnType<typeof userEvent.setup>, button: string) { const form = screen.getByLabelText<HTMLInputElement>('参数变更原因').form!; const review = within(form).queryByRole('button', { name: '核对参数变更' }); if (review) await user.click(review); await user.click(within(form).getByRole('button', { name: button })) }
beforeEach(() => { useSession.getState().clear(); localStorage.clear(); sessionStorage.clear() })

describe('P3b1合同、安全范围与严格整数', () => {
  it('新整数拒绝空/字符串/bool/null/小数/e/unsafe，范围来自定义而非写死', () => {
    for (const text of ['', ' ', ' 5', '5 ', '5.0', '5e0', '5E0', '+5', '05', 'true', 'null', '"5"', '9007199254740993']) expect(() => integerToken(text)).toThrow()
    for (const value of [true, false, null, 5]) expect(() => integerToken(value as unknown as string)).toThrow()
    expect(integerToken('0')).toBe(0); expect(integerToken('-5')).toBe(-5); expect(definedInteger('4', definition)).toBe(4); expect(definedInteger('9', definition)).toBe(9); expect(() => definedInteger('10', definition)).toThrow('4 至 9'); expect(() => definedInteger('3', definition)).toThrow('4 至 9')
  })
  it('definitions全局无tenant；其余当前tenant，SET/CLEAR只白名单整数及CAS，客户端再验', async () => {
    login(); const current = policy('TENANT', 'tenant-a', 5, 1), fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => init?.method === 'PUT' || init?.method === 'POST' ? response({ policy: current, change: change(current, init.method === 'PUT' ? 'SET' : 'CLEAR') }) : basicFetch(url)); vi.stubGlobal('fetch', fetcher)
    await api.parameterDefinitions(); await api.parameterTargets(2, '%literal_'); await api.parameterPolicy('TENANT', 'tenant-a', key, undefined, 'tenant-a'); await api.setParameter('TENANT', 'tenant-a', key, { value_text: '5', expected_revision: 0, reason: '明确设置', tenant_id: 'forged', physical_state: 'NORMAL' } as Parameters<typeof api.setParameter>[3], 'set-key', undefined, 'tenant-a'); await api.clearParameter('TENANT', 'tenant-a', key, { expected_revision: 1, reason: '明确清除', value: 0 } as Parameters<typeof api.clearParameter>[3], 'clear-key', undefined, 'tenant-a')
    expect((fetcher.mock.calls[0][1]!.headers as Headers).has('X-Tenant-Id')).toBe(false)
    expect(JSON.parse(String(fetcher.mock.calls[3][1]!.body))).toEqual({ value: 5, expected_revision: 0, reason: '明确设置'}); expect(JSON.parse(String(fetcher.mock.calls[4][1]!.body))).toEqual({ expected_revision: 1, reason: '明确清除'}); expect((fetcher.mock.calls[3][1]!.headers as Headers).get('Idempotency-Key')).toBe('set-key')
    for (const value of ['5e0', '5.0', '"5"']) expect(() => api.setParameter('TENANT', 'tenant-a', key, { value_text: value, expected_revision: 0, reason: 'invalid'}, 'invalid', undefined, 'tenant-a')).toThrow()
    for (const revision of [-1, 0.5, '1', null]) expect(() => api.clearParameter('TENANT', 'tenant-a', key, { expected_revision: revision as number, reason: 'invalid'}, 'invalid', undefined, 'tenant-a')).toThrow()
    expect(fetcher.mock.calls).toHaveLength(5); expect(() => api.parameterPolicy('GLOBAL' as ParameterScope, 'global', key)).toThrow(); expect(() => api.parameterPolicy('TENANT', 'other-unit', key, undefined, 'tenant-a')).toThrow(); expect(() => api.parameterPolicy('TENANT', 'tenant-a', key)).toThrow()
  })
  it('定义/最小target/policy链/DeviceRow与安全effective端点不保留未知秘密或历史', async () => {
    login(); expect(definitionsResponse(JSON.stringify({ items: [{ ...definition}] })).items[0]).not.toHaveProperty('actor_password'); expect(targetsResponse(JSON.stringify(page([{ ...target, address: 'not-minimal', payload: 'forbidden' }]))).items[0]).toEqual(target)
    const full = policy(); const sanitized = policyResponse(JSON.stringify({ ...full, payload: 'forbidden', effective: { ...full.effective, actor_id: 'forbidden', reason: 'forbidden' }, chain: full.chain.map(entry => ({ ...entry})) })); expect(JSON.stringify(sanitized)).not.toMatch(/forbidden|SyntheticParameter/)
    expect(() => definitionsResponse(JSON.stringify({ items: [{ ...definition, consumer: 'OFFLINE_EVENT_SCAN' }] }))).toThrow('参数消费者/效果契约未确认')
    expect(() => definitionsResponse(JSON.stringify({ items: [{ ...definition, effect: 'QUERY_ONLY' }] }))).toThrow('参数消费者/效果契约未确认')
    expect(() => policyResponse(JSON.stringify({ ...full, consumer: 'OFFLINE_EVENT_SCAN' }))).toThrow('参数消费者契约未确认')
    expect(() => effectiveResponse(JSON.stringify({ device_id: target.id, items: [effective], consumer: 'OFFLINE_EVENT_SCAN' }))).toThrow('有效参数消费者契约未确认')
    const device: Device = { tenant_id: 'tenant-a', id: target.id, name: target.name, device_eui: null, model: null, address: null, connectivity: 'UNACTIVATED', physical_state: 'UNKNOWN', last_message_at: null, battery_percent: null, revision: 5, battery_policy: { parameter_key: 'battery_low_threshold_percent', metric_key: 'battery_percent', unit: '%', status: 'NOT_CONFIGURED', comparator: null, threshold: null, source_scope: 'NONE', source_id: null, source_revision: 0, evaluated_at: '2026-10-23T03:00:00Z' } }
    const fetcher = vi.fn().mockImplementation((url: string) => url.includes('/effective-parameters') ? response({ device_id: target.id, items: [{ ...effective, actor_id: 'forbidden', reason: 'forbidden' }], consumer: 'CONNECTIVITY_AND_OFFLINE_EVENTS', history: ['forbidden'] }) : response(page([{ ...device, offline_policy: { ...effective, actor_id: 'forbidden', history: ['forbidden'] } }]))); vi.stubGlobal('fetch', fetcher)
    useSession.getState().login(customer, 'customer'); const rows = await api.devices(1), single = await api.effectiveParameters(target.id); expect(rows.items[0].offline_policy).toEqual(effective); expect(single).toEqual({ device_id: target.id, items: [effective], consumer: 'CONNECTIVITY_AND_OFFLINE_EVENTS' }); expect(JSON.stringify([rows, single])).not.toContain('forbidden'); expect(fetcher.mock.calls.every(call => !(call[1]!.headers as Headers).has('X-Tenant-Id'))).toBe(true); expect(fetcher.mock.calls.every(call => call[0].startsWith('/api/customer/devices'))).toBe(true)
  })
  it('管理页无read/客户伪授权/未改密均零请求，write不等于read', () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher); login(['parameters:write']); const first = render(<ParametersPage/>); expect(fetcher).not.toHaveBeenCalled(); first.unmount(); useSession.getState().login({ ...customer, permissions: grants }, 'customer'); const second = render(<ParametersPage/>); expect(fetcher).not.toHaveBeenCalled(); second.unmount(); useSession.getState().login({ ...admin, user: { ...admin.user, must_change_password: true } }, 'management'); useSession.getState().setScope(['tenant-a'], []); render(<ParametersPage/>); expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('P3b1选择/继承/定义驱动和设备安全展示', () => {
  it('最小权限读真实定义与单位继承，不默认层级/参数、不伪造历史、无写按钮', async () => {
    login(['parameters:read']); const fetcher = vi.fn().mockImplementation(basicFetch); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await screen.findByRole('option', { name: /离线读取阈值/ }); expect(screen.getByLabelText('覆盖层级')).toHaveValue(''); expect(screen.getByLabelText('覆盖参数')).toHaveValue(''); expect(await screen.findByText('当前授权范围策略总览')).toBeInTheDocument(); await choosePolicy(user); expect(screen.getByText('从未覆盖 · 继承')).toBeInTheDocument(); expect(screen.getByText('暂无覆盖变更历史')).toBeInTheDocument(); expect(screen.getByText('有效离线阈值 7 分钟')).toBeInTheDocument(); expect(screen.getByText('来源：全局（GLOBAL） · revision 2')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: '设置参数覆盖' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: '清除本层覆盖' })).not.toBeInTheDocument(); expect(fetcher.mock.calls.every(call => call[0].includes('/parameter-') || call[0].includes('/battery-low-threshold') || call[0].includes('/metric-parameter-definitions') || call[0] === '/api/management/scope-tree')).toBe(true)
  })
  it('设备选择只用minimal-targets且不默认，全球only参数禁用，伪造option不能读写', async () => {
    login(); const fetcher = vi.fn().mockImplementation(basicFetch); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await screen.findByRole('option', { name: /离线读取阈值/ }); await user.selectOptions(screen.getByLabelText('覆盖层级'), 'DEVICE'); await screen.findByRole('option', { name: /最小目标设备/ }); expect(screen.getByLabelText('参数目标设备')).toHaveValue(''); expect(screen.getByLabelText('覆盖参数')).toBeDisabled(); fireEvent.change(screen.getByLabelText('参数目标设备'), { target: { value: 'cross-unit-forged' } }); expect(screen.getByLabelText('参数目标设备')).toHaveValue(''); await user.selectOptions(screen.getByLabelText('参数目标设备'), target.id); expect(screen.getByRole('option', { name: /默认列表条数/ })).toBeDisabled(); fireEvent.change(screen.getByLabelText('覆盖参数'), { target: { value: globalOnly.key } }); expect(screen.getByLabelText('覆盖参数')).toHaveValue(''); await user.selectOptions(screen.getByLabelText('覆盖参数'), key); await screen.findByText('本层revision'); expect(fetcher.mock.calls.some(call => call[0].includes('/devices?'))).toBe(false)
  })
  it('最小target实际分页/字面搜索，不硬编码size，翻页销毁旧目标策略选择', async () => {
    login(); const fetcher = vi.fn().mockImplementation((url: string) => { if (url.includes('/parameter-targets?')) { const p = Number(new URL(url, 'http://local').searchParams.get('page')); return response(page([{ ...target, id: p === 1 ? target.id : 'device-two' }], p, 1, 2)) } return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await screen.findByRole('option', { name: /离线读取阈值/ }); await user.selectOptions(screen.getByLabelText('覆盖层级'), 'DEVICE'); await screen.findByRole('option', { name: new RegExp(target.id) }); await user.selectOptions(screen.getByLabelText('参数目标设备'), target.id); await user.click(screen.getAllByRole('button', { name: 'Next Page' }).at(-1)!); await screen.findByRole('option', { name: /device-two/ }); expect(screen.getByLabelText('参数目标设备')).toHaveValue(''); expect(screen.getByLabelText('覆盖参数')).toBeDisabled(); fill('搜索参数目标设备', '%literal_'); await user.click(screen.getByRole('button', { name: '查询' })); await waitFor(() => expect(fetcher.mock.calls.some(call => new URL(call[0], 'http://local').searchParams.get('keyword') === '%literal_')).toBe(true)); const call = fetcher.mock.calls.filter(call => call[0].includes('/parameter-targets?')).at(-1)!; const query = new URL(call[0], 'http://local').searchParams; expect(query.get('page')).toBe('1'); expect(query.has('size')).toBe(false)
  })
  it('定义驱动SET范围4..9，拒绝小数/e/空与超界；未覆盖输入不默认继承7', async () => {
    login(); const fetcher = vi.fn().mockImplementation(basicFetch); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup()
    await choosePolicy(user); await user.click(screen.getByRole('button', { name: '设置参数覆盖' }))
    const input = screen.getByLabelText('覆盖整数值')
    expect(input).toHaveValue('')
    fill('参数变更原因', '验证目录定义')
    for (const value of ['', '5.0', '5e0', '10', '3']) {
      fill('覆盖整数值', value); fireEvent.submit(input.closest('form')!)
      expect(screen.getByRole('button', { name: '核对参数变更' })).toBeEnabled()
    }
    fill('覆盖整数值', '5')
    await user.click(screen.getByRole('button', { name: '核对参数变更' }))
    expect(await screen.findByRole('button', { name: '确认设置参数覆盖' })).toBeEnabled()
    expect(fetcher.mock.calls.some(call => call[1]?.method === 'PUT')).toBe(false)
  }, 20_000)
  it('缺失/0/未知scope/来源不明策略不画默认或0，合法GLOBAL与TENANT据真实字段', () => {
    for (const policy of [undefined, null, { ...effective, value: 0 }, { ...effective, source_scope: 'PRODUCT' }, { ...effective, source_scope: 'TENANT', source_id: null }]) { const view = render(<OfflinePolicy policy={policy as EffectiveParameter}/>); expect(screen.getByText('离线策略未确认 · 不推定默认或0')).toBeInTheDocument(); expect(screen.queryByText(/有效离线阈值/)).not.toBeInTheDocument(); view.unmount() }
    const view = render(<OfflinePolicy policy={effective}/>); expect(screen.getByText('有效离线阈值 7 分钟')).toBeInTheDocument(); view.unmount(); render(<OfflinePolicy policy={{ ...effective, value: 6, source_scope: 'TENANT', source_id: 'tenant-a', source_revision: 3 }}/>); expect(screen.getByText('来源：单位（TENANT） · revision 3')).toBeInTheDocument()
  })
})

describe('P3b1敏感SET/CLEAR、CAS与作用域销毁', () => {
  it('SET创建revision0；当前权限403保登录，明确再次确认沿同key且只新增真实历史', async () => {
    login(); let current = policy(), writes = 0, changes: ParameterChange[] = []
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => { if (init?.method === 'PUT') { writes++; if (writes === 1) return response({ code: 'FORBIDDEN', message: '当前账户无参数写入范围', request_id: 'parameter-403' }, 403); current = policy('TENANT', 'tenant-a', 5, 1); changes = [change(current, 'SET')]; return response({ policy: current, change: changes[0] }) } if (url.includes('/history?')) return response(page(changes)); if (url.includes('/parameter-values/')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); fill('覆盖整数值', '5'); fill('参数变更原因', '单位明确覆盖'); await confirm(user, '确认设置参数覆盖'); await screen.findByText(/parameter-403/); expect(useSession.getState().token).toBe(admin.access_token); expect(screen.queryByText(/已保存 SET/)).not.toBeInTheDocument(); await user.click(screen.getByRole('button', { name: '确认设置参数覆盖' })); await screen.findByText(/已保存 SET · 变更 change-1/); expect(screen.getByText('来源：单位（TENANT） · revision 1')).toBeInTheDocument(); expect(await screen.findByText('change-1')).toBeInTheDocument(); expect(changes).toHaveLength(1); const calls = fetcher.mock.calls.filter(call => call[1]?.method === 'PUT'); expect(JSON.parse(String(calls[1][1]!.body))).toEqual({ value: 5, expected_revision: 0, reason: '单位明确覆盖'}); expect((calls[0][1]!.headers as Headers).get('Idempotency-Key')).toBe((calls[1][1]!.headers as Headers).get('Idempotency-Key')); expect(fetcher.mock.calls.filter(call => ['POST', 'PUT', 'DELETE'].includes(call[1]?.method ?? '')).every(call => call[0].includes('/parameter-values/'))).toBe(true)
  }, 20_000)
  it('DEVICE CLEAR回归提交时最新TENANT而非旧6，留tombstone和不可变历史不重置rev', async () => {
    login(); let current = policy('DEVICE', target.id, 8, 5, 6, 3), changes: ParameterChange[] = []
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => { if (url.endsWith('/clear')) { current = policy('DEVICE', target.id, null, 6, 9, 4); changes = [change(current, 'CLEAR', 8)]; return response({ policy: current, change: changes[0] }) } if (url.includes('/history?')) return response(page(changes)); if (url.includes('/parameter-values/')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user, 'DEVICE'); expect(screen.getByText('来源：单设备（DEVICE） · revision 5')).toBeInTheDocument(); await user.click(screen.getByRole('button', { name: '清除本层覆盖' })); fill('参数变更原因', '明确清除单设备覆盖'); await confirm(user, '确认清除本层覆盖'); await screen.findByText('有效离线阈值 9 分钟'); expect(screen.getByText('来源：单位（TENANT） · revision 4')).toBeInTheDocument(); expect(screen.getByText('已清除覆盖 · 继承（保留tombstone）')).toBeInTheDocument(); expect(screen.getByRole('button', { name: '清除本层覆盖' })).toBeDisabled(); expect(await screen.findByText('change-6')).toBeInTheDocument(); const call = fetcher.mock.calls.find(call => call[0].endsWith('/clear'))!; expect(JSON.parse(String(call[1]!.body))).toEqual({ expected_revision: 5, reason: '明确清除单设备覆盖'}); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); expect(screen.getByLabelText('覆盖整数值')).toHaveValue('')
  }, 20_000)
  it('TENANT CLEAR明确继承GLOBAL，旧tombstone可SET但不假造旧覆盖历史', async () => {
    login(); let current = policy('TENANT', 'tenant-a', 5, 3), changes: ParameterChange[] = []
    const fetcher = vi.fn().mockImplementation((url: string) => { if (url.endsWith('/clear')) { current = policy('TENANT', 'tenant-a', null, 4); changes = [change(current, 'CLEAR', 5)]; return response({ policy: current, change: changes[0] }) } if (url.includes('/history?')) return response(page(changes)); if (url.includes('/parameter-values/')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); expect(screen.getByText('暂无覆盖变更历史')).toBeInTheDocument(); await user.click(screen.getByRole('button', { name: '清除本层覆盖' })); fill('参数变更原因', '明确回归全局'); await confirm(user, '确认清除本层覆盖'); await screen.findByText('来源：全局（GLOBAL） · revision 2'); expect(screen.getByText('已清除覆盖 · 继承（保留tombstone）')).toBeInTheDocument(); expect(changes).toHaveLength(1); expect(changes[0].revision_after).toBe(4)
  }, 20_000)
  it('丢首次成功响应同key重试不重复历史，策略按服务端重读不是回滚旧响应', async () => {
    login(); let current = policy(), writes = 0, changes: ParameterChange[] = []
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => { if (init?.method === 'PUT') { writes++; if (writes === 1) { current = policy('TENANT', 'tenant-a', 5, 1); changes = [change(current, 'SET')]; return Promise.reject(new Error('synthetic lost response')) } return response({ policy: current, change: changes[0] }) } if (url.includes('/history?')) return response(page(changes)); if (url.includes('/parameter-values/')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); fill('覆盖整数值', '5'); fill('参数变更原因', '明确同一变更重试'); await confirm(user, '确认设置参数覆盖'); await screen.findByText(/NETWORK_ERROR/); await user.click(screen.getByRole('button', { name: '确认设置参数覆盖' })); await screen.findByText(/已保存 SET/); expect(changes).toHaveLength(1); const calls = fetcher.mock.calls.filter(call => call[1]?.method === 'PUT'); expect(calls).toHaveLength(2); expect((calls[0][1]!.headers as Headers).get('Idempotency-Key')).toBe((calls[1][1]!.headers as Headers).get('Idempotency-Key')); expect(changes[0].id).toBe('change-1')
  }, 20_000)
  it('409禁旧表单，刷新真实tombstone rev9而不是0/自行+1再提交', async () => {
    login(); let current = policy(), writes = 0
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => { if (init?.method === 'PUT') { writes++; if (writes === 1) { current = policy('TENANT', 'tenant-a', null, 9); return response({ code: 'PARAMETER_REVISION_CONFLICT', message: '覆盖已变化', request_id: 'parameter-409' }, 409) } current = policy('TENANT', 'tenant-a', 6, 10); return response({ policy: current, change: change(current, 'SET') }) } if (url.includes('/parameter-values/') && !url.includes('/history?')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); fill('覆盖整数值', '5'); fill('参数变更原因', '首轮CAS'); await confirm(user, '确认设置参数覆盖'); await screen.findByText(/parameter-409/); expect(screen.getByRole('button', { name: '返回修改' })).toBeDisabled(); expect(screen.getByRole('button', { name: '确认设置参数覆盖' })).toBeDisabled(); await user.click(screen.getByRole('button', { name: '刷新后重新打开' })); await screen.findByText('已清除覆盖 · 继承（保留tombstone）'); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); fill('覆盖整数值', '6'); fill('参数变更原因', '重读真实revision后设置'); await confirm(user, '确认设置参数覆盖'); await screen.findByText(/已保存 SET/); const calls = fetcher.mock.calls.filter(call => call[1]?.method === 'PUT'); expect(JSON.parse(String(calls[1][1]!.body)).expected_revision).toBe(9)
  }, 20_000)
  it('关闭清空输入与确认状态，切身份取消晚写且不泄露草稿', async () => {
    login(); let resolve!: (value: Response) => void
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => init?.method === 'PUT' ? new Promise<Response>(r => { resolve = r }) : basicFetch(url)); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); fill('覆盖整数值', '5'); fill('参数变更原因', '关闭销毁'); await user.click(screen.getByRole('button', { name: '核对参数变更' })); await user.click(screen.getByRole('button', { name: /^close$|^关闭$/i })); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); expect(screen.getByLabelText('参数变更原因')).toHaveValue(''); expect(screen.getByLabelText('覆盖整数值')).toHaveValue(''); fill('覆盖整数值', '5'); fill('参数变更原因', '等待回包时切身份'); await confirm(user, '确认设置参数覆盖'); const call = fetcher.mock.calls.find(call => call[1]?.method === 'PUT')!; act(() => useSession.getState().login({ ...admin, user: { ...admin.user, id: 'different-actor' } }, 'management')); expect(call[1]!.signal!.aborted).toBe(true); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(screen.getByLabelText('覆盖层级')).toHaveValue(''); const changed = policy('TENANT', 'tenant-a', 5, 1); await act(async () => resolve(response({ policy: changed, change: change(changed, 'SET') }))); expect(screen.queryByText(/已保存 SET/)).not.toBeInTheDocument(); expect(screen.queryByText(/等待回包时切身份/)).not.toBeInTheDocument(); expect(screen.queryByDisplayValue('5')).not.toBeInTheDocument(); expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0)
  }, 20_000)
  it('晚读旧目标策略不会显示在新target/登出后，日志历史用真实分页', async () => {
    login(); let resolve!: (value: Response) => void
    const fetcher = vi.fn().mockImplementation((url: string) => { if (url.includes('/parameter-values/TENANT/') && !url.includes('/history?')) { const pending = Promise.withResolvers<Response>(); resolve = pending.resolve; return pending.promise } return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await screen.findByRole('option', { name: /离线读取阈值/ }); await user.selectOptions(screen.getByLabelText('覆盖层级'), 'TENANT'); await screen.findByRole('option', { name: /单位A · tenant-a/ }); await user.selectOptions(screen.getByLabelText('目标单位'), 'tenant-a'); await user.selectOptions(screen.getByLabelText('覆盖参数'), key); const call = fetcher.mock.calls.filter(call => call[0].includes('/parameter-values/TENANT/') && !call[0].includes('/history?')).at(-1)!; await user.selectOptions(screen.getByLabelText('覆盖层级'), 'DEVICE'); expect(call[1]!.signal!.aborted).toBe(true); await act(async () => resolve(response(policy('TENANT', 'tenant-a', 9, 77)))); expect(screen.queryByText('有效离线阈值 9 分钟')).not.toBeInTheDocument(); expect(screen.queryByText('本层revision')).not.toBeInTheDocument(); act(() => useSession.getState().clear()); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(screen.queryByText('有效离线阈值 9 分钟')).not.toBeInTheDocument()
  })
  it('不可变历史按实际分页读取，不把旧全局审计或虚拟行混进覆盖日志', async () => {
    login(['parameters:read']); const current = policy('TENANT', 'tenant-a', null, 2)
    const first = { ...change(current, 'CLEAR', 5), id: 'history-clear-two' }, older = { ...change(policy('TENANT', 'tenant-a', 5, 1), 'SET'), id: 'history-set-one' }
    const fetcher = vi.fn().mockImplementation((url: string) => { if (url.includes('/history?')) { const p = Number(new URL(url, 'http://local').searchParams.get('page')); return response(page([p === 1 ? first : older], p, 1, 2)) } if (url.includes('/parameter-values/')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); await screen.findByText('history-clear-two'); await user.click(screen.getAllByRole('button', { name: 'Next Page' }).at(-1)!); await screen.findByText('history-set-one'); expect(screen.queryByText('history-clear-two')).not.toBeInTheDocument(); expect(fetcher.mock.calls.some(call => call[0].endsWith('/history?page=2'))).toBe(true); expect(fetcher.mock.calls.some(call => call[0].includes('/settings'))).toBe(false)
  })
  it('CLEAR并发409不伪称成功，刷新已清tombstone8后禁再次CLEAR而不丢历史', async () => {
    login(); let current = policy('TENANT', 'tenant-a', 5, 3), cleared: ParameterChange | null = null
    const fetcher = vi.fn().mockImplementation((url: string) => { if (url.endsWith('/clear')) { current = policy('TENANT', 'tenant-a', null, 8); cleared = { ...change(current, 'CLEAR', 5), id: 'concurrent-clear-eight' }; return response({ code: 'PARAMETER_REVISION_CONFLICT', message: '其它操作者已清除', request_id: 'clear-409' }, 409) } if (url.includes('/history?')) return response(page(cleared ? [cleared] : [])); if (url.includes('/parameter-values/')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); await user.click(screen.getByRole('button', { name: '清除本层覆盖' })); fill('参数变更原因', '尝试清除遇CAS竞争'); await confirm(user, '确认清除本层覆盖'); await screen.findByText(/clear-409/); expect(screen.getByRole('button', { name: '确认清除本层覆盖' })).toBeDisabled(); expect(screen.queryByText(/已保存 CLEAR/)).not.toBeInTheDocument(); await user.click(screen.getByRole('button', { name: '刷新后重新打开' })); await screen.findByText('已清除覆盖 · 继承（保留tombstone）'); expect(screen.getByRole('button', { name: '清除本层覆盖' })).toBeDisabled(); expect(await screen.findByText('concurrent-clear-eight')).toBeInTheDocument(); expect(fetcher.mock.calls.filter(call => call[0].endsWith('/clear'))).toHaveLength(1)
  }, 20_000)
  it('403返回修改并改变业务值/原因换key，不沿用旧key覆盖不同命令', async () => {
    login(); let current = policy(), writes = 0
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => { if (init?.method === 'PUT') { writes++; if (writes === 1) return response({ code: 'FORBIDDEN', message: '当前账户无此参数写入范围', request_id: 'business-change-403' }, 403); current = policy('TENANT', 'tenant-a', 6, 1); return response({ policy: current, change: change(current, 'SET') }) } if (url.includes('/parameter-values/') && !url.includes('/history?')) return response(current); return basicFetch(url) }); vi.stubGlobal('fetch', fetcher); render(<ParametersPage/>); const user = userEvent.setup(); await choosePolicy(user); await user.click(screen.getByRole('button', { name: '设置参数覆盖' })); fill('覆盖整数值', '5'); fill('参数变更原因', '原业务内容'); await confirm(user, '确认设置参数覆盖'); await screen.findByText(/business-change-403/); await user.click(screen.getByRole('button', { name: '返回修改' })); fill('覆盖整数值', '6'); fill('参数变更原因', '新的业务内容'); await confirm(user, '确认设置参数覆盖'); await screen.findByText(/已保存 SET/); const calls = fetcher.mock.calls.filter(call => call[1]?.method === 'PUT'); expect((calls[0][1]!.headers as Headers).get('Idempotency-Key')).not.toBe((calls[1][1]!.headers as Headers).get('Idempotency-Key')); expect(JSON.parse(String(calls[1][1]!.body)).value).toBe(6)
  }, 20_000)
  it('全局设置仍按版本保存，不写入参数覆盖或维护选项', async () => {
    login(['settings:read', 'settings:write'])
    const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith('/api/management/maintenance-options?')) return response([])
      return init?.method === 'PUT' ? response({}) : response({ items: [{ key, value: 7, min: 4, max: 9, unit: '分钟', description: '全局设置', revision: 2 }] })
    })
    vi.stubGlobal('fetch', fetcher)
    render(<SettingsPage/>)
    const user = userEvent.setup()
    await screen.findByLabelText('设置值 · 分钟')
    fill('设置值 · 分钟', '5')
    await user.click(screen.getByRole('button', { name: '保存设置' }))
    const writes = () => fetcher.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET')
    await waitFor(() => expect(writes()).toHaveLength(1))
    const [url, init] = writes()[0]
    expect(url).toBe(`/api/management/settings/${key}`)
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toEqual({ value: 5, expected_revision: 2 })
    expect((init.headers as Headers).has('Idempotency-Key')).toBe(false)
    expect(fetcher.mock.calls.some(([path]) => path.includes('/parameter-values'))).toBe(false)
  })
})
