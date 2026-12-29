import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ScopeTreePanel } from '@/components/scope-tree-panel'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

const unitA = { id: 'unit-a', name: '北区', places: [{ id: 'room-a', parent_id: null, name: '控制室', device_count: 2 }] }
const unitB = { id: 'unit-b', name: '东区', places: [] }
const unitC = { id: 'unit-c', name: '南区', places: [] }

function login(id = management.user.id) {
  useSession.getState().login({ ...management, user: { ...management.user, id } }, 'management')
  useSession.getState().setScope(['unit-b'], ['room-a'], true)
}

function fixture(units = () => [unitA, unitB, unitC]) {
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith('/scope-tree') && (init?.method ?? 'GET') === 'GET') return Promise.resolve(response(units()))
    throw new Error(`Unexpected request ${url}`)
  }))
}

async function unitOrder() {
  const tree = await screen.findByRole('tree')
  return within(tree).getAllByRole('checkbox', { name: /^[北东南西]区$/ }).map(input => input.closest('label')?.textContent)
}

beforeEach(() => { localStorage.clear(); login() })
afterEach(() => { localStorage.clear(); useSession.getState().clear() })

it('全选时可直接定位一个位置，取消后不扩大读取范围', async () => {
  fixture()
  useSession.getState().resetScope()
  const user = userEvent.setup()
  render(<ScopeTreePanel compact/>)
  await user.click(await screen.findByRole('button', { name: /单位与位置筛选：全部授权范围/ }))
  await user.type(screen.getByLabelText('搜索单位或位置'), '控制室')
  await user.click(screen.getByRole('button', { name: '只看北区 / 控制室' }))
  expect(useSession.getState().scopeTenantIds).toEqual([])
  expect(useSession.getState().scopePlaceIds).toEqual(['room-a'])
  await user.click(screen.getByRole('button', { name: /单位与位置筛选：北区/ }))
  await user.click(screen.getByRole('button', { name: '全选' }))
  await user.click(screen.getByRole('button', { name: /取\s*消/ }))
  expect(useSession.getState().scopeTenantIds).toEqual([])
  expect(useSession.getState().scopePlaceIds).toEqual(['room-a'])
})

it('置顶和拖动手柄的方向键只调整显示顺序，重新打开后保留，且可以恢复默认', async () => {
  fixture()
  const user = userEvent.setup()
  const view = render(<ScopeTreePanel/>)
  expect(await unitOrder()).toEqual(['北区', '东区', '南区'])
  await user.click(screen.getByRole('button', { name: '单位排序' }))
  const dialog = within(await screen.findByRole('dialog', { name: '单位排序' }))
  await user.click(dialog.getByRole('button', { name: '置顶南区' }))
  const eastHandle = dialog.getByRole('button', { name: '移动东区' })
  act(() => eastHandle.focus())
  await user.keyboard('{ArrowUp}{ArrowUp}')
  expect(eastHandle).toHaveFocus()
  const southHandle = dialog.getByRole('button', { name: '移动南区' })
  act(() => southHandle.focus())
  await user.keyboard('{ArrowDown}{ArrowUp}')
  await user.click(dialog.getByRole('button', { name: '完成' }))
  expect(await unitOrder()).toEqual(['东区', '南区', '北区'])
  expect(screen.getByRole('checkbox', { name: '东区' })).toBeChecked()
  expect(useSession.getState().scopeTenantIds).toEqual(['unit-b'])
  expect(useSession.getState().scopePlaceIds).toEqual(['room-a'])
  view.unmount()
  render(<ScopeTreePanel/>)
  expect(await unitOrder()).toEqual(['东区', '南区', '北区'])
  await user.click(screen.getByRole('button', { name: '单位排序' }))
  await user.click(screen.getByRole('button', { name: '恢复默认' }))
  await user.click(screen.getByRole('button', { name: '完成' }))
  expect(await unitOrder()).toEqual(['北区', '东区', '南区'])
})

it('刷新后只排序仍获授权的单位，新授权单位排在后面；账号之间独立', async () => {
  let units = [unitA, unitB, unitC]
  fixture(() => units)
  const user = userEvent.setup()
  render(<ScopeTreePanel/>)
  await screen.findByRole('checkbox', { name: '南区' })
  await user.click(screen.getByRole('button', { name: '单位排序' }))
  await user.click(screen.getByRole('button', { name: '置顶南区' }))
  await user.click(screen.getByRole('button', { name: '完成' }))
  units = [{ id: 'unit-d', name: '西区', places: [] }, unitA, unitC]
  await user.click(screen.getByRole('button', { name: '刷新单位位置范围' }))
  expect(await unitOrder()).toEqual(['南区', '北区', '西区'])
  act(() => login('second-admin'))
  expect(await unitOrder()).toEqual(['西区', '北区', '南区'])
  act(() => login())
  expect(await unitOrder()).toEqual(['南区', '北区', '西区'])
})
