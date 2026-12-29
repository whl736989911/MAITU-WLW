import { useRef, useState, type FormEvent } from 'react'
import { alarmApi } from '@/lib/alarm-api'
import { conclusionLabel, selectableReasons } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import { useSession } from '@/lib/store'
import type { Alarm } from '@/lib/types'
import { Button } from './ui/button'
import { Label } from './ui/label'
import { ErrorNotice } from './common'
import { ApiError } from '@/lib/api'

/** Correction keeps the original review record and does not extend review validity (008-5). */
export function AlarmCorrection({ alarm, representative, onClose, onCorrected }: { alarm: Alarm; representative?: Alarm | null; onClose: () => void; onCorrected: () => void }) {
  const canCorrect = useSession(s => s.permissions.includes('alarm:correct'))
  const reasons = useReviewReasons()
  const options = selectableReasons(reasons.data)
  const [conclusion, setConclusion] = useState('')
  const [remark, setRemark] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const attempt = useRef<{ payload: string; key: string } | null>(null)
  const pending = useRef<AbortController | null>(null)
  if (!canCorrect) return null
  const expectedRevision = (representative ?? alarm).revision
  const option = options.find(item => item.code === conclusion)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || pending.current) return
    setError(undefined)
    if (!option) { setError(new Error('请选择当前有效的更正后结论')); return }
    const cleanRemark = remark.trim()
    if (option.require_remark && !cleanRemark) { setError(new Error('该结论必须填写备注')); return }
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) { setError(new Error('当前代表行版本未确认，请刷新后重试')); return }
    const body = { expected_revision: expectedRevision, conclusion: option.code, remark: cleanRemark }
    const payload = JSON.stringify(body)
    if (!attempt.current || attempt.current.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() }
    const controller = new AbortController(); pending.current = controller; setBusy(true)
    try {
      await alarmApi.correct(alarm.id, body, attempt.current.key, controller.signal, alarm.tenant_id)
      if (!controller.signal.aborted) { onCorrected(); onClose() }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause)
    } finally { pending.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  return <section className="alarm-correction" aria-label="更正复核结论">
    <h3>更正复核结论</h3>
    <p className="muted-note">更正需独立的更正权限（alarm:correct），保留逐次更正前后的结论、备注、更正人和时间；不重算复核有效期。</p>
    <div className="notice">当前结论：{conclusionLabel(alarm.conclusion, reasons.data)}{alarm.remark ? ` · 备注：${alarm.remark}` : ''}</div>
    {error != null && (error instanceof ApiError && error.status === 409 ? <div className="notice" role="alert">{error.message}。请刷新最新版本后重试。</div> : <ErrorNotice error={error}/>)}
    <form className="form-stack" onSubmit={submit}>
      <div className="field"><Label htmlFor="correction-conclusion">更正后复核结论</Label><select id="correction-conclusion" className="native-select" value={conclusion} disabled={busy} onChange={event => setConclusion(event.target.value)}>
        <option value="">请选择更正后结论</option>
        {options.map(item => <option key={item.code} value={item.code}>{item.label}{item.require_remark ? '（备注必填）' : ''}</option>)}
      </select></div>
      <div className="field"><Label htmlFor="correction-remark">更正备注</Label><textarea id="correction-remark" rows={2} maxLength={2000} value={remark} disabled={busy} placeholder={option?.require_remark ? '所选结论必须填写备注' : '选填'} onChange={event => setRemark(event.target.value)}/></div>
      <div className="fire-reminder-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消更正</Button>
        <Button type="submit" disabled={busy}>{busy ? '正在提交…' : '确认更正'}</Button>
      </div>
    </form>
  </section>
}
