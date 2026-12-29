import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DeviceFaultsPage } from '@/pages/device-faults'
import { getAnomalyDetail, getAnomalyHandlingHistory } from '@/lib/duty-api'
import { useSession } from '@/lib/store'
import { customer, response } from './fixtures'
import { anomaly, anomalyDetail, currentDevice, legacyHandling, page } from './anomaly-fixtures'

beforeEach(() => { useSession.getState().clear() })

describe('客户异常只读边界', () => {
  it('详情与旧处置历史使用客户入口和会话固定单位，不发送X-Tenant-Id或写请求', async () => {
    useSession.getState().login({ ...customer, permissions: ['device:read'] }, 'customer')
    const fetcher = vi.fn((url: string, _init?: RequestInit) => {
      if (url === '/api/customer/duty/anomalies/anomaly-1') return response(anomalyDetail)
      if (url === '/api/customer/duty/anomalies/anomaly-1/handling-history') return response([legacyHandling])
      throw new Error(`unexpected fetch: ${url}`)
    })
    vi.stubGlobal('fetch', fetcher)
    await expect(getAnomalyDetail(anomaly.id, anomaly.tenant_id)).resolves.toMatchObject({ anomaly: { id: anomaly.id } })
    await expect(getAnomalyHandlingHistory(anomaly.id, anomaly.tenant_id)).resolves.toEqual([legacyHandling])
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).toMatch(/^\/api\/customer\/duty\/anomalies\//)
      expect((init?.headers as Headers).has('X-Tenant-Id')).toBe(false)
      expect(init?.method ?? 'GET').toBe('GET')
    }
  })

  it('客户页面展示当前异常与只读旧处置，不提供人工关闭、转工单或外部通知配置', async () => {
    useSession.getState().login({ ...customer, permissions: ['device:read', 'faults:handle'] }, 'customer')
    useSession.getState().setScope(['tenant-a'], [], true)
    const fetcher = vi.fn((url: string, _init?: RequestInit) => {
      if (url.startsWith('/api/customer/duty/anomalies/current-devices?')) return response(page([currentDevice]))
      if (url === '/api/customer/duty/anomalies/anomaly-1' || url.startsWith('/api/customer/duty/anomalies/anomaly-1?')) return response(anomalyDetail)
      if (url.startsWith('/api/customer/duty/anomalies/anomaly-1/handling-history')) return response([legacyHandling])
      throw new Error(`unexpected fetch: ${url}`)
    })
    vi.stubGlobal('fetch', fetcher)
    const user = userEvent.setup()
    render(<DeviceFaultsPage/>)
    expect(await screen.findByText(/首次 .* · 最近 .* · 上报 2 次/)).toBeVisible()
    await user.click(await screen.findByRole('button', { name: '查看异常' }))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getAllByText('防拆报警').length).toBeGreaterThan(0)
    expect(within(sheet).getAllByText('设备上报').length).toBeGreaterThan(0)
    await user.click(within(sheet).getByRole('button', { name: '查看详情' }))
    expect(await within(sheet).findByText('原始上报记录')).toBeVisible()
    expect(await within(sheet).findByText('历史备注')).toBeVisible()
    expect(within(sheet).getByText(/旧处置记录（只读，不再人工关闭）/)).toBeVisible()
    expect(within(sheet).queryByRole('button', { name: /记录本地处置|保存|标记已处理|转工单|通知配置/ })).not.toBeInTheDocument()
    expect(fetcher.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('缺少device:read时不读取客户异常', async () => {
    useSession.getState().login({ ...customer, permissions: [] }, 'customer')
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    render(<DeviceFaultsPage/>)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
