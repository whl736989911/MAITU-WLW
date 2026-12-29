import { useEffect, useRef, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { Modal } from 'antd'
import { queryAnomalies } from '@/lib/duty-api'
import { Empty, ErrorNotice, Loading, PageHeading, Pager } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { request, scopeQuery } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { MaintenancePhotos } from '@/components/maintenance-photos'
import { maintenanceKinds as kinds, readMaintenanceItems, readMaintenancePhotos, type MaintenanceRecordEntry } from '@/lib/maintenance-records'
import type { Paginated } from '@/lib/types'

const initial = { from: '', to: '', username: '', serial: '', kind: '' }
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium', hour12: false })
interface LinkedAnomaly {
  id: string; type_key: string; type_label: string; origin: 'REPORTED' | 'RULE'
  first_at: string | null; latest_at: string | null; recovered: boolean; recovered_at: string | null
}
interface Entry extends MaintenanceRecordEntry {
  anomalies?: LinkedAnomaly[]
}

function LinkAnomalies({ row, close, saved }: { row: Entry; close: () => void; saved: () => void }) {
  const [device, setDevice] = useState(row.device_id)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const choices = useResource(JSON.stringify([row.id, device, page]), signal =>
    queryAnomalies(page, { device_id: device, mode: 'EXISTS' }, signal, row.tenant_id))
  const data = choices.data
  async function save() {
    if (pending.current || !selected.length || !confirming) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true); setError(undefined)
    try {
      const result = await request<{ record_id: string; anomaly_ids: string[] }>(
        scopeQuery('/management/maintenance/records/' + encodeURIComponent(row.id) + '/anomalies', [row.tenant_id], []), {
          method: 'POST', tenantScoped: true, tenantId: row.tenant_id, signal: controller.signal,
          body: JSON.stringify({ anomaly_ids: selected }),
        })
      if (result.record_id !== row.id || !selected.every(id => result.anomaly_ids.includes(id))) throw new Error('关联结果未确认，请刷新记录核对。')
      if (!controller.signal.aborted) saved()
    } catch (cause) { if (!controller.signal.aborted) setError(cause) }
    finally { pending.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  return <Modal open title="关联设备异常" onCancel={close} closable={!busy} keyboard={!busy} mask={{ closable: !busy }} footer={null}>
    <p>{row.tenant_name} · {row.serial}{row.next_serial && ' → ' + row.next_serial} · {time.format(new Date(row.occurred_at))}</p>
    <p>关联只补充维护记录，不会清除异常。已关联项不可重复选择。</p>
    {row.next_device_id && <label>选择设备<select className="native-select" disabled={confirming} value={device} onChange={e => { setDevice(e.target.value); setPage(1); setSelected([]) }}>
      <option value={row.device_id}>原设备 · {row.serial}</option><option value={row.next_device_id}>新设备 · {row.next_serial}</option>
    </select></label>}
    {choices.loading ? <Loading/> : choices.error != null ? <ErrorNotice error={choices.error} retry={choices.refresh}/> : !data?.total ? <Empty title="没有可关联的异常"/> : <>
      {data.items.map(item => {
        const linked = row.anomalies?.some(link => link.id === item.id)
        const checked = selected.includes(item.id)
        if (confirming && !checked) return null
        return <label className="field" key={item.id}><span><input type="checkbox" checked={linked || checked}
          disabled={linked || confirming || item.tenant_id !== row.tenant_id || item.device_id !== device}
          onChange={() => setSelected(checked ? selected.filter(id => id !== item.id) : [...selected, item.id])}/>
          {' '}{item.type_label} · {item.first_at ? time.format(new Date(item.first_at)) : '首次时间未知'} · {item.recovered ? '已恢复' : '未恢复'}{linked && '（已关联）'}</span></label>
      })}
      {!confirming && <Pager page={data.page} size={data.size} total={data.total} onChange={next => { setSelected([]); setPage(next) }}/>}
      {error != null && <ErrorNotice error={error}/>}
      <div className="version-actions">
        {confirming ? <><Button disabled={busy} onClick={() => void save()}>确认关联 {selected.length} 项</Button><Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>返回修改</Button></>
          : <Button disabled={!selected.length} onClick={() => setConfirming(true)}>核对本页选择（{selected.length}）</Button>}
      </div>
    </>}
  </Modal>
}

export default function MaintenanceRecords() {
  const s = useSession()
  if (!s.scopeInitialized) return <Loading/>
  if (!s.scopeTenantIds.length && !s.scopePlaceIds.length) return <Empty title="请先选择单位或位置"/>
  return <Records key={JSON.stringify([s.generation, s.scopeTenantIds, s.scopePlaceIds, s.permissions])}/>
}

export function Records({ point }: { point?: { id: string; tenant_id: string } }) {
  const session = useSession()
  const [page, setPage] = useState(1)
  const [expanded, setExpanded] = useState(false)
  const [linkTarget, setLinkTarget] = useState<Entry>()
  const canLink = session.permissions.includes('maintenance:write') && session.permissions.includes('maintenance:read') && session.permissions.includes('device:read')
  const [draft, setDraft] = useState(initial)
  const [filters, setFilters] = useState(initial)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<unknown>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(filters)) {
    if (value.trim()) params.set(name, name === 'from' || name === 'to' ? `${value}+08:00` : value.trim())
  }
  if (point) params.set('point_id', point.id)
  const path = (suffix: string) => scopeQuery(`/management/maintenance/records${suffix}?${params}`, point ? [point.tenant_id] : session.scopeTenantIds, point ? [] : session.scopePlaceIds)
  const url = `${path('')}&page=${page}`
  const records = useResource(url, signal => request<Paginated<Entry>>(url, { signal }))
  const data = records.data
  const dirty = draft !== filters
  const invalid = !!draft.from && !!draft.to && draft.from >= draft.to
  function apply(value: typeof initial) { setPage(1); setDraft(value); setFilters(value); setError(undefined); setExpanded(false) }
  async function download() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setExporting(true); setError(undefined)
    const active = () => !controller.signal.aborted && useSession.getState().authGeneration === session.authGeneration
    try {
      const response = await fetch(`/api${path('/export')}`, { signal: controller.signal, headers: { Authorization: `Bearer ${session.token}` }, cache: 'no-store', credentials: 'omit', redirect: 'error' })
      if (!active()) return
      if (response.status === 401) { useSession.getState().clear('登录已失效，请重新登录。'); return }
      if (!response.ok || !response.headers.get('content-type')?.startsWith('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) throw new Error('导出失败，请检查权限及筛选范围。单次最多导出 10000 条。')
      const blob = await response.blob()
      if (!active()) return
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob); link.download = '维护记录.xlsx'; link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch (e) { if (active()) setError(e) }
    finally { pending.current = null; if (active()) setExporting(false) }
  }
  return <section className="field-log">
    <PageHeading eyebrow="现场维护" title="维护记录" description="按操作时间倒序展示，时间均为北京时间。账号按用户目录权限显示。">
      <Button variant="outline" onClick={records.refresh}><RefreshCw/>刷新</Button>
      {session.permissions.includes('exports:read') && <Button disabled={exporting || dirty || !data?.total || records.loading || !!records.error} onClick={() => void download()}><Download/>{exporting ? '导出中…' : '导出 Excel'}</Button>}
    </PageHeading>
    <Button className="log-toggle" variant="outline" aria-expanded={expanded} aria-controls="log-filters" onClick={() => setExpanded(!expanded)}>
      {expanded ? '收起筛选' : `筛选记录${Object.values(filters).some(Boolean) ? ' · 已筛选' : ''}`}
    </Button>
    <form id="log-filters" className="log-filters" data-expanded={expanded} onSubmit={e => { e.preventDefault(); if (!invalid) apply(draft) }}>
      <label className="field">操作账号<Input value={draft.username} onChange={e => setDraft({ ...draft, username: e.target.value })}/></label>
      <label className="field">设备编号<Input placeholder="原编号或新编号" value={draft.serial} onChange={e => setDraft({ ...draft, serial: e.target.value })}/></label>
      <label className="field">操作类型<select className="native-select" value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value })}><option value="">全部操作</option>{Object.entries(kinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
      <label className="field">开始时间<Input type="datetime-local" value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })}/></label>
      <label className="field">结束时间（不含）<Input type="datetime-local" value={draft.to} onChange={e => setDraft({ ...draft, to: e.target.value })}/></label>
      <div><Button type="submit" disabled={invalid || exporting}>查询</Button><Button type="button" variant="ghost" disabled={exporting} onClick={() => apply(initial)}>重置</Button></div>
    </form>
    {invalid ? <p role="alert">结束时间须晚于开始时间。</p> : dirty && <p role="status">点击查询应用筛选条件后再导出。</p>}
    {error != null && <ErrorNotice error={error}/>}
    {records.loading ? <Loading/> : records.error != null ? <ErrorNotice error={records.error} retry={records.refresh}/> : !data?.total ? <Empty title="当前范围暂无匹配的维护记录"/> : <>
      <div className="log-list">
        <div className="log-row log-head"><span>操作类型</span><span>设备 / 编号</span><span>单位 / 位置</span><span>操作账号 / 时间</span><span>说明</span></div>
        {data.items.map(row => {
          const items = readMaintenanceItems(row.items)
          const photos = readMaintenancePhotos(row.photos)
          return <article className="log-row" key={row.id}>
            <strong>{kinds[row.kind]}</strong>
            <div>{row.device_name}<b>{row.serial || '未关联设备'}{row.next_serial && ` → ${row.next_serial}`}</b></div>
            <div>{row.tenant_name}<small>{row.place_name || '位置未记录'}</small>{row.location_address && <small>{row.location_address}</small>}</div>
            <div>{row.username || '账号不可见'}{row.actor_name && row.actor_name !== row.username && <small>操作人快照：{row.actor_name}</small>}
              <small>{row.kind === 'MAINTENANCE' ? '提交时间' : '操作时间'}：{time.format(new Date(row.occurred_at))}</small>
              {row.actual_at && <small>实际维护时间：{time.format(new Date(row.actual_at))}</small>}</div>
            <div>
              {row.kind === 'MAINTENANCE' && <span>维护内容：{items.length ? items.map(item => item.name).join('、') : '（未记录选项）'}</span>}
              {row.reason_name && <small>更换原因：{row.reason_name}</small>}
              {row.note && <small>备注：{row.note}</small>}
              {!row.note && row.kind !== 'MAINTENANCE' && <span>—</span>}
              {row.event_id && <small>故障事件：{row.event_id}</small>}
              {row.anomalies?.map(anomaly => <small key={anomaly.id}>关联异常：{anomaly.type_label} · {anomaly.origin === 'RULE' ? '规则判断' : '设备上报'} · {anomaly.first_at ? time.format(new Date(anomaly.first_at)) : '首次时间未知'} · {anomaly.recovered ? (anomaly.recovered_at ? `已恢复 ${time.format(new Date(anomaly.recovered_at))}` : '已恢复，时间未知') : '当前异常'}（维护记录不清除异常）</small>)}
              <MaintenancePhotos audience="management" recordId={row.id} photos={photos}/>
              {canLink && <Button variant="outline" size="sm" onClick={() => setLinkTarget(row)}>关联异常</Button>}
            </div>
          </article>
        })}
      </div>
      <Pager page={data.page} total={data.total} size={data.size} onChange={setPage}/>
    </>}
    {canLink && linkTarget && <LinkAnomalies key={linkTarget.id} row={linkTarget} close={() => setLinkTarget(undefined)} saved={() => { setLinkTarget(undefined); records.refresh() }}/>}
  </section>
}
