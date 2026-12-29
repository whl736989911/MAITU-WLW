import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AlarmMergeSettings } from '@/components/alarm-merge-settings'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

const platformDefaults = {
  mode: 'GAP' as const,
  gap_seconds: 300,
  fixed_seconds: 600,
  repeat_seconds: 600,
  review_seconds: 1800,
  revision: 1,
  updated_at: null,
}

function unitView(overrides: Partial<{
  mode: 'GAP' | 'FIXED' | null
  gap_seconds: number | null
  fixed_seconds: number | null
  repeat_seconds: number | null
  review_seconds: number | null
}> = {}) {
  const override = { mode: null, gap_seconds: null, fixed_seconds: null, repeat_seconds: null, review_seconds: null, ...overrides }
  const source = (value: unknown): 'PLATFORM' | 'UNIT' => value === null ? 'PLATFORM' : 'UNIT'
  return {
    tenant_id: 'tenant-a',
    revision: Object.values(overrides).some(value => value !== null) ? 1 : 0,
    platform: platformDefaults,
    override: { ...override, revision: 0, updated_at: null },
    effective: {
      mode: override.mode ?? platformDefaults.mode, mode_source: source(override.mode),
      gap_seconds: override.gap_seconds ?? platformDefaults.gap_seconds, gap_seconds_source: source(override.gap_seconds),
      fixed_seconds: override.fixed_seconds ?? platformDefaults.fixed_seconds, fixed_seconds_source: source(override.fixed_seconds),
      repeat_seconds: override.repeat_seconds ?? platformDefaults.repeat_seconds, repeat_seconds_source: source(override.repeat_seconds),
      review_seconds: override.review_seconds ?? platformDefaults.review_seconds, review_seconds_source: source(override.review_seconds),
    },
    effective_revision: 1,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  useSession.getState().clear()
  useSession.getState().login({ ...management, permissions: ['alarm-base:read', 'alarm-base:write'] }, 'management')
})

it('saves platform defaults only after confirmation and sends the selected mode and boundary values', async () => {
  let platformState = { ...platformDefaults }
  const calls: { method: string; url: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/alarm-merge-policy/platform')) {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        calls.push({ method: 'PUT', url, body })
        platformState = { ...platformState, ...body, revision: platformState.revision + 1, updated_at: '2026-12-25T00:00:00Z' }
        return response(platformState)
      }
      return response(platformState)
    }
    if (url.includes('/alarm-merge-policy/unit')) return response(unitView())
    return response({}, 404)
  }))
  render(<AlarmMergeSettings tenantId="tenant-a" canWrite />)
  expect(await screen.findByText(/平台默认 · revision 1/)).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('归并模式'), { target: { value: 'FIXED' } })
  fireEvent.change(screen.getByLabelText('间隔归并时间（秒，1–604800）'), { target: { value: '1' } })
  fireEvent.change(screen.getByLabelText('时间段归并时间（秒，1–604800）'), { target: { value: '604800' } })
  fireEvent.change(screen.getByLabelText('平台默认变更原因'), { target: { value: '调整平台默认值' } })

  fireEvent.click(screen.getByRole('button', { name: '保存平台默认' }))
  expect(await screen.findByRole('heading', { name: '确认保存平台默认' })).toBeInTheDocument()
  expect(screen.getByText(/仅影响未覆盖对应项目的单位/)).toBeInTheDocument()
  expect(screen.getByText('归并模式：间隔归并（GAP） → 固定自然时间段（FIXED）')).toBeInTheDocument()
  expect(calls).toHaveLength(0)

  fireEvent.click(screen.getByRole('button', { name: '确认保存平台默认' }))
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]).toEqual({
    method: 'PUT',
    url: '/api/management/alarm-merge-policy/platform',
    body: {
      expected_revision: 1,
      mode: 'FIXED',
      gap_seconds: 1,
      fixed_seconds: 604800,
      repeat_seconds: 600,
      review_seconds: 1800,
      reason: '调整平台默认值',
    },
  })
})

it('rejects out-of-range seconds and missing reasons before confirmation', async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/alarm-merge-policy/platform')) return response(platformDefaults)
    if (url.includes('/alarm-merge-policy/unit')) return response(unitView())
    return response({}, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<AlarmMergeSettings tenantId="tenant-a" canWrite />)
  expect(await screen.findByText(/平台默认 · revision 1/)).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('间隔归并时间（秒，1–604800）'), { target: { value: '0' } })
  fireEvent.change(screen.getByLabelText('平台默认变更原因'), { target: { value: '非法边界' } })
  fireEvent.click(screen.getByRole('button', { name: '保存平台默认' }))
  expect(screen.getByLabelText('间隔归并时间（秒，1–604800）')).toBeInvalid()
  fireEvent.change(screen.getByLabelText('间隔归并时间（秒，1–604800）'), { target: { value: '300' } })
  fireEvent.change(screen.getByLabelText('平台默认变更原因'), { target: { value: ' ' } })
  fireEvent.click(screen.getByRole('button', { name: '保存平台默认' }))
  expect(await screen.findByText(/必须说明配置变更原因/)).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '确认保存平台默认' })).not.toBeInTheDocument()
  expect(fetchMock.mock.calls.some(call => (call[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false)
})

it('shows inherited effective values and restores a single field to inheritance with null payload values', async () => {
  let current = unitView({ mode: 'GAP', gap_seconds: 120, repeat_seconds: 60 })
  const bodies: unknown[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/alarm-merge-policy/platform')) return response(platformDefaults)
    if (url.includes('/alarm-merge-policy/unit')) {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        bodies.push(body)
        current = unitView({ ...body, revision: 2 } as Parameters<typeof unitView>[0])
        return response(current)
      }
      return response(current)
    }
    return response({}, 404)
  }))
  render(<AlarmMergeSettings tenantId="tenant-a" canWrite />)
  expect(await screen.findByText(/平台默认 · revision 1/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: '单位覆盖' }))
  expect(await screen.findByText(/单位覆盖 · tenant-a · revision 1/)).toBeInTheDocument()
  expect(screen.getAllByText(/来源：单位覆盖/)).toHaveLength(3)
  expect(screen.getAllByText(/来源：平台默认/)).toHaveLength(2)
  expect(screen.getByLabelText('未复核重复通知间隔（秒）')).toBeEnabled()
  expect(screen.getByLabelText('时间段归并时间（秒）')).toBeDisabled()

  fireEvent.click(screen.getByRole('button', { name: '恢复未复核重复通知间隔继承' }))
  expect(screen.getByLabelText('未复核重复通知间隔（秒）')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('单位覆盖变更原因'), { target: { value: '恢复重复提醒继承' } })
  fireEvent.click(screen.getByRole('button', { name: '保存单位覆盖' }))
  expect(await screen.findByRole('heading', { name: '确认保存单位覆盖' })).toBeInTheDocument()
  expect(screen.getByText('目标单位：tenant-a；单位覆盖 revision：1')).toBeInTheDocument()
  expect(bodies).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: '确认保存单位覆盖' }))
  await waitFor(() => expect(bodies).toHaveLength(1))
  expect(bodies[0]).toEqual({
    expected_revision: 1,
    mode: 'GAP',
    gap_seconds: 120,
    fixed_seconds: null,
    repeat_seconds: null,
    review_seconds: null,
    reason: '恢复重复提醒继承',
  })
})

it('is read-only without write permission and hides both save actions', async () => {
  useSession.getState().login({ ...management, permissions: ['alarm-base:read'] }, 'management')
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/alarm-merge-policy/platform')) return response(platformDefaults)
    if (url.includes('/alarm-merge-policy/unit')) return response(unitView())
    return response({}, 404)
  }))
  render(<AlarmMergeSettings tenantId="tenant-a" canWrite={false} />)
  expect(await screen.findByText(/平台默认 · revision 1/)).toBeInTheDocument()
  expect(screen.getByLabelText('间隔归并时间（秒，1–604800）')).toBeDisabled()
  expect(screen.queryByRole('button', { name: '保存平台默认' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('tab', { name: '单位覆盖' }))
  expect(await screen.findByText(/单位覆盖 · tenant-a · revision 0/)).toBeInTheDocument()
  expect(screen.getByLabelText('间隔归并时间（秒）')).toBeDisabled()
  expect(screen.queryByRole('button', { name: '保存单位覆盖' })).not.toBeInTheDocument()
})
