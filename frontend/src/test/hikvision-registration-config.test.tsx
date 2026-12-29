import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HikvisionRegistrationConfig } from '@/components/hikvision-registration-config'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

const defaultModel = { id: 'model-default', model: 'HK-800235', device_type: 600002, communication_type: 900002, access_mode: null, producter_id: null, product_model_id: null, is_default: true, revision: 1 }
const otherModel = { id: 'model-other', model: 'HK-OTHER', device_type: 600003, communication_type: 900003, access_mode: null, producter_id: null, product_model_id: null, is_default: false, revision: 2 }
beforeEach(() => {
  useSession.getState().clear(); localStorage.clear(); sessionStorage.clear()
  useSession.getState().login({ ...management, permissions: ['integrations:read', 'integrations:write', 'device:read', 'device:write'] }, 'management')
})

describe('管理端统一海康云单位与默认型号', () => {
  it('二次确认后保存统一云单位，携带 expected_revision 与幂等键', async () => {
    let config: { vendor_unit_id: string | null; default_model_id: string | null; revision: number } = { vendor_unit_id: 'old-unit', default_model_id: defaultModel.id, revision: 3 }
    let saved: Record<string, unknown> | null = null
    let savedHeaders: Headers | null = null
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://local').pathname
      if (path.endsWith('/management/hikvision/registration-config') && (!init?.method || init.method === 'GET')) return response(config)
      if (path.endsWith('/management/hikvision/registration-config') && init?.method === 'PUT') {
        const body: { vendor_unit_id: string | null } = JSON.parse(String(init.body))
        saved = body; savedHeaders = new Headers(init.headers)
        config = { ...config, vendor_unit_id: body.vendor_unit_id, revision: config.revision + 1 }
        return response(config)
      }
      if (path.endsWith('/management/hikvision/registration-models')) return response({ items: [defaultModel, otherModel], default_id: defaultModel.id })
      throw new Error(`Unexpected Hikvision registration config request: ${url}`)
    }))
    render(<HikvisionRegistrationConfig/>)
    const input = await screen.findByLabelText('统一海康云单位标识')
    expect(input).toHaveValue('old-unit')
    await userEvent.clear(input)
    await userEvent.type(input, 'new-unit')
    await userEvent.click(screen.getByRole('button', { name: '保存统一云单位' }))
    expect(screen.getByText(/二次确认 · 保存统一海康云单位/)).toBeInTheDocument()
    expect(saved).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '确认保存' }))
    await waitFor(() => expect(saved).toMatchObject({ expected_revision: 3, vendor_unit_id: 'new-unit' }))
    expect(savedHeaders).not.toBeNull()
    expect(savedHeaders!.get('Idempotency-Key')).toBeTruthy()
  })

  it('设为默认型号原子更新并刷新列表，删除需二次确认', async () => {
    let defaultId = defaultModel.id
    let defaultBody: Record<string, unknown> | null = null
    let removedId: string | null = null
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://local').pathname
      if (path.endsWith('/management/hikvision/registration-config')) return response({ vendor_unit_id: 'cloud-unit', default_model_id: defaultId, revision: 3 })
      if (path.endsWith('/management/hikvision/registration-models') && (!init?.method || init.method === 'GET')) return response({ items: [defaultModel, otherModel].map(item => ({ ...item, is_default: item.id === defaultId })), default_id: defaultId })
      if (path.endsWith('/management/hikvision/registration-models/model-other') && init?.method === 'PUT') { defaultBody = JSON.parse(String(init.body)); defaultId = 'model-other'; return response({ ...otherModel, is_default: true, revision: 3 }) }
      if (path.endsWith('/management/hikvision/registration-models/model-other') && init?.method === 'DELETE') { removedId = 'model-other'; return response({ id: 'model-other' }) }
      throw new Error(`Unexpected Hikvision model request: ${url}`)
    }))
    render(<HikvisionRegistrationConfig/>)
    await userEvent.click(await screen.findByRole('button', { name: '设为默认' }))
    await waitFor(() => expect(defaultBody).toMatchObject({ is_default: true, expected_revision: 2 }))
    await userEvent.click((await screen.findAllByRole('button', { name: /删\s*除/ }))[1])
    expect(screen.getByText(/二次确认 · 删除海康型号 HK-OTHER/)).toBeInTheDocument()
    expect(removedId).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(removedId).toBe('model-other'))
  })
})
