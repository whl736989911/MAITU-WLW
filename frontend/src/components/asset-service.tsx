import { useState, type FormEvent } from 'react'
import { ApiError, request, scopeQuery } from '@/lib/api'
import { beginWriteIntent, clearWriteIntent, markWriteIntentUnknown, useWriteIntent } from '@/lib/write-intent'
import { dateTime } from '@/lib/format'
import { useSession } from '@/lib/store'
import type { Device, Paginated } from '@/lib/types'
import { useResource } from '@/lib/use-resource'
import { maintenanceKinds, type MaintenanceRecordEntry } from '@/lib/maintenance-records'
import { useObjectRevision } from '@/lib/object-events'
import { MaintenancePhotos } from './maintenance-photos'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Empty, ErrorNotice, Loading, Pager, RefreshButton } from './common'
import { useMutationAction } from './identity-common'

const reasons = { EXPIRED: '已到寿命截止日', EXPIRING: '30 天内达到寿命', REPAIR: '维修中', DUE: '维护已到期', UPCOMING: '7 天内需维护', ACCEPT: '待接入验收', INSTALL: '待补安装资料', UNACTIVATED: '未激活' }
type Attention = { id: string; name: string; serial: string; tenant_name: string; tenant_id: string; reason: keyof typeof reasons; next_check: string; expires_on: string }
export function AssetAttention({ tenantId, inspect }: { tenantId?: string; inspect: (device: string, tenant: string) => void }) {
  const [page, setPage] = useState(1)
  const { scopeTenantIds, scopePlaceIds } = useSession()
  const url = scopeQuery(`/management/asset-attention?page=${page}`, tenantId ? [tenantId] : scopeTenantIds, tenantId ? [] : scopePlaceIds)
  const list = useResource(url, signal => request<Paginated<Attention>>(url, { signal }))
  return <section className="service-list"><div className="filter-row"><strong>设备跟进 {list.data && `· ${list.data.total} 台`}</strong><RefreshButton onClick={list.refresh}/></div>
    {list.loading ? <Loading/> : list.error != null ? <ErrorNotice error={list.error} retry={list.refresh}/> : list.data && <>
      {list.data.items.map(row => <button key={row.id} className="service-line" onClick={() => inspect(row.id, row.tenant_id)}>
        <strong>{row.name} · {row.serial}</strong><span>{row.tenant_name}</span><span>{reasons[row.reason]}</span><b>设备档案 ›</b>
      </button>)}
      {!list.data.total && <Empty title="当前范围无设备待跟进"/>}
      {list.data.total > 10 && <Pager {...list.data} onChange={setPage}/>}
    </>}
  </section>
}

export function AssetOrigin({ tenantId, deviceId }: { tenantId: string; deviceId: string }) {
  const origin = useResource(`origin:${tenantId}:${deviceId}`, signal => request<{
    manufacturer: string | null; drivers: string[]; bound_source: boolean; earliest_legacy_event: string | null
  }>(`/management/devices/${encodeURIComponent(deviceId)}/asset-origin`, { signal, tenantScoped: true, tenantId }))
  const info = origin.data
  if (origin.loading) return <Loading/>
  if (origin.error != null) return <ErrorNotice error={origin.error} retry={origin.refresh}/>
  if (!info) return null
  const drivers = info.drivers.map(key => key === 'HIKVISION_FIRECLOUD' ? '海康消防云' : key === 'LEGACY_REALTIME' ? '旧烟感直连' : key)
  if (info.bound_source) drivers.push('通用接入来源')
  return <section className="service-list">
    <strong>接入档案</strong><p>产品厂商：{info.manufacturer || '未登记'} · 当前绑定：{drivers.join('、') || '无可核实绑定'}</p>
    {info.earliest_legacy_event && <p>本次归属下留存的最早旧来源事件：{dateTime(info.earliest_legacy_event)}（不等同首次激活）</p>}
  </section>
}

const actions = { INSTALL: '登记安装与计划', ACCEPT: '接入验收', REPAIR: '登记维修', SERVICE: '登记维护完成' }
type Action = keyof typeof actions
type Service = { revision: number; action: Action; phase: 'PENDING' | 'ACTIVE' | 'REPAIR'; recorded_at: string; installed_on: string; installer: string; interval_days: number; expires_on: string; next_check: string; accepted_report?: string; note: string }
export function AssetService({ device, tenantId }: { device: Device; tenantId: string }) {
  const canWrite = useSession(s => s.permissions.includes('maintenance:write'))
  const [page, setPage] = useState(1)
  const [mode, setMode] = useState<Action>()
  const url = `/management/devices/${encodeURIComponent(device.id)}/service-history`
  const history = useResource(`${tenantId}:${url}:${page}`, signal => request<Service[]>(`${url}?page=${page}`, { signal, tenantScoped: true, tenantId }))
  const current = history.data?.[0]
  const operation = useMutationAction()
  const intentScope = `${tenantId}:${url}`
  const pending = useWriteIntent(intentScope)
  function submit(payload: unknown, label: string) {
    const intent = beginWriteIntent(intentScope, payload, label)
    void operation.run(async (_, signal) => {
      try {
        const result = await request<Service>(url, { method: 'POST', tenantScoped: true, tenantId, signal,
          headers: { 'Idempotency-Key': intent.key }, body: JSON.stringify(intent.payload) })
        if (!Number.isSafeInteger(result?.revision)) throw new Error('履历保存结果未确认')
        clearWriteIntent(intentScope, intent.key)
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) clearWriteIntent(intentScope, intent.key)
        else markWriteIntentUnknown(intentScope, intent.key)
        throw error
      }
    }, () => { setMode(undefined); operation.touch(); history.refresh() })
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const body = { action: mode, revision: current?.revision ?? 0, device_revision: device.revision,
      installed_on: form.get('installed') ?? current?.installed_on, installer: form.get('installer') ?? current?.installer,
      interval_days: Number(form.get('days') ?? current?.interval_days), expires_on: form.get('expires') ?? current?.expires_on, note: form.get('note') }
    if (mode) submit(body, actions[mode])
  }
  if (pending) return <section className="service-list">
    <p>{pending.label} · {device.device_eui} · {operation.busy ? '正在保存' : '保存结果未确认，请沿用原请求核对。'}</p>
    {operation.error != null && <ErrorNotice error={operation.error}/>}
    {!operation.busy && canWrite && <Button onClick={() => submit(pending.payload, pending.label)}>按原请求核对</Button>}
  </section>
  if (history.loading) return <Loading/>
  if (history.error != null) return <ErrorNotice error={history.error} retry={history.refresh}/>
  return <section className="service-list"><strong>安装与维护 · {device.name} · {device.device_eui}</strong>
    {page === 1 && <>{current ? <>
      <p>资产阶段：{current.phase === 'REPAIR' ? '维修中' : current.phase === 'ACTIVE' ? '已验收服役' : device.last_message_at ? '待验收' : '待接入'} · 安装于 {current.installed_on} · {current.installer}</p>
      <p>每 {current.interval_days} 天维护 · 下次 {current.next_check} · 寿命截止 {current.expires_on}</p>
      {current.accepted_report && <p>上次验收依据：{dateTime(current.accepted_report)} 的有效上报</p>}
    </> : <p>尚未登记安装日期和维护计划。{device.last_message_at ? '已有上报，尚未验收。' : '未取得有效上报。'}</p>}
    <p className="muted-note">本地资产阶段不改变设备运行、故障、工单或通知状态。维修完工后需重新验收。</p>
    {canWrite && !mode && <div className="filter-row">{(Object.keys(actions) as Action[]).filter(key => key === 'INSTALL' || current && (key === 'ACCEPT' ? current.phase === 'PENDING' : key === 'REPAIR' ? current.phase !== 'REPAIR' : true)).map(key =>
      <Button key={key} variant="outline" disabled={key === 'ACCEPT' && !device.last_message_at} onClick={() => { operation.touch(); setMode(key) }}>{actions[key]}</Button>)}</div>}
    {canWrite && mode && <form className="form-stack" onSubmit={save} onChange={operation.touch}>
      <fieldset className="form-stack" disabled={operation.busy || operation.conflict}><legend>{actions[mode]}</legend>
        {mode === 'INSTALL' && <>
          <label>安装日期<Input required type="date" name="installed" defaultValue={current?.installed_on}/></label>
          <label>安装人<Input required name="installer" maxLength={100} defaultValue={current?.installer}/></label>
          <label>维护周期（天）<Input required type="number" min={1} max={3650} name="days" defaultValue={current?.interval_days}/></label>
          <label>寿命截止日<Input required type="date" name="expires" defaultValue={current?.expires_on}/></label>
        </>}
        {mode === 'ACCEPT' && <p>最近有效上报：{dateTime(device.last_message_at)}。请核实安装位置和现场测试结果。</p>}
        <label>操作说明<Input required name="note" maxLength={500}/></label>
        <Button type="submit">{operation.busy ? '保存中…' : `确认${actions[mode]}`}</Button>
      </fieldset>
      {operation.error != null && <ErrorNotice error={operation.error}/>}
      <Button variant="outline" disabled={operation.busy} onClick={() => { setMode(undefined); operation.touch(); history.refresh() }}>取消并重新读取</Button>
    </form>}</>}
    {history.data?.map(entry => <div key={entry.revision} className="service-line"><strong>{actions[entry.action]}</strong><span>{dateTime(entry.recorded_at)}</span><span>{entry.note}</span></div>)}
    {!mode && <div className="filter-row">{page > 1 && <Button variant="outline" onClick={() => setPage(page - 1)}>较新记录</Button>}{history.data?.at(-1)?.revision && history.data.at(-1)!.revision > 1 && <Button variant="outline" onClick={() => setPage(page + 1)}>更早记录</Button>}</div>}
  </section>
}

export function MaintenanceHistory({ tenantId, deviceId }: { tenantId: string; deviceId?: string }) {
  const [page, setPage] = useState(1)
  const url = scopeQuery(`/management/maintenance/records?page=${page}${deviceId ? `&deviceId=${encodeURIComponent(deviceId)}` : ''}`, [tenantId], [])
  const revision = useObjectRevision('devices')
  const list = useResource(`${revision}:${url}`, signal => request<Paginated<MaintenanceRecordEntry>>(url, { signal }))
  return <section className="service-list"><strong>现场维护与变更</strong>
    {list.loading ? <Loading/> : list.error != null ? <ErrorNotice error={list.error} retry={list.refresh}/> : list.data && <>
      {list.data.items.map(row => <div key={row.id} className="service-line"><strong>{maintenanceKinds[row.kind]} · {row.device_name}</strong>
        <span>{row.location_address && row.location_address + ' · '}{row.serial}{row.next_serial && ` → ${row.next_serial}`}</span>
        <span>{row.reason_name || row.items?.map(item => item.name).join('、')} {row.note}</span>
        {row.actual_at && <span>实际维护：{dateTime(row.actual_at)}</span>}
        <span>{row.actor_name || row.username || '操作人不可见'} · 提交于 {dateTime(row.occurred_at)}</span>
        <MaintenancePhotos audience="management" recordId={row.id} photos={row.photos}/>
      </div>)}
      {!list.data.total && <Empty title="暂无维护记录"/>}<Pager {...list.data} onChange={setPage}/>
    </>}
  </section>
}
