import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ChevronRight, ScanLine } from 'lucide-react'
import { request } from '@/lib/api'
import { dateTime, statusLabel } from '@/lib/format'
import { useSession } from '@/lib/store'
import type { Device, Paginated, ScopeUnit } from '@/lib/types'
import { placePath } from '@/lib/place-tree'
import { useMaintenanceDrafts } from '@/lib/maintenance-draft'
import { DeviceAssignmentsPanel } from './device-assignments'
import { ReplacementQueue } from './device-replacement'
import { FieldHistory } from './field-history'
import { FieldRegistration } from './field-registration'
import { fieldRegistrationStorage } from '@/lib/field-registration'
import { useResource } from '@/lib/use-resource'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import { Button } from './ui/button'
import { PersonalDetails } from './personal-details'
import { Input } from './ui/input'

type Detector = new () => { detect(frame: HTMLVideoElement): Promise<{ rawValue: string }[]> }
const Scanner = (window as Window & { BarcodeDetector?: Detector }).BarcodeDetector

function Camera({ detector: Reader, onCode }: { detector: Detector; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  const accept = useEffectEvent(onCode)
  useEffect(() => {
    let closed = false, timer: number | undefined, stream: MediaStream | undefined
    function stop() { stream?.getTracks().forEach(track => track.stop()) }
    async function scan() {
      try {
        const detector = new Reader()
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } })
        if (closed || !video.current) return stop()
        video.current.srcObject = stream
        await video.current.play()
        async function frame() {
          if (closed || !video.current) return
          try {
            const codes = await detector.detect(video.current)
            if (closed) return
            if (codes.length > 1 || (codes.length === 1 && !/^[!-~]{1,64}$/.test(codes[0].rawValue))) {
              stop(); setFailed(true); return
            }
            if (codes.length === 1) { stop(); accept(codes[0].rawValue); return }
            timer = window.setTimeout(frame, 220)
          } catch { stop(); if (!closed) setFailed(true) }
        }
        void frame()
      } catch { stop(); if (!closed) setFailed(true) }
    }
    void scan()
    return () => { closed = true; window.clearTimeout(timer); stop() }
  }, [Reader])
  return failed ? <p role="alert">无法确认唯一设备编号，请重新扫码或手动输入。</p> : <video ref={video} muted playsInline aria-label="对准设备条码"/>
}

function DeviceInfo({ device }: { device: Device }) {
  return <><strong>{device.name || '未命名设备'}</strong><span>{device.device_eui || '编号未知'}</span>
    <span>{device.tenant_name || '单位未知'} · {device.place_name || device.address || '位置未知'}</span></>
}

function lastScope(key: string) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    if (typeof value?.tenant === 'string' && typeof value?.place === 'string') return { tenant: String(value.tenant), place: String(value.place) }
  } catch { /* Storage is optional for read filters. */ }
  return { tenant: '', place: '' }
}

function RegistrationQueue({ actor, open }: { actor: string; open: (id: string | null) => void }) {
  const [items] = useState(() => {
    try { return fieldRegistrationStorage.listLocal('field', actor) }
    catch { return null }
  })
  if (!items) return <p role="alert">无法读取本机登记记录，请检查存储权限。</p>
  if (!items.length) return null
  return <section aria-label="本机待处理登记">
    {items.map(item => <Button key={item.scope} variant="outline" onClick={() => open(item.deviceId)}>
      {item.pending ? '继续登记单' : item.request ? '核对登记请求' : '继续登记草稿'} · {item.pending?.serial || item.request?.serial || item.draft?.serial || '未填编号'}
    </Button>)}
  </section>
}

export function FieldWorkspace({ onLogout, onChangePassword }: { onLogout: () => void; onChangePassword: () => void }) {
  const { audience, permissions, user } = useSession()
  const [selection, setSelection] = useState<string | null>(null)
  const [query, setQuery] = useState({ page: 1, keyword: '' })
  const [draft, setDraft] = useState('')
  const [scanning, setScanning] = useState(false)
  const [personal, setPersonal] = useState(false)
  const allowed = audience !== 'management' && user?.user_type === 'PLATFORM' && permissions.includes('device:read')
  const operator = allowed && audience === 'field' && permissions.includes('device:write')
  const drafts = useMaintenanceDrafts('field', operator && permissions.includes('maintenance:write') ? user.id : null)
  const [resume, setResume] = useState<'replace' | 'maintain' | 'register'>()
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState('')
  const [version, setVersion] = useState(0)
  const scopeKey = `fire.field.scope:${user?.id}`
  const [scope, setScope] = useState(() => lastScope(scopeKey))
  const units = useResource(`field-scope:${user?.id}`, signal => request<ScopeUnit[]>('/field/scope-tree', { signal }), operator)
  const unit = units.data?.find(row => row.id === scope.tenant)
  const place = unit?.places.find(row => row.id === scope.place)
  const stale = operator && !!scope.tenant && (!unit || (!!scope.place && !place))
  const params = new URLSearchParams()
  if (unit) params.set('tenant_id', unit.id)
  if (place) params.set('place_id', place.id)
  const filter = params.size ? `&${params}` : ''
  function changeScope(tenant: string, place: string) {
    setScope({ tenant, place }); setQuery({ ...query, page: 1 })
    try { localStorage.setItem(scopeKey, JSON.stringify({ tenant, place })) } catch { setNotice('当前浏览器未保存筛选。') }
  }
  const base = `/${audience}/lookup/devices`
  const path = `${base}?${new URLSearchParams({ page: String(query.page), size: '20', keyword: query.keyword })}${filter}`
  const list = useResource(path, signal => request<Paginated<Device>>(path, { signal }), allowed && !stale)
  const detail = useResource(`${base}/${selection}`, signal => request<Device>(`${base}/${encodeURIComponent(selection!)}`, { signal }), allowed && !!selection)
  const device = detail.data
  function changed(message: string) {
    setNotice(message); setSelection(null); setAdding(false); setVersion(v => v + 1); list.refresh()
  }
  function select(id: string, action?: 'replace' | 'maintain' | 'register') {
    setNotice(''); setScanning(false); setResume(action); setSelection(id)
  }
  function search(text: string) {
    setScanning(false); setDraft(text)
    const keyword = text.trim()
    if (query.keyword === keyword && query.page === 1) list.refresh()
    else setQuery({ page: 1, keyword })
  }
  return <main className="field-portal"><header><strong>{audience === 'field' ? '现场维护' : '用户端'} · {user?.name}</strong>
    <Button variant="ghost" aria-expanded={personal} onClick={() => setPersonal(!personal)}>我的</Button>
    <Button variant="ghost" onClick={onChangePassword}>改密</Button><Button variant="ghost" onClick={onLogout}>退出</Button></header>
    {personal && <section><h2>个人中心</h2><PersonalDetails/></section>}
    {!allowed ? <Empty title="当前端无设备读取权限"/> : selection ? <>
      <Button variant="link" onClick={() => setSelection(null)}>返回查询结果</Button>
      {detail.loading ? <Loading/> : detail.error != null ? <ErrorNotice error={detail.error} retry={detail.refresh}/> : device && <section>
        <DeviceInfo device={device}/><dl><dt>设备型号</dt><dd>{device.model || '未知'}</dd><dt>安装地址</dt><dd>{device.address || '未知'}</dd>
          <dt>上报状态</dt><dd>{statusLabel(device.status_display?.online_status)}</dd><dt>业务状态</dt><dd>{device.status_display?.business_statuses.map(s => s.label).join('、') || '暂无业务标记'}</dd>
          <dt>最近上报</dt><dd>{device.last_message_at ? dateTime(device.last_message_at) : '未上报'}</dd><dt>电量</dt><dd>{device.battery_percent == null ? '未上报' : `${device.battery_percent}%`}</dd></dl>
        <Button variant="outline" onClick={detail.refresh}>刷新设备</Button></section>}
      {operator && device?.tenant_id && !detail.loading && <>
        {resume === 'register' && <FieldRegistration device={device} close={() => setResume(undefined)} saved={serial => {
          setResume(undefined)
          setNotice(`备机 ${serial} 已登记，原设备未更换。请再核对原点并确认换机。`)
        }}/>}
        {notice && <p role="status">{notice}</p>}
        <DeviceAssignmentsPanel key={device.id} device={device} tenantId={device.tenant_id} resume={resume === 'register' ? undefined : resume} onChanged={() => { setResume(undefined); setVersion(v => v + 1); detail.refresh(); list.refresh() }} onRemoved={changed}/>
        {permissions.includes('maintenance:read') && <FieldHistory key={`${device.id}:${version}`} deviceId={device.id}/>}
      </>}
    </> : <>
      <div className="field-heading"><h1>查设备</h1>
        {operator && <Button onClick={() => { setScanning(false); setAdding(true) }}>新增设备</Button>}
      </div>
      {operator && <div className="field-filters">
        <select aria-label="筛选单位" className="native-select" value={unit?.id ?? ''} onChange={e => changeScope(e.target.value, '')}>
          <option value="">全部授权范围</option>{units.data?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
        <select aria-label="筛选位置" className="native-select" disabled={!unit} value={place?.id ?? ''} onChange={e => changeScope(unit!.id, e.target.value)}>
          <option value="">全部位置</option>{unit?.places.map(row => <option key={row.id} value={row.id}>{placePath(row, unit.places)}</option>)}
        </select>
        {units.error != null && <ErrorNotice error={units.error} retry={units.refresh}/>}
        {stale && !units.loading && <Button variant="outline" onClick={() => changeScope('', '')}>上次范围不可用，清除筛选</Button>}
      </div>}
      <form onSubmit={event => { event.preventDefault(); search(draft) }}>
      <Input type="search" aria-label="搜索设备" placeholder="设备编号、名称或地址" value={draft} onChange={event => setDraft(event.target.value)}/>
      <Button type="submit">查询</Button>{Scanner && navigator.mediaDevices && <Button type="button" variant="outline" aria-label="扫码" aria-pressed={scanning} onClick={() => setScanning(!scanning)}><ScanLine/></Button>}
    </form>{scanning && Scanner && <Camera detector={Scanner} onCode={text => search(text)}/>}
      {notice && <p role="status">{notice}</p>}
      {operator && <>
        {adding ? <FieldRegistration close={() => setAdding(false)} saved={serial => changed(`设备 ${serial} 已登记，请核对实际安装与接入。`)}/>
          : <RegistrationQueue actor={user.id} open={id => { setScanning(false); if (id) select(id, 'register'); else setAdding(true) }}/>}
        <p>换机、换点或登记维护，请先查找并选择原设备。</p>
        <ReplacementQueue openDraft={id => select(id, 'replace')} saved={serial => changed(`已核对换机：${serial} 已接替原设备。`)}/>
        {drafts.map(item =>
          <Button key={item.deviceId} variant="outline" onClick={() => select(item.deviceId, 'maintain')}>{item.phase === 'UNCERTAIN' ? '核对维护请求' : '继续维护草稿'} · {item.serial}</Button>)}
        {!stale && permissions.includes('maintenance:read') && <FieldHistory key={`${filter}:${version}`} filter={filter} select={select}/>}
      </>}
      {stale ? units.loading && <Loading/> : list.loading ? <Loading/> : list.error != null ? <ErrorNotice error={list.error} retry={list.refresh}/> : list.data?.items.length ? <>
        <p>当前端授权范围 · {list.data.total} 台</p>{list.data.items.map(row => <button className="field-result" key={row.id} onClick={() => select(row.id)}>
          <DeviceInfo device={row}/><ChevronRight aria-hidden="true"/></button>)}
        <Pager page={list.data.page} size={list.data.size} total={list.data.total} onChange={page => setQuery({ ...query, page })}/>
      </> : <Empty title="本端授权范围内没有匹配设备"/>}</>}
  </main>
}
