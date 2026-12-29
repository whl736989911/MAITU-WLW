import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Dashboard } from '@/pages/dashboard'
import { CoverageList } from '@/pages/notification-assurance'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

vi.mock('@/components/device-detail', () => ({
  DeviceDetail: ({ deviceId, tenantId, close }: { deviceId: string; tenantId: string; close: () => void }) =>
    <div><p>设备档案 {deviceId} · {tenantId}</p><button type="button" onClick={close}>返回工作台</button></div>,
}))

const summary = { device_total: 2, online: 1, offline: 1, unactivated: 0, unknown_connectivity: 0, today_alarms: 0, unhandled_alarms: 1, low_battery: 0 }
const ops = { computed_at: '2026-12-13T00:00:00Z', alarms: { unhandled: 1, fire: 0, oldest_unhandled_at: null }, channel: { head: null, pending: 0, last_recorded_at: null }, tasks: { raw_message_pending: 0, reparse_pending: 0 }, sources: { enabled: 1, last_received_at: null }, semantics: '隔离测试快照' }
const attention = { items: [{ id: 'device-1', tenant_id: 'tenant-a', tenant_name: '单位甲', name: '烟感', serial: 'SN-1', reason: 'ACCEPT', next_check: null, expires_on: null }], total: 1, page: 1, size: 10 }

function login(permissions: string[]) {
  useSession.getState().login({ ...management, permissions }, 'management')
  useSession.getState().setScope(['tenant-a'], [], true)
}

function routedFetch() {
  return vi.fn((url: string) => {
    const path = new URL(url, 'http://local').pathname
    if (path.endsWith('/summary')) return response(summary)
    if (path.endsWith('/ops-overview')) return response(ops)
    if (path.endsWith('/asset-attention')) return response(attention)
    if (path.endsWith('/notification-assurance')) return response([])
    if (path.endsWith('/notification-resources')) return response([])
    if (path.endsWith('/alarms')) return response({ items: [], total: 0, page: 1, size: 6 })
    throw new Error(`Unexpected dashboard request: ${url}`)
  })
}

const requested = (calls: readonly (readonly unknown[])[]) => calls.map(([url]) => new URL(String(url), 'http://local').pathname)

beforeEach(() => { useSession.getState().clear(); vi.restoreAllMocks() })

describe('管理工作台权限与范围边界', () => {
  it('空范围不读取任何业务接口', async () => {
    login(['summary:read', 'device:read', 'notification-config:read', 'notification-resources:read', 'alarm:read'])
    useSession.getState().setScope([], [], true)
    const fetcher = routedFetch(); vi.stubGlobal('fetch', fetcher)
    render(<Dashboard/>)
    expect(await screen.findByText('当前范围未选择')).toBeInTheDocument()
    await waitFor(() => expect(fetcher).not.toHaveBeenCalled())
  })

  it('只有概览权限时不读取设备、通知或报警模块', async () => {
    login(['summary:read'])
    const fetcher = routedFetch(); vi.stubGlobal('fetch', fetcher)
    render(<Dashboard/>)
    await waitFor(() => expect(requested(fetcher.mock.calls)).toEqual(expect.arrayContaining([expect.stringMatching(/\/summary$/), expect.stringMatching(/\/ops-overview$/)])))
    expect(requested(fetcher.mock.calls).every(path => path.endsWith('/summary') || path.endsWith('/ops-overview'))).toBe(true)
  })

  it('设备、通知和余额各自按权限读取，管理端有报警权限也不加载处置列表', async () => {
    login(['summary:read', 'device:read', 'notification-config:read', 'notification-resources:read', 'alarm:read'])
    const fetcher = routedFetch(); vi.stubGlobal('fetch', fetcher)
    render(<Dashboard/>)
    await waitFor(() => expect(requested(fetcher.mock.calls).some(path => path.endsWith('/notification-resources'))).toBe(true))
    const paths = requested(fetcher.mock.calls)
    expect(paths.some(path => path.endsWith('/asset-attention'))).toBe(true)
    expect(paths.some(path => path.endsWith('/notification-assurance'))).toBe(true)
    expect(paths.some(path => path.endsWith('/alarms'))).toBe(false)
  })

  it('按适用渠道区分 50 次、低余额、用尽和不适用', async () => {
    login(['device:read', 'notification-config:read', 'notification-resources:read'])
    const coverage = (name: string, sms: number | null, voice: number | null) => ({
      id: name, name, contacts: 1, fire: 1, missing: 0, failures: 0, unknown: 0, real_enabled: true,
      sms_ready: true, voice_ready: true, legacy_override_active: false, sms, voice,
    })
    vi.stubGlobal('fetch', vi.fn(() => response([
      coverage('阈值单位', 50, 50), coverage('低额单位', 49, null), coverage('用尽单位', null, 0), coverage('不适用单位', null, null),
    ])))
    render(<CoverageList compact/>)
    expect(await screen.findByRole('button', { name: /低额单位.*短信 49.*低余额/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /用尽单位.*语音 0.*已用尽/ })).toBeInTheDocument()
    expect(screen.queryByText(/阈值单位|不适用单位/)).not.toBeInTheDocument()
  })

  it('设备待接入与到期条目直达对应设备档案', async () => {
    login(['summary:read', 'device:read'])
    vi.stubGlobal('fetch', routedFetch())
    render(<Dashboard/>)
    await userEvent.click(await screen.findByRole('button', { name: /烟感.*SN-1/ }))
    expect(await screen.findByText('设备档案 device-1 · tenant-a')).toBeInTheDocument()
  })
})
