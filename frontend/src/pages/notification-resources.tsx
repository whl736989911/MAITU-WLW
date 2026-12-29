import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { BellRing, Coins, RefreshCw } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import { paymentApi, type PaymentActionResult } from '@/lib/payments'
import { dateTime } from '@/lib/format'
import { placePath } from '@/lib/place-tree'
import { createMutationIntent } from '@/lib/mutation-intent'
import { publishObjectChange } from '@/lib/object-events'
import './notification-resources.css'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { allowedPage, type NotificationResourceAccount, type NotificationResourceOrder } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { TargetUnitSelect } from '@/components/asset-picker'
import { installationApi } from '@/components/device-assignments'
import { Empty, ErrorNotice, Loading, PageHeading, Pager } from '@/components/common'
import { PageHelp } from '@/components/page-tools'
import { initiatorText, ledgerKindText, ledgerSourceText, orderStateText, rechargeSourceLabel, rechargeTargetText, targetTypeLabel } from '@/lib/recharge-display'

type ManagedOrder = NotificationResourceOrder & { expires_at: string | null; close_state: string | null; query_state: string | null }
const useManualRecharge = createMutationIntent<NotificationResourceAccount>(raw => {
  const value = JSON.parse(raw) as NotificationResourceAccount | null
  if (!value || typeof value.id !== 'string' || typeof value.owner_id !== 'string' || typeof value.owner_name !== 'string' ||
    !['ORGANIZATION', 'PLACE', 'POINT'].includes(value.owner_type) || typeof value.enabled !== 'boolean' ||
    ![value.sms_total, value.sms_used, value.sms_remaining, value.voice_total, value.voice_used, value.voice_remaining, value.revision].every(Number.isSafeInteger)) {
    throw new Error('模拟充值回执未确认，请沿原请求重试')
  }
  return value
})

export function NotificationResourcesPage() {
  const { user, audience, permissions, authGeneration } = useSession()
  if (!user || !allowedPage('notification-resources', audience, permissions)) return <Empty title="当前账户无通知资源权限"/>
  return <ResourcesContent key={authGeneration}/>
}
function ResourcesContent() {
  const recharge = useManualRecharge(), busy = recharge.phase === 'PENDING', rechargeLocked = recharge.intent !== null
  const [retryOpen, setRetryOpen] = useState(false)
  const permissions = useSession(s => s.permissions), audience = useSession(s => s.audience)
  const [targetUnit, setTargetUnit] = useState('')
  const canWrite = permissions.includes('notification-resources:write')
  const paymentWrite = permissions.includes('payments:write')
  const scopeTenantIds = useSession(s => s.scopeTenantIds), scopePlaceIds = useSession(s => s.scopePlaceIds), scopeKey = useSession(s => `${s.scopeTenantIds.join(',')}|${s.scopePlaceIds.join(',')}|${s.scopeInitialized}`)
  const accounts = useResource(`notification-resources:${scopeKey}`, signal => api.notificationResources(signal, scopeTenantIds, scopePlaceIds))
  const places = useResource(`notification-resources:places:${targetUnit || 'none'}`, signal => api.places(signal, targetUnit ? [targetUnit] : [], []), !!targetUnit)
  const targetUnits = useResource('notification-resource-target-units', signal => api.tenants(signal), audience === 'management' && permissions.includes('tenants:read'))
  const targetUnitName = targetUnits.data?.items.find(unit => unit.id === targetUnit)?.name ?? places.data?.find(place => place.tenant_id === targetUnit)?.tenant_name ?? targetUnit
  const placeChoices = useMemo(() => {
    const current = (places.data ?? []).filter(place => place.tenant_id === targetUnit)
    return current.map(place => ({ id: place.id, label: placePath(place, current) })).sort((a, b) => a.label.localeCompare(b.label))
  }, [places.data, targetUnit])
  const [ownerType, setOwnerType] = useState<'ORGANIZATION'|'PLACE'|'POINT'>('ORGANIZATION')
  const [ownerId, setOwnerId] = useState('')
  const [channel, setChannel] = useState<'SMS'|'VOICE'>('SMS')
  const [quantity, setQuantity] = useState('')
  const [reference, setReference] = useState('')
  const [pointPage, setPointPage] = useState(1), [pointQuery, setPointQuery] = useState('')
  const points = useResource(`notification-resources:points:${targetUnit || 'none'}:${pointPage}:${pointQuery}`, signal => installationApi.points(targetUnit || '', { page: pointPage, size: 100, keyword: pointQuery }, signal), ownerType === 'POINT' && !!targetUnit)
  const pointChoices = useMemo(() => {
    const current = (places.data ?? []).filter(place => place.tenant_id === targetUnit)
    const byId = new Map(current.map(place => [place.id, place]))
    return (points.data?.items ?? []).filter(point => point.tenant_id === targetUnit && !point.retired_at).map(point => {
      const place = point.place_id ? byId.get(point.place_id) : undefined
      const placeLabel = place ? placePath(place, current) : '位置未在当前目录'
      const address = point.address ?? point.id
      return { id: point.id, label: `${placeLabel} / ${address}`, address, placeId: point.place_id }
    }).sort((a, b) => a.label.localeCompare(b.label))
  }, [points.data, places.data, targetUnit])
  const [notice, setNotice] = useState(''), [error, setError] = useState('')
  const [ledgerAccount, setLedgerAccount] = useState<NotificationResourceAccount | null>(null), [ledgerPage, setLedgerPage] = useState(1)
  const ledger = useResource(`notification-resource-ledger:${ledgerAccount?.tenant_id ?? 'none'}:${ledgerAccount?.id ?? 'none'}:${ledgerPage}`, signal => api.notificationResourceLedger(ledgerAccount!.id, ledgerPage, signal, ledgerAccount!.tenant_id), !!ledgerAccount)
  const pricing = useResource('notification-resource-pricing', signal => api.notificationResourcePricing(signal))
  const overrides = useResource(`notification-unit-price:${targetUnit}`, signal => api.notificationUnitPricing(targetUnit, signal), !!targetUnit)
  const [editDefaults, setEditDefaults] = useState(false)
  const priceSource = editDefaults ? pricing : overrides
  const [ordersPage, setOrdersPage] = useState(1)
  const [attemptsPage, setAttemptsPage] = useState(1)
  const attempts = useResource(`notification-provider-attempts:${scopeKey}:${attemptsPage}`, signal => api.notificationProviderAttempts(attemptsPage, signal, scopeTenantIds, scopePlaceIds))
  const orders = useResource(`notification-resource-orders:${scopeKey}:${ordersPage}`, signal => api.notificationResourceOrders(ordersPage, signal, scopeTenantIds, scopePlaceIds))
  const [smsPrice, setSmsPrice] = useState(''), [voicePrice, setVoicePrice] = useState(''), [priceBusy, setPriceBusy] = useState(false)
  const [orderBusy, setOrderBusy] = useState(false), [createdOrder, setCreatedOrder] = useState<NotificationResourceOrder | null>(null), [confirming, setConfirming] = useState<NotificationResourceOrder | null>(null), [confirmReference, setConfirmReference] = useState('')
  const [actionOrder, setActionOrder] = useState<ManagedOrder | null>(null)
  const [actionKind, setActionKind] = useState<'query' | 'close'>('query')
  const [actionBusy, setActionBusy] = useState(false)
  const [lastAction, setLastAction] = useState<PaymentActionResult | null>(null)
  useEffect(() => {
    const completed = recharge.completion
    if (!completed) return
    const saved = completed.result
    setNotice(`模拟充值已确认：${saved.owner_name} · 短信剩余 ${saved.sms_remaining} 条 · 语音剩余 ${saved.voice_remaining} 次`)
    accounts.refresh(); ledger.refresh(); orders.refresh(); publishObjectChange('notifications'); recharge.dismissCompletion()
  }, [recharge.completion, accounts.refresh, ledger.refresh, orders.refresh, recharge.dismissCompletion])
  const owner = ownerType === 'ORGANIZATION' ? targetUnit : ownerId
  const selected = useMemo(() => accounts.data?.find(a => a.tenant_id === targetUnit && a.owner_type === ownerType && a.owner_id === owner) ?? null, [accounts.data, ownerType, owner, targetUnit])
  const chosenPlace = placeChoices.find(place => place.id === ownerId)
  const chosenPoint = pointChoices.find(point => point.id === ownerId)
  const ownerReady = !!targetUnit && !!owner && (ownerType !== 'PLACE' || (!!chosenPlace && !places.loading && places.error == null)) && (ownerType !== 'POINT' || (!!chosenPoint && !points.loading && points.error == null))
  const ownerLabel = ownerType === 'PLACE' ? chosenPlace?.label ?? owner : ownerType === 'POINT' ? chosenPoint?.label ?? owner : selected?.owner_name ?? targetUnit
  const projected = selected ? (channel === 'SMS' ? selected.sms_remaining : selected.voice_remaining) + (Number(quantity) || 0) : Number(quantity) || 0
  const unitPrice = !targetUnit || !overrides.data || overrides.loading || pricing.loading ? null : channel === 'SMS'
    ? overrides.data.sms_price_cents ?? pricing.data?.sms_price_cents ?? null
    : overrides.data.voice_price_cents ?? pricing.data?.voice_price_cents ?? null
  const estimatedAmount = unitPrice == null ? null : Number.isSafeInteger(Number(quantity)) && Number(quantity) > 0 ? unitPrice * Number(quantity) : null
  useEffect(() => {
    setSmsPrice(String(priceSource.data?.sms_price_cents ?? ''))
    setVoicePrice(String(priceSource.data?.voice_price_cents ?? ''))
  }, [priceSource.data])
  function preview() {
    setError(''); setNotice('')
    const amount = Number(quantity)
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1_000_000) { setError('数量必须是 1 至 1,000,000 的整数'); return }
    if (!ownerReady) { setError('请明确选择本次操作单位及充值目标'); return }
    if (accounts.loading || accounts.error != null) { setError('账户余额尚未确认，请刷新后再核算'); return }
    if (unitPrice == null) { setError('资源单价未配置，不能核算模拟充值对应金额'); return }
    setNotice(`测试预览：${channel === 'SMS' ? '短信' : '语音'}剩余 ${selected ? (channel === 'SMS' ? selected.sms_remaining : selected.voice_remaining) : 0} → ${projected}，对应金额 ${(unitPrice * amount / 100).toFixed(2)} 元（模拟充值不计入实收），未写入数据库。`)
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice('')
    if (!ownerReady) { setError('请明确选择本次操作单位及充值目标'); return }
    const amount = Number(quantity)
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1_000_000) { setError('数量必须是 1 至 1,000,000 的整数'); return }
    if (!canWrite || !targetUnit) { setError('请选择目标单位并确认当前账户具有通知资源写入权限'); return }
    if (unitPrice == null) { setError('资源单价未配置，不能执行模拟充值'); return }
    if (!window.confirm(`确认对 ${targetUnitName} · ${ownerLabel} 执行模拟充值：${channel === 'SMS' ? '短信' : '语音'} ${amount} ${channel === 'SMS' ? '条' : '次'}，对应金额 ${(unitPrice * amount / 100).toFixed(2)} 元（不计入实收）。模拟充值不发起微信支付，但会立即增加可用次数并生成充值记录、流水和审计。继续？`)) return
    await recharge.perform({
      path: '/notification-resources/recharge', method: 'POST', tenant: targetUnit,
      body: { owner_type: ownerType, owner_id: owner, channel, quantity: amount, reference: reference || null },
      display: `${targetUnitName} · ${ownerLabel} · ${channel === 'SMS' ? '短信' : '语音'} ${amount} ${channel === 'SMS' ? '条' : '次'}`,
    })
  }
  async function createOrder() {
    setError(''); setNotice('')
    if (!ownerReady) { setError('请明确选择本次操作单位及充值目标'); return }
    if (!targetUnit) { setError('请明确选择本次操作单位'); return }
    const amount = Number(quantity)
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1_000_000) { setError('数量必须是 1 至 1,000,000 的整数'); return }
    if (unitPrice == null) { setError('请先核对该单位的有效单价'); return }
    if (!window.confirm(`确认生成微信订单：${targetUnitName} · ${ownerLabel}，${channel === 'SMS' ? '短信' : '语音'} ${amount}，应付 ${(unitPrice * amount / 100).toFixed(2)} 元？`)) return
    setOrderBusy(true); setNotice('正在向微信申请二维码…')
    try { const order = await api.createNotificationResourceOrder({ owner_type: ownerType, owner_id: owner, channel, quantity: amount }, crypto.randomUUID(), undefined, targetUnit); setCreatedOrder(order); setNotice(order.code_url ? `已生成待支付订单 ${order.id}，金额 ${(order.amount_cents / 100).toFixed(2)} 元，请扫码支付。` : `已生成订单 ${order.id}，微信支付暂不可用。`); orders.refresh() }
    catch (e) { setError(errorMessage(e)) } finally { setOrderBusy(false) }
  }
  useEffect(() => {
    if (!createdOrder || createdOrder.status !== 'PENDING' || !createdOrder.code_url) return
    const timer = setInterval(() => {
      void api.notificationResourceOrder(createdOrder.id, undefined, createdOrder.tenant_id).then(order => {
        setCreatedOrder(order)
        if (order.status === 'PAID') { setNotice('微信支付成功，资源已到账。'); accounts.refresh(); orders.refresh(); publishObjectChange('notifications') }
      }).catch(() => {})
    }, 3000)
    return () => clearInterval(timer)
  }, [createdOrder, accounts, orders])
  useEffect(() => { if (createdOrder) document.getElementById('management-wechat-order')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }, [createdOrder])
  async function savePricing(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice('')
    if (!targetUnit) { setError('请明确选择保存单价的目标单位'); return }
    if (priceSource.loading || !priceSource.data) { setError('请先读取当前单价'); return }
    const body = { sms_price_cents: smsPrice === '' ? null : Number(smsPrice), voice_price_cents: voicePrice === '' ? null : Number(voicePrice), expected_revision: priceSource.data.revision }
    if (editDefaults && (!smsPrice || !voicePrice)) { setError('请填写两项平台默认价'); return }
    if (!window.confirm(`确认修改${editDefaults ? '全平台默认价，影响所有未覆盖的单位' : targetUnitName + ' 的覆盖价'}？短信：${smsPrice || '继承'}，语音：${voicePrice || '继承'}（分）。历史订单不重算。`)) return
    setPriceBusy(true)
    try {
      if (editDefaults) await api.saveNotificationResourcePricing(body, undefined, targetUnit)
      else await api.saveNotificationUnitPricing(targetUnit, body)
      setNotice('资源单价已保存'); priceSource.refresh(); publishObjectChange('notifications')
    } catch (e) { setError(errorMessage(e)) } finally { setPriceBusy(false) }
  }
  async function runOrderAction(event: FormEvent) {
    event.preventDefault(); if (!actionOrder) return
    setError(''); setNotice(''); setLastAction(null)
    if (!paymentWrite) { setError('当前账户没有支付订单操作权限'); return }
    setActionBusy(true)
    try {
      const result = actionKind === 'query'
        ? await paymentApi.queryOrder(actionOrder.id, actionOrder.tenant_id)
        : await paymentApi.closeOrder(actionOrder.id, actionOrder.tenant_id)
      setLastAction(result); setNotice(result.message)
      orders.refresh(); accounts.refresh()
    } catch (e) { setError(errorMessage(e)) } finally { setActionBusy(false) }
  }
  async function confirmOrder(event: FormEvent) {
    event.preventDefault(); if (!confirming) return; setError(''); setNotice('')
    try { const paid = await api.confirmNotificationResourceOrder(confirming.id, { reference: confirmReference || null }, undefined, confirming.tenant_id); setNotice(`订单已确认到账：${paid.id}`); setConfirming(null); setConfirmReference(''); accounts.refresh(); orders.refresh(); publishObjectChange('notifications') }
    catch (e) { setError(errorMessage(e)) }
  }
  return <><PageHeading eyebrow="NOTIFICATION · 资源账户" title="短信与语音资源" description="查看各账户短信条数、语音次数及资源流水。"><Button variant="outline" onClick={accounts.refresh}><RefreshCw/>刷新</Button><PageHelp title="通知资源与充值"><p>短信按条、语音按次分别管理和扣减，账户归属为具体单位、位置或安装点。授权范围只缩小读取范围；写入时仍须明确单位、目标和账户。</p><p>「模拟充值」不发起微信支付，确认后增加可用次数并生成同表订单、次数流水和审计，不计入实收；「生成微信二维码」进入平台扫码充值。充值记录只按发起端显示「用户充值 / 平台充值」。</p><p>厂商受理记录不代表用户已收到短信或接听电话。无法确认受理的尝试不会自动重发或退回资源。</p></PageHelp></PageHeading>
    {recharge.intent && <Card><CardContent><h2 className="section-heading">{busy ? '正在提交模拟充值' : recharge.phase === 'UNCERTAIN' ? '模拟充值结果未确认' : '模拟充值未完成'}</h2>
      <p>原操作：{recharge.intent.display}</p>
      <p className="muted-note">未确认前不另起一笔。重试只确认原单位、原目标和原数量，不会因本页目标选择变化而改投其他账户，也不会重复生成充值记录或入账。请勿通过刷新浏览器或重复新建规避核对。</p>
      {recharge.error != null && <div role="alert" className="notice danger-note">{errorMessage(recharge.error)}</div>}
      {!busy && recharge.phase !== 'CONFLICT' && !retryOpen && <Button type="button" onClick={() => setRetryOpen(true)}>重试原模拟充值</Button>}
      {retryOpen && !busy && <form className="form-stack" onSubmit={async event => { event.preventDefault(); setRetryOpen(false); await recharge.retry() }}>
        
        <Button type="submit">确认重试原模拟充值</Button>
      </form>}
      {recharge.phase === 'CONFIRMING' && <Button type="button" variant="outline" onClick={() => { recharge.edit(); setRetryOpen(false) }}>返回修改</Button>}
      {recharge.phase === 'CONFLICT' && <Button type="button" variant="outline" onClick={() => { recharge.reload(); accounts.refresh(); setRetryOpen(false) }}>刷新账户后重新填写</Button>}
    </CardContent></Card>}
    {accounts.loading ? <Loading/> : accounts.error != null ? <ErrorNotice error={accounts.error} retry={accounts.refresh}/> : <>
      <Card><CardContent><h2 className="section-heading"><BellRing size={18}/>账户余额</h2>{accounts.data?.length ? <section className="notification-account-grid" aria-label="通知资源账户余额">{accounts.data.map(account => <article className="notification-account-card" key={account.id}>
        <header><h3>{account.owner_name}</h3><p className="muted-note">{targetTypeLabel(account.owner_type)} · {account.tenant_name ?? '单位名称未提供'}{!account.enabled && ' · 已停用'}</p></header>
        <dl className="notification-account-balances">
          <div><dt>短信剩余（条）</dt><dd>{account.sms_remaining ?? '未知'}</dd><small>总量 {account.sms_total ?? '未知'} · 已用 {account.sms_used ?? '未知'}</small></div>
          <div><dt>语音剩余（次）</dt><dd>{account.voice_remaining ?? '未知'}</dd><small>总量 {account.voice_total ?? '未知'} · 已用 {account.voice_used ?? '未知'}</small></div>
        </dl>
        <div className="notification-account-footer"><details><summary>账户标识与更新时间</summary><p className="table-sub mono">单位：{account.tenant_id ?? '未提供'}</p><p className="table-sub mono">归属类型：{targetTypeLabel(account.owner_type)}</p><p className="table-sub mono">归属标识：{account.owner_id}</p><p className="table-sub">更新：{account.updated_at ? dateTime(account.updated_at) : '未记录'}</p></details><Button type="button" variant="outline" size="sm" disabled={!account.tenant_id} onClick={() => { setLedgerAccount(account); setLedgerPage(1) }}>流水</Button></div>
      </article>)}</section> : <Empty title="当前读取范围暂无资源账户">在“单价与充值操作”中选择明确目标单位后，可查看并使用该单位的充值功能。</Empty>}</CardContent></Card>
      {ledgerAccount && <Card><CardContent><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><h2 className="section-heading" style={{ margin: 0 }}>资源流水 · {ledgerAccount.owner_name}</h2><Button variant="ghost" size="sm" style={{ marginLeft: 'auto' }} onClick={() => setLedgerAccount(null)}>关闭</Button></div>{ledger.loading ? <Loading/> : ledger.error != null ? <ErrorNotice error={ledger.error} retry={ledger.refresh}/> : ledger.data?.items.length ? <><Table><TableHeader><TableRow><TableHead>时间</TableHead><TableHead>渠道</TableHead><TableHead>类型</TableHead><TableHead>数量</TableHead><TableHead>余额</TableHead><TableHead>来源</TableHead><TableHead>凭证/备注</TableHead><TableHead>操作人</TableHead></TableRow></TableHeader><TableBody>{ledger.data.items.map(item => <TableRow key={item.id}><TableCell className="muted">{item.created_at}</TableCell><TableCell>{item.channel === 'SMS' ? '短信' : '语音'}</TableCell><TableCell>{ledgerKindText(item)}</TableCell><TableCell>{item.quantity}</TableCell><TableCell>{item.balance_after}</TableCell><TableCell>{ledgerSourceText(item)}</TableCell><TableCell>{item.reference ?? '—'}</TableCell><TableCell className="mono">{item.operator ?? '—'}</TableCell></TableRow>)}</TableBody></Table><Pager page={ledger.data.page} size={ledger.data.size} total={ledger.data.total} onChange={setLedgerPage}/></> : <Empty title="暂无资源流水"/>}</CardContent></Card>}
      {canWrite && <details className="secondary-controls"><summary>单价与充值操作</summary><div className="secondary-controls-body">
      <TargetUnitSelect audience="management" permissions={permissions} value={targetUnit} onChange={unit => { setTargetUnit(unit); setOwnerId(''); setPointQuery(''); setPointPage(1) }} disabled={busy || orderBusy || priceBusy}/>
      {targetUnit && <Card><CardContent><h2 className="section-heading"><Coins size={18}/>资源单价</h2>
        <form className="provider-grid" onSubmit={savePricing}>
          <div className="form-stack">
            <Label htmlFor="price-scope">价格适用范围</Label>
            <select id="price-scope" className="native-select" disabled={priceBusy} value={editDefaults ? 'default' : 'unit'} onChange={event => setEditDefaults(event.target.value === 'default')}>
              <option value="unit">{targetUnitName} · 单位覆盖价</option><option value="default">全平台默认价</option>
            </select>
            <Label htmlFor="price-sms">短信单价（分/条）</Label><Input id="price-sms" type="number" min={0} value={smsPrice} onChange={e => setSmsPrice(e.target.value)} placeholder={editDefaults ? '必填' : '继承平台默认价'}/>
            <Label htmlFor="price-voice">语音单价（分/次）</Label><Input id="price-voice" type="number" min={0} value={voicePrice} onChange={e => setVoicePrice(e.target.value)} placeholder={editDefaults ? '必填' : '继承平台默认价'}/>
          </div>
          <div className="form-stack">
            {pricing.error != null ? <ErrorNotice error={pricing.error} retry={pricing.refresh}/> : pricing.data && <p>平台默认：短信 {pricing.data.sms_price_cents ?? '未配置'} 分 · 语音 {pricing.data.voice_price_cents ?? '未配置'} 分</p>}
            {overrides.error != null && <ErrorNotice error={overrides.error} retry={overrides.refresh}/>}
            {!editDefaults && <p className="muted-note">单项留空沿用平台默认价。已生成的订单不重新计价。</p>}
            <Button type="submit" disabled={priceBusy || priceSource.loading || !priceSource.data}>{priceBusy ? '保存中…' : editDefaults ? '保存平台默认价' : '保存单位覆盖价'}</Button>
          </div>
        </form></CardContent></Card>}
      <p className="muted-note">目标单位只影响本次操作，不改变当前读取范围；已有订单查单、确认和资源流水仍使用记录原单位。</p>
      {canWrite && <Card><CardContent><h2 className="section-heading"><Coins size={18}/>平台充值（模拟充值 / 扫码充值）</h2><form id="management-recharge-form" onSubmit={submit}><fieldset className="provider-grid" disabled={rechargeLocked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}><div className="form-stack"><div className="field"><Label htmlFor="resource-owner-type">归属类型</Label><select id="resource-owner-type" className="native-select" value={ownerType} onChange={e => { const next = e.target.value as 'ORGANIZATION'|'PLACE'|'POINT'; setOwnerType(next); setOwnerId('') }}><option value="ORGANIZATION">组织</option><option value="PLACE">位置</option><option value="POINT">安装点</option></select></div>{ownerType === 'PLACE' && <div className="field"><Label htmlFor="resource-place">位置</Label><><select id="resource-place" className="native-select" value={ownerId} disabled={!targetUnit || places.loading || places.error != null} onChange={e => setOwnerId(e.target.value)}><option value="">请明确选择当前操作单位的位置</option>{placeChoices.map(place => <option key={place.id} value={place.id}>{place.label} · {place.id}</option>)}</select><small className="muted-note">{chosenPlace ? `充值位置：${targetUnitName} / ${chosenPlace.label}` : places.loading ? '正在读取当前位置目录…' : '请明确选择目标，不自动默认。'}</small>{places.error != null && <ErrorNotice error={places.error} retry={places.refresh}/>}</></div>}{ownerType === 'POINT' && <div className="field"><Label htmlFor="resource-point">安装点</Label><><Input aria-label="搜索充值安装点" placeholder="按安装位置搜索" value={pointQuery} onChange={e => { setPointQuery(e.target.value); setPointPage(1); setOwnerId('') }}/><select id="resource-point" className="native-select" value={ownerId} disabled={!targetUnit || points.loading || points.error != null} onChange={e => setOwnerId(e.target.value)}><option value="">请明确选择当前操作单位的安装点</option>{pointChoices.map(point => <option key={point.id} value={point.id}>{point.label} · {point.id}</option>)}</select>{points.data && points.data.total > points.data.size && <Pager page={pointPage} size={points.data.size} total={points.data.total} onChange={page => { setOwnerId(''); setPointPage(page) }}/> }<small className="muted-note">{chosenPoint ? `安装位置：${targetUnitName} / ${chosenPoint.label}` : points.loading ? '正在读取当前安装点目录…' : '请明确选择安装点，不按设备或位置节点替代。'}</small>{points.error != null && <ErrorNotice error={points.error} retry={points.refresh}/>}</></div>}<div className="field"><Label htmlFor="resource-channel">资源类型</Label><select id="resource-channel" className="native-select" value={channel} onChange={e => setChannel(e.target.value as 'SMS'|'VOICE')}><option value="SMS">短信</option><option value="VOICE">语音</option></select></div></div><div className="form-stack"><div className="field"><Label htmlFor="resource-quantity">{channel === 'SMS' ? '短信条数' : '语音次数'}</Label><Input id="resource-quantity" type="number" min={1} max={1000000} value={quantity} onChange={e => setQuantity(e.target.value)} placeholder="请输入充值次数"/><small className="muted-note">当前单价 {unitPrice == null ? '未配置' : `${unitPrice} 分/${channel === 'SMS' ? '条' : '次'}`} · 对应金额 {estimatedAmount == null ? '—' : `${(estimatedAmount / 100).toFixed(2)} 元（模拟充值不计入实收）`}</small></div><div className="field"><Label htmlFor="resource-reference">凭证 / 备注</Label><Input id="resource-reference" value={reference} onChange={e => setReference(e.target.value)} maxLength={200}/></div>{error && <div role="alert" className="notice danger-note">{error}</div>}{notice && <div role="status" className="notice success-note">{notice}</div>}<div className="notification-actions"><Button type="button" variant="outline" disabled={busy || orderBusy || !ownerReady} onClick={preview}>核算预览</Button><Button type="button" variant="outline" disabled={busy || orderBusy || !ownerReady} onClick={createOrder}>{orderBusy ? '生成中…' : '生成微信二维码'}</Button><Button type="submit" disabled={busy || orderBusy}>{busy ? '提交中…' : '模拟充值'}</Button></div></div></fieldset></form></CardContent></Card>}
      </div></details>}
      <details className="secondary-controls"><summary>充值记录</summary><div className="secondary-controls-body">
      <Card><CardContent><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><h2 className="section-heading" style={{ margin: 0 }}>充值记录列表</h2><Button variant="ghost" size="sm" style={{ marginLeft: 'auto' }} onClick={orders.refresh}>刷新</Button></div><div className="notice">同一列表包含平台扫码充值、模拟充值和用户扫码充值；记录只按发起端显示「用户充值 / 平台充值」。微信回调成功后自动入账，待处理订单也可由有权限人员人工确认。</div>{orders.loading ? <Loading/> : orders.error != null ? <ErrorNotice error={orders.error} retry={orders.refresh}/> : orders.data?.items.length ? <><Table><TableHeader><TableRow><TableHead>创建时间</TableHead><TableHead>充值来源</TableHead><TableHead>发起账号</TableHead><TableHead>充值目标</TableHead><TableHead>渠道 / 数量</TableHead><TableHead>对应金额</TableHead><TableHead>状态 / 到账</TableHead><TableHead>备注</TableHead><TableHead>操作</TableHead></TableRow></TableHeader><TableBody>{orders.data.items.map(order => { const managed = order as ManagedOrder; const simulated = order.recharge_kind === 'SIMULATED' || order.payment_evidence === 'SIMULATED'; return <TableRow key={order.id}><TableCell className="muted">{order.created_at}<div className="table-sub mono">{order.id}</div></TableCell><TableCell>{rechargeSourceLabel(order.recharge_source)}</TableCell><TableCell>{initiatorText(order)}</TableCell><TableCell>{rechargeTargetText(order)}</TableCell><TableCell>{order.channel === 'SMS' ? '短信' : '语音'} {order.quantity} {order.channel === 'SMS' ? '条' : '次'}</TableCell><TableCell>{(order.amount_cents / 100).toFixed(2)} 元{simulated && <div className="table-sub">模拟对应金额，不计入实收</div>}</TableCell><TableCell>{orderStateText(managed)}{managed.close_state && <div className="table-sub mono">关单 {managed.close_state}</div>}{managed.query_state && <div className="table-sub mono">查单 {managed.query_state}</div>}<div className="table-sub">{managed.expires_at ? `有效期至 ${dateTime(managed.expires_at)}` : '未设业务有效期'} · {order.paid_at ? `到账 ${dateTime(order.paid_at)}` : '未到账'}</div></TableCell><TableCell>{order.reference ?? '—'}</TableCell><TableCell><div className="notification-actions">{!simulated && order.out_trade_no && <Button size="sm" variant="outline" disabled={!paymentWrite || actionBusy} onClick={() => { setActionOrder(managed); setActionKind('query'); setLastAction(null) }}>查单</Button>}{!simulated && order.status === 'PENDING' && order.out_trade_no && <Button size="sm" variant="outline" disabled={!paymentWrite || actionBusy} onClick={() => { setActionOrder(managed); setActionKind('close'); setLastAction(null) }}>关单</Button>}{!simulated && order.status === 'PENDING' && canWrite && <Button size="sm" onClick={() => setConfirming(order)}>确认到账</Button>}{simulated && <span className="muted">已到账</span>}{!simulated && !order.out_trade_no && <span className="muted">—</span>}</div></TableCell></TableRow> })}</TableBody></Table><Pager page={orders.data.page} size={orders.data.size} total={orders.data.total} onChange={setOrdersPage}/></> : <Empty title="暂无充值记录"/>}{confirming && <form className="form-stack" onSubmit={confirmOrder} style={{ marginTop: 16 }}><div className="notice">人工确认订单 {confirming.id} 已线下到账，确认后立即写入资源账户和流水。此操作只记录人工确认，不生成微信支付凭据；重复确认不会重复入账。</div><div className="field"><Label>到账凭证/备注</Label><Input value={confirmReference} onChange={e => setConfirmReference(e.target.value)} maxLength={200}/></div><div style={{ display: 'flex', gap: 8 }}><Button type="button" variant="outline" onClick={() => setConfirming(null)}>取消</Button><Button type="submit">确认到账</Button></div></form>}{actionOrder && <form className="form-stack" onSubmit={runOrderAction} style={{ marginTop: 16 }}><div className="notice">对订单 {actionOrder.id} 执行{actionKind === 'query' ? '微信查单' : '微信关单'}。查单会校验微信响应签名、商户身份、商户订单号与金额后才可能入账；关单只关闭商户侧订单，不代表退款。结果未确认时订单保持待处理并记录 UNKNOWN。</div><div style={{ display: 'flex', gap: 8 }}><Button type="button" variant="outline" onClick={() => { setActionOrder(null); setLastAction(null) }}>取消</Button><Button type="submit" disabled={actionBusy}>{actionBusy ? '处理中…' : actionKind === 'query' ? '确认查单' : '确认关单'}</Button></div>{lastAction && <div className="notice success-note" role="status">{lastAction.outcome} · {lastAction.message}</div>}</form>}</CardContent></Card>
      </div></details>
      <details className="secondary-controls"><summary>厂商受理记录</summary><div className="secondary-controls-body">
      <Card><CardContent>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><h2 className="section-heading" style={{ margin: 0 }}>真实厂商发送尝试</h2><Button variant="ghost" size="sm" style={{ marginLeft: 'auto' }} onClick={attempts.refresh}>刷新</Button></div>
        <div className="notice">SENT 仅表示厂商受理，不代表送达；UNKNOWN 不会自动重发或退回资源。</div>
        {attempts.loading ? <Loading/> : attempts.error != null ? <ErrorNotice error={attempts.error} retry={attempts.refresh}/> : attempts.data?.items.length ? <>
          <Table><TableHeader><TableRow><TableHead>时间</TableHead><TableHead>事件</TableHead><TableHead>来源记录</TableHead><TableHead>联系人</TableHead><TableHead>渠道</TableHead><TableHead>尝试</TableHead><TableHead>状态</TableHead><TableHead>厂商码</TableHead><TableHead>回执 ID</TableHead></TableRow></TableHeader>
            <TableBody>{attempts.data.items.map(item => <TableRow key={item.id}><TableCell className="muted">{item.created_at}</TableCell><TableCell>{item.event_kind === 'FAULT' ? '设备故障' : '火警'}</TableCell><TableCell><span>{item.source_kind === 'RAW_FAULT' ? '设备上报' : item.source_kind === 'LEGACY_FAULT' ? '旧平台故障' : '报警记录'}</span><div className="table-sub mono">{item.source_id}</div></TableCell><TableCell className="mono">{item.contact_id}</TableCell><TableCell>{item.channel === 'SMS' ? '短信' : '语音'}</TableCell><TableCell>{item.attempt_no}</TableCell><TableCell>{item.status}</TableCell><TableCell>{item.provider_code ?? '—'}</TableCell><TableCell className="mono">{item.provider_id ?? '—'}</TableCell></TableRow>)}</TableBody>
          </Table><Pager page={attempts.data.page} size={attempts.data.size} total={attempts.data.total} onChange={setAttemptsPage}/>
        </> : <Empty title="暂无真实发送尝试"/>}
      </CardContent></Card>
      </div></details>
      {createdOrder && <Card><CardContent><h2 className="section-heading" id="management-wechat-order">平台扫码充值订单</h2>{createdOrder.code_url ? <div className="payment-qr"><QRCodeSVG value={createdOrder.code_url} size={220}/><p>订单号 {createdOrder.id} · 来源 {rechargeSourceLabel(createdOrder.recharge_source ?? 'PLATFORM')} · 金额 {(createdOrder.amount_cents / 100).toFixed(2)} 元</p><p>客户使用微信扫码支付；支付成功后自动入账。</p></div> : <div className="notice">订单 {createdOrder.id} 已创建，但微信支付未配置或下单失败。</div>}</CardContent></Card>}
      {notice && <div role="status" className="notice success-note">{notice}</div>}{error && <div role="alert" className="notice danger-note">{error}</div>}
    </>}
  </>
}
