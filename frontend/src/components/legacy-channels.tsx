import { request, scopeQuery } from '@/lib/api'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { dateTime } from '@/lib/format'
import { Empty, ErrorNotice, Loading, RefreshButton } from './common'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'

type Channel = { platform: string; ingress: string; messages: number; pending_decoder: number; failed: number; duplicates: number; last_received_at: string | null }

export function LegacyChannels() {
  const { scopeTenantIds, scopePlaceIds, scopeInitialized } = useSession()
  const path = scopeQuery('/management/legacy-ingest/channels', scopeTenantIds, scopePlaceIds)
  const channels = useResource(path, signal => request<Channel[]>(path, { signal }), scopeInitialized)
  const mqtt = useResource('legacy-mqtt', signal => request<{status: string}>('/management/legacy-ingest/mqtt', { signal }))
  const rows = channels.data?.filter(row => row.platform !== 'hikvision_firecloud')
  return <section className="form-stack" aria-label="旧烟感接收概况">
    <div className="list-card-toolbar"><h2>接收概况</h2><RefreshButton onClick={() => { channels.refresh(); mqtt.refresh() }}/></div>
    <p>MQTT 订阅：{mqtt.data?.status ?? '未知'}。HTTP 按接收记录核对，不推断设备在线。统计限当前授权范围，重复次数另列。</p>
    {mqtt.error != null && <ErrorNotice error={mqtt.error} retry={mqtt.refresh}/>}
    {channels.loading ? <Loading/> : channels.error != null ? <ErrorNotice error={channels.error} retry={channels.refresh}/> : !rows?.length ? <Empty title="无可见旧来源记录"/> : <Table>
      <TableHeader><TableRow>{['来源 / 入口','最近接收','接收记录','失败','待解码','重复次数'].map(h => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{rows.map(row => <TableRow key={row.platform + ':' + row.ingress}>
        <TableCell>{row.platform} / {row.ingress}</TableCell><TableCell>{row.last_received_at ? dateTime(row.last_received_at) : '未知'}</TableCell>
        <TableCell>{row.messages}</TableCell><TableCell>{row.failed}</TableCell><TableCell>{row.pending_decoder}</TableCell><TableCell>{row.duplicates}</TableCell>
      </TableRow>)}</TableBody>
    </Table>}
  </section>
}
