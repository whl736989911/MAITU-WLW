import { useState } from 'react'
import { Search } from 'lucide-react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/store'
import type { Device, Paginated } from '@/lib/types'
import { useResource } from '@/lib/use-resource'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import { Button } from './ui/button'
import { Input } from './ui/input'

type Open = (device: Device) => void

export function ExactDevice({ result, query, open }: { result: Paginated<Device>; query: string; open: Open }) {
  const device = result.items[0]
  if (!query || result.total !== 1 || !device?.device_eui || device.device_eui.toLowerCase() !== query.toLowerCase()) return null
  return <div className="exact-device"><strong>{device.device_eui}</strong><span>{device.tenant_name} · {device.place_name || device.address || '位置未知'}</span>
    <Button type="button" onClick={() => open(device)}>打开设备档案</Button></div>
}

export function DeviceLookup({ open }: { open: Open }) {
  const { scopeInitialized, scopeTenantIds, scopePlaceIds } = useSession()
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const enabled = !!query && scopeInitialized && !!(scopeTenantIds.length || scopePlaceIds.length)
  const result = useResource(JSON.stringify(['home-lookup', scopeTenantIds, scopePlaceIds, page, query]),
    signal => api.devices(page, query, 5, signal, undefined, undefined, undefined, scopeTenantIds, scopePlaceIds), enabled)
  return <section className="desk-lookup" aria-label="当前范围查机">
    <form onSubmit={e => { e.preventDefault(); const next = draft.trim(); if (next === query && page === 1) result.refresh(); setQuery(next); setPage(1) }}>
      <Search size={18}/><Input type="search" aria-label="查找设备" placeholder="输入设备编号、名称、型号或安装位置" value={draft} onChange={e => { setDraft(e.target.value); if (query) setQuery('') }}/>
      <Button type="submit" disabled={!draft.trim()}>查设备</Button>
    </form>
    {enabled && (result.loading ? <Loading/> : result.error != null ? <ErrorNotice error={result.error} retry={result.refresh}/> : result.data?.items.length ? <>
      <ExactDevice result={result.data} query={query} open={open}/>
      {result.data.items.map(row => <button className="desk-match" key={row.id} onClick={() => open(row)}>
        <strong>{row.name || '未命名设备'}</strong> <span>{row.device_eui || '编号未知'}</span><span>{row.tenant_name} · {row.place_name || row.address || '位置未知'}</span>
      </button>)}
      <Pager total={result.data.total} page={result.data.page} size={result.data.size} onChange={setPage}/>
    </> : <Empty title="当前范围内无匹配设备"/>)}
  </section>
}
