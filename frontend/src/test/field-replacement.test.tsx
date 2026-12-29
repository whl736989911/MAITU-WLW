import { beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DeviceReplacement, ReplacementQueue } from '@/components/device-replacement'
import { useSession } from '@/lib/store'
import type { Device } from '@/lib/types'
import { management, response } from './fixtures'

const original: Device = {
  id: 'orig', device_eui: 'OLD', name: '原烟感', tenant_id: 'unit', place_id: 'room', revision: 11,
  model: null, address: '原地址', connectivity: null, physical_state: null, last_message_at: null, battery_percent: null,
  battery_policy: { parameter_key: 'battery_low_threshold_percent', metric_key: 'battery_percent', unit: '%', status: 'NOT_CONFIGURED', comparator: null, threshold: null, source_scope: 'NONE', source_id: null, source_revision: 0, evaluated_at: '2026-01-01T00:00:00Z' },
}
function login(id: string) {
  useSession.getState().login({ ...management, user: { ...management.user, id }, permissions: ['device:read', 'device:write', 'maintenance:read', 'maintenance:write'] }, 'field')
}
beforeEach(() => {
  localStorage.clear()
  login('operator')
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})
function setup() {
  const posts: { body: string; key: string | null }[] = []
  let pointRevision = 8
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://local').pathname
    if (path === '/api/field/maintenance-options') return response([{ id: 'configured', name: '现场损坏', revision: 3, enabled: true, is_default: true, requires_note: false, sort_order: 1 }])
    if (path === '/api/field/devices/orig/assignment-context') return response({ point_id: 'point', point_revision: pointRevision, locked: true, place_id: 'room', active_count: 1, address: '原地址' })
    if (path.endsWith('/pending-fire-count')) return response({ count: 0 })
    if (path === '/api/field/devices/orig/spare') return response({ id: 'spare', device_eui: 'NEW', revision: 21, name: '备用烟感' })
    if (path === '/api/field/devices/orig/replace') {
      posts.push({ body: String(init.body), key: new Headers(init.headers).get('Idempotency-Key') })
      if (posts.length === 1) throw new TypeError('回执丢失')
      return response({ id: 'spare', device_eui: 'NEW', tenant_id: 'unit' })
    }
    throw new Error(`非现场请求 ${url}`)
  })
  vi.stubGlobal('fetch', fetcher)
  return { posts, fetcher, movePoint: () => pointRevision++ }
}

it('草稿不占备机，重开按账号隔离，原点已经改变时不能把草稿改套新目标', async () => {
  const { posts, movePoint, fetcher } = setup()
  const user = userEvent.setup()
  const form = <DeviceReplacement device={original} close={vi.fn()} saved={vi.fn()}/>
  const view = render(form)
  await screen.findByRole('option', { name: /现场损坏/ })
  fireEvent.change(screen.getByLabelText('新设备编号'), { target: { value: 'NEW' } })
  await user.click(screen.getByRole('button', { name: '保存换机草稿' }))
  view.unmount()
  login('other')
  const other = render(<ReplacementQueue saved={vi.fn()}/>)
  expect(screen.queryByText(/OLD/)).toBeNull()
  other.unmount()
  login('operator'); movePoint()
  render(form)
  expect(await screen.findByText(/原设备或安装点已变化/)).toBeVisible()
  expect(screen.getByLabelText('新设备编号')).toHaveValue('NEW')
  expect(screen.getByRole('button', { name: '核对更换信息' })).toBeDisabled()
  expect(fetcher.mock.calls.some(([url]) => url.includes('/spare'))).toBe(false)
  expect(posts).toHaveLength(0)
})

it('现场换机回执丢失后不自动补写，即使原设备已不可查询仍可用原键原内容手动核对', async () => {
  const { posts, fetcher } = setup()
  const user = userEvent.setup(), saved = vi.fn()
  const view = render(<DeviceReplacement device={original} close={vi.fn()} saved={saved}/>)
  await screen.findByRole('option', { name: /现场损坏/ })
  fireEvent.change(screen.getByLabelText('新设备编号'), { target: { value: 'NEW' } })
  await user.click(screen.getByRole('button', { name: '核对更换信息' }))
  await user.click(await screen.findByRole('button', { name: '确认更换' }))
  await screen.findByRole('button', { name: '核对原请求' })
  expect(saved).not.toHaveBeenCalled()
  view.unmount()
  login('operator')
  render(<ReplacementQueue saved={saved}/>)
  expect(posts).toHaveLength(1)
  expect(posts[0].key).toBeTruthy()
  expect(JSON.parse(posts[0].body)).toMatchObject({ expected_revision: 11, point_revision: 8, spare_revision: 21, reason_id: 'configured', reason_revision: 3 })
  await user.click(screen.getByRole('button', { name: '核对原请求' }))
  await waitFor(() => expect(saved).toHaveBeenCalledWith('NEW'))
  expect(posts).toEqual([posts[0], posts[0]])
  expect(fetcher.mock.calls.every(([, init]) => !new Headers(init.headers).has('X-Tenant-Id'))).toBe(true)
  expect(screen.queryByText(/OLD/)).toBeNull()
})
