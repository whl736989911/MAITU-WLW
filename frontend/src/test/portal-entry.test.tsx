import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import App from '@/App'
import { api } from '@/lib/api'
import { useSession } from '@/lib/store'
import { customer, management, response } from './fixtures'

beforeEach(() => useSession.getState().clear())

it.each(['field', 'customer'] as const)('内部账号在 %s 只读取本端设备，不能带入管理端上下文', async audience => {
  history.replaceState(null, '', `/${audience}/login`)
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/health') return response({ status: 'UP', storage_mode: 'h2-dev', roles: [] })
    if (url === '/api/auth/login') {
      expect(JSON.parse(String(init?.body)).audience).toBe(audience)
      return response({ ...management, permissions: ['device:read'] })
    }
    calls.push(url)
    expect(new Headers(init?.headers).has('X-Tenant-Id')).toBe(false)
    return response({ items: [{ id: 'first', name: '现场烟感', device_eui: 'field-01' }], page: 1, size: 20, total: 1 })
  }))
  render(<App/>)
  fireEvent.change(screen.getByLabelText('账户'), { target: { value: 'field-user' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'SyntheticEntryOnly123!' } })
  fireEvent.click(screen.getByRole('button', { name: audience === 'field' ? '登录维护端' : '登录用户端' }))
  await screen.findByText('现场烟感')
  expect(location.pathname).toBe(`/${audience}`)
  expect(calls.every(url => url.startsWith(`/api/${audience}/lookup/devices?`))).toBe(true)
  expect(screen.queryByRole('navigation', { name: '业务导航' })).not.toBeInTheDocument()
})

it('只在用户端提交客户受众，过期后回到独立的用户端登录地址', async () => {
  history.replaceState(null, '', '/customer/login')
  const signIn = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/health') return response({ status: 'UP', storage_mode: 'h2-dev', roles: [] })
    if (url === '/api/auth/login') return response({ ...customer, permissions: [] })
    if (url === '/api/me') return response({ ...customer.user, scopes: [], roles: [] })
    if (url === '/api/me/sessions') return response([])
    if (url === '/api/auth/me') return response({ code: 'UNAUTHORIZED', message: '会话失效' }, 401)
    throw new Error(`Unexpected endpoint: ${url} ${init?.method}`)
  })
  vi.stubGlobal('fetch', signIn)
  render(<App/>)
  expect(screen.queryByRole('button', { name: '登录管理端' })).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('账户'), { target: { value: 'fixture-customer' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'SyntheticEntryOnly123!' } })
  fireEvent.click(screen.getByRole('button', { name: '登录用户端' }))
  await screen.findByRole('navigation', { name: '用户端主导航' })
  expect(location.pathname).toBe('/customer')
  const call = signIn.mock.calls.find(([url]) => url === '/api/auth/login')
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ username: 'fixture-customer', audience: 'customer' })
  await act(async () => { await expect(api.me()).rejects.toMatchObject({ status: 401 }) })
  await screen.findByRole('button', { name: '登录用户端' })
  expect(location.pathname).toBe('/customer/login')
  expect(screen.queryByRole('navigation', { name: '用户端主导航' })).not.toBeInTheDocument()
})

it('管理端和用户端之间不复用已打开的会话或显示另一端表单', async () => {
  history.replaceState(null, '', '/customer/login')
  useSession.getState().login(management, 'management')
  const request = vi.fn((url: string) => {
    if (url === '/api/health') return response({ status: 'UP', storage_mode: 'h2-dev', roles: [] })
    throw new Error(`Unexpected endpoint: ${url}`)
  })
  vi.stubGlobal('fetch', request)
  const view = render(<App/>)
  expect(screen.getByRole('button', { name: '登录用户端' })).toBeInTheDocument()
  await waitFor(() => expect(useSession.getState().token).toBeNull())
  expect(request.mock.calls.every(([url]) => url === '/api/health')).toBe(true)
  view.unmount()
  history.replaceState(null, '', '/management/login')
  render(<App/>)
  expect(screen.getByRole('button', { name: '登录管理端' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '登录用户端' })).not.toBeInTheDocument()
})
