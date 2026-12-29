import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WechatConfigPanel } from '@/components/wechat-config'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

import { wireConfig } from './wechat-config-fixture'

beforeEach(() => {
  useSession.getState().clear()
  useSession.getState().login({ ...management, permissions: ['notification-config:read', 'notification-config:write'] }, 'management')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('真实蛇形配置可编辑，刷新得到未确认类型时移除旧表单而不是伪造可用配置', async () => {
  let payload: unknown = structuredClone(wireConfig)
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    if (url !== '/api/management/wechat-official-account') throw new Error('Unexpected endpoint')
    return Promise.resolve(response(payload))
  }))
  render(<WechatConfigPanel/>)
  const appId = await screen.findByLabelText('AppID') as HTMLInputElement
  expect(appId.closest('fieldset')?.disabled).toBe(false)
  expect((screen.getByLabelText('启用公众号模板通知') as HTMLInputElement).checked).toBe(false)
  fireEvent.change(appId, { target: { value: 'isolated-edit-not-saved' } })
  expect(appId.value).toBe('isolated-edit-not-saved')
  payload = { ...wireConfig, enabled: 'false' }
  fireEvent.click(screen.getByRole('button', { name: '刷新配置与诊断' }))
  await waitFor(() => expect(screen.queryByLabelText('AppID')).toBeNull())
  expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
})
