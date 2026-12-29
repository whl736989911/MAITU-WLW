import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { dateTime } from '@/lib/format'
import type { NotificationChannelTestAcceptance, NotificationChannelTestFinalResult, NotificationChannelTestReceiptState } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { Empty, ErrorNotice, Loading, Pager } from '@/components/common'

const acceptanceLabels: Record<NotificationChannelTestAcceptance, string> = { PENDING: '提交处理中', ACCEPTED: '厂商已受理', REJECTED: '厂商已拒绝', UNKNOWN: '受理结果未知' }
const resultLabels: Record<NotificationChannelTestReceiptState, string> = { UNCONFIRMED: '最终结果未确认', WAITING: '等待回执（最终结果未确认）', DELIVERED: '已送达', FAILED: '明确失败', HEARD_FULL: '已完整收听', CONNECTED_PARTIAL: '已接通未听完', NOT_CONNECTED: '未接通' }
const finalLabels: Record<NotificationChannelTestFinalResult, string> = { UNCONFIRMED: '最终结果未确认', FAILED: '明确失败', DELIVERED: '已送达', HEARD_FULL: '已完整收听', CONNECTED_PARTIAL: '已接通未听完', NOT_CONNECTED: '未接通' }

export function NotificationChannelTests() {
  const canReconcile = useSession(s => s.permissions.includes('notification-delivery:reconcile'))
  const [page, setPage] = useState(1), [busyId, setBusyId] = useState<string | null>(null), [notice, setNotice] = useState(''), [error, setError] = useState('')
  const records = useResource(`notification-channel-tests:${page}`, signal => api.notificationChannelTests(page, 20, signal))
  async function reconcile(id: string) {
    setNotice(''); setError(''); setBusyId(id)
    try { const updated = await api.reconcileNotificationChannelTest(id); setNotice(`回执已查询：${updated.destination_masked} · ${resultLabels[updated.receipt_state] ?? updated.receipt_state}`); records.refresh() }
    catch (e) { setError(e instanceof Error ? e.message : '回执查询失败') } finally { setBusyId(null) }
  }
  return <Card className="list-card"><CardContent>
    <div className="filter-row">
      <div><strong>通道测试记录</strong><span className="muted-note"> · 平台承担费用，不扣客户次数；受理不代表送达或接听，未知不自动重发。回执查询仅读取厂商详情，不重发通知。</span></div>
      <Button type="button" variant="outline" onClick={records.refresh}><RefreshCw/>刷新</Button>
    </div>
    {records.loading ? <Loading/> : records.error != null ? <ErrorNotice error={records.error} retry={records.refresh}/> : records.data?.items.length ? <>
      <Table className="notification-delivery-table"><TableHeader><TableRow><TableHead>时间</TableHead><TableHead>操作账号</TableHead><TableHead>渠道</TableHead><TableHead>接收号码</TableHead><TableHead>受理结果</TableHead><TableHead>最终结果</TableHead><TableHead>厂商</TableHead><TableHead>测试编号</TableHead>{canReconcile && <TableHead>回执</TableHead>}</TableRow></TableHeader>
        <TableBody>{records.data.items.map(item => <TableRow key={item.id}>
          <TableCell className="muted">{dateTime(item.created_at)}</TableCell>
          <TableCell>{item.actor_username}<div className="muted table-sub mono">{item.actor_id}</div></TableCell>
          <TableCell>{item.channel === 'SMS' ? '短信' : '语音'}</TableCell>
          <TableCell className="mono">{item.destination_masked}</TableCell>
          <TableCell><Badge variant={item.acceptance === 'REJECTED' ? 'destructive' : 'outline'}>{acceptanceLabels[item.acceptance] ?? item.acceptance}</Badge></TableCell>
          <TableCell>{resultLabels[item.receipt_state] ?? finalLabels[item.final_result] ?? item.final_result}{item.receipt_checked_at && <div className="muted table-sub">{dateTime(item.receipt_checked_at)} · 查询 {item.receipt_queries} 次{item.receipt_reason ? ` · ${item.receipt_reason}` : ''}</div>}</TableCell>
          <TableCell><span className="mono">{item.provider_id ?? '—'}</span><div className="muted table-sub">{item.code ?? item.message ?? '—'}</div></TableCell>
          <TableCell className="mono">{item.id}</TableCell>
          {canReconcile && <TableCell><Button type="button" variant="outline" disabled={busyId === item.id || item.acceptance === 'REJECTED' || item.receipt_state === 'DELIVERED' || item.receipt_state === 'FAILED' || item.receipt_state === 'HEARD_FULL' || item.receipt_state === 'CONNECTED_PARTIAL' || item.receipt_state === 'NOT_CONNECTED'} onClick={() => reconcile(item.id)}>{busyId === item.id ? '查询中…' : '查询回执'}</Button></TableCell>}
        </TableRow>)}</TableBody>
      </Table>
      <Pager page={records.data.page} size={records.data.size} total={records.data.total} onChange={setPage}/>
    </> : <Empty title="暂无通道测试记录"/>}
    {notice && <div role="status" className="notice success-note">{notice}</div>}
    {error && <div role="alert" className="notice danger-note">{error}</div>}
  </CardContent></Card>
}
