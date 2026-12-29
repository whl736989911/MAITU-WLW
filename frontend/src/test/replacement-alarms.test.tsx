import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Device } from '@/lib/types'
import { useSession } from '@/lib/store'
import { emptyAlarmFilters, expectedMetricDefinitions } from '@/lib/alarm-workbench'
import { ReplacementAlarms, pendingFireCountResponse } from '@/components/replacement-alarms'
import { management, response } from './fixtures'

const fieldDevice: Device = {
  id: 'd1', tenant_id: 'tenant-a', name: '原烟感', device_eui: 'OLD-EUI', model: null, address: '原址甲',
  connectivity: null, physical_state: 'FIRE', last_message_at: null, battery_percent: null, revision: 4, place_id: 'place-a',
  battery_policy: { parameter_key: 'battery_low_threshold_percent', metric_key: 'battery_percent', unit: '%', status: 'NOT_CONFIGURED', comparator: null, threshold: null, source_scope: 'NONE', source_id: null, source_revision: 0, evaluated_at: '2026-01-01T00:00:00Z' },
}
const fieldPermissions = ['device:read', 'device:write', 'maintenance:read', 'maintenance:write']
type Req = { path: string; method: string; headers: Headers }

function loginField(permissions = fieldPermissions) {
  useSession.getState().clear()
  useSession.getState().login({
    access_token: 'field-token',
    user: { id: 'op-1', username: 'field-op', name: '现场操作员', user_type: 'PLATFORM', tenant_id: null, must_change_password: false },
    permissions,
  }, 'field')
}

function loginManagement() {
  useSession.getState().clear()
  useSession.getState().login({ ...management, permissions: ['device:read', 'device:write', 'alarm:read', 'alarm:review'] }, 'management')
  useSession.getState().setScope(['tenant-a'], [], true)
}

function mockFetch(handler: (req: Req) => Response | undefined) {
  const calls: Req[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://local')
    const req: Req = { path: url.pathname, method: init?.method ?? 'GET', headers: new Headers(init?.headers) }
    calls.push(req)
    const result = handler(req)
    if (!result) throw new Error(`Unexpected request ${req.method} ${url.pathname}`)
    return result
  }))
  return calls
}

beforeEach(() => { vi.unstubAllGlobals(); useSession.getState().clear(); localStorage.clear(); sessionStorage.clear() })

describe('旧机火警交接组件', () => {
  it('现场换机只显示旧机待复核火警数量，不含明细也不提供复核', async () => {
    loginField()
    const calls = mockFetch(req => req.path === '/api/field/devices/d1/pending-fire-count' ? response({ count: 3 }) : undefined)
    render(<ReplacementAlarms device={fieldDevice}/>)
    expect(await screen.findByText(/旧机待复核火警：3 组/)).toBeVisible()
    expect(screen.getByText(/现场端只显示数量/)).toBeVisible()
    expect(screen.queryByRole('button', { name: '当场复核' })).toBeNull()
    expect(screen.queryByRole('button', { name: /批量复核/ })).toBeNull()
    expect(screen.queryByText(/原址甲/)).toBeNull()
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toBe('/api/field/devices/d1/pending-fire-count')
    expect(calls[0].method).toBe('GET')
    expect(calls[0].headers.has('X-Tenant-Id')).toBe(false)
  })

  it('无待复核火警时仍提示换机不复核', async () => {
    loginField()
    mockFetch(req => req.path === '/api/field/devices/d1/pending-fire-count' ? response({ count: 0 }) : undefined)
    render(<ReplacementAlarms device={fieldDevice}/>)
    expect(await screen.findByText(/旧机无待复核火警/)).toBeVisible()
    expect(screen.getByText(/换机不会复核任何火警/)).toBeVisible()
    expect(screen.queryByRole('button', { name: '当场复核' })).toBeNull()
  })

  it('响应带明细或数量非法时不当作0或明细，重试后才显示确认数量', async () => {
    loginField()
    let payload: unknown = { count: 1, items: [{ id: 'alarm-1', address: '原址甲' }] }
    mockFetch(req => req.path === '/api/field/devices/d1/pending-fire-count' ? response(payload) : undefined)
    const user = userEvent.setup()
    render(<ReplacementAlarms device={fieldDevice}/>)
    expect(await screen.findByText(/旧机待复核火警未确认/)).toBeVisible()
    expect(screen.queryByText(/原址甲/)).toBeNull()
    expect(screen.queryByText(/旧机待复核火警：1 组/)).toBeNull()
    payload = { count: 2 }
    await user.click(screen.getByRole('button', { name: '重试查询' }))
    expect(await screen.findByText(/旧机待复核火警：2 组/)).toBeVisible()
    expect(() => pendingFireCountResponse('{"count":-1}')).toThrow()
    expect(() => pendingFireCountResponse('{"count":"2"}')).toThrow()
    expect(() => pendingFireCountResponse('{"count":2,"detail":"x"}')).toThrow()
    expect(pendingFireCountResponse('{"count":0}')).toBe(0)
  })

  it('查询失权或失败不当作0组并保留重试', async () => {
    loginField()
    let fail = true
    mockFetch(req => req.path === '/api/field/devices/d1/pending-fire-count'
      ? fail ? response({ code: 'NOT_FOUND', message: '设备不存在' }, 404) : response({ count: 1 }) : undefined)
    const user = userEvent.setup()
    render(<ReplacementAlarms device={fieldDevice}/>)
    expect(await screen.findByText(/旧机待复核火警未确认/)).toBeVisible()
    expect(screen.queryByText(/旧机无待复核火警/)).toBeNull()
    fail = false
    await user.click(screen.getByRole('button', { name: '重试查询' }))
    expect(await screen.findByText(/旧机待复核火警：1 组/)).toBeVisible()
  })

  it('现场只读角色不请求计数也不伪造换机或复核权限', async () => {
    loginField(['device:read'])
    const calls = mockFetch(() => undefined)
    render(<ReplacementAlarms device={fieldDevice}/>)
    expect(await screen.findByText(/当前现场账号没有换机权限/)).toBeVisible()
    expect(calls).toHaveLength(0)
    expect(screen.queryByRole('button', { name: '当场复核' })).toBeNull()
  })

  it('管理端原有列表与当场复核入口保持可用', async () => {
    loginManagement()
    const at = '2026-10-01T12:00:00Z'
    mockFetch(req => req.path === '/api/management/devices/d1/alarms' ? response({
      device_id: 'd1', items: [{
        id: 'alarm-a', tenant_id: 'tenant-a', device_id: 'd1', device_name: '原烟感', address: '原址甲', event_type: 'FIRE',
        occurred_at: at, physical_state: 'FIRE', response_state: 'UNHANDLED', conclusion: null, revision: 0, group_count: 4,
      }],
      total: 1, page: 1, size: 5, as_of: at, timezone: 'Asia/Shanghai',
      filters: { ...emptyAlarmFilters, response_state: 'UNHANDLED' },
      metric_definitions: expectedMetricDefinitions,
      metrics: { alarm_total: 1, unhandled: 1, handled: 0, unrecovered: 1, recovered: 0, true_fire: 0 },
    }) : undefined)
    render(<ReplacementAlarms device={fieldDevice}/>)
    expect(await screen.findByText(/原址甲/)).toBeVisible()
    expect(screen.getByRole('button', { name: '当场复核' })).toBeVisible()
    expect(screen.getByText(/旧机待复核火警：1 组（可见范围）/)).toBeVisible()
  })
})
