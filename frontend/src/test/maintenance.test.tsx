import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MaintenanceEntry } from '@/components/maintenance-entry'
import { MaintenanceOptionsConfig } from '@/components/maintenance-options-config'
import { Records } from '@/pages/maintenance-records'
import { useSession } from '@/lib/store'
import {
  listMaintenanceDrafts,
  readMaintenanceDraft,
  saveMaintenanceDraft,
} from '@/lib/maintenance-draft'
import type { Device } from '@/lib/types'
import { response } from './fixtures'

const fieldUser = {
  access_token: 'field-test-token-never-stored',
  user: { id: 'f1', username: 'field-user', name: '现场维护员', user_type: 'PLATFORM' as const, tenant_id: null, must_change_password: false },
  permissions: ['device:read', 'maintenance:read', 'maintenance:write'],
}
const adminUser = {
  access_token: 'admin-test-token-never-stored',
  user: { id: 'u1', username: 'test-admin', name: '测试管理员', user_type: 'PLATFORM' as const, tenant_id: null, must_change_password: false },
  permissions: ['device:read', 'maintenance:read', 'maintenance:write', 'settings:read', 'settings:write', 'exports:read'],
}
const device = {
  id: 'd1', tenant_id: 't1', tenant_name: '测试单位', place_id: 'p1', place_name: '西侧楼道', name: '西侧烟感',
  device_eui: 'W-0427', model: 'HF-FY500', address: '一层西侧', connectivity: 'ONLINE', physical_state: 'NORMAL',
  last_message_at: null, battery_percent: 80, revision: 7,
} as Device

const maintenanceOptions = [
  { id: 'o1', name: '更换电池', revision: 2, is_default: false, requires_note: false, enabled: true, sort_order: 10 },
  { id: 'o2', name: '其他', revision: 5, is_default: false, requires_note: true, enabled: true, sort_order: 20 },
]
const replaceOptions = [
  { id: 'r1', name: '设备故障', revision: 1, is_default: true, requires_note: false, enabled: true, sort_order: 10 },
  { id: 'r2', name: '设备丢失', revision: 2, is_default: false, requires_note: false, enabled: true, sort_order: 20 },
]
const extraMaintenance = { id: 'm3', name: '清洁设备', revision: 3, is_default: false, requires_note: false, enabled: true, sort_order: 30 }
const extraReplace = { id: 'r3', name: '人为破坏', revision: 4, is_default: false, requires_note: false, enabled: true, sort_order: 30 }

beforeEach(() => {
  localStorage.clear()
  useSession.getState().clear()
})
afterEach(() => {
  localStorage.clear()
})

function optionsRoute(url: string): Promise<Response> | null {
  if (url === '/api/field/maintenance-options?kind=MAINTENANCE' || url === '/api/management/maintenance-options?kind=MAINTENANCE') return Promise.resolve(response(maintenanceOptions))
  if (url === '/api/management/maintenance-options?kind=REPLACE') return Promise.resolve(response(replaceOptions))
  return null
}

it('isolates offline drafts by account, terminal and device and keeps the actual time unchanged', async () => {
  const saved = saveMaintenanceDraft({
    audience: 'field', actorId: 'f1', deviceId: 'd1', deviceName: '西侧烟感', serial: 'W-0427', tenantId: 't1', deviceRevision: 7,
    occurredAt: '2026-12-20T08:15', optionIds: ['o1'], note: '离线检查', photos: [], phase: 'DRAFT', key: null, frozenRequest: null,
  })
  expect(saved).not.toBeNull()
  expect(readMaintenanceDraft('field', 'f1', 'd1')).toMatchObject({ occurredAt: '2026-12-20T08:15', note: '离线检查' })
  expect(readMaintenanceDraft('management', 'f1', 'd1')).toBeNull()
  expect(readMaintenanceDraft('field', 'u2', 'd1')).toBeNull()
  expect(readMaintenanceDraft('field', 'f1', 'd2')).toBeNull()
  const listed = listMaintenanceDrafts('field', 'f1')
  expect(listed).toHaveLength(1)
  expect(listed[0]).toMatchObject({ deviceId: 'd1', occurredAt: '2026-12-20T08:15', phase: 'DRAFT', optionCount: 1 })
  expect(listMaintenanceDrafts('field', 'u2')).toEqual([])
  expect(localStorage.getItem('fire.maintenance.draft.v1:field:f1:d1')).not.toContain(fieldUser.access_token)
})

it('submits ordinary maintenance once with revision, option revisions and idempotency key', async () => {
  useSession.getState().login(fieldUser, 'field')
  const calls: { url: string; init: RequestInit }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const routed = optionsRoute(url)
    if (routed) return routed
    if (url === '/api/field/devices/d1/maintenance' && init?.method === 'POST') {
      calls.push({ url, init })
      return response({ id: 'm1', device_id: 'd1', tenant_id: 't1', kind: 'MAINTENANCE', occurred_at: '2026-12-20T02:00:00Z', actual_at: '2026-12-20T01:30:00Z', items: [], photos: [] })
    }
    return response({}, 404)
  }))
  const saved = vi.fn()
  render(<MaintenanceEntry device={device} close={() => {}} saved={saved}/>)
  fireEvent.click(await screen.findByRole('checkbox', { name: /更换电池/ }))
  const other = screen.getByRole('checkbox', { name: /其他/ })
  fireEvent.click(other)
  expect(screen.getByText('所选维护内容要求填写公共备注。')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('公共备注'), { target: { value: '现场更换电池并测试' } })
  fireEvent.change(screen.getByLabelText('实际维护时间'), { target: { value: '2026-12-20T09:30' } })
  expect(calls).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: '核对并提交' }))
  expect(screen.getByText(/实际维护时间：2026-12-20T09:30/)).toBeInTheDocument()
  expect(screen.getByText('维护内容：更换电池、其他')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /确认提交/ }))
  await waitFor(() => expect(calls).toHaveLength(1))
  const sent = calls[0]
  expect(sent.init.method).toBe('POST')
  expect(new Headers(sent.init.headers).get('Idempotency-Key')).toBeTruthy()
  expect(new Headers(sent.init.headers).get('X-Tenant-Id')).toBeNull()
  expect(JSON.parse(String(sent.init.body))).toEqual({
    expected_revision: 7,
    actual_time: '2026-12-20T09:30:00+08:00',
    items: [{ id: 'o1', revision: 2 }, { id: 'o2', revision: 5 }],
    note: '现场更换电池并测试',
    photos: [],
  })
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  expect(readMaintenanceDraft('field', 'f1', 'd1')).toBeNull()
})

it('keeps photos and the original request/key after an unknown result, then only re-checks that request', async () => {
  useSession.getState().login(fieldUser, 'field')
  saveMaintenanceDraft({
    audience: 'field', actorId: 'f1', deviceId: 'd1', deviceName: '西侧烟感', serial: 'W-0427', tenantId: 't1', deviceRevision: 7,
    occurredAt: '2026-12-20T08:00', optionIds: ['o1'], note: '已核对', phase: 'DRAFT', key: null, frozenRequest: null,
    photos: [{ id: 'p1', name: '现场.jpg', content_type: 'image/jpeg', data_url: 'data:image/jpeg;base64,AAAA', bytes: 3 }],
  })
  const calls: { url: string; init: RequestInit }[] = []
  let failOnce = true
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const routed = optionsRoute(url)
    if (routed) return routed
    if (url === '/api/field/devices/d1/maintenance' && init?.method === 'POST') {
      calls.push({ url, init })
      if (failOnce) { failOnce = false; return response({ code: 'UPSTREAM', message: '网关超时' }, 502) }
      return response({ id: 'm2', device_id: 'd1', tenant_id: 't1', kind: 'MAINTENANCE', occurred_at: '2026-12-20T02:00:00Z', actual_at: '2026-12-20T00:00:00Z', items: [], photos: [] })
    }
    return response({}, 404)
  }))
  const saved = vi.fn()
  const first = render(<MaintenanceEntry device={device} close={() => {}} saved={saved}/>)
  expect(screen.getByAltText('现场.jpg')).toBeInTheDocument()
  expect((screen.getByLabelText('实际维护时间') as HTMLInputElement).value).toBe('2026-12-20T08:00')
  expect(await screen.findByRole('checkbox', { name: /更换电池/ })).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: '核对并提交' }))
  fireEvent.click(screen.getByRole('button', { name: /确认提交/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: /核对原请求/ })).toBeInTheDocument())
  expect(calls).toHaveLength(1)
  const originalBody = String(calls[0].init.body)
  const originalKey = new Headers(calls[0].init.headers).get('Idempotency-Key')
  expect(JSON.parse(originalBody)).toMatchObject({
    expected_revision: 7,
    actual_time: '2026-12-20T08:00:00+08:00',
    items: [{ id: 'o1', revision: 2 }],
    note: '已核对',
    photos: [{ name: '现场.jpg', content_type: 'image/jpeg', data_base64: 'AAAA' }],
  })
  const uncertain = readMaintenanceDraft('field', 'f1', 'd1')
  expect(uncertain).toMatchObject({ phase: 'UNCERTAIN', key: originalKey })
  first.unmount()

  render(<MaintenanceEntry device={device} close={() => {}} saved={saved}/>)
  expect(await screen.findByRole('button', { name: /核对原请求/ })).toBeInTheDocument()
  expect(calls).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /核对原请求/ }))
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  expect(calls).toHaveLength(2)
  expect(calls[1].url).toBe(calls[0].url)
  expect(new Headers(calls[1].init.headers).get('Idempotency-Key')).toBe(originalKey)
  expect(String(calls[1].init.body)).toBe(originalBody)
  expect(readMaintenanceDraft('field', 'f1', 'd1')).toBeNull()
})

it('refuses to re-target a draft after the device version or unit changed', async () => {
  useSession.getState().login(fieldUser, 'field')
  saveMaintenanceDraft({
    audience: 'field', actorId: 'f1', deviceId: 'd1', deviceName: '西侧烟感', serial: 'W-0427', tenantId: 't1', deviceRevision: 6,
    occurredAt: '2026-12-20T08:00', optionIds: ['o1'], note: '变化前草稿', photos: [], phase: 'DRAFT', key: null, frozenRequest: null,
  })
  const posts = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const routed = optionsRoute(url)
    if (routed) return routed
    if (init?.method === 'POST') { posts(); return response({ id: 'should-not-happen' }) }
    return response({}, 404)
  }))
  render(<MaintenanceEntry device={device} close={() => {}} saved={() => {}}/>)
  expect(await screen.findByText(/设备归属单位或版本已变化，当前草稿不能提交/)).toBeInTheDocument()
  expect(screen.getByText(/草稿记录：rev 6/)).toBeInTheDocument()
  const submit = screen.getByRole('button', { name: '核对并提交' }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  fireEvent.click(submit)
  expect(posts).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '清除原草稿并重新登记' }))
  await waitFor(() => expect(readMaintenanceDraft('field', 'f1', 'd1')).toBeNull())
  expect(screen.queryByText(/设备归属单位或版本已变化，当前草稿不能提交/)).toBeNull()
  expect(posts).not.toHaveBeenCalled()
})

it('does not send when the original request and key cannot be persisted locally', async () => {
  useSession.getState().login(fieldUser, 'field')
  const posts = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const routed = optionsRoute(url)
    if (routed) return routed
    if (init?.method === 'POST') { posts(); return response({ id: 'should-not-happen' }) }
    return response({}, 404)
  }))
  render(<MaintenanceEntry device={device} close={() => {}} saved={() => {}}/>)
  fireEvent.click(await screen.findByRole('checkbox', { name: /更换电池/ }))
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('quota', 'QuotaExceededError') })
  fireEvent.click(screen.getByRole('button', { name: '核对并提交' }))
  fireEvent.click(screen.getByRole('button', { name: /确认提交/ }))
  expect(await screen.findByText(/本机无法保存原请求与幂等键，未发送任何请求/)).toBeInTheDocument()
  expect(posts).not.toHaveBeenCalled()
  setItem.mockRestore()
})

it('configures replacement reasons and maintenance contents independently with confirm-delete and ordering', async () => {
  useSession.getState().login(adminUser, 'management')
  const maintenance = [...maintenanceOptions, extraMaintenance]
  const replace = [...replaceOptions, extraReplace]
  const logs: { method: string; url: string; body?: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (method === 'GET') {
      if (url === '/api/management/maintenance-options?kind=MAINTENANCE') return response(maintenance)
      if (url === '/api/management/maintenance-options?kind=REPLACE') return response(replace)
      return response({}, 404)
    }
    logs.push({ method, url, body })
    if (method === 'POST' && url === '/api/management/maintenance-options') {
      return response(body.kind === 'REPLACE' ? { ...extraReplace, id: 'r4', name: body.name } : { ...extraMaintenance, id: 'm4', name: body.name })
    }
    if (method === 'PUT') {
      const id = url.split('/').pop()!
      const current = [...maintenance, ...replace].find(option => option.id === id)!
      return response({ ...current, ...body, revision: current.revision + 1 })
    }
    if (method === 'DELETE') return response(undefined)
    if (method === 'POST' && url === '/api/management/maintenance-options/reorder') return response(body.kind === 'REPLACE' ? replace : maintenance)
    return response({}, 404)
  }))
  render(<MaintenanceOptionsConfig/>)
  const addReplace = await screen.findByLabelText('新增更换原因名称')
  fireEvent.change(addReplace, { target: { value: '电池老化' } })
  fireEvent.click(screen.getByRole('button', { name: '新增更换原因' }))
  await screen.findByText('已新增「电池老化」')
  expect(logs.find(entry => entry.method === 'POST' && entry.url === '/api/management/maintenance-options')?.body).toEqual({
    kind: 'REPLACE', name: '电池老化', requires_note: false, enabled: true,
  })

  fireEvent.click(await screen.findByRole('button', { name: '编辑 清洁设备' }))
  fireEvent.change(screen.getByLabelText('编辑维护内容名称'), { target: { value: '深度清洁' } })
  fireEvent.click(screen.getByRole('button', { name: /保存修改/ }))
  await screen.findByText('已保存「深度清洁」')
  expect(logs.find(entry => entry.method === 'PUT' && entry.url === '/api/management/maintenance-options/m3')?.body).toEqual({
    expected_revision: 3, name: '深度清洁', requires_note: false, enabled: true,
  })

  fireEvent.click(await screen.findByRole('button', { name: '设为默认 设备丢失' }))
  await screen.findByText('已设「设备丢失」为默认更换原因')
  expect(logs.find(entry => entry.method === 'PUT' && entry.url === '/api/management/maintenance-options/r2')?.body).toEqual({
    expected_revision: 2, name: '设备丢失', requires_note: false, enabled: true, is_default: true,
  })

  fireEvent.click(screen.getByRole('button', { name: '停用 清洁设备' }))
  await screen.findByText('已停用「清洁设备」，不再用于新记录')
  const disabled = logs.filter(entry => entry.method === 'PUT' && entry.url === '/api/management/maintenance-options/m3')
  expect(disabled).toHaveLength(2)
  expect(disabled[1].body).toMatchObject({ enabled: false, expected_revision: 3 })

  fireEvent.click(screen.getByRole('button', { name: '上移 清洁设备' }))
  await screen.findByText('已保存排序')
  expect(logs.find(entry => entry.url === '/api/management/maintenance-options/reorder')?.body).toEqual({
    kind: 'MAINTENANCE',
    items: [
      { id: 'o1', expected_revision: 2 },
      { id: 'm3', expected_revision: 3 },
      { id: 'o2', expected_revision: 5 },
    ],
  })

  fireEvent.click(screen.getByRole('button', { name: '删除 设备丢失' }))
  const dialog = await screen.findByText('确认删除「设备丢失」？')
  expect(dialog).toBeInTheDocument()
  expect(logs.some(entry => entry.method === 'DELETE')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '确认删除「设备丢失」' }))
  await screen.findByText('已删除「设备丢失」；历史记录保留当时的名称')
  expect(logs.find(entry => entry.method === 'DELETE')).toEqual({
    method: 'DELETE', url: '/api/management/maintenance-options/r2', body: { expected_revision: 2 },
  })
})

it('shows ordinary maintenance contents, actual time and photos in maintenance records', async () => {
  useSession.getState().login(adminUser, 'management')
  useSession.getState().setScope(['t1'], [], true)
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: vi.fn(() => 'blob:maintenance-photo') })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() })
  const row = {
    id: 'm1', kind: 'MAINTENANCE', occurred_at: '2026-12-20T02:00:00Z', actual_at: '2026-12-20T01:30:00Z',
    tenant_name: '测试单位', place_name: '西侧楼道', device_name: '西侧烟感', serial: 'W-0427',
    username: 'test-admin', actor_name: '测试管理员', note: '电池耗尽补装', event_id: null,
    location_address: '一层西侧', point_id: 'p1', tenant_id: 't1', device_id: 'd1', next_device_id: null,
    reason_id: null, reason_name: null,
    items: [{ id: 'o1', name: '更换电池', requires_note: false }, { id: 'm3', name: '清洁设备', requires_note: false }],
    photos: [{ id: 'ph1', name: '现场.jpg', content_type: 'image/jpeg', size: 2048, created_at: '2026-12-20T02:00:00Z' }],
    anomalies: [],
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/management/maintenance/records/m1/photos/ph1')) {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
    }
    if (url.includes('/api/management/maintenance/records?')) return response({ items: [row], total: 1, page: 1, size: 20 })
    return response({}, 404)
  }))
  render(<Records/>)
  expect(await screen.findByText('维护内容：更换电池、清洁设备')).toBeInTheDocument()
  expect(screen.getByRole('option', { name: '普通维护' })).toBeInTheDocument()
  expect(screen.getByText(/实际维护时间：/)).toBeInTheDocument()
  expect(screen.getByText('备注：电池耗尽补装')).toBeInTheDocument()
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/photos/'))).toBe(false)
  fireEvent.click(screen.getByText('现场照片 1 张'))
  expect(await screen.findByAltText('现场.jpg')).toBeInTheDocument()
  expect(screen.getByText(/操作人快照：测试管理员/)).toBeInTheDocument()
})
