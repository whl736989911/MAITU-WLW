import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CheckCheck } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { useSession } from '@/lib/store'
import { reported, statusLabel } from '@/lib/format'
import { alarmTimeText } from '@/lib/alarm-time'
import { alarmApi } from '@/lib/alarm-api'
import { conclusionLabel, selectableReasons } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import type { Alarm } from '@/lib/types'
import { Sheet, SheetTitle } from './ui/sheet'
import { Button } from './ui/button'
import { Label } from './ui/label'
import { ErrorNotice, Status } from './common'
import { IncidentReviewForm, IncidentReviewSheet, IncidentReviewSummary } from './incident-review-layout'

export function AlarmReview({ alarm, onClose, afterClose, onReviewed }: { alarm: Alarm | null; onClose: () => void; afterClose?: () => void; onReviewed: () => void }) {
  const generation = useSession(s => s.generation)
  return <Sheet open={!!alarm} onOpenChange={open => { if (!open) onClose() }}><IncidentReviewSheet afterClose={afterClose}>{alarm && <AlarmReviewBody key={`${generation}:${alarm.id}:${alarm.revision}`} alarm={alarm} onClose={onClose} onReviewed={onReviewed}/>}</IncidentReviewSheet></Sheet>
}
/** representative supplies the group_head row when the form was opened from a member row (expected_revision uses its revision). */
export function AlarmReviewBody({ alarm, representative, onClose, onReviewed, showBack = false }: { alarm: Alarm; representative?: Alarm | null; onClose: () => void; onReviewed: () => void; showBack?: boolean }) {
  const canReview = useSession(s => s.permissions.includes('alarm:review')) && !alarm.history_only && alarm.response_state === 'UNHANDLED'
  const reasons = useReviewReasons()
  const options = selectableReasons(reasons.data)
  const [conclusion, setConclusion] = useState('')
  const [remark, setRemark] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const attempt = useRef<{ payload: string; key: string } | null>(null)
  const pending = useRef<AbortController | null>(null), alive = useRef(true)
  const generation = useSession(s => s.generation)
  useEffect(() => { alive.current = true; return () => { alive.current = false; pending.current?.abort() } }, [generation])
  const conflict = error instanceof ApiError && error.status === 409
  const conflictText = error instanceof ApiError && error.code === 'ALREADY_REVIEWED' ? '该报警组本轮已复核，为避免覆盖他人结果，请刷新查看复核结论。' : '该记录已更新。为避免覆盖他人处置，请刷新列表后重新打开。'
  const expectedRevision = (representative ?? alarm).revision
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!canReview || conflict || pending.current) return
    setError(undefined)
    const option = options.find(item => item.code === conclusion)
    if (!option) { setError(new Error('请选择当前有效的现场核查结论')); return }
    const cleanRemark = remark.trim()
    if (option.require_remark && !cleanRemark) { setError(new Error('该复核结论必须填写备注，说明现场核查原因')); return }
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) { setError(new Error('当前报警代表行版本未确认，请刷新后重新打开')); return }
    const scope = useSession.getState().generation, controller = new AbortController(); pending.current = controller
    setBusy(true)
    const payload = JSON.stringify({ expected_revision: expectedRevision, conclusion: option.code, remark: cleanRemark })
    if (!attempt.current || attempt.current.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() }
    try {
      await alarmApi.review(alarm.id, { expected_revision: expectedRevision, conclusion: option.code, remark: cleanRemark }, attempt.current.key, controller.signal, alarm.tenant_id)
      if (alive.current && !controller.signal.aborted && useSession.getState().generation === scope) { onReviewed(); onClose() }
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && useSession.getState().generation === scope) setError(cause)
    } finally { pending.current = null; if (alive.current && !controller.signal.aborted && useSession.getState().generation === scope) setBusy(false) }
  }
  const createOption = options.find(item => item.code === conclusion)
  return <><SheetTitle>报警复核</SheetTitle><div className="incident-review-panel incident-review-panel--sheet">
    <IncidentReviewSummary kind="alarm" device={reported((representative ?? alarm).device_name)} states={[
      { label: '设备物理状态', value: <Status value={(representative ?? alarm).physical_state} dimension="physical"/> },
      { label: '人工处置状态', value: alarm.history_only ? '历史补传（仅留档）' : <Status value={(representative ?? alarm).response_state} dimension="response"/> },
    ]} facts={[
      { label: '安装位置', value: reported((representative ?? alarm).address) },
      { label: '来源发生时间', value: alarmTimeText(representative ?? alarm) },
      { label: '上报事件', value: statusLabel(alarm.event_type) },
      { label: '现有结论', value: alarm.history_only ? '不适用' : alarm.conclusion === null ? '未复核' : conclusionLabel(alarm.conclusion, reasons.data) },
    ]}/>
    {error != null && <ErrorNotice error={error}/>}
    {conflict && <div className="notice">{conflictText}<Button variant="outline" onClick={() => { onReviewed(); onClose() }}>刷新最新版本</Button></div>}
    {canReview ? <IncidentReviewForm onSubmit={submit}>
      <div className="field"><Label htmlFor="conclusion">复核结论</Label><select id="conclusion" className="native-select" value={conclusion} onChange={e => setConclusion(e.target.value)}><option value="">请选择现场核查结论</option>{options.map(item => <option key={item.code} value={item.code}>{item.label}{item.require_remark ? '（备注必填）' : ''}</option>)}</select>
        {reasons.error != null && <p className="muted-note">复核结论目录读取失败，当前显示平台默认选项；提交仍以服务端校验为准。</p>}
      </div>
      <div className="field"><Label htmlFor="remark">现场情况 / 处置备注</Label><p className="muted-note" data-remark-hint>{createOption?.require_remark ? '该复核结论必须填写备注（必填）' : '备注选填'}</p><textarea id="remark" value={remark} onChange={e => setRemark(e.target.value)} maxLength={2000} rows={2} placeholder="请填写现场核查情况与处置过程"/></div>
      <Button type="submit" disabled={busy || conflict}><CheckCheck/>{busy ? '正在提交…' : '提交复核结论'}</Button>
    </IncidentReviewForm> : <div className="notice">{alarm.history_only ? '历史补传只供查阅。' : alarm.response_state === 'HANDLED' ? '该报警已完成人工处置，当前展示服务端记录。' : '当前账户无报警复核权限。'}</div>}
    {showBack && <Button type="button" variant="outline" disabled={busy} onClick={onClose}>返回只读详情</Button>}
    <p className="muted-note">处置需服从现场消防预案。如有真实火情，请立即按应急流程处理。</p>
  </div></>
}
