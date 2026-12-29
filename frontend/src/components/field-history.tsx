import { useState } from 'react'
import { request } from '@/lib/api'
import { dateTime } from '@/lib/format'
import { useResource } from '@/lib/use-resource'
import type { Paginated } from '@/lib/types'
import { maintenanceKinds, type MaintenanceRecordEntry } from '@/lib/maintenance-records'
import { MaintenancePhotos } from './maintenance-photos'
import { ErrorNotice, Loading, Pager } from './common'
import { Button } from './ui/button'

type Kind = 'FIRE' | 'FAULT'
interface FieldEvent {
  id: string; device_id: string; name: string; serial: string; address: string | null
  location_kind: string | null; occurred_at: string | null; state: string; history_only: boolean
}
interface Props { deviceId?: string; filter?: string; select?: (id: string) => void }

function Events({ deviceId, filter, select, kind }: Props & { kind: Kind }) {
  const [page, setPage] = useState(1)
  const path = `/field/devices/${deviceId ? `${encodeURIComponent(deviceId)}/events` : 'attention'}?kind=${kind}&page=${page}${filter ?? ''}`
  const result = useResource(path, signal => request<Paginated<FieldEvent>>(path, { signal }))
  const data = result.data
  const title = kind === 'FIRE' ? deviceId ? '火警组' : '待复核火警组' : deviceId ? '设备故障上报' : '未确认恢复的故障上报'
  return <details className="field-history"><summary>{title} · {data?.total ?? '—'}</summary>
    {result.loading ? <Loading/> : result.error != null ? <ErrorNotice error={result.error} retry={result.refresh}/> : data && <>
      {data.items.map(event => <article key={event.id}>
        {select && <Button variant="link" onClick={() => select(event.device_id)}>{event.name || event.serial} · {event.serial}</Button>}
        <p>{event.location_kind === 'ARCHIVE' ? '归档位置' : event.location_kind === 'MAINTENANCE' ? '维护位置' : event.address || '发生位置未知'}</p>
        <p>{event.occurred_at ? dateTime(event.occurred_at) : '来源时间未知'} · {kind === 'FIRE' ? event.state === 'UNHANDLED' ? '待复核' : '已复核' : event.state === 'RECOVERED' ? '来源已恢复' : '恢复未确认'}{event.history_only && ' · 历史补传'}</p>
      </article>)}
      {data.total > data.size && <Pager page={page} size={data.size} total={data.total} onChange={setPage}/>}
    </>}
  </details>
}

export function FieldHistory(props: Props) {
  const [page, setPage] = useState(1)
  const path = props.deviceId ? `/field/devices/${encodeURIComponent(props.deviceId)}/maintenance?page=${page}&size=5` : `/field/maintenance/records?mine=true&page=${page}&size=5${props.filter ?? ''}`
  const work = useResource(path, signal => request<Paginated<MaintenanceRecordEntry>>(path, { signal }))
  return <section aria-label="现场跟进">
    <Events {...props} kind="FIRE"/><Events {...props} kind="FAULT"/>
    <details className="field-history"><summary>{props.deviceId ? '设备维护履历' : '我的近期工作'} · {work.data?.total ?? '—'}</summary>
      {work.loading ? <Loading/> : work.error != null ? <ErrorNotice error={work.error} retry={work.refresh}/> : work.data && <>
        {work.data.items.map(row => <article key={row.id}>
          <strong>{maintenanceKinds[row.kind]} · {row.serial}{row.next_serial && ` → ${row.next_serial}`}</strong>
          <p>{row.tenant_name} / {row.location_address || row.place_name || '未登记位置'}</p>
          <p>{row.reason_name || row.items?.map(item => item.name).join('、')} {row.note}</p>
          {row.actual_at && <p>实际维护：{dateTime(row.actual_at)}</p>}
          <p>{row.actor_name || row.username || '操作人未记录'} · 提交于 {dateTime(row.occurred_at)}</p>
          <MaintenancePhotos audience="field" recordId={row.id} photos={row.photos}/>
        </article>)}
        {work.data.total > work.data.size && <Pager page={page} size={work.data.size} total={work.data.total} onChange={setPage}/>}
      </>}
    </details>
  </section>
}
