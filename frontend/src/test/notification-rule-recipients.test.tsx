import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NotificationRules } from '@/components/notification-rules'
import { CustomerNotificationSettings } from '@/components/customer-notification-settings'
import { useSession } from '@/lib/store'
import type { NotificationRule, NotificationRuleInput, NotificationRuleTargets } from '@/lib/notifications'
import { customer, management, response } from './fixtures'

const clock = '2026-11-12T00:00:00Z'
const active = ['一', '二'].map((suffix, index) => ({ id: `active-b-${index}`, tenant_id: 'tenant-b', tenant_name: '单位B', name: `单位B启用联系人${suffix}`, contact_type: 'DUTY_OFFICER', phone_masked: `138****000${index}`, wechat_binding_id: null, enabled: true, revision: 0, created_at: clock }))
const disabled = Array.from({ length: 20 }, (_, index) => ({ ...active[0], id: `disabled-${index}`, name: `较新停用联系人${index}`, enabled: false }))
const existing: NotificationRule = { id: 'rule-b', tenant_id: 'tenant-b', tenant_name: '单位B', name: '原单位B火警规则', event_scope: 'FIRE', scope_type: 'UNIT', place_id: null, point_id: null, scope_name: '单位B', enabled: true, revision: 4, created_at: clock, receivers: [{ channel: 'SMS', level: 1, contact_id: active[0].id, contact_name: active[0].name, phone_masked: active[0].phone_masked }, { channel: 'VOICE', level: 1, contact_id: active[1].id, contact_name: active[1].name, phone_masked: active[1].phone_masked }], sms_escalation_interval_minutes: 0, voice_escalation_interval_minutes: 0, wechat_escalation_interval_minutes: null }
const historicalFault: NotificationRule = { ...existing, id: 'rule-b', name: '原单位B历史故障规则', event_scope: 'FAULT', scope_name: '单位B' }
const targetsB: NotificationRuleTargets = { tenant_id: 'tenant-b', places: [{ id: 'place-b-root', name: 'B根位置', parent_id: null }, { id: 'place-b-child', name: 'B子位置', parent_id: 'place-b-root' }], points: [{ id: 'point-b', place_id: 'place-b-child', address: 'B子位置一层' }] }
beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  useSession.getState().clear(); localStorage.clear(); sessionStorage.clear()
  useSession.getState().login({ ...management, permissions: ['notification-config:read', 'notification-config:write'] }, 'management')
  useSession.getState().setScope(['tenant-a', 'tenant-b'], [], true)
})
function setup(options: { hold?: boolean; wrongDetail?: 'unit' | 'id'; rule?: NotificationRule } = {}) {
  const state = { rule: structuredClone(options.rule ?? existing), writes: 0, unitAWrites: 0, resolve: undefined as ((reply: Response) => void) | undefined }
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const parsed = new URL(url, 'http://local'), path = parsed.pathname, tenant = new Headers(init?.headers).get('X-Tenant-Id')
    if (path.endsWith('/scope-tree')) return response([{ id: 'tenant-a', name: '单位A', places: [] }, { id: 'tenant-b', name: '单位B', places: [] }])
    if (path.endsWith('/notification-rule-targets')) return tenant === 'tenant-b' ? response(targetsB) : response({ code: 'WRONG_UNIT' }, 404)
    if (path.endsWith('/notification-wechat/recipients')) return response([])
    if (path.endsWith('/notification-wechat/channel')) return response({ configured: false, enabled: false, ready: false, fire_template_ready: false, fault_template_ready: false, active_recipients: 0, message: '未配置公众号，短信语音可独立设置' })
    if (path.endsWith('/notification-contacts')) {
      if (tenant !== 'tenant-b') return response({ items: [], total: 0, page: 1, size: 20 })
      const keyword = parsed.searchParams.get('keyword') ?? '', page = Number(parsed.searchParams.get('page') ?? 1)
      const candidates = [...disabled, ...active].filter(item => (parsed.searchParams.get('enabled') !== 'true' || item.enabled) && (!keyword || item.name.includes(keyword)))
      return response({ items: candidates.slice((page - 1) * 20, page * 20), total: candidates.length, page, size: 20 })
    }
    if ((path.endsWith('/notification-rules') && init?.method === 'POST') || (path.endsWith('/notification-rules/rule-b') && init?.method === 'PUT')) {
      if (tenant !== 'tenant-b') { state.unitAWrites++; return response({ code: 'WRONG_UNIT' }, 404) }
      const body = JSON.parse(String(init.body)) as NotificationRuleInput
      if (init?.method === 'PUT' && body.expected_revision !== state.rule.revision) return response({ code: 'REVISION_CONFLICT' }, 409)
      if (body.receivers.some(receiver => !active.some(contact => contact.id === receiver.contact_id))) return response({ code: 'CONTACT_NOT_ENABLED' }, 400)
      if (body.event_scope !== 'FIRE') return response({ code: 'FAULT_NOTIFICATION_DISABLED' }, 400)
      state.rule = { ...state.rule, name: body.name, enabled: body.enabled, event_scope: body.event_scope, scope_type: body.scope_type, place_id: body.place_id, point_id: body.point_id, scope_name: body.scope_type === 'PLACE' ? targetsB.places.find(place => place.id === body.place_id)?.name ?? '' : body.scope_type === 'POINT' ? targetsB.points.find(point => point.id === body.point_id)?.address ?? '' : state.rule.tenant_name, revision: init?.method === 'POST' ? 0 : state.rule.revision + 1, sms_escalation_interval_minutes: body.sms_escalation_interval_minutes, voice_escalation_interval_minutes: body.voice_escalation_interval_minutes, wechat_escalation_interval_minutes: body.wechat_escalation_interval_minutes, receivers: body.receivers.map(receiver => { const contact = active.find(item => item.id === receiver.contact_id)!; return { ...receiver, contact_name: contact.name, phone_masked: contact.phone_masked } }) }
      state.writes++; return response(state.rule, init?.method === 'POST' ? 201 : 200)
    }
    if (path.endsWith('/notification-rules')) return response({ items: [state.rule], total: 1, page: 1, size: 20 })
    if (path.endsWith('/notification-rules/rule-b')) {
      if (tenant !== 'tenant-b') return response({ code: 'WRONG_UNIT' }, 404)
      if (options.hold) { const { promise, resolve } = Promise.withResolvers<Response>(); state.resolve = resolve; return promise }
      return response({ ...state.rule, ...(options.wrongDetail === 'unit' ? { tenant_id: 'tenant-c' } : options.wrongDetail === 'id' ? { id: 'other-rule' } : {}) })
    }
    throw new Error(`Unexpected rule request: ${url}`)
  }))
  render(<NotificationRules canRead canWrite />)
  return state
}
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
async function create() {
  await userEvent.click(await screen.findByRole('button', { name: '新建收件规则' }))
  await screen.findByRole('option', { name: '单位B · tenant-b' })
  await userEvent.selectOptions(screen.getByLabelText('规则所属单位'), 'tenant-b')
}
async function edit() {
  const row = (await screen.findByText(/火警 FIRE · 原单位B火警规则/)).closest('tr')!
  await userEvent.click(within(row).getByRole('button', { name: '编辑规则' }))
}
async function confirm() {
  change('本次操作原因', '隔离验收规则资料，不发送通知')
  await userEvent.click(screen.getByRole('button', { name: '核对规则变更' }))
  await userEvent.click(screen.getByRole('button', { name: '确认保存规则' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
}
async function selectSmsVoice() {
  await screen.findAllByRole('option', { name: `${active[0].name} · ${active[0].phone_masked}` })
  const sms = within(screen.getByRole('region', { name: '短信收件人' })), voice = within(screen.getByRole('region', { name: '语音收件人' }))
  await userEvent.selectOptions(sms.getByLabelText('1级联系人'), active[0].id)
  await userEvent.selectOptions(voice.getByLabelText('1级联系人'), active[1].id)
}
describe('火警收件规则范围、联系人与历史故障隔离', () => {
  it('较新停用联系人占满一页时，仍能直接选到已启用联系人', async () => {
    setup(); await create()
    const sms = within(screen.getByRole('region', { name: '短信收件人' }))
    expect(await sms.findByRole('option', { name: `${active[0].name} · ${active[0].phone_masked}` })).toBeInTheDocument()
    expect(sms.queryByRole('option', { name: /较新停用联系人/ })).not.toBeInTheDocument()
  })
  it('新建位置（含下级）火警规则提交范围字段，不能选择故障事件', async () => {
    const state = setup(); await create()
    await screen.findAllByRole('option', { name: `${active[0].name} · ${active[0].phone_masked}` })
    change('规则名称', '单位B位置火警')
    const event = screen.getByLabelText('报警事件类型') as HTMLSelectElement
    expect(event).toBeDisabled(); expect(event).toHaveValue('FIRE')
    expect(within(event).queryByRole('option', { name: /FAULT/ })).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('接收范围'), 'PLACE')
    const place = screen.getByLabelText('接收位置（含下级）')
    await screen.findByRole('option', { name: 'B根位置' })
    await userEvent.selectOptions(place, 'place-b-root')
    await selectSmsVoice()
    await confirm()
    expect(state.rule.event_scope).toBe('FIRE'); expect(state.rule.scope_type).toBe('PLACE'); expect(state.rule.place_id).toBe('place-b-root'); expect(state.rule.point_id).toBeNull()
    expect(state.unitAWrites).toBe(0)
  })
  it('新建安装点火警规则时自动带出安装点所属位置', async () => {
    const state = setup(); await create()
    await screen.findAllByRole('option', { name: `${active[0].name} · ${active[0].phone_masked}` })
    change('规则名称', '单位B安装点火警')
    await userEvent.selectOptions(screen.getByLabelText('接收范围'), 'POINT')
    await screen.findByRole('option', { name: /B子位置 \/ B子位置一层/ })
    await userEvent.selectOptions(screen.getByLabelText('接收安装点'), 'point-b')
    await selectSmsVoice()
    await confirm()
    expect(state.rule.scope_type).toBe('POINT'); expect(state.rule.place_id).toBe('place-b-child'); expect(state.rule.point_id).toBe('point-b')
  })
  it.each(['rename', 'disable'])('编辑 %s 使用原单位和当前版本，保留火警类型和接收范围', async operation => {
    const state = setup(); await edit(); await screen.findByLabelText('规则名称')
    if (operation === 'rename') change('规则名称', '仅修改单位B火警规则名称')
    else await userEvent.click(screen.getByRole('checkbox', { name: /启用真实火警通知规则/ }))
    await confirm()
    expect(state.rule.event_scope).toBe('FIRE'); expect(state.rule.scope_type).toBe('UNIT'); expect(state.rule.place_id).toBeNull(); expect(state.rule.point_id).toBeNull()
    expect(state.rule.revision).toBe(5); expect(state.rule.enabled).toBe(operation !== 'disable')
    expect(state.rule.name).toBe(operation === 'rename' ? '仅修改单位B火警规则名称' : existing.name)
    expect(state.rule.receivers).toEqual(existing.receivers); expect(state.unitAWrites).toBe(0)
  })
  it('历史故障规则仅保留查看，不提供编辑或故障事件选项', async () => {
    const state = setup({ rule: historicalFault })
    const row = (await screen.findByText(/历史故障 FAULT · 原单位B历史故障规则/)).closest('tr')!
    expect(within(row).getByRole('button', { name: '查看规则' })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: '编辑规则' })).not.toBeInTheDocument()
    await userEvent.click(within(row).getByRole('button', { name: '查看规则' }))
    expect(await screen.findByText(/历史故障规则仅保留留档/)).toBeInTheDocument()
    expect(screen.getByLabelText('规则名称')).toBeDisabled()
    expect(screen.getByLabelText('报警事件类型')).toBeDisabled()
    expect(screen.queryByRole('button', { name: '核对规则变更' })).not.toBeInTheDocument()
    expect(state.writes).toBe(0)
  })
  it('联系人搜索回车不进入规则保存确认，明确确认后才保存', async () => {
    const state = setup(); await edit(); await screen.findByLabelText('规则名称')
    change('本次操作原因', '只查询联系人，不提交规则')
    const search = within(screen.getByRole('region', { name: '短信收件人' })).getByLabelText('搜索本单位联系人')
    await userEvent.click(search); await userEvent.keyboard('{Enter}')
    expect(screen.queryByRole('button', { name: '确认保存规则' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('本次操作原因')).toHaveValue('只查询联系人，不提交规则')
    expect(state.writes).toBe(0)
    await confirm()
    expect(state.writes).toBe(1); expect(state.rule.revision).toBe(existing.revision + 1)
  })
  it('明确关闭规则详情后，迟到响应不能重新打开编辑', async () => {
    const state = setup({ hold: true }); await edit(); await waitFor(() => expect(state.resolve).toBeTypeOf('function'))
    await userEvent.click(screen.getByLabelText('关闭'))
    await act(async () => state.resolve!(response(existing)))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(state.writes).toBe(0)
  })
  it.each(['unit', 'id'] as const)('详情的 %s 与原选择不匹配时不允许编辑', async wrongDetail => {
    const state = setup({ wrongDetail }); await edit(); await screen.findByRole('alert')
    expect(screen.queryByLabelText('规则名称')).not.toBeInTheDocument(); expect(state.writes).toBe(0)
  })
})

describe('客户本单位火警规则安全维护', () => {
  const customerRule: NotificationRule = { ...existing, tenant_id: 'tenant-a', tenant_name: '单位A', name: '客户火警规则', scope_name: '单位A' }
  function customerSetup(rule: NotificationRule = customerRule) {
    useSession.getState().login({ ...customer, permissions: ['unit-notifications:read', 'unit-notifications:write'] }, 'customer')
    const contacts = [...disabled, ...active].map(item => ({ ...item, tenant_id: 'tenant-a', tenant_name: '单位A', name: item.name.replace('单位B', '本单位') }))
    const state = { writes: 0, queries: [] as { page: number; keyword: string }[], rule: structuredClone(rule) }
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      const parsed = new URL(url, 'http://local'), path = parsed.pathname
      if (path.endsWith('/data-transfer/kinds')) return response({ kinds: [], protected_storage_ready: true })
      if (path.endsWith('/notification-wechat/recipients')) return response([])
      if (path.endsWith('/notification-wechat/channel')) return response({ configured: false, enabled: false, ready: false, fire_template_ready: false, fault_template_ready: false, active_recipients: 0, message: '未配置公众号' })
      if (path.endsWith('/notification-settings/targets')) return response({ tenant_id: 'tenant-a', places: [{ id: 'place-a', name: 'A位置', parent_id: null }], points: [{ id: 'point-a', place_id: 'place-a', address: 'A位置一层' }] })
      if (path.endsWith('/notification-settings/contacts')) {
        const page = Number(parsed.searchParams.get('page') ?? 1), keyword = parsed.searchParams.get('keyword') ?? ''
        state.queries.push({ page, keyword })
        const matches = contacts.filter(item => !keyword || item.name.includes(keyword))
        return response({ items: matches.slice((page - 1) * 20, page * 20), total: matches.length, page, size: 20 })
      }
      if (path.endsWith('/notification-settings/rules/rule-b') && init?.method === 'PUT') {
        const input = JSON.parse(String(init.body)) as NotificationRuleInput
        if (input.expected_revision !== state.rule.revision) return response({ code: 'REVISION_CONFLICT' }, 409)
        if (input.event_scope !== 'FIRE') return response({ code: 'FAULT_NOTIFICATION_DISABLED' }, 400)
        state.writes++
        state.rule = { ...state.rule, name: input.name, enabled: input.enabled, event_scope: input.event_scope, scope_type: input.scope_type, place_id: input.place_id, point_id: input.point_id, revision: state.rule.revision + 1, receivers: input.receivers.map(receiver => { const contact = contacts.find(item => item.id === receiver.contact_id)!; return { ...receiver, contact_name: contact.name, phone_masked: contact.phone_masked } }) }
        return response(state.rule)
      }
      if (path.endsWith('/notification-settings/rules')) return response({ items: [state.rule], total: 1, page: 1, size: 20 })
      throw new Error(`Unexpected customer notification request: ${url}`)
    }))
    render(<CustomerNotificationSettings/>)
    return state
  }
  it('第二页搜索回车只查询并重置页码，保留跨页收件人与草稿，保存含接收范围', async () => {
    const state = customerSetup()
    const row = (await screen.findByText(/火警 FIRE · 客户火警规则/)).closest<HTMLDivElement>('.field')!
    await userEvent.click(within(row).getByRole('button', { name: '编辑' }))
    const dialog = within(await screen.findByRole('dialog', { name: '编辑收件规则' }))
    const directory = within(dialog.getByRole('region', { name: '联系人目录' }))
    await userEvent.click(await directory.findByRole('button', { name: /2/ }))
    const sms = within(dialog.getByRole('region', { name: '短信收件人' })), voice = within(dialog.getByRole('region', { name: '语音收件人' }))
    await sms.findByRole('option', { name: `${active[0].name.replace('单位B', '本单位')} · ${active[0].phone_masked}` })
    await userEvent.selectOptions(sms.getByLabelText('1级联系人'), active[0].id)
    await userEvent.selectOptions(voice.getByLabelText('1级联系人'), active[1].id)
    await userEvent.selectOptions(dialog.getByLabelText('接收范围'), 'PLACE')
    await dialog.findByRole('option', { name: 'A位置' })
    await userEvent.selectOptions(dialog.getByLabelText('接收位置（含下级）'), 'place-a')
    fireEvent.change(dialog.getByLabelText('规则名称'), { target: { value: '客户火警规则草稿' } })
    fireEvent.change(dialog.getByLabelText('变更原因'), { target: { value: '隔离验收，保存不发送通知' } })
    const keyword = active[0].name.replace('单位B', '本单位')
    await userEvent.type(directory.getByRole('textbox', { name: '搜索可收件联系人' }), `${keyword}{Enter}`)
    await waitFor(() => expect(state.queries.at(-1)).toEqual({ page: 1, keyword }))
    expect(state.writes).toBe(0); expect(state.rule.revision).toBe(existing.revision)
    expect(dialog.getByLabelText('规则名称')).toHaveValue('客户火警规则草稿')
    expect(dialog.getByLabelText('接收位置（含下级）')).toHaveValue('place-a')
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await userEvent.click(dialog.getByRole('button', { name: '保存配置' }))
    expect(state.writes).toBe(0)
    expect(dialog.getByLabelText('规则名称')).toHaveValue('客户火警规则草稿')
    await userEvent.click(dialog.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(state.writes).toBe(1); expect(state.rule.name).toBe('客户火警规则草稿')
    expect(state.rule.event_scope).toBe('FIRE'); expect(state.rule.scope_type).toBe('PLACE'); expect(state.rule.place_id).toBe('place-a'); expect(state.rule.point_id).toBeNull()
    expect(state.rule.receivers.map(receiver => receiver.contact_id)).toEqual([active[0].id, active[1].id])
  })
  it('客户历史故障规则仅查看，不提供编辑入口', async () => {
    customerSetup({ ...customerRule, name: '客户历史故障规则', event_scope: 'FAULT' })
    const row = (await screen.findByText(/历史故障 FAULT · 客户历史故障规则/)).closest<HTMLDivElement>('.field')!
    expect(within(row).queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
  })
})
