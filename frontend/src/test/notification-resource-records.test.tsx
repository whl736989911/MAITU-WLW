import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NotificationResourcesPage } from '@/pages/notification-resources'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'
import type { NotificationResourceAccount, NotificationResourceLedger, NotificationResourceOrder } from '@/lib/types'

const unit = { id: 'unit-a', name: '单位A' }
const account: NotificationResourceAccount = { id: 'account-a', tenant_id: unit.id, tenant_name: unit.name, owner_type: 'ORGANIZATION', owner_id: unit.id, owner_name: unit.name, sms_total: 20, sms_used: 0, sms_remaining: 20, voice_total: 10, voice_used: 0, voice_remaining: 10, enabled: true, revision: 1, updated_at: null }
const orders: NotificationResourceOrder[] = [
  { id: 'sim-1', token: 'token-sim', out_trade_no: null, tenant_id: unit.id, account_id: 'account-a', channel: 'SMS', quantity: 10, amount_cents: 100, status: 'PAID', payment_state: 'SIMULATED', code_url: null, created_by: 'admin', created_at: '2026-12-25T01:00:00Z', paid_at: '2026-12-25T01:00:00Z', recharge_source: 'PLATFORM', recharge_kind: 'SIMULATED', payment_evidence: 'SIMULATED', target_type: 'POINT', target_id: 'point-1', target_name: '西侧门口', target_path: '单位A / 东楼 / 205室 / 西侧门口', created_by_username: 'admin', created_by_name: '管理员', reference: '旧平台余额迁入' },
  { id: 'user-1', token: 'token-user', out_trade_no: 'NEWUSERORDER', tenant_id: unit.id, account_id: 'account-a', channel: 'VOICE', quantity: 3, amount_cents: 60, status: 'PAID', payment_state: 'PAID', code_url: 'weixin://fixture', created_by: 'customer-a', created_at: '2026-12-25T00:00:00Z', paid_at: '2026-12-25T00:01:00Z', recharge_source: 'CUSTOMER', recharge_kind: 'WECHAT', payment_evidence: 'WECHAT_PAID', target_type: 'PLACE', target_id: 'room', target_name: '205室', target_path: '单位A / 东楼 / 205室', created_by_username: 'customer-a', created_by_name: '客户甲', reference: null },
]
const ledger: NotificationResourceLedger[] = [
  { id: 'ledger-recharge', account_id: 'account-a', channel: 'SMS', kind: 'RECHARGE', quantity: 10, balance_after: 20, source: 'ADMIN', reference: '旧平台余额迁入', operator: 'admin', created_at: '2026-12-25T01:00:00Z', recharge_source: 'PLATFORM', settlement_state: null },
  { id: 'ledger-user', account_id: 'account-a', channel: 'SMS', kind: 'RECHARGE', quantity: 2, balance_after: 10, source: 'QR', reference: 'NEWUSERORDER', operator: 'customer-a', created_at: '2026-12-25T00:30:00Z', recharge_source: 'CUSTOMER', settlement_state: null },
  { id: 'consume-reserved', account_id: 'account-a', channel: 'SMS', kind: 'CONSUME', quantity: 1, balance_after: 9, source: 'SYSTEM', reference: 'attempt-1', operator: 'provider', created_at: '2026-12-25T00:20:00Z', settlement_state: 'RESERVED' },
  { id: 'consume-charged', account_id: 'account-a', channel: 'SMS', kind: 'CONSUME', quantity: 1, balance_after: 8, source: 'SYSTEM', reference: 'attempt-2', operator: 'provider', created_at: '2026-12-25T00:10:00Z', settlement_state: 'CHARGED' },
  { id: 'consume-returned', account_id: 'account-a', channel: 'SMS', kind: 'CONSUME', quantity: 1, balance_after: 8, source: 'SYSTEM', reference: 'attempt-3', operator: 'provider', created_at: '2026-12-25T00:05:00Z', settlement_state: 'RETURNED' },
  { id: 'consume-legacy', account_id: 'account-a', channel: 'SMS', kind: 'CONSUME', quantity: 1, balance_after: 8, source: 'SYSTEM', reference: 'legacy', operator: 'provider', created_at: '2026-12-25T00:01:00Z', settlement_state: null },
]
beforeEach(() => {
  useSession.getState().clear(); localStorage.clear(); sessionStorage.clear()
  useSession.getState().login({ ...management, permissions: ['notification-resources:read', 'notification-resources:write', 'tenants:read'] }, 'management')
  useSession.getState().setScope([unit.id], [], true)
})
afterEach(() => { vi.restoreAllMocks() })
function setup() {
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    const path = new URL(url, 'http://local').pathname
    if (path.endsWith('/management/tenants')) return response({ items: [unit] })
    if (path.endsWith('/notification-resources/orders')) return response({ items: orders, total: orders.length, page: 1, size: 20 })
    if (path.endsWith('/notification-resources/account-a/ledger')) return response({ items: ledger, total: ledger.length, page: 1, size: 20 })
    if (path.endsWith('/notification-resources/pricing')) return response({ sms_price_cents: 10, voice_price_cents: 20, revision: 0, updated_at: null })
    if (path.endsWith('/notification-resources')) return response([account])
    if (path.endsWith('/places')) return response([])
    if (path.endsWith('/provider-attempts')) return response({ items: [], total: 0, page: 1, size: 20 })
    throw new Error(`Unexpected record request: ${url}`)
  }))
  render(<NotificationResourcesPage />)
}
describe('充值记录只显示来源并保留账号与目标快照', () => {
  it('管理端同表展示平台充值与用户充值，不显示充值方式或支付方式', async () => {
    setup()
    await userEvent.click(await screen.findByText('充值记录'))
    await screen.findByText('旧平台余额迁入')
    expect(screen.getAllByText('平台充值').length).toBeGreaterThan(0)
    expect(screen.getAllByText('用户充值').length).toBeGreaterThan(0)
    expect(screen.getByText('管理员（admin）')).toBeInTheDocument()
    expect(screen.getByText('客户甲（customer-a）')).toBeInTheDocument()
    expect(screen.getByText('安装点账户 · 单位A / 东楼 / 205室 / 西侧门口')).toBeInTheDocument()
    expect(screen.getByText('位置账户 · 单位A / 东楼 / 205室')).toBeInTheDocument()
    expect(screen.queryByText(/支付方式|充值方式/)).not.toBeInTheDocument()
    expect(screen.queryByText('已支付')).not.toBeInTheDocument()
    expect(screen.getAllByText('已到账').length).toBeGreaterThan(0)
  })
  it('资源流水展示充值来源和扣减结算状态（含历史扣次）', async () => {
    setup()
    await userEvent.click(await screen.findByRole('button', { name: '流水' }))
    await screen.findByText('扣减（预留待核）')
    expect(screen.getByText('扣减（已扣）')).toBeInTheDocument()
    expect(screen.getByText('扣减（已返还）')).toBeInTheDocument()
    expect(screen.getByText('扣减（历史扣次）')).toBeInTheDocument()
    expect(screen.getAllByText('平台充值').length).toBeGreaterThan(0)
    expect(screen.getAllByText('用户充值').length).toBeGreaterThan(0)
  })
})
