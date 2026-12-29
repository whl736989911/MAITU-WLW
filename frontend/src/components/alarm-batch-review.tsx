import { useRef, useState, type FormEvent } from 'react'
import { Modal } from 'antd'
import { alarmApi } from '@/lib/alarm-api'
import { conclusionLabel, selectableReasons } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import { alarmGroupCount, alarmGroupKey } from '@/lib/alarm-time'
import { dateTime } from '@/lib/format'
import { errorMessage } from '@/lib/api'
import type { Alarm } from '@/lib/types'
import { Button } from './ui/button'
import { Label } from './ui/label'

/** Batch review (008-6): explicitly lists every selected group and requires a second, single-unit confirmation. */
export function AlarmBatchReview({ items, onClose, onCompleted }: { items: Alarm[]; onClose: () => void; onCompleted: () => void }) {
  const reasons = useReviewReasons()
  const options = selectableReasons(reasons.data)
  const [conclusion, setConclusion] = useState('')
  const [remark, setRemark] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ payload: string; key: string } | null>(null)
  const pending = useRef<AbortController | null>(null)
  const tenantIds = [...new Set(items.map(item => item.tenant_id))]
  const tenantId = tenantIds.length === 1 ? tenantIds[0] : null
  const option = options.find(item => item.code === conclusion)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || pending.current) return
    setError('')
    if (!tenantId) { setError('批量复核须仅选择同一单位的报警组；请先取消其他单位的组。'); return }
    if (!option) { setError('请选择当前有效的复核结论'); return }
    const cleanRemark = remark.trim()
    if (option.require_remark && !cleanRemark) { setError('该复核结论必须填写备注'); return }
    if (items.some(item => !Number.isSafeInteger(item.revision) || item.revision < 0)) { setError('部分报警代表行版本未确认，请刷新后重新选择'); return }
    const body = { items: items.map(item => ({ id: item.id, expected_revision: item.revision })), conclusion: option.code, remark: cleanRemark }
    const payload = JSON.stringify({ tenantId, body })
    if (!attempt.current || attempt.current.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() }
    const controller = new AbortController(); pending.current = controller; setBusy(true)
    try {
      await alarmApi.batchReview(body, attempt.current.key, controller.signal, tenantId)
      if (!controller.signal.aborted) { onCompleted(); onClose() }
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause))
    } finally { pending.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  return <Modal open centered width={760} title={<h2>批量复核（{items.length} 组）</h2>} footer={null} destroyOnHidden onCancel={() => { if (!busy) onClose() }}>
    <form className="form-stack" onSubmit={submit}>
      <p className="notice">提交前请核对以下 {items.length} 个报警组。整批原子提交：任一记录已复核、版本冲突或越权则整批不生效；批量复核不授予更正权限，也不表示设备恢复。</p>
      <ul className="alarm-batch-list">{items.map(item => <li key={alarmGroupKey(item)} data-batch-group={alarmGroupKey(item)}>
        <strong>{item.device_name?.trim() || '未登记名称'}</strong> · {item.address?.trim() || '未登记地址'} · 累计 {alarmGroupCount(item)} 次 · revision {item.revision} · 单位 {item.tenant_id}
        <small> 首次 {item.group_first_at ? dateTime(item.group_first_at) : '时间未知'} · 当前 {item.conclusion === null ? '待复核' : `已复核 ${conclusionLabel(item.conclusion, reasons.data)}`}</small>
      </li>)}</ul>
      {!tenantId && <div className="notice" role="alert">已选报警组跨多个单位（{tenantIds.join('、')}）；批量复核每次只能针对同一单位，请取消其他单位的选择。</div>}
      <div className="field"><Label htmlFor="batch-conclusion">批量复核结论</Label><select id="batch-conclusion" className="native-select" value={conclusion} disabled={busy} onChange={event => setConclusion(event.target.value)}>
        <option value="">请选择现场核查结论</option>
        {options.map(item => <option key={item.code} value={item.code}>{item.label}{item.require_remark ? '（备注必填）' : ''}</option>)}
      </select></div>
      <div className="field"><Label htmlFor="batch-remark">批量复核备注</Label><textarea id="batch-remark" rows={2} maxLength={2000} value={remark} disabled={busy} onChange={event => setRemark(event.target.value)} placeholder={option?.require_remark ? '所选结论必须填写备注' : '选填'}/></div>
      {error && <div className="notice" role="alert">{error}</div>}
      <div className="fire-reminder-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={busy || !tenantId}>{busy ? '正在提交…' : `确认批量复核 ${items.length} 组`}</Button>
      </div>
    </form>
  </Modal>
}
