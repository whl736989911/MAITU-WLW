import { useEffect, useId, useState } from 'react'
import { History, ClipboardCheck, PencilLine, ListChecks } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { dateTime, reported, statusLabel } from '@/lib/format'
import { alarmGroupCount, alarmGroupFirstText, alarmGroupLastText, alarmReceivedText, alarmTimeText } from '@/lib/alarm-time'
import { isAlarmConclusionCode, safeCount } from '@/lib/alarm-workbench'
import { conclusionCodes, conclusionLabel } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import type { Alarm } from '@/lib/types'
import { Sheet, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet'
import { Button } from './ui/button'
import { Empty, ErrorNotice, Loading } from './common'
import { AlarmReviewBody } from './alarm-review'
import { AlarmTrace, safeRevision, TraceState } from './alarm-trace'
import { AlarmCorrection } from './alarm-correction'
import { AlarmReviewHistory } from './alarm-review-history'
import { AlarmVideo } from './alarm-video'
import { publishObjectChange } from '@/lib/object-events'
import { IncidentReviewSheet } from './incident-review-layout'
export function AlarmDetail({ alarmId, tenantId, representative, startReview = false, onClose, afterClose, onChanged }: { alarmId: string | null; tenantId?: string; representative?: Alarm | null; startReview?: boolean; onClose: () => void; afterClose?: () => void; onChanged: () => void }) {
  const { user, audience, permissions, generation } = useSession()
  const allowed = !!user && !user.must_change_password && permissions.includes('alarm:read') && (audience === 'management' ? !!tenantId : !!user.tenant_id)
  return <Sheet open={!!alarmId && allowed} onOpenChange={open => { if (!open) onClose() }}><IncidentReviewSheet afterClose={afterClose}>{alarmId && allowed && <AlarmInspector key={`${generation}:${alarmId}:${tenantId ?? ''}:${representative?.revision ?? ''}:${permissions.join('|')}`} alarmId={alarmId} tenantId={tenantId} representative={representative} startReview={startReview} onChanged={onChanged}/>}</IncidentReviewSheet></Sheet>
}
function reviewSnapshotValid(alarm: Alarm, allowed: readonly string[]) { return safeRevision(alarm.revision) && (alarm.physical_state === 'FIRE' || alarm.physical_state === 'NORMAL') && (alarm.response_state === 'UNHANDLED' || alarm.response_state === 'HANDLED') && (alarm.conclusion === null || isAlarmConclusionCode(alarm.conclusion, allowed)) }
function AlarmInspector({ alarmId, tenantId, representative, startReview, onChanged }: { alarmId: string; tenantId?: string; representative?: Alarm | null; startReview: boolean; onChanged: () => void }) {
  const permissions = useSession(s => s.permissions)
  const canHistory = permissions.includes('alarm:read') && permissions.includes('alarm:history'), canReview = permissions.includes('alarm:review'), canCorrect = permissions.includes('alarm:correct')
  const [showHistory, setShowHistory] = useState(false), [showReviewHistory, setShowReviewHistory] = useState(false), [correctMode, setCorrectMode] = useState(false), [reviewMode, setReviewMode] = useState<'initial' | 'manual' | null>(startReview ? 'initial' : null), [traceVersion, setTraceVersion] = useState(0)
  const stateHeadingId = useId()
  const detail = useResource(`alarm-current:${tenantId ?? 'customer'}:${alarmId}`, signal => api.alarm(alarmId, signal, tenantId))
  useEffect(() => { if (!canHistory) setShowHistory(false); if (!canReview) setReviewMode(null); if (!canCorrect) setCorrectMode(false) }, [canHistory, canReview, canCorrect])
  function refreshCurrent() { setReviewMode(null); detail.refresh(); setTraceVersion(value => value + 1) }
  const alarm = detail.data, sameIdentity = alarm?.id === alarmId && (tenantId === undefined || alarm.tenant_id === tenantId)
  const reasons = useReviewReasons(!!alarm?.conclusion || showHistory)
  const allowedConclusions = conclusionCodes(reasons.data)
  const currentRound = !representative || representative.review_round === alarm?.review_round
  const pendingReview = canReview && currentRound && !alarm?.history_only && alarm?.response_state === 'UNHANDLED'
  const valid = !!alarm && reviewSnapshotValid(alarm, allowedConclusions) && safeCount((representative ?? alarm).revision)
  const reviewing = reviewMode === 'manual' || (reviewMode === 'initial' && alarm?.physical_state === 'FIRE' && alarm.response_state === 'UNHANDLED')
  if (reviewing && pendingReview && !detail.loading && detail.error == null && alarm && sameIdentity && valid) return <AlarmReviewBody key={`${alarm.id}:${(representative ?? alarm).revision}`} alarm={alarm} representative={representative} showBack onClose={refreshCurrent} onReviewed={() => { publishObjectChange('events'); onChanged(); refreshCurrent(); if (canHistory) setShowHistory(true) }}/>
  const reviewedHandled = currentRound && !!alarm && !alarm.history_only && alarm.response_state === 'HANDLED' && alarm.conclusion !== null
  return <><SheetHeader className="review-header"><div className="eyebrow">ALARM · 当前状态与业务轨迹</div><SheetTitle>报警详情</SheetTitle><SheetDescription>读取不改变报警。人工复核、来源恢复、通知回执与设备控制分别留痕。</SheetDescription></SheetHeader>
    <div className="review-body"><div className="version-actions"><Button type="button" variant="outline" onClick={refreshCurrent}>刷新当前详情</Button></div>
      {detail.loading ? <Loading/> : detail.error != null ? <>{detail.error instanceof ApiError && detail.error.status === 403 && <div className="notice">当前报警读取已拒绝，旧详情及轨迹已清除。</div>}<ErrorNotice error={detail.error} retry={refreshCurrent}/></> : !alarm || !sameIdentity ? <Empty title="当前报警身份未确认">请刷新，不用列表旧快照替代当前详情。</Empty> : <>
        <div className="alarm-detail-title"><h2>{reported(alarm.device_name)}</h2></div>
        <h3 className="mt-4 mb-3" id={stateHeadingId}>当前报警状态</h3><div role="group" aria-labelledby={stateHeadingId}><TraceState historyOnly={alarm.history_only} reasons={reasons.data} state={{ physical_state: alarm.physical_state, response_state: alarm.response_state, conclusion: alarm.conclusion }}/></div>
        <dl className="detail-list">
          <div><dt>事件设备名称快照</dt><dd>{reported(alarm.device_name)}</dd></div><div><dt>事件地址快照</dt><dd>{reported(alarm.address)}</dd></div>
          <div><dt>来源发生时间</dt><dd>{alarmTimeText(alarm)}</dd></div><div><dt>平台登记时间</dt><dd>{alarm.recorded_at ? dateTime(alarm.recorded_at) : '历史记录未提供，不推算'}</dd></div>
          <div><dt>平台接收时间</dt><dd>{alarmReceivedText(alarm)}</dd></div>
          {alarm.reported_at && <div><dt>原始设备上报时间（不可信）</dt><dd>{dateTime(alarm.reported_at)}（保留原值，不用于发生时间归类）</dd></div>}
          <div><dt>事件类型</dt><dd>{alarm.event_type === 'FIRE' || alarm.event_type === 'RECOVERY' ? statusLabel(alarm.event_type) : '事件类型未确认'}</dd></div>
          <div><dt>归并组</dt><dd>{alarm.group_id ? <span className="mono">{alarm.group_id}</span> : '未分组（历史/单条记录）'}{alarm.group_id ? ` · 累计 ${alarmGroupCount(representative ?? alarm)} 次` : ''}</dd></div>
          {alarm.group_id && <div><dt>组首次 / 最近报警</dt><dd>{alarmGroupFirstText(representative ?? alarm)} / {alarmGroupLastText(representative ?? alarm)}</dd></div>}
          <div><dt>当前复核结论与备注</dt><dd>{alarm.history_only ? '仅留档' : alarm.conclusion === null ? '未复核' : conclusionLabel(alarm.conclusion, reasons.data)}{alarm.remark ? ` · 备注：${alarm.remark}` : ''}{alarm.continuing === true ? ' · 持续报警' : ''}{alarm.history_only === true ? ' · 历史补传（不触发提醒）' : ''}</dd></div>
          <div><dt>复核 / 提醒轮次</dt><dd>复核第 {alarm.review_round ?? 1} 轮 · 提醒第 {alarm.reminder_round ?? 1} 轮{alarm.reminder_due === false ? ' · 本轮无提醒资格' : ''}</dd></div>
          <div><dt>通知投递及回执</dt><dd>发送记录中分别核对接口受理与送达/接听回执；本详情不推断已送达。</dd></div>
          <div><dt>设备远程操作</dt><dd>在设备详情查看已核验能力及操作记录；接口受理不代表硬件已执行。</dd></div>
        </dl>
        <div className="notice">人工复核不恢复物理状态，不执行静音/复位，也不会自动生成付费通知。</div>
        <div className="version-actions">
          {pendingReview && <Button type="button" disabled={!valid} onClick={() => setReviewMode('manual')}><ClipboardCheck/>开始人工复核</Button>}
          {canCorrect && reviewedHandled && valid && <Button type="button" variant="outline" disabled={!valid} onClick={() => setCorrectMode(value => !value)}><PencilLine/>{correctMode ? '收起更正' : '更正复核结论'}</Button>}
          {canHistory && <Button type="button" variant="outline" onClick={() => setShowHistory(value => !value)}><History/>{showHistory ? '收起业务轨迹' : '查看业务轨迹'}</Button>}
          <Button type="button" variant="outline" onClick={() => setShowReviewHistory(value => !value)}><ListChecks/>{showReviewHistory ? '收起复核记录' : '查看复核与更正记录'}</Button>
        </div>
        {!valid && <div className="notice">当前状态或版本未确认，禁止用异常快照复核或更正。</div>}
        {!canReview && <div className="notice">当前账户无报警复核权限；复核结论保持只读。</div>}
        {!canHistory && <div className="notice">未获得报警历史权限，不读取历史备注。</div>}
        {correctMode && canCorrect && reviewedHandled && valid && <AlarmCorrection alarm={alarm} representative={representative ?? alarm} onClose={() => setCorrectMode(false)} onCorrected={() => { onChanged(); refreshCurrent(); setShowReviewHistory(true) }}/>}
        {showReviewHistory && <AlarmReviewHistory alarmId={alarmId} tenantId={tenantId}/>}
        {canHistory && showHistory && <AlarmTrace historyOnly={alarm.history_only} reasons={reasons.data} key={`${tenantId ?? 'customer'}:${alarmId}:${traceVersion}`} alarmId={alarmId} tenantId={tenantId}/>}
        <AlarmVideo alarm={alarm}/>
      </>}
    </div></>
}
