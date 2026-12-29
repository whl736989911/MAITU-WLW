import { useState } from 'react'
import { ApiError, request } from '@/lib/api'
import { emptyAlarmFilters } from '@/lib/alarm-workbench'
import { alarmGroupCount, alarmGroupLastText } from '@/lib/alarm-time'
import { deviceDetailApi } from '@/lib/device-detail'
import { parseJsonDocument } from '@/lib/json-document'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import type { Alarm, Device } from '@/lib/types'
import { AlarmReview } from './alarm-review'
import { AlarmBatchReview } from './alarm-batch-review'
import { Button } from './ui/button'

const pending = { ...emptyAlarmFilters, response_state: 'UNHANDLED' as const }

/** Only a non-negative integer count; extra fields or malformed numbers never become zero. */
export function pendingFireCountResponse(raw: string): number {
  const parsed = parseJsonDocument(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ApiError(200, 'PENDING_FIRE_COUNT_UNCONFIRMED', '旧机待复核火警数量未确认')
  const record = parsed as Record<string, unknown>
  const keys = Object.keys(record), count = record.count
  if (keys.length !== 1 || keys[0] !== 'count' || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0)
    throw new ApiError(200, 'PENDING_FIRE_COUNT_UNCONFIRMED', '旧机待复核火警数量未确认')
  return count
}

export function ReplacementAlarms({ device }: { device: Device }) {
  const audience = useSession(s => s.audience)
  return audience === 'field' ? <FieldReplacementAlarms device={device}/> : <VisibleReplacementAlarms device={device}/>
}

function FieldReplacementAlarms({ device }: { device: Device }) {
  const canCheck = useSession(s => s.permissions.includes('device:write'))
  const { data, loading, error, refresh } = useResource(`replacement-field:${device.id}:${device.revision ?? 0}:${canCheck}`,
    signal => request<number>(`/field/devices/${encodeURIComponent(device.id)}/pending-fire-count`, { signal, decode: pendingFireCountResponse }), canCheck)
  return <section aria-label="旧机火警交接" className="form-stack">
    <p>换机不会复核火警，也不代表设备恢复。未复核的火警仍关联原设备及事发安装点，不转给新机。</p>
    {!canCheck ? <p>当前现场账号没有换机权限，无法核对旧机待复核火警。</p>
      : loading ? <p role="status">正在核对旧机待复核火警…</p>
      : error != null || data === undefined ? <p role="alert">旧机待复核火警未确认。<Button type="button" variant="outline" onClick={refresh}>重试查询</Button></p>
      : data > 0 ? <strong>旧机待复核火警：{data} 组（现场端只显示数量，不含明细，也不能代替复核）</strong>
      : <p>旧机无待复核火警。换机不会复核任何火警。</p>}
  </section>
}

function VisibleReplacementAlarms({ device }: { device: Device }) {
  const permissions = useSession(s => s.permissions)
  const canRead = permissions.includes('alarm:read') && permissions.includes('device:read')
  const [page, setPage] = useState(1)
  const [review, setReview] = useState<Alarm | null>(null)
  const [batch, setBatch] = useState<Alarm[]>([])
  const { data, loading, error, refresh } = useResource(JSON.stringify(['replacement', device.tenant_id, device.id, page]),
    signal => deviceDetailApi.alarms(device.id, pending, page, 5, signal, device.tenant_id), canRead)
  function reviewed() { if (page === 1) refresh(); else setPage(1) }
  return <section aria-label="旧机火警交接" className="form-stack">
    <p>换机不会复核火警，也不代表设备恢复。未复核的火警仍留在原设备和事发安装点。</p>
    {!canRead ? <p>无权查看旧机火警，请交由有权限的人员核对。</p>
      : loading ? <p role="status">正在核对旧机火警…</p>
      : error || !data || data.items.some(item => item.history_only) ? <p role="alert">旧机待复核火警未确认。<Button type="button" variant="outline" onClick={refresh}>重试查询</Button></p>
      : <>
        <strong>旧机待复核火警：{data.total} 组（可见范围）</strong>
        {data.items.map(item => <div key={item.id}>
          <p>{item.address || '事发位置未记录'} · {alarmGroupLastText(item)} · 上报 {alarmGroupCount(item)} 次</p>
          {permissions.includes('alarm:review') && <Button type="button" variant="outline" onClick={() => setReview(item)}>当场复核</Button>}
        </div>)}
        {permissions.includes('alarm:batch-review') && data.items.length > 1 && <Button type="button" variant="outline" onClick={() => setBatch(data.items)}>批量复核本页 {data.items.length} 组</Button>}
        {page > 1 && <Button type="button" variant="outline" onClick={() => setPage(page - 1)}>上一页火警</Button>}
        {page * data.size < data.total && <Button type="button" variant="outline" onClick={() => setPage(page + 1)}>下一页火警</Button>}
      </>}
    {review && <AlarmReview alarm={review} onClose={() => setReview(null)} onReviewed={reviewed}/>}
    {batch.length > 0 && <AlarmBatchReview items={batch} onClose={() => setBatch([])} onCompleted={reviewed}/>}
  </section>
}
