import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useSession } from '@/lib/store'
import { NotificationProviderPage } from '@/pages/notification-provider'
import { NotificationChannelTests } from '@/components/notification-channel-tests'
import { management, response } from './fixtures'
import { wireConfig } from './wechat-config-fixture'

const providerView = (overrides: Record<string, unknown> = {}) => ({
  sms_enabled: true, voice_enabled: true, sms_sign_name: '测试签名', sms_template_code: 'SMS_1', tts_code: 'TTS_1',
  tts_called_show_number: null, sms_endpoint: 'https://dysmsapi.aliyuncs.com/', voice_endpoint: 'https://dyvmsapi.aliyuncs.com/',
  access_key_id_masked: '****abcd', secret_configured: true, legacy_override_active: false, legacy_override_cleared_at: null,
  revision: 2, updated_at: '2026-12-25T00:00:00Z', ...overrides,
})
const statusView = { real_enabled: true, sms_ready: true, voice_ready: true, secret_storage_ready: true, sms_enabled: true, voice_enabled: true, legacy_override_active: false, revision: 2 }
const accepted = { id: 'test-1', channel: 'SMS', destination_masked: '138****1234', acceptance: 'ACCEPTED', final_result: 'UNCONFIRMED', receipt_state: 'UNCONFIRMED', receipt_reason: null, receipt_checked_at: null, receipt_queries: 0, provider_id: 'provider-1', code: 'OK', message: 'accepted', provider_config_revision: 2, replayed: false, created_at: '2026-12-25T00:00:00Z', finished_at: '2026-12-25T00:00:01Z' }
const unknown = { ...accepted, id: 'test-2', acceptance: 'UNKNOWN', provider_id: 'ambiguous-1', code: 'PROVIDER_RESULT_UNKNOWN', message: '厂商受理结果未知，请勿自动重发' }

function login(permissions: string[] = ['notification-config:read', 'notification-config:write', 'notification-resources:read']) { useSession.getState().login({ ...management, permissions }, 'management') }
const endpoint = (url: string, suffix: string) => new URL(url, 'http://local').pathname.endsWith(suffix)
beforeEach(() => { useSession.getState().clear(); localStorage.clear(); sessionStorage.clear() })
afterEach(() => { vi.restoreAllMocks() })

describe('通知通道配置与手动测试', () => {
  it('旧替代开启时保存必须确认影响并提交解除标记，不再写入替代字段', async () => {
    login()
    let saved: Record<string, unknown> | null = null
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (endpoint(url, '/management/notification-provider')) {
        if (init?.method === 'PUT') { saved = JSON.parse(String(init.body)); return response(providerView({ legacy_override_active: false, legacy_override_cleared_at: '2026-12-25T00:00:05Z', revision: 3 })) }
        return response(providerView({ legacy_override_active: true, test_mode_enabled: true, test_phone_masked: '****2408' }))
      }
      if (endpoint(url, '/management/notification-provider/status')) return response(statusView)
      if (endpoint(url, '/management/wechat-official-account')) return response(wireConfig)
      return response({})
    })
    vi.stubGlobal('fetch', fetcher)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const user = userEvent.setup()
    render(<NotificationProviderPage/>)
    await screen.findByLabelText('短信签名')
    expect(screen.getByText(/旧版测试接收号码替代仍处于开启状态/)).toBeInTheDocument()
    expect(screen.queryByLabelText('测试接收号码')).not.toBeInTheDocument()
    const saveButton = screen.getByRole('button', { name: '保存全部通道配置' })
    await user.click(saveButton)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(String(confirm.mock.calls[0][0])).toContain('旧版“真实报警测试号码替代”仍处于开启状态')
    expect(fetcher.mock.calls.filter(call => ['POST', 'PUT'].includes(call[1]?.method ?? ''))).toHaveLength(0)
    await user.click(saveButton)
    await waitFor(() => expect(fetcher.mock.calls.filter(call => ['POST', 'PUT'].includes(call[1]?.method ?? ''))).toHaveLength(1))
    expect(saved).toMatchObject({ confirm_legacy_override_clear: true, expected_revision: 2 })
    expect(saved).not.toHaveProperty('test_mode_enabled')
    expect(saved).not.toHaveProperty('test_phone')
    const savedCall = fetcher.mock.calls.find(call => call[1]?.method === 'PUT')
    expect(new Headers(savedCall?.[1]?.headers).get('Idempotency-Key')).toBeTruthy()
    expect(await screen.findByText(/旧测试号码替代已解除并记录解除时间/)).toBeInTheDocument()
  })

  it('手动通道测试要求明确目标与二次确认，结果区分受理和最终结果且未知沿用同一幂等键', async () => {
    login()
    const posted: { body: Record<string, unknown>; key: string | null }[] = []
    let useUnknown = false
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (endpoint(url, '/management/notification-provider')) return response(providerView())
      if (endpoint(url, '/management/wechat-official-account')) return response(wireConfig)
      if (endpoint(url, '/management/notification-provider/status')) return response(statusView)
      if (endpoint(url, '/management/notification-provider/test')) {
        posted.push({ body: JSON.parse(String(init?.body)), key: new Headers(init?.headers).get('Idempotency-Key') })
        return response(useUnknown ? unknown : accepted)
      }
      return response({})
    })
    vi.stubGlobal('fetch', fetcher)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<NotificationProviderPage/>)
    await user.click(await screen.findByText(/通道发送测试（独立手动测试/))
    const testButton = await screen.findByRole('button', { name: '发送真实测试通知' })
    await user.click(testButton)
    expect(await screen.findByRole('alert')).toHaveTextContent('请输入本次测试接收号码')
    expect(posted).toHaveLength(0)
    expect(confirm).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('测试号码'), { target: { value: '13800001234' } })
    await user.click(testButton)
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(String(confirm.mock.calls[0][0])).toContain('13800001234')
    expect(String(confirm.mock.calls[0][0])).toContain('平台承担可能产生的费用')
    expect(String(confirm.mock.calls[0][0])).toContain('不扣减任何客户账户次数')
    expect(String(confirm.mock.calls[0][0])).toContain('不修改正式联系人')
    expect(posted[0].body).toEqual({ channel: 'SMS', phone: '13800001234', confirmed: true })
    expect(posted[0].key).toBeTruthy()
    expect(await screen.findByText(/受理结果：厂商已受理 · 最终结果：最终结果未确认/)).toBeInTheDocument()
    expect(screen.getByText(/138\*\*\*\*1234/)).toBeInTheDocument()
    expect(screen.getByText(/通道测试编号 test-1/)).toBeInTheDocument()

    useUnknown = true
    fireEvent.change(screen.getByLabelText('测试号码'), { target: { value: '13800001235' } })
    await user.click(testButton)
    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted[1].key).toBeTruthy()
    expect(await screen.findByText(/受理结果：受理结果未知 · 最终结果：最终结果未确认/)).toBeInTheDocument()
    expect(screen.getByText(/系统不会自动重发/)).toBeInTheDocument()
    await user.click(testButton)
    await waitFor(() => expect(posted).toHaveLength(3))
    expect(posted[2].key).toBe(posted[1].key)
    expect(posted[2].body).toEqual({ channel: 'SMS', phone: '13800001235', confirmed: true })
  })

  it('通道测试记录列表区分受理与最终结果、只显示掩码号码并可按平台权限查询回执', async () => {
    login(['notification-resources:read', 'notification-delivery:reconcile'])
    const record = { id: 'test-1', channel: 'SMS', destination_masked: '138****1234', actor_id: 'u1', actor_username: 'test-admin', acceptance: 'ACCEPTED', final_result: 'UNCONFIRMED', receipt_state: 'UNCONFIRMED', receipt_reason: null, receipt_checked_at: null, receipt_queries: 0, provider_id: 'provider-1', code: 'OK', message: null, provider_config_revision: 2, created_at: '2026-12-25T00:00:00Z', finished_at: '2026-12-25T00:00:01Z' }
    const delivered = { ...record, final_result: 'DELIVERED', receipt_state: 'DELIVERED', receipt_checked_at: '2026-12-25T00:01:00Z', receipt_queries: 1 }
    let queried = false
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (endpoint(url, '/management/notification-provider/tests/test-1/receipt') && init?.method === 'POST') { queried = true; return response(delivered) }
      if (endpoint(url, '/management/notification-provider/tests')) return response({ items: [queried ? delivered : record, { ...record, id: 'test-2', channel: 'VOICE', acceptance: 'UNKNOWN', provider_id: 'ambiguous-1', code: 'PROVIDER_RESULT_UNKNOWN' }], total: 2, page: 1, size: 20 })
      return response({})
    })
    vi.stubGlobal('fetch', fetcher)
    const user = userEvent.setup()
    render(<NotificationChannelTests/>)
    expect(await screen.findByText('厂商已受理')).toBeInTheDocument()
    expect(screen.getByText('受理结果未知')).toBeInTheDocument()
    expect(screen.getAllByText('最终结果未确认')).toHaveLength(2)
    expect(screen.getByText(/不扣客户次数/)).toBeInTheDocument()
    expect(screen.getAllByText('138****1234')).toHaveLength(2)
    expect(screen.queryByText('13800001234')).not.toBeInTheDocument()
    expect(fetcher.mock.calls[0][0]).toContain('/management/notification-provider/tests?page=1&size=20')
    await user.click(screen.getAllByRole('button', { name: '查询回执' })[0])
    await waitFor(() => expect(queried).toBe(true))
    expect(await screen.findByText(/回执已查询/)).toBeInTheDocument()
    expect(await screen.findByText('已送达')).toBeInTheDocument()
  })
})
