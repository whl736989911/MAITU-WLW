import { useState } from 'react'
import { request } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import type { Paginated } from '@/lib/types'
import { Button } from './ui/button'
import { ErrorNotice, Loading, Pager } from './common'

export interface RegistrationPoint {
  id: string; address: string; place_id: string; tenant_id: string; revision: number; locked: boolean; active_count: number
}
export function pointFields(point?: RegistrationPoint) {
  return point ? { point_id: point.id, point_revision: point.revision, confirm_add: point.active_count > 0 } : {}
}
export function RegistrationPointPicker({ tenant, place, value, choose }: {
  tenant: string; place: string; value?: RegistrationPoint; choose: (point?: RegistrationPoint) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState({ keyword: '', page: 1 })
  const params = new URLSearchParams({ place_id: place, keyword: query.keyword, page: String(query.page), size: '10' })
  const rows = useResource(`select-point:${tenant}:${params}`, signal => request<Paginated<RegistrationPoint>>(
    `/management/installation-points?${params}`, { tenantScoped: true, tenantId: tenant, signal }), open && !value)
  if (value) return <div className="notice">已选 {value.address} · 在用 {value.active_count} 台
    <Button type="button" variant="link" onClick={() => choose()}>改填新位置</Button></div>
  return <div className="field">
    <Button type="button" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起已有安装点' : '选择已有安装点'}</Button>
    {open && <>
      <input type="search" className="native-select" aria-label="搜索已有安装点" placeholder="按安装位置或点位编号搜索" value={query.keyword}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} onChange={event => setQuery({ keyword: event.target.value, page: 1 })}/>
      {rows.loading ? <Loading/> : rows.error != null ? <ErrorNotice error={rows.error} retry={rows.refresh}/> : rows.data && <>
        {!rows.data.total && <p className="muted-note">没有匹配点位。可直接填写新的安装位置。</p>}
        {rows.data.items.map(point => <Button type="button" variant="outline" disabled={point.locked} key={point.id}
          onClick={() => { choose(point); setOpen(false) }}>{point.address} · {point.id} · {point.locked ? '已锁定' : `在用 ${point.active_count} 台`}</Button>)}
        {rows.data.total > rows.data.size && <Pager {...rows.data} onChange={page => setQuery({ ...query, page })}/>}
      </>}
    </>}
  </div>
}
