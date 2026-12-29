import type { NotificationRechargeKind, NotificationRechargeOwnerType, NotificationRechargeSource } from './types'

export const rechargeSourceLabels: Record<NotificationRechargeSource, string> = { CUSTOMER: '用户充值', PLATFORM: '平台充值' }
export function rechargeSourceLabel(source?: NotificationRechargeSource | string | null): string {
  if (source === 'CUSTOMER' || source === 'PLATFORM') return rechargeSourceLabels[source]
  return '来源未记录'
}
export function targetTypeLabel(type?: NotificationRechargeOwnerType | string | null): string {
  if (type === 'ORGANIZATION') return '单位账户'
  if (type === 'PLACE') return '位置账户'
  if (type === 'POINT') return '安装点账户'
  return '目标未记录'
}
export function rechargeTargetText(target: { target_type?: NotificationRechargeOwnerType | string | null; target_name?: string | null; target_path?: string | null; target_id?: string | null }): string {
  const value = target.target_path || target.target_name || target.target_id
  if (!value) return '目标未记录'
  return `${targetTypeLabel(target.target_type)} · ${value}`
}
export function initiatorText(order: { created_by_name?: string | null; created_by_username?: string | null; created_by?: string | null }): string {
  const name = order.created_by_name || order.created_by_username || order.created_by
  const username = order.created_by_username
  if (name && username && name !== username) return `${name}（${username}）`
  return name || '发起账号未记录'
}
const progressLabels: Record<string, string> = {
  CREATED: '待发起', IN_FLIGHT: '下单请求进行中', ACCEPTED: '待支付', REJECTED: '下单未受理',
  UNKNOWN: '结果未确认', CLOSED: '已关闭', SIMULATED: '已到账', MANUAL_CONFIRMED: '人工确认到账',
}
export function orderStateText(order: { status: string; payment_state?: string | null; recharge_kind?: NotificationRechargeKind | string | null }): string {
  if (order.status === 'PAID') return '已到账'
  if (order.status === 'PENDING') return `待处理（${progressLabels[order.payment_state ?? ''] ?? order.payment_state ?? '状态未确认'}）`
  if (order.status === 'CANCELLED') return '已关闭'
  if (order.status === 'FAILED') return '失败'
  return order.status
}
const settlementLabels: Record<string, string> = { RESERVED: '预留待核', CHARGED: '已扣', RETURNED: '已返还' }
export function ledgerKindText(item: { kind: string; settlement_state?: 'RESERVED' | 'CHARGED' | 'RETURNED' | null }): string {
  const kinds: Record<string, string> = { RECHARGE: '充值', ADJUST: '调整', CONSUME: '扣减', REFUND: '退回' }
  const base = kinds[item.kind] ?? item.kind
  if (item.kind !== 'CONSUME') return base
  return `${base}（${item.settlement_state ? settlementLabels[item.settlement_state] ?? item.settlement_state : '历史扣次'}）`
}
export function ledgerSourceText(item: { kind: string; source: string; recharge_source?: NotificationRechargeSource | string | null }): string {
  if (item.kind === 'RECHARGE') {
    if (item.recharge_source) return rechargeSourceLabel(item.recharge_source)
    return item.source === 'ADMIN' ? '平台充值' : '来源未记录'
  }
  const labels: Record<string, string> = { ADMIN: '平台', QR: '扫码', SYSTEM: '系统' }
  return labels[item.source] ?? item.source
}
export function balanceAlert(kind: '短信' | '语音', available: number | undefined): string | null {
  if (available === undefined || available === null || !Number.isFinite(available)) return null
  if (available <= 0) return `${kind}已用尽`
  if (available < 50) return `${kind}剩余 ${available}，低于 50 次提醒线`
  return null
}
