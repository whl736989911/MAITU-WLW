import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AlarmReviewSettings } from '@/components/alarm-review-settings'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

interface ReviewItem {
  code: string
  label: string
  require_remark: boolean
  enabled: boolean
  built_in: boolean
  legacy: boolean
  sort_order: number
}
const initialItems: ReviewItem[] = [
  { code: 'TRUE_FIRE', label: '火警', require_remark: false, enabled: true, built_in: true, legacy: false, sort_order: 10 },
  { code: 'TEST', label: '测试', require_remark: false, enabled: true, built_in: true, legacy: false, sort_order: 20 },
  { code: 'OTHER', label: '其他', require_remark: true, enabled: true, built_in: true, legacy: false, sort_order: 60 },
]

interface SavedItem {
  code?: string
  label: string
  require_remark: boolean
  enabled: boolean
  sort_order: number
}
interface SavedBody {
  expected_revision: number
  items: SavedItem[]
}

function signedIn(permissions: string[]) {
  useSession.getState().login({ ...management, permissions }, 'management')
}

beforeEach(() => {
  localStorage.clear()
  useSession.getState().clear()
  signedIn([...management.permissions, 'alarm-base:read', 'alarm-base:write'])
})

it('edits, adds and saves the review conclusion catalog with revision and server-generated codes', async () => {
  let current: { revision: number; items: ReviewItem[]; updated_at: string | null; updated_by: string | null } = { revision: 3, items: initialItems, updated_at: null, updated_by: null }
  const saves: SavedBody[] = []
  let gets = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/management/alarm-review-settings' && init?.method === 'PUT') {
      saves.push(JSON.parse(String(init.body)))
      current = {
        revision: 4,
        items: [
          { ...initialItems[0], label: '火警（现场）', sort_order: 10 },
          { ...initialItems[1], sort_order: 20 },
          { code: 'C_ABC1234567', label: '燃气', require_remark: true, enabled: true, built_in: false, legacy: false, sort_order: 30 },
          { ...initialItems[2], enabled: false, sort_order: 40 },
        ],
        updated_at: '2026-12-25T01:00:00Z',
        updated_by: 'u1',
      }
      return response(current)
    }
    if (url === '/api/management/alarm-review-settings') {
      gets++
      return response(current)
    }
    throw new Error(`Unexpected request ${url}`)
  }))

  render(<AlarmReviewSettings/>)
  const label = await screen.findByLabelText('结论名称 TRUE_FIRE')
  fireEvent.change(label, { target: { value: ' 火警（现场） ' } })
  fireEvent.click(screen.getByRole('checkbox', { name: '启用 OTHER' }))
  fireEvent.click(screen.getByRole('button', { name: '新增复核结论' }))
  fireEvent.change(screen.getByLabelText('新结论名称'), { target: { value: '燃气' } })
  fireEvent.click(screen.getByRole('checkbox', { name: '备注必填 新结论' }))
  fireEvent.click(screen.getByRole('button', { name: '上移 燃气' }))
  fireEvent.click(screen.getByRole('button', { name: '保存复核设置' }))

  await waitFor(() => expect(saves).toHaveLength(1))
  const [saved] = saves
  expect(saved.expected_revision).toBe(3)
  expect(saved.items).toEqual([
    { code: 'TRUE_FIRE', label: '火警（现场）', require_remark: false, enabled: true, sort_order: 10 },
    { code: 'TEST', label: '测试', require_remark: false, enabled: true, sort_order: 20 },
    { label: '燃气', require_remark: true, enabled: true, sort_order: 30 },
    { code: 'OTHER', label: '其他', require_remark: true, enabled: false, sort_order: 40 },
  ])
  await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2))
  expect(await screen.findByLabelText('结论名称 C_ABC1234567')).toHaveValue('燃气')
})

it('requires at least one enabled conclusion and never sends an invalid save', async () => {
  let puts = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/management/alarm-review-settings' && init?.method === 'PUT') puts++
    return response({ revision: 3, items: initialItems, updated_at: null, updated_by: null })
  }))
  render(<AlarmReviewSettings/>)
  const first = await screen.findByLabelText('启用 TRUE_FIRE')
  fireEvent.click(first)
  fireEvent.click(screen.getByLabelText('启用 TEST'))
  fireEvent.click(screen.getByLabelText('启用 OTHER'))
  fireEvent.click(screen.getByRole('button', { name: '保存复核设置' }))
  expect(await screen.findByText('至少保留一个启用的复核结论')).toBeInTheDocument()
  expect(puts).toBe(0)
})

it('hides write controls for read-only management readers', async () => {
  signedIn([...management.permissions, 'alarm-base:read'])
  vi.stubGlobal('fetch', vi.fn(async () => response({ revision: 3, items: initialItems, updated_at: null, updated_by: null })))
  render(<AlarmReviewSettings/>)
  expect(await screen.findByLabelText('结论名称 TRUE_FIRE')).toBeDisabled()
  expect(screen.queryByRole('button', { name: '保存复核设置' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '新增复核结论' })).not.toBeInTheDocument()
})

it('shows a conflict when settings changed elsewhere and keeps the edit available', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/management/alarm-review-settings' && init?.method === 'PUT') {
      return response({ code: 'REVISION_CONFLICT', message: '复核设置已变化，请刷新后重试', request_id: 'req-1' }, 409)
    }
    return response({ revision: 3, items: initialItems, updated_at: null, updated_by: null })
  }))
  render(<AlarmReviewSettings/>)
  await screen.findByLabelText('结论名称 TRUE_FIRE')
  fireEvent.click(screen.getByRole('button', { name: '保存复核设置' }))
  expect(await screen.findByText(/复核设置已变化/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '刷新配置' })).toBeInTheDocument()
  expect(screen.getByLabelText('结论名称 TRUE_FIRE')).toBeInTheDocument()
})
