import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DeviceFaultsPage } from '@/pages/device-faults'
import { FaultHistoryPage } from '@/pages/fault-history'
import { Records } from '@/pages/maintenance-records'
import * as duty from '@/lib/duty-api'
import { anomalyOriginLabel, anomalyRecoveryText, shanghaiDayRange } from '@/lib/anomaly'
import { dateTime } from '@/lib/format'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'
import { anomaly, currentDevice, page } from './anomaly-fixtures'

beforeEach(() => {
  useSession.getState().clear()
  vi.restoreAllMocks()
})

function managementSession(permissions = ['device:read']) {
  useSession.getState().login({ ...management, permissions }, 'management')
  useSession.getState().setScope(['tenant-a'], [], true)
}

describe('异常时间与恢复展示边界', () => {
  it('按日期选择包含首尾两日并按北京时间零时切分，非法顺序不生成查询', () => {
    expect(shanghaiDayRange('2026-06-01', '2026-06-30')).toEqual({
      from: '2026-05-31T16:00:00.000Z', to: '2026-06-30T16:00:00.000Z',
    })
    expect(shanghaiDayRange('2026-06-01', '2026-06-01')).toEqual({
      from: '2026-05-31T16:00:00.000Z', to: '2026-06-01T16:00:00.000Z',
    })
    expect(() => shanghaiDayRange('2026-07-01', '2026-06-01')).toThrow('结束日期不得早于开始日期')
  })

  it('恢复时间未知不补造时间，规则与实报来源分别标识', () => {
    expect(anomalyRecoveryText({ recovered: true, recovered_at: null })).toBe('已恢复，恢复时间未知')
    expect(anomalyRecoveryText({ recovered: false, recovered_at: null })).toBe('当前异常')
    expect(anomalyOriginLabel('RULE')).toBe('规则判断')
    expect(anomalyOriginLabel('REPORTED')).toBe('设备上报')
  })
})

describe('异常历史默认时段存在与可选新增', () => {
  it('默认发送EXISTS，切换NEW并选择日期时按首尾日边界查询', async () => {
    managementSession()
    const query = vi.spyOn(duty, 'queryAnomalies').mockImplementation(async (_page, filters) => page([{ ...anomaly, id: `${filters.mode}-${filters.from ? 'bounded' : 'all'}` }]))
    render(<FaultHistoryPage/>)
    await screen.findByRole('button', { name: /测试设备/ })
    expect(query.mock.calls[0][1]).toEqual({ keyword: '', from: '', to: '', mode: 'EXISTS' })
    const user = userEvent.setup()
    await user.click(screen.getByText('筛选异常历史'))
    await user.selectOptions(screen.getByLabelText('时间筛选方式'), 'NEW')
    fireEvent.change(screen.getByLabelText('开始日期（含）'), { target: { value: '2026-06-01' } })
    fireEvent.change(screen.getByLabelText('结束日期（含）'), { target: { value: '2026-06-30' } })
    await user.click(screen.getByRole('button', { name: '筛选历史' }))
    expect(query).toHaveBeenLastCalledWith(1, {
      keyword: '', from: '2026-05-31T16:00:00.000Z', to: '2026-06-30T16:00:00.000Z', mode: 'NEW',
    }, expect.any(AbortSignal))
    fireEvent.change(screen.getByLabelText('开始日期（含）'), { target: { value: '2026-07-01' } })
    await user.click(screen.getByRole('button', { name: '筛选历史' }))
    expect(await screen.findByText('结束日期不得早于开始日期')).toBeVisible()
    expect(query).toHaveBeenCalledTimes(2)
  })
})

describe('当前异常按设备展示各项独立时间', () => {
  it('同一设备不同异常的首次与最近时间分别对应，可切换按事件查看并传入current_only', async () => {
    managementSession()
    const tamper = { ...anomaly, id: 'tamper', type_label: '防拆报警', first_at: '2026-11-12T01:00:00Z', latest_at: '2026-11-12T01:03:00Z' }
    const battery = { ...anomaly, id: 'battery', type_key: 'LOW_BATTERY', type_label: '低电量', first_at: '2026-11-12T01:01:00Z', latest_at: '2026-11-12T01:04:00Z', source_code: '1002027' }
    vi.spyOn(duty, 'queryCurrentAnomalyDevices').mockResolvedValue(page([{ ...currentDevice, anomalies: [tamper, battery] }]))
    const events = vi.spyOn(duty, 'queryAnomalies').mockResolvedValue(page([tamper]))
    render(<DeviceFaultsPage/>)
    const tamperLine = await screen.findByText(/防拆报警/)
    const batteryLine = await screen.findByText(/低电量/)
    expect(tamperLine.closest('.duty-anomaly-line')?.textContent).toContain(dateTime(tamper.first_at))
    expect(tamperLine.closest('.duty-anomaly-line')?.textContent).toContain(dateTime(tamper.latest_at))
    expect(batteryLine.closest('.duty-anomaly-line')?.textContent).toContain(dateTime(battery.first_at))
    expect(batteryLine.closest('.duty-anomaly-line')?.textContent).toContain(dateTime(battery.latest_at))
    expect(tamperLine.closest('.duty-anomaly-line')?.textContent).not.toContain(dateTime(battery.latest_at))
    await userEvent.setup().click(screen.getByRole('button', { name: '按异常事件' }))
    await waitFor(() => expect(events).toHaveBeenCalledWith(1, { keyword: '', current_only: true }, expect.any(AbortSignal)))
  })
})

describe('维护记录关联多异常展示', () => {
  it('从维护记录锁定所属单位和设备，核对后关联多项并重读', async () => {
    managementSession(['device:read', 'maintenance:read', 'maintenance:write'])
    const user = userEvent.setup()
    const other = { ...anomaly, id: 'other', type_label: '低电量' }
    const query = vi.spyOn(duty, 'queryAnomalies').mockResolvedValue(page([anomaly, other]))
    let linked = false
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        expect(url).toContain('/management/maintenance/records/log-1/anomalies?')
        expect(new Headers(init.headers).get('X-Tenant-Id')).toBe('tenant-a')
        expect(JSON.parse(String(init.body))).toEqual({ anomaly_ids: [anomaly.id, other.id] })
        linked = true
        return response({ record_id: 'log-1', anomaly_ids: [anomaly.id, other.id] })
      }
      return response(page([{ id: 'log-1', kind: 'ADD', occurred_at: '2026-11-12T01:00:00Z', serial: '设备甲', tenant_id: 'tenant-a', device_id: 'device-a', anomalies: linked ? [anomaly, other] : [] }]))
    })
    vi.stubGlobal('fetch', fetcher)
    render(<Records/>)
    await user.click(await screen.findByRole('button', { name: '关联异常' }))
    await user.click(await screen.findByRole('checkbox', { name: /防拆报警/ }))
    await user.click(screen.getByRole('checkbox', { name: /低电量/ }))
    expect(query).toHaveBeenCalledWith(1, expect.objectContaining({ device_id: 'device-a' }), expect.any(AbortSignal), 'tenant-a')
    await user.click(screen.getByRole('button', { name: /核对本页选择/ }))
    expect(linked).toBe(false)
    await user.click(screen.getByRole('button', { name: '确认关联 2 项' }))
    expect(await screen.findByText(/关联异常：低电量/)).toBeInTheDocument()
    expect(screen.getByText(/关联异常：防拆报警/)).toBeInTheDocument()
  })

  it('列表显示关联的多项异常且注明维护记录不清除异常，不发起写请求', async () => {
    managementSession(['device:read', 'maintenance:read'])
    const fetcher = vi.fn().mockResolvedValue(response({
      items: [{
        id: 'maint-1', kind: 'ADD', occurred_at: '2026-11-12T01:00:00Z', username: '测试管理员', serial: 'sn-1',
        tenant_name: '单位A', device_name: '测试设备', note: '换电并检查',
        anomalies: [
          { id: 'link-1', type_key: 'FAULT:1002003', type_label: '防拆报警', origin: 'REPORTED', first_at: '2026-11-12T01:00:00Z', latest_at: '2026-11-12T01:03:00Z', recovered: false, recovered_at: null },
          { id: 'link-2', type_key: 'OFFLINE', type_label: '离线', origin: 'RULE', first_at: '2026-11-12T01:01:00Z', latest_at: '2026-11-12T01:01:00Z', recovered: true, recovered_at: '2026-11-12T02:00:00Z' },
        ],
      }],
      total: 1, page: 1, size: 20,
    }))
    vi.stubGlobal('fetch', fetcher)
    render(<Records/>)
    const content = await screen.findByText(/关联异常：防拆报警/)
    expect(content).toHaveTextContent('关联异常：防拆报警 · 设备上报')
    expect(screen.getByText(/关联异常：离线 · 规则判断/)).toHaveTextContent('已恢复')
    expect(screen.getAllByText(/维护记录不清除异常/).length).toBe(2)
    expect(fetcher.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })
})
