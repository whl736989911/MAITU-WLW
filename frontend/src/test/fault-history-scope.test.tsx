import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FaultHistoryPage } from '@/pages/fault-history'
import * as duty from '@/lib/duty-api'
import { useSession } from '@/lib/store'
import { management } from './fixtures'
import { anomaly, anomalyDetail, page } from './anomaly-fixtures'

const detail = () => screen.queryByRole('heading', { name: '异常详情' })
async function openOldAnomaly() {
  await userEvent.click(await screen.findByRole('button', { name: /测试设备/ }))
  expect(detail()).toBeInTheDocument()
}
beforeEach(() => {
  useSession.getState().clear()
  useSession.getState().login({ ...management, permissions: ['device:read'] }, 'management')
  useSession.getState().setScope(['tenant-a'], ['place-a'], true)
  vi.spyOn(duty, 'getAnomalyDetail').mockResolvedValue(anomalyDetail)
  vi.spyOn(duty, 'getAnomalyHandlingHistory').mockResolvedValue([])
})
afterEach(() => vi.restoreAllMocks())

describe('异常历史选择上下文隔离', () => {
  it.each(['单位范围', '位置范围', '登录身份'] as const)('%s变化时立即销毁旧详情，不等待新查询', async boundary => {
    vi.spyOn(duty, 'queryAnomalies').mockResolvedValueOnce(page([anomaly])).mockImplementation(() => new Promise(() => {}))
    render(<FaultHistoryPage />)
    await openOldAnomaly()
    act(() => {
      if (boundary === '单位范围') useSession.getState().setScope(['tenant-b'], [], true)
      else if (boundary === '位置范围') useSession.getState().setScope(['tenant-a'], ['place-b'], true)
      else {
        useSession.getState().login({ ...management, user: { ...management.user, id: 'other-reader' }, permissions: ['device:read'] }, 'management')
        useSession.getState().setScope(['tenant-a'], ['place-a'], true)
      }
    })
    expect(detail()).not.toBeInTheDocument()
    expect(screen.queryByText('anomaly-1', { selector: 'dd' })).not.toBeInTheDocument()
  })

  it('提交筛选与清除筛选都关闭旧详情', async () => {
    vi.spyOn(duty, 'queryAnomalies').mockResolvedValue(page([anomaly]))
    render(<FaultHistoryPage />)
    await openOldAnomaly()
    const user = userEvent.setup()
    await user.click(screen.getByText('筛选异常历史'))
    await user.type(screen.getByRole('textbox', { name: '设备名、位置、异常类型或来源编码' }), '新条件')
    await user.click(screen.getByRole('button', { name: '筛选历史' }))
    expect(detail()).not.toBeInTheDocument()
    await openOldAnomaly()
    await user.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(detail()).not.toBeInTheDocument()
  })

  it('翻页后不保留上一页选中的异常', async () => {
    vi.spyOn(duty, 'queryAnomalies').mockImplementation(async current => current === 1
      ? page([anomaly], 1, 21)
      : page([{ ...anomaly, id: 'anomaly-next-page', device_name: '下一页设备' }], 2, 21))
    const { container } = render(<FaultHistoryPage />)
    await openOldAnomaly()
    const next = container.querySelector<HTMLButtonElement>('.ant-pagination-next button')!
    await userEvent.click(next)
    expect(await screen.findByRole('button', { name: /下一页设备/ })).toBeInTheDocument()
    expect(detail()).not.toBeInTheDocument()
  })
})
