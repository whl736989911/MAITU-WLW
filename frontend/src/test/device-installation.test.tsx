import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Device } from '@/lib/types'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'
import { emptyAlarmFilters, expectedMetricDefinitions } from '@/lib/alarm-workbench'
import { DeviceAssignmentsPanel } from '@/components/device-assignments'
import { InstallationLedger } from '@/components/installation-points'
import { DeviceReplacement } from '@/components/device-replacement'

const ALL_PERMS = ['device:read', 'device:write', 'installation:lock', 'installation:unlock', 'installation:maintenance', 'installation:archive']
const scope = [{ id: 'tenant-a', name: '单位甲', places: [
  { id: 'place-a', tenant_id: 'tenant-a', tenant_name: '单位甲', name: '1幢', parent_id: null, legacy_place_id: null, device_count: 2, level: 1, revision: 0 },
  { id: 'place-b', tenant_id: 'tenant-a', tenant_name: '单位甲', name: '2幢', parent_id: null, legacy_place_id: null, device_count: 1, level: 1, revision: 0 },
] }]
const point = (over: Record<string, unknown> = {}) => ({ id: 'p1', tenant_id: 'tenant-a', place_id: 'place-a', address: '甲点位地址', locked: false, revision: 0, active_count: 1, retired_at: null, ...over })
const segment = (over: Record<string, unknown> = {}) => ({
  id: 'seg-1', device_id: 'd1', device_name: '烟感A', device_eui: 'EUI-A', kind: 'POINT', point_id: 'p1', place_id: 'place-a',
  address: '甲点位地址', started_at: '2026-01-01T00:00:00Z', ended_at: null, action: 'MOVE', reason: '初始安装', operation_id: 'op-1', point: point(), ...over,
})
const historyItem = (over: Record<string, unknown> = {}) => ({ ...segment(), ...over })
const device = (over: Partial<Device> = {}): Device => ({
  id: 'd1', tenant_id: 'tenant-a', tenant_name: '单位甲', name: '烟感A', device_eui: 'EUI-A', model: 'M1', address: '甲点位地址', place_id: 'place-a', place_name: '1幢',
  connectivity: 'ONLINE', physical_state: 'NORMAL', last_message_at: null, battery_percent: null, product_id: 'prod-1', product_version_id: 'ver-1', product_name: '产品A', version_number: 1,
  revision: 2, integration_state: 'CONNECTED',
  battery_policy: { parameter_key: 'battery_low_threshold_percent', metric_key: 'battery_percent', unit: '%', status: 'NOT_CONFIGURED', comparator: null, threshold: null, source_scope: 'NONE', source_id: null, source_revision: 0, evaluated_at: '2026-01-01T00:00:00Z' },
  ...over,
})
type Req = { path: string; params: URLSearchParams; method: string; init?: RequestInit; body: Record<string, unknown> | undefined; headers: Headers }
function mockFetch(handler: (req: Req) => Response | undefined) {
  const calls: Req[] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://local')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    const req: Req = { path: url.pathname, params: url.searchParams, method: init?.method ?? 'GET', init, body, headers: new Headers(init?.headers) }
    calls.push(req)
    const result = handler(req) ?? replacementSetup(req)
    if (!result) throw new Error(`Unexpected request ${req.method} ${url.pathname}?${url.search}`)
    return result
  })
  vi.stubGlobal('fetch', fetcher)
  return { fetcher, calls }
}
function replacementSetup(req: Req) {
  if (req.path.endsWith('/assignment-context')) return response({ point_id: 'p1', point_revision: 8, place_id: 'place-a', address: '原点地址', locked: true, active_count: 2 })
  if (req.path.endsWith('/maintenance-options')) return response([
    { id: 'fault', name: '设备故障', revision: 0, enabled: true, is_default: true, sort_order: 1, requires_note: false },
    { id: 'loss', name: '设备丢失', revision: 4, enabled: true, is_default: false, sort_order: 2, requires_note: false },
  ])
}
function login(permissions = ALL_PERMS) {
  useSession.getState().clear()
  useSession.getState().login({ ...management, permissions }, 'management')
  useSession.getState().setScope(['tenant-a'], [], true)
}
function rowOf(text: string) {
  const cell = screen.getByText(text)
  const row = cell.closest('tr')
  if (!row) throw new Error(`找不到行：${text}`)
  return within(row as HTMLElement)
}
beforeEach(() => { useSession.getState().clear(); localStorage.clear(); sessionStorage.clear() })

describe('设备安装履历与归属操作', () => {
  it('显示当前安装段和历次记录，未知起点不推造为历史证据', async () => {
    login()
    const { calls } = mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/assignments') return response({ current: segment({ started_at: null }), items: [segment({ started_at: null })] })
      return undefined
    })
    render(<DeviceAssignmentsPanel device={device()} tenantId="tenant-a"/>)
    await screen.findAllByText('普通安装点')
    expect(screen.getAllByText('起点未知（不推为历史证据）').length).toBeGreaterThan(0)
    expect(screen.getAllByText('op-1').length).toBeGreaterThan(0)
    const call = calls.find(item => item.path === '/api/management/devices/d1/assignments')
    expect(call?.headers.get('X-Tenant-Id')).toBe('tenant-a')
  })

  it('换点到已在用点位需二次确认、保留原点并携带点位版本和增装确认', async () => {
    login()
    const target = point({ id: 'p2', place_id: 'place-b', address: '乙点位地址', revision: 3, active_count: 2 })
    const { calls } = mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/assignments') return response({ current: segment(), items: [segment()] })
      if (req.method === 'GET' && req.path === '/api/management/scope-tree') return response(scope)
      if (req.method === 'GET' && req.path === '/api/management/installation-points') return response({ items: [target], total: 1, page: 1, size: 20 })
      if (req.method === 'POST' && req.path === '/api/management/devices/d1/assignments') return response(segment({ id: 'seg-2', action: 'MOVE', point_id: 'p2', place_id: 'place-b', address: '乙点位地址', point: target }))
      return undefined
    })
    const onChanged = vi.fn()
    const user = userEvent.setup()
    render(<DeviceAssignmentsPanel device={device()} tenantId="tenant-a" onChanged={onChanged}/>)
    await user.click(await screen.findByRole('button', { name: '换点' }))
    fireEvent.change(await screen.findByLabelText('变更原因'), { target: { value: '用户装修移机' } })
    await user.click(screen.getByRole('radio', { name: /保留原点/ }))
    await user.click(await screen.findByRole('radio', { name: /乙点位地址/ }))
    expect(screen.getByText(/已有 2 台在用设备/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '核对换点' }))
    expect(screen.getByRole('button', { name: '确认换点' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认换点' }))
    await waitFor(() => expect(calls.some(call => call.method === 'POST' && call.path === '/api/management/devices/d1/assignments')).toBe(true))
    const post = calls.find(call => call.method === 'POST' && call.path === '/api/management/devices/d1/assignments')!
    expect(post.body).toEqual({ action: 'MOVE', expected_revision: 2, source_point_id: 'p1', source_point_revision: 0, reason: '用户装修移机', retire_source: false, point_id: 'p2', point_revision: 3, confirm_add: true })
    expect(post.headers.get('Idempotency-Key')).toBeTruthy()
    expect(post.headers.get('X-Tenant-Id')).toBe('tenant-a')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('最后一台移出必须选择原点去留，撤销并新建安装点时不带点位旧字段', async () => {
    login()
    const { calls } = mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/assignments') return response({ current: segment(), items: [segment()] })
      if (req.method === 'GET' && req.path === '/api/management/scope-tree') return response(scope)
      if (req.method === 'GET' && req.path === '/api/management/installation-points') return response({ items: [], total: 0, page: 1, size: 20 })
      if (req.method === 'POST' && req.path === '/api/management/devices/d1/assignments') return response(segment({ id: 'seg-new', action: 'MOVE', point_id: null, place_id: 'place-b', address: '新点位地址', point: null }))
      return undefined
    })
    const user = userEvent.setup()
    render(<DeviceAssignmentsPanel device={device()} tenantId="tenant-a"/>)
    await user.click(await screen.findByRole('button', { name: '换点' }))
    fireEvent.change(await screen.findByLabelText('变更原因'), { target: { value: '位移新建点位' } })
    await user.click(screen.getByRole('radio', { name: /新建安装点/ }))
    await screen.findByRole('option', { name: '2幢' })
    await user.selectOptions(screen.getByLabelText('新安装点所属位置'), 'place-b')
    fireEvent.change(screen.getByLabelText('新安装点地址（详细位置）'), { target: { value: '新点位地址' } })
    await user.click(screen.getByRole('button', { name: '核对换点' }))
    expect(await screen.findByText(/请选择保留原点或撤销原点/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认换点' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /撤销原点/ }))
    await user.click(screen.getByRole('button', { name: '核对换点' }))
    await user.click(await screen.findByRole('button', { name: '确认换点' }))
    await waitFor(() => expect(calls.some(call => call.method === 'POST')).toBe(true))
    const post = calls.find(call => call.method === 'POST')!
    expect(post.body).toEqual({ action: 'MOVE', expected_revision: 2, source_point_id: 'p1', source_point_revision: 0, reason: '位移新建点位', retire_source: true, place_id: 'place-b', address: '新点位地址' })
    expect(post.body).not.toHaveProperty('point_id')
    expect(post.body).not.toHaveProperty('confirm_add')
  })

  it('归档设备只能恢复维护且不带目标；缺少库存权限不显示维护归档入口', async () => {
    login()
    const { calls } = mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/assignments') return response({ current: segment({ kind: 'ARCHIVE', point_id: null, point: null, place_id: null, address: null, action: 'ARCHIVE' }), items: [] })
      if (req.method === 'POST' && req.path === '/api/management/devices/d1/assignments') return response(segment({ id: 'seg-restore', kind: 'MAINTENANCE', action: 'RESTORE', point_id: null, point: null, place_id: null, address: null }))
      return undefined
    })
    const user = userEvent.setup()
    const view = render(<DeviceAssignmentsPanel device={device({ revision: 4 })} tenantId="tenant-a"/>)
    await user.click(await screen.findByRole('button', { name: '恢复维护' }))
    expect(screen.queryByRole('button', { name: '换点' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '移入维护' })).not.toBeInTheDocument()
    fireEvent.change(await screen.findByLabelText('变更原因'), { target: { value: '归档复核后恢复维护' } })
    await user.click(screen.getByRole('button', { name: '核对恢复维护' }))
    await user.click(await screen.findByRole('button', { name: '确认恢复维护' }))
    await waitFor(() => expect(calls.some(call => call.method === 'POST')).toBe(true))
    const post = calls.find(call => call.method === 'POST')!
    expect(post.body).toEqual({ action: 'RESTORE', expected_revision: 4, reason: '归档复核后恢复维护', retire_source: false })
    expect(post.body).not.toHaveProperty('point_id')
    expect(post.headers.get('Idempotency-Key')).toBeTruthy()
    view.unmount()
    login(['device:read', 'device:write'])
    mockFetch(req => req.method === 'GET' && req.path === '/api/management/devices/d1/assignments' ? response({ current: segment(), items: [segment()] }) : undefined)
    render(<DeviceAssignmentsPanel device={device()} tenantId="tenant-a"/>)
    expect(await screen.findByRole('button', { name: '换点' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '移入维护' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '移入归档' })).not.toBeInTheDocument()
  })

  it('维护设备可换点或归档但不能直接恢复维护；原点换机入口在归档状态不显示', async () => {
    login()
    mockFetch(req => req.method === 'GET' && req.path === '/api/management/devices/d1/assignments' ? response({ current: segment({ kind: 'MAINTENANCE', point_id: null, point: null, place_id: null, address: null, action: 'MAINTENANCE' }), items: [] }) : undefined)
    render(<DeviceAssignmentsPanel device={device()} tenantId="tenant-a"/>)
    expect(await screen.findByRole('button', { name: '恢复安装' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '移入归档' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '移入维护' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '恢复维护' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更换设备' })).not.toBeInTheDocument()
  })

  it('锁定安装点不允许换点移出，但原点换机入口仍保留', async () => {
    login()
    const locked = point({ locked: true })
    mockFetch(req => req.method === 'GET' && req.path === '/api/management/devices/d1/assignments' ? response({ current: segment({ point: locked }), items: [segment({ point: locked })] }) : undefined)
    const user = userEvent.setup()
    render(<DeviceAssignmentsPanel device={device()} tenantId="tenant-a"/>)
    expect(await screen.findByRole('button', { name: '更换设备' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '原地纠错' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '换点' }))
    expect((await screen.findAllByText(/当前普通安装点已锁定/)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '核对换点' })).toBeDisabled()
  })

  it('拒绝归属单位不符的安装点位响应', async () => {
    login()
    mockFetch(req => req.method === 'GET' && req.path === '/api/management/devices/d1/assignments' ? response({ current: segment({ point: point({ tenant_id: 'tenant-b' }) }), items: [] }) : undefined)
    render(<DeviceAssignmentsPanel device={device()} tenantId="tenant-a"/>)
    expect(await screen.findByText(/响应未确认/)).toBeInTheDocument()
    expect(document.querySelector('[data-device-assignment-current]')).toBeNull()
  })
})

describe('点位台账、锁定解锁与库存恢复', () => {
  function ledgerHandler(extra?: (req: Req) => Response | undefined) {
    return mockFetch(req => {
      const custom = extra?.(req); if (custom) return custom
      if (req.method === 'GET' && req.path === '/api/management/scope-tree') return response(scope)
      if (req.method === 'GET' && req.path === '/api/management/installation-points') return response({ items: [point(), point({ id: 'p2', address: '乙点位地址', place_id: 'place-b', revision: 1, active_count: 0 })], total: 2, page: 1, size: 20 })
      return undefined
    })
  }
  async function selectUnit() {
    const user = userEvent.setup()
    render(<InstallationLedger/>)
    await screen.findByRole('option', { name: '单位甲' })
    await user.selectOptions(screen.getByLabelText('选择管理单位'), 'tenant-a')
    await screen.findByText('甲点位地址')
    return user
  }

  it('必须明确选择单位后才读取点位，并执行锁定与原地纠错', async () => {
    login()
    const { calls } = ledgerHandler(req => {
      if (req.method === 'POST' && req.path === '/api/management/installation-points/p1') return response(point({ locked: true, revision: 1 }))
      if (req.method === 'POST' && req.path === '/api/management/installation-points/p2') return response(point({ id: 'p2', address: '乙点位地址（更正）', revision: 2 }))
      return undefined
    })
    const user = userEvent.setup()
    render(<InstallationLedger/>)
    await screen.findByRole('option', { name: '单位甲' })
    expect(calls.some(call => call.path === '/api/management/installation-points')).toBe(false)
    await user.selectOptions(screen.getByLabelText('选择管理单位'), 'tenant-a')
    await screen.findByText('甲点位地址')
    await user.click(rowOf('甲点位地址').getByRole('button', { name: '锁定' }))
    fireEvent.change(await screen.findByLabelText('点位操作原因'), { target: { value: '巡检后锁定' } })
    await user.click(screen.getByRole('button', { name: '核对锁定' }))
    await user.click(await screen.findByRole('button', { name: '确认锁定' }))
    await waitFor(() => expect(calls.some(call => call.method === 'POST' && call.path === '/api/management/installation-points/p1')).toBe(true))
    const lock = calls.find(call => call.method === 'POST' && call.path === '/api/management/installation-points/p1')!
    expect(lock.body).toEqual({ action: 'LOCK', expected_revision: 0, reason: '巡检后锁定' })
    expect(lock.headers.get('Idempotency-Key')).toBeTruthy()
    expect(lock.headers.get('X-Tenant-Id')).toBe('tenant-a')
    await waitFor(() => expect(screen.queryByRole('button', { name: '确认锁定' })).not.toBeInTheDocument())
    await waitFor(() => expect(calls.filter(call => call.method === 'GET' && call.path === '/api/management/installation-points').length).toBeGreaterThanOrEqual(2))
    await screen.findByText('乙点位地址')
    await user.click(rowOf('乙点位地址').getByRole('button', { name: '原地纠错' }))
    fireEvent.change(await screen.findByLabelText('纠正后的安装点地址'), { target: { value: '乙点位地址（更正）' } })
    fireEvent.change(screen.getByLabelText('点位操作原因'), { target: { value: '地址错字' } })
    await user.click(screen.getByRole('button', { name: '核对原地纠错' }))
    await user.click(await screen.findByRole('button', { name: '确认原地纠错' }))
    await waitFor(() => expect(calls.some(call => call.method === 'POST' && call.path === '/api/management/installation-points/p2')).toBe(true))
    expect(calls.find(call => call.method === 'POST' && call.path === '/api/management/installation-points/p2')!.body).toEqual({ action: 'CORRECT', expected_revision: 1, reason: '地址错字', address: '乙点位地址（更正）' })
  })

  it('锁定权限独立于普通写入，未获解锁或设备写权限时不显示对应操作', async () => {
    login(['device:read', 'installation:lock'])
    ledgerHandler()
    await selectUnit()
    expect(screen.getByRole('button', { name: '批量锁定所选点位' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '批量解锁所选点位' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '原地纠错' })).not.toBeInTheDocument()
  })

  it('批量锁定所选点位携带逐点版本和原因', async () => {
    login()
    const { calls } = ledgerHandler(req => req.method === 'POST' && req.path === '/api/management/installation-points/locks' ? response([point({ locked: true, revision: 1 }), point({ id: 'p2', address: '乙点位地址', locked: true, revision: 2 })]) : undefined)
    const user = await selectUnit()
    await user.click(screen.getByLabelText('选择点位 甲点位地址'))
    await user.click(screen.getByLabelText('选择点位 乙点位地址'))
    await user.click(screen.getByRole('button', { name: '批量锁定所选点位' }))
    fireEvent.change(await screen.findByLabelText('批量操作原因'), { target: { value: '定期巡检锁定' } })
    await user.click(screen.getByRole('button', { name: '核对批量锁定' }))
    await user.click(await screen.findByRole('button', { name: '确认批量锁定' }))
    await waitFor(() => expect(calls.some(call => call.path === '/api/management/installation-points/locks')).toBe(true))
    const post = calls.find(call => call.path === '/api/management/installation-points/locks')!
    expect(post.body).toEqual({ points: [{ id: 'p1', expected_revision: 0 }, { id: 'p2', expected_revision: 1 }], locked: true, reason: '定期巡检锁定' })
    expect(post.headers.get('X-Tenant-Id')).toBe('tenant-a')
    expect(post.headers.get('Idempotency-Key')).toBeTruthy()
  })

  it('点位档案显示历任设备及地址更正记录', async () => {
    login()
    const detail = { point: point({ revision: 2 }), items: [historyItem({ device_name: '旧设备', device_eui: 'OLD-EUI', address: '更旧地址' })], corrections: [{ revision: 1, address_before: '旧地址', address_after: '甲点位地址', occurred_at: '2026-01-02T00:00:00Z' }] }
    const { calls } = ledgerHandler(req => req.method === 'GET' && req.path === '/api/management/installation-points/p1' ? response(detail) : undefined)
    const user = await selectUnit()
    await user.click(rowOf('甲点位地址').getByRole('button', { name: '查看详情' }))
    await screen.findByText('旧设备')
    expect(screen.getByText('OLD-EUI')).toBeInTheDocument()
    expect(screen.getByText('地址更正记录')).toBeInTheDocument()
    expect(screen.getAllByText(/旧地址/).length).toBeGreaterThan(0)
    expect(calls.find(call => call.path === '/api/management/installation-points/p1')?.headers.get('X-Tenant-Id')).toBe('tenant-a')
  })

  it('归档库存恢复只提交 RESTORE 无目标字段；维护库存提供恢复安装并区分权限', async () => {
    login()
    const archived = device({ id: 'd9', name: '归档烟感', device_eui: 'ARC-EUI', revision: 4 })
    const maintained = device({ id: 'd8', name: '维护烟感', device_eui: 'MNT-EUI', revision: 3 })
    const { calls } = ledgerHandler(req => {
      if (req.method === 'GET' && req.path === '/api/management/installation-points') return response({ items: [], total: 0, page: 1, size: 20 })
      if (req.method === 'GET' && req.path === '/api/management/installation-stock') {
        const kind = req.params.get('kind')
        return response({ items: [kind === 'ARCHIVE' ? archived : maintained], total: 1, page: 1, size: 20 })
      }
      if (req.method === 'POST' && req.path === '/api/management/devices/d9/assignments') return response(segment({ id: 'restore-1', device_id: 'd9', kind: 'MAINTENANCE', point_id: null, point: null, place_id: null, address: null, action: 'RESTORE' }))
      return undefined
    })
    const user = userEvent.setup()
    render(<InstallationLedger/>)
    await screen.findByRole('option', { name: '单位甲' })
    await user.selectOptions(screen.getByLabelText('选择管理单位'), 'tenant-a')
    await user.click(screen.getByRole('button', { name: '归档库存' }))
    await screen.findByText('归档烟感')
    const stockCall = calls.find(call => call.path === '/api/management/installation-stock')!
    expect(stockCall.params.get('kind')).toBe('ARCHIVE')
    expect(stockCall.params.get('keyword')).toBe('')
    expect(stockCall.params.get('page')).toBe('1')
    expect(stockCall.params.get('size')).toBe('20')
    expect(stockCall.headers.get('X-Tenant-Id')).toBe('tenant-a')
    await user.click(screen.getByRole('button', { name: '恢复维护' }))
    fireEvent.change(await screen.findByLabelText('变更原因'), { target: { value: '复核后恢复维护' } })
    await user.click(screen.getByRole('button', { name: '核对恢复维护' }))
    await user.click(await screen.findByRole('button', { name: '确认恢复维护' }))
    await waitFor(() => expect(calls.some(call => call.method === 'POST' && call.path === '/api/management/devices/d9/assignments')).toBe(true))
    const post = calls.find(call => call.method === 'POST' && call.path === '/api/management/devices/d9/assignments')!
    expect(post.body).toEqual({ action: 'RESTORE', expected_revision: 4, reason: '复核后恢复维护', retire_source: false })
    expect(post.body).not.toHaveProperty('point_id')
    expect(post.body).not.toHaveProperty('place_id')
    expect(post.headers.get('X-Tenant-Id')).toBe('tenant-a')
    await waitFor(() => expect(screen.queryByRole('button', { name: '确认恢复维护' })).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: '维护库存' }))
    expect(await screen.findByRole('button', { name: '恢复安装' })).toBeInTheDocument()
    expect(calls.some(call => call.path === '/api/management/installation-stock' && call.params.get('kind') === 'MAINTENANCE')).toBe(true)
  })

  it('未获归档库权限时不展示归档库存页签', async () => {
    login(['device:read', 'device:write', 'installation:maintenance'])
    ledgerHandler()
    render(<InstallationLedger/>)
    await screen.findByRole('option', { name: '单位甲' })
    await userEvent.setup().selectOptions(screen.getByLabelText('选择管理单位'), 'tenant-a')
    await screen.findByText('甲点位地址')
    expect(screen.getByRole('button', { name: '维护库存' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '归档库存' })).not.toBeInTheDocument()
  })
})

describe('原点换机与维护备机选择', () => {
  it('换机只提示原设备可见待复核组，只有读取权不代为复核，也不阻止换机', async () => {
    login([...ALL_PERMS, 'alarm:read'])
    const at = '2026-10-01T12:00:00Z'
    const { calls } = mockFetch(req => {
      if (req.path === '/api/management/devices/d1/alarms') return response({
        device_id: 'd1', items: [{ id: 'alarm-a', tenant_id: 'tenant-a', device_id: 'd1', device_name: '烟感A', address: '原址甲', event_type: 'FIRE', occurred_at: at, physical_state: 'FIRE', response_state: 'UNHANDLED', conclusion: null, revision: 0, group_count: 4 }],
        total: 1, page: 1, size: Number(req.params.get('size')), as_of: at, timezone: 'Asia/Shanghai',
        filters: { ...emptyAlarmFilters, response_state: 'UNHANDLED' }, metric_definitions: expectedMetricDefinitions,
        metrics: { alarm_total: 1, unhandled: 1, handled: 0, unrecovered: 1, recovered: 0, true_fire: 0 },
      })
      if (req.path.endsWith('/spare')) return response({ id: 'other', device_eui: 'NEW-2', name: '维护备机', revision: 0 })
      if (req.path.endsWith('/replace')) return response(device({ id: 'other', device_eui: 'NEW-2' }))
    })
    const saved = vi.fn()
    const user = userEvent.setup()
    render(<DeviceReplacement device={device()} close={() => {}} saved={saved}/>)
    fireEvent.change(screen.getByLabelText('新设备编号'), { target: { value: 'NEW-2' } })
    await user.click(screen.getByRole('button', { name: '核对更换信息' }))
    expect(await screen.findByText(/原址甲/)).toBeVisible()
    expect(screen.queryByRole('button', { name: '当场复核' })).toBeNull()
    const query = calls.find(call => call.path.endsWith('/alarms'))!
    expect(query.params.get('response_state')).toBe('UNHANDLED')
    expect(query.headers.get('X-Tenant-Id')).toBe('tenant-a')
    await user.click(screen.getByRole('button', { name: '确认更换' }))
    await waitFor(() => expect(saved).toHaveBeenCalledWith('NEW-2'))
    expect(calls.filter(x => x.method === 'POST').map(x => x.path)).toEqual(['/api/management/devices/d1/replace'])
  })
  it('查不到本单位可用备机时只能先登记，不能沿用原设备的型号直接换机', async () => {
    login()
    const { calls } = mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/spare') return response({ code: 'NOT_FOUND', message: '非维护备机' }, 404)
      if (req.method === 'POST' && req.path === '/api/management/devices/d1/replace') return response(device({ id: 'new-id', device_eui: 'NEW-EUI-1', revision: 0 }))
      return undefined
    })
    const saved = vi.fn()
    const user = userEvent.setup()
    render(<DeviceReplacement device={device()} close={() => {}} saved={saved}/>)
    fireEvent.change(screen.getByLabelText('新设备编号'), { target: { value: 'NEW-EUI-1' } })
    await user.click(screen.getByRole('button', { name: '核对更换信息' }))
    expect(await screen.findByRole('button', { name: '登记海康新机' })).toBeEnabled()
    expect(calls.find(call => call.path === '/api/management/devices/d1/spare')?.params.get('serial')).toBe('NEW-EUI-1')
    expect(screen.queryByRole('button', { name: '确认更换' })).toBeNull()
    expect(calls.some(call => call.method === 'POST')).toBe(false)
    expect(saved).not.toHaveBeenCalled()
  })

  it('命中已登记维护备机必须回传备机标识和版本并按备机回执核对', async () => {
    login()
    const spare = { id: 'spare-9', device_eui: 'SPARE-EUI-9', name: '维护备机9', revision: 5 }
    const { calls } = mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/spare') return response(spare)
      if (req.method === 'POST' && req.path === '/api/management/devices/d1/replace') return response(device({ id: 'spare-9', device_eui: 'SPARE-EUI-9', revision: 6 }) as Device)
      return undefined
    })
    const saved = vi.fn()
    const user = userEvent.setup()
    render(<DeviceReplacement device={device()} close={() => {}} saved={saved}/>)
    fireEvent.change(screen.getByLabelText('新设备编号'), { target: { value: 'SPARE-EUI-9' } })
    await user.selectOptions(screen.getByLabelText('更换原因'), await screen.findByRole('option', { name: '设备丢失' }))
    fireEvent.change(screen.getByLabelText('附加备注（可选）'), { target: { value: '现场遗失' } })
    await user.click(screen.getByRole('button', { name: '核对更换信息' }))
    expect(await screen.findByText(/已登记维护备机：维护备机9/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认更换' }))
    await waitFor(() => expect(saved).toHaveBeenCalledWith('SPARE-EUI-9'))
    const post = calls.find(call => call.method === 'POST')!
    expect(post.body).toEqual({ expected_revision: 2, point_id: 'p1', point_revision: 8, serial: 'SPARE-EUI-9', reason_id: 'loss', reason_revision: 4, note: '现场遗失', spare_id: 'spare-9', spare_revision: 5 })
    expect(post.headers.get('Idempotency-Key')).toBeTruthy()
  })

  it('备机查询失败不进入确认；回执与备机不一致不宣告成功', async () => {
    login()
    mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/spare') return response({ code: 'UPSTREAM', message: '备机查询暂不可用' }, 503)
      return undefined
    })
    const user = userEvent.setup()
    const view = render(<DeviceReplacement device={device()} close={() => {}} saved={vi.fn()}/>)
    fireEvent.change(screen.getByLabelText('新设备编号'), { target: { value: 'SPARE-EUI-9' } })
    await user.click(screen.getByRole('button', { name: '核对更换信息' }))
    expect(await screen.findByText(/备机查询暂不可用/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认更换' })).not.toBeInTheDocument()
    view.unmount()
    const spare = { id: 'spare-9', device_eui: 'SPARE-EUI-9', name: '维护备机9', revision: 5 }
    mockFetch(req => {
      if (req.method === 'GET' && req.path === '/api/management/devices/d1/spare') return response(spare)
      if (req.method === 'POST' && req.path === '/api/management/devices/d1/replace') return response(device({ id: 'other-id', device_eui: 'SPARE-EUI-9', revision: 6 }))
      return undefined
    })
    const saved = vi.fn()
    render(<DeviceReplacement device={device()} close={() => {}} saved={saved}/>)
    fireEvent.change(screen.getByLabelText('新设备编号'), { target: { value: 'SPARE-EUI-9' } })
    await user.click(screen.getByRole('button', { name: '核对更换信息' }))
    await user.click(await screen.findByRole('button', { name: '确认更换' }))
    expect(await screen.findByText(/更换回执与已登记备机不一致/)).toBeInTheDocument()
    expect(saved).not.toHaveBeenCalled()
  })
})
