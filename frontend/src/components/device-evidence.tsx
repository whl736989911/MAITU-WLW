import { useState } from 'react'
import { api, request } from '@/lib/api'
import { legacyApi, type LegacyMessagePage } from '@/lib/legacy-api'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { topologyApi } from '@/lib/topology'
import { dateTime } from '@/lib/format'
import type { Paginated, RawMessage } from '@/lib/types'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import { Button } from './ui/button'

type Target = { tenantId: string; deviceId: string }
const time = (value?: string | null) => value ? dateTime(value) : '未知'

export function DeviceEvidence(target: Target) {
  const permissions = useSession(s => s.permissions)
  const sections = [
    { permission: 'legacy-ingest:read', title: '旧烟感与海康上报', content: <Reports {...target} legacy/> },
    { permission: 'messages:read', title: '通用来源上报', content: <Reports {...target} legacy={false}/> },
    { permission: 'topology:read', title: '网关关联', content: <Gateways {...target}/> },
    { permission: 'profiles:read', title: '电池画像', content: <Profiles {...target}/> },
  ].filter(item => permissions.includes(item.permission))
  const [selected, setSelected] = useState('')
  const current = sections.find(item => item.permission === selected) ?? sections[0]
  if (!current) return <Empty title="无通信记录、网关或画像读取权限"/>
  return <div className="form-stack"><div className="version-actions">
    {sections.map(item => <Button key={item.permission} aria-pressed={item === current} variant={item === current ? 'default' : 'outline'} onClick={() => setSelected(item.permission)}>{item.title}</Button>)}
  </div><div key={current.permission}>{current.content}</div></div>
}

function Reports({ tenantId, deviceId, legacy }: Target & { legacy: boolean }) {
  const [page,setPage] = useState(1)
  const [selected,setSelected] = useState('')
  const canRead = useSession(s => s.permissions.includes('messages:raw'))
  const path = `/management/${legacy ? 'legacy-ingest/' : ''}messages?device_id=${encodeURIComponent(deviceId)}&page=${page}`
  const data = useResource(`${tenantId}:${path}`, async signal => {
    const options = { signal, tenantScoped: true, tenantId }
    if (legacy) {
      const result = await request<LegacyMessagePage>(path,options)
      return { ...result, items: result.items.map(m => ({ id: m.id, source: m.vendor_platform, observed: m.observed_at, received: m.received_at, applied: m.applied_at, state: m.state, error: m.failure_code })) }
    }
    const result = await request<Paginated<RawMessage>>(path,options)
    return { ...result, items: result.items.map(m => ({ id: m.id, source: m.source_name, observed: m.occurred_at, received: m.received_at, applied: m.applied_at, state: m.application_state, error: m.apply_error })) }
  })
  const raw = useResource(`payload:${tenantId}:${selected}`, async signal => legacy ?
    (await legacyApi.message(selected,signal,tenantId)).payload_raw : (await api.messageRaw(selected,signal,tenantId)).payload,
    canRead && !!selected && !!data.data?.items.some(item => item.id === selected))
  if (data.loading) return <Loading/>
  if (data.error != null) return <ErrorNotice error={data.error} retry={data.refresh}/>
  if (!data.data?.items.length) return <Empty title="此设备无可见上报记录"/>
  return <><p className="muted-note">平台未收到不代表设备未上报。解码状态不代表业务应用成功。</p>
    {data.data.items.map(item => <article className="py-3 border-b" key={item.id}>
      <strong>{item.source} · {item.state} {item.error}</strong>
      <p>来源 {time(item.observed)}　接收 {time(item.received)}　应用 {time(item.applied)}</p>
      {canRead && <Button variant="link" size="sm" onClick={() => setSelected(selected === item.id ? '' : item.id)}>{selected === item.id ? '关闭原文' : '查看原文'}</Button>}
      {canRead && selected === item.id && (raw.loading ? <Loading/> : raw.error != null ? <ErrorNotice error={raw.error} retry={raw.refresh}/> : <pre className="whitespace-pre-wrap break-all">{raw.data || '无可用原文'}</pre>)}
    </article>)}<Pager {...data.data} onChange={next => { setSelected(''); setPage(next) }}/></>
}

function Gateways({ tenantId, deviceId }: Target) {
  const [page,setPage] = useState(1)
  const links = useResource(`gateway:${tenantId}:${deviceId}:${page}`, signal => topologyApi.links(tenantId,page,{ device_id: deviceId, state: 'ALL' },signal))
  if (links.loading) return <Loading/>
  if (links.error != null) return <ErrorNotice error={links.error} retry={links.refresh}/>
  if (!links.data?.items.length) return <Empty title="暂无可见网关关联"/>
  return <>{links.data.items.map(link => <p key={link.id}>{link.gateway_name} · {link.gateway_address} · {link.state === 'REVOKED' ? '已撤销' : '有效关联'} · {link.provenance === 'OBSERVED' ? `通信观察 ${time(link.observed_at)}` : '人工登记，非通信证据'}</p>)}<Pager {...links.data} onChange={setPage}/></>
}

function Profiles({ tenantId, deviceId }: Target) {
  const history = useResource(`profiles:${tenantId}:${deviceId}`, signal => api.profileHistory(deviceId,signal,tenantId))
  if (history.loading) return <Loading/>
  if (history.error != null) return <ErrorNotice error={history.error} retry={history.refresh}/>
  if (!history.data?.length) return <Empty title="暂无电池画像快照"/>
  return <>{history.data.map(item => <article key={item.id} className="py-3 border-b"><strong>{time(item.computed_at)} · {item.window_days} 天 · {item.sample_count} 个样本</strong>
    <p>{item.status === 'OK' && item.mean_percent != null ? `平均电量 ${item.mean_percent}%` : item.reason || item.status}</p></article>)}</>
}
