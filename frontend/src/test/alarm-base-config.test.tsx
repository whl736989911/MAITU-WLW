import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { AlarmBaseConfigurationPage } from '@/pages/alarm-base-config'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

const platform = {
  mode: 'GAP', gap_seconds: 300, fixed_seconds: 600, repeat_seconds: 600, review_seconds: 1800, revision: 1, updated_at: null,
}
const unit = {
  tenant_id: 'tenant-a', revision: 0,
  platform,
  override: { mode: null, gap_seconds: null, fixed_seconds: null, repeat_seconds: null, review_seconds: null, revision: 0, updated_at: null },
  effective: {
    mode: 'GAP', mode_source: 'PLATFORM', gap_seconds: 300, gap_seconds_source: 'PLATFORM',
    fixed_seconds: 600, fixed_seconds_source: 'PLATFORM', repeat_seconds: 600, repeat_seconds_source: 'PLATFORM',
    review_seconds: 1800, review_seconds_source: 'PLATFORM',
  },
  effective_revision: 1,
}

beforeEach(() => {
  vi.restoreAllMocks()
  useSession.getState().clear()
  useSession.getState().login({ ...management, permissions: ['alarm-base:read', 'alarm-base:write'] }, 'management')
  useSession.getState().setScope(['tenant-a'], [])
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/management/scope-tree')) return response([{ id: 'tenant-a', name: '单位A', places: [] }])
    if (url.includes('/management/alarm-base-configuration')) return response({
      tenant_id: 'tenant-a', revision: 1, updated_at: null,
      value: {
        subscriptions: { FIRE: {}, FAULT: {} }, pushRules: { periodHours: 24 },
        voiceBroadcast: { alarmEnabled: false, alarmTypes: [], alarmFields: ['zone', 'position', 'eventSource', 'time', 'eventType'], faultEnabled: false, faultTypes: [], faultFields: ['zone', 'position', 'eventSource', 'time', 'eventType'], continuous: false },
        unitService: { receiveAlarm: true, pushMessage: true }, silenceIntervals: { alarmMinutes: 0, faultMinutes: 0 },
      },
    })
    if (url.includes('/management/alarm-review-settings')) return response({ revision: 0, items: [] })
    if (url.includes('/management/alarm-merge-policy/platform')) return response(platform)
    if (url.includes('/management/alarm-merge-policy/unit')) return response(unit)
    return response({}, 404)
  }))
})

it('renames merge tab, removes the legacy periodic push tab and mounts review settings without props', async () => {
  render(<AlarmBaseConfigurationPage />)
  expect(await screen.findByRole('tab', { name: '火警归并与提醒' })).toBeInTheDocument()
  expect(screen.getByRole('tab', { name: '复核设置' })).toBeInTheDocument()
  expect(screen.queryByRole('tab', { name: '报警/故障推送规则' })).not.toBeInTheDocument()
  expect(screen.queryByText('未恢复报警提醒规则')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: '火警归并与提醒' }))
  expect(await screen.findByRole('heading', { name: '火警归并与提醒' })).toBeInTheDocument()
  expect(await screen.findByText(/平台默认 · revision 1/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: '复核设置' }))
  expect(await screen.findByText('复核结论设置')).toBeInTheDocument()
  expect(await screen.findByText('尚未保存（使用平台内置六项）')).toBeInTheDocument()
})
