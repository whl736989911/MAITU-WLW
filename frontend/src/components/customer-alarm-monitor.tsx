import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Modal } from 'antd'
import { Flame } from 'lucide-react'
import { publishObjectChange, useObjectRevision } from '@/lib/object-events'
import { api, ApiError, errorMessage } from '@/lib/api'
import { emptyAlarmFilters, validateAlarmWorkbench } from '@/lib/alarm-workbench'
import { alarmGroupCount, alarmGroupKey, alarmGroupLastText, alarmReceivedText, alarmTimeText } from '@/lib/alarm-time'
import { alarmApi, type AlarmReviewBody } from '@/lib/alarm-api'
import { conclusionLabel, selectableReasons } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import { useAlarmTone } from '@/lib/alarm-sound'
import { getAlarmChanges, readChangeCoordinate } from '@/lib/alarm-changes'
import { AlarmChangeSocket } from '@/lib/alarm-change-socket'
import { useSession } from '@/lib/store'
import type { Alarm, AlarmWorkbenchFilters } from '@/lib/types'
import { AlarmDetail } from '@/components/alarm-detail'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'

const monitorFilters: AlarmWorkbenchFilters = { ...emptyAlarmFilters, response_state: 'UNHANDLED' }
const pageSize = 100
interface VisibleGroup { key: string; row: Alarm; round: number; reviewed: Alarm | null; note?: string; syncing?: boolean }
interface ReviewDraft { conclusion: string; remark: string }
const roundOf = (alarm: Alarm) => alarm.reminder_round ?? 1
const isPending = (alarm: Alarm) => alarm.response_state === 'UNHANDLED' && alarm.conclusion === null

/** A read-only, source-independent reminder. Only the existing review endpoint changes an alarm. */
export function CustomerAlarmMonitor() {
  const { audience, user, permissions, generation } = useSession()
  if (audience !== 'customer' || !user?.tenant_id || user.must_change_password || !permissions.includes('alarm:read')) return null
  return <Monitor key={generation}/>
}

function Monitor() {
  const [entries, setEntries] = useState<VisibleGroup[]>([])
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({})
  const [submitErrors, setSubmitErrors] = useState<Record<string, string>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [channelReady, setChannelReady] = useState(false)
  const entriesRef = useRef(entries), draftsRef = useRef(drafts)
  const seenRef = useRef(new Map<string, number>()), baselineRef = useRef(true)
  const mountedRef = useRef(true), refresh = useRef<() => void>(() => {})
  const retries = useRef(new Map<string, { payload: string; key: string }>())
  const canReview = useSession(s => s.permissions.includes('alarm:review'))
  const reasons = useReviewReasons()
  const catalog = reasons.data
  const selectable = selectableReasons(catalog)
  const eventRevision = useObjectRevision('events'), observedRevision = useRef(eventRevision)
  useEffect(() => { entriesRef.current = entries }, [entries])
  useEffect(() => { draftsRef.current = drafts }, [drafts])
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false } }, [])
  useEffect(() => {
    if (observedRevision.current === eventRevision) return
    observedRevision.current = eventRevision
    refresh.current()
  }, [eventRevision])
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined, reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let running = false, reloadRequested = false, connecting = false, lastHead = ''
    let authorityVersion = 0, reading: AbortController | null = null
    let connected = false
    let previous: Map<string, Alarm> | undefined
    const live = () => !controller.signal.aborted
    function updateEntries(transform: (current: VisibleGroup[]) => VisibleGroup[]) {
      if (!live()) return
      const current = entriesRef.current, next = transform(current)
      if (next === current) return
      entriesRef.current = next
      setEntries(next)
    }
    function reconnect() {
      if (!live() || reconnectTimer !== undefined) return
      reconnectTimer = setTimeout(() => { reconnectTimer = undefined; void connect() }, 5000)
    }
    const channel = new AlarmChangeSocket({
      state: () => {},
      head: head => {
        if (!live()) return
        const position = `${head.stream_id}:${head.sequence}`
        if (position !== lastHead) { lastHead = position; void load() }
      },
      authorityLost: () => {
        if (!live()) return
        authorityVersion++; previous = undefined; reading?.abort(); seenRef.current.clear(); baselineRef.current = true; retries.current.clear()
        updateEntries(() => []); setDraftsRef({}); setSubmitErrors({}); setBusyKey(null); setSelectedKey(null); setDetailId(null); setError(''); reconnect(); void load()
      },
      lifecycle: event => {
        if (!live()) return
        connecting = false
        setChannelReady(event.type === 'ready')
        if (event.type === 'ready') { connected = true; return }
        const lostConnection = connected
        connected = false
        if (event.reason === 'cancelled' || event.reason === 'authority-changed') return
        // Only a lost live connection requires a catch-up. Failed handshakes
        // must not repeatedly silence a healthy HTTP monitor.
        if (lostConnection) rebase()
        reconnect()
      },
    })
    function setDraftsRef(next: Record<string, ReviewDraft>) { draftsRef.current = next; setDrafts(next) }
    async function resolveReviewed(entry: VisibleGroup, signal: AbortSignal, readable: () => boolean) {
      try {
        const detail = await api.alarm(entry.row.id, signal)
        if (!readable()) return
        updateEntries(list => list.map(item => item.key === entry.key ? (
          detail.response_state === 'HANDLED' && !!detail.conclusion
            ? { ...item, row: detail, reviewed: detail, note: undefined, syncing: false }
            : { ...item, note: '已不在待复核列表，复核状态待服务端确认', syncing: false }
        ) : item))
      } catch (cause) {
        if (!readable()) return
        if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) updateEntries(list => list.filter(item => item.key !== entry.key))
        else updateEntries(list => list.map(item => item.key === entry.key ? { ...item, note: '复核结果同步失败，待刷新重试', syncing: false } : item))
      }
    }
    function rebase() {
      baselineRef.current = true
      reading?.abort()
      void load()
    }
    async function load() {
      if (!live()) return
      if (running) { reloadRequested = true; return }
      clearTimeout(timer); running = true
      const capturedAuthority = authorityVersion, request = new AbortController()
      reading = request
      const readable = () => live() && !request.signal.aborted && capturedAuthority === authorityVersion
      const baseline = baselineRef.current
      try {
        const current = new Map<string, Alarm>()
        for (let page = 1; ; page++) {
          const data = await api.alarmWorkbench(monitorFilters, page, pageSize, request.signal, undefined, undefined, 'PENDING')
          if (!readable()) return
          const invalid = validateAlarmWorkbench(data, monitorFilters, page, pageSize, { groupView: 'PENDING' })
          if (invalid) throw new Error(invalid)
          for (const alarm of data.items) current.set(alarmGroupKey(alarm), alarm)
          if (page * data.size >= data.total) break
        }
        if (!readable()) return
        const seen = seenRef.current
        let changed = previous !== undefined && previous.size !== current.size
        if (baseline) baselineRef.current = false
        const next = new Map(entriesRef.current.map(entry => [entry.key, entry]))
        for (const row of current.values()) {
          const key = alarmGroupKey(row), round = roundOf(row), existing = next.get(key), prior = seen.get(key)
          const priorRow = previous?.get(key)
          if (previous && (priorRow?.id !== row.id || priorRow.revision !== row.revision)) changed = true
          if (row.history_only === true) { seen.set(key, Math.max(prior ?? 0, round)); continue }
          const freshRound = prior === undefined || round > prior, eligible = row.reminder_due !== false
          if (!baseline && freshRound && eligible) {
            seen.set(key, Math.max(prior ?? 0, round))
            if (existing) next.set(key, { ...existing, row, round, reviewed: existing.reviewed && round <= existing.round ? existing.reviewed : null, note: undefined })
            else next.set(key, { key, row, round, reviewed: null })
            continue
          }
          if (baseline) seen.set(key, Math.max(prior ?? 0, round))
          if (existing) next.set(key, { ...existing, row, round, reviewed: existing.reviewed && round > existing.round ? null : existing.reviewed, note: undefined })
        }
        previous = current
        if (changed) {
          // This snapshot already covers our own event. Concurrent changes still advance past it.
          observedRevision.current++
          publishObjectChange('events')
        }
        if (next.size) updateEntries(() => [...next.values()])
        setError('')
        for (const entry of next.values()) if (!current.has(entry.key) && !entry.reviewed) void resolveReviewed(entry, request.signal, readable)
      } catch (cause) {
        if (readable()) { baselineRef.current = true; setError(errorMessage(cause)) }
      } finally {
        running = false
        if (live()) {
          const delay = reloadRequested ? 0 : 5000
          reloadRequested = false
          timer = setTimeout(() => void load(), delay)
        }
      }
    }
    async function connect() {
      if (!live() || connecting || channel.getReady()) return
      connecting = true
      try {
        const baseline = await getAlarmChanges({}, controller.signal)
        if (!live()) return
        const coordinate = readChangeCoordinate(baseline.next_cursor)
        lastHead = `${coordinate.stream_id}:${coordinate.sequence}`
        const connection = channel.connect(baseline.next_cursor, useSession.getState().generation)
        connecting = true
        await connection
      } catch {
        if (live()) { connecting = false; setChannelReady(false); reconnect() }
      }
    }
    refresh.current = () => { void load() }
    const foreground = () => { if (document.visibilityState === 'visible') { rebase(); void connect() } }
    document.addEventListener('visibilitychange', foreground)
    void load(); void connect()
    return () => { controller.abort(); reading?.abort(); clearTimeout(timer); clearTimeout(reconnectTimer); channel.disconnect(false); document.removeEventListener('visibilitychange', foreground); refresh.current = () => {} }
  }, [])

  const pendingCount = entries.filter(entry => !entry.reviewed && isPending(entry.row)).length
  const active = entries.find(entry => entry.key === selectedKey) ?? entries[0]
  const open = entries.length > 0 && !detailId
  const tone = open && pendingCount > 0
  const sound = useAlarmTone(tone)

  function draftFor(key: string): ReviewDraft { return draftsRef.current[key] ?? { conclusion: '', remark: '' } }
  function updateDraft(key: string, patch: Partial<ReviewDraft>) {
    const next = { ...draftsRef.current, [key]: { ...draftFor(key), ...patch } }
    draftsRef.current = next; setDrafts(next)
  }
  function closePopup() {
    const closed = entriesRef.current
    entriesRef.current = []; setEntries([]); setSelectedKey(null)
    const nextDrafts = { ...draftsRef.current }
    for (const entry of closed) delete nextDrafts[entry.key]
    draftsRef.current = nextDrafts; setDrafts(nextDrafts); setSubmitErrors({}); setDetailId(null)
  }
  function openDetail(entry: VisibleGroup) { setDetailId(entry.row.id) }
  async function submitReview(event: FormEvent, entry: VisibleGroup) {
    event.preventDefault()
    if (!canReview || busyKey || entry.reviewed || !isPending(entry.row)) return
    const draft = draftFor(entry.key), reason = selectable.find(item => item.code === draft.conclusion)
    const setFailure = (message: string) => setSubmitErrors(prev => ({ ...prev, [entry.key]: message }))
    if (!reason) { setFailure('请选择当前可用的复核结论'); return }
    const remark = draft.remark.trim()
    if (reason.require_remark && !remark) { setFailure('该复核结论必须填写备注'); return }
    if (!Number.isSafeInteger(entry.row.revision) || entry.row.revision < 0) { setFailure('当前报警版本未确认，请刷新后重试'); return }
    const body: AlarmReviewBody = { expected_revision: entry.row.revision, conclusion: reason.code, remark }
    const payload = JSON.stringify(body), prior = retries.current.get(entry.key)
    if (!prior || prior.payload !== payload) retries.current.set(entry.key, { payload, key: crypto.randomUUID() })
    const idempotencyKey = retries.current.get(entry.key)!.key
    setBusyKey(entry.key); setFailure('')
    try {
      const updated = await alarmApi.review(entry.row.id, body, idempotencyKey, undefined, undefined)
      if (!mountedRef.current) return
      retries.current.delete(entry.key)
      const nextDrafts = { ...draftsRef.current }; delete nextDrafts[entry.key]; draftsRef.current = nextDrafts; setDrafts(nextDrafts)
      setSubmitErrors(prev => { const next = { ...prev }; delete next[entry.key]; return next })
      const next = entriesRef.current.map(item => item.key === entry.key ? { ...item, row: updated, reviewed: updated, note: undefined } : item)
      entriesRef.current = next; setEntries(next)
      refresh.current()
    } catch (cause) {
      if (!mountedRef.current) return
      if (cause instanceof ApiError && cause.status === 409 && cause.code === 'ALREADY_REVIEWED') {
        setFailure('该报警组本轮已复核，正在同步复核结果。')
        refresh.current()
      } else setFailure(errorMessage(cause))
    } finally { if (mountedRef.current) setBusyKey(null) }
  }

  const activeDraft = active ? draftFor(active.key) : { conclusion: '', remark: '' }
  const activeError = active ? submitErrors[active.key] : undefined
  const reviewedByOther = active?.reviewed ? conclusionLabel(active.reviewed.conclusion, catalog) : ''
  const listItem = (entry: VisibleGroup) => {
    const reviewed = !!entry.reviewed
    return <button type="button" className="fire-reminder-group" aria-pressed={entry.key === active?.key} data-alarm-group={entry.key} onClick={() => setSelectedKey(entry.key)}>
      <strong>{entry.row.device_name?.trim() || '未登记'}</strong>
      <span>{entry.row.address?.trim() || '未登记'}</span>
      <small>{reviewed ? `已复核 · ${conclusionLabel(entry.reviewed!.conclusion, catalog)}` : '待复核'} · 累计 {alarmGroupCount(entry.row)} 次</small>
    </button>
  }
  return <>
    {error && <div role="alert" className="notice">报警自动刷新失败：{error}。网络恢复后自动重试；不能据此判断无报警。<Button type="button" variant="outline" size="sm" onClick={() => refresh.current()}>立即重试</Button></div>}
    <details><summary>本次值班提示音：{sound.file?.name ?? '未选择，仅弹窗'}</summary>
      <label>本机音频（不上传，刷新后重选）<input type="file" accept="audio/*" onChange={event => sound.select(event.target.files?.[0])}/></label>
    </details>
    {!channelReady && <p role="status" className="muted-note">报警即时通道正在连接；期间每5秒补查一次。网络异常时不能保证即时提醒。</p>}
    <Modal open={open} centered title={<h2 className="fire-reminder-title"><Flame aria-hidden="true" size={24}/>火灾报警提醒</h2>}
      width={entries.length > 1 ? 820 : 520} footer={null} closable={false} mask={{ closable: false }} destroyOnHidden onCancel={closePopup}>
        {sound.blocked && <p role="alert">提示音未能播放，请检查声音权限和文件格式。</p>}
      {active && <div className="fire-reminder-body" data-alarm-popup>
        <div className="fire-reminder-actions">
          <span role="status" data-alarm-pending-count={pendingCount}>待复核 {pendingCount} 组{entries.length !== pendingCount ? ` · 已复核 ${entries.length - pendingCount} 组` : ''}</span>
          <Button variant="outline" onClick={closePopup} data-alarm-popup-close>{pendingCount > 0 && entries.length === 1 ? '稍后处理' : '关闭弹窗'}</Button>
        </div>
        <div className={entries.length > 1 ? 'fire-reminder-multi' : undefined}>
          {entries.length > 1 && <nav className="fire-reminder-list" aria-label="待复核报警组列表">{entries.map(listItem)}</nav>}
          <div className="fire-reminder-detail">
            {active.reviewed ? <div className="notice" role="status" data-alarm-reviewed>已复核：{reviewedByOther}{active.reviewed.remark ? ` · 备注：${active.reviewed.remark}` : ''}。本机弹窗保留至手动关闭，提示音已停止该组。</div> : <p><strong>有火灾报警。</strong>请立即按消防预案核查现场。</p>}
            {active.note && <p className="muted-note" role="status">{active.note}</p>}
            <dl className="fire-reminder-facts">
              <div><dt>设备编号</dt><dd className="mono">{active.row.device_eui?.trim() || '未登记'}</dd></div>
              <div><dt>设备名称</dt><dd><h3>{active.row.device_name?.trim() || '未登记'}</h3></dd></div>
              <div><dt>安装地址</dt><dd>{active.row.address?.trim() || '未登记'}</dd></div>
              <div><dt>来源发生时间</dt><dd>{alarmTimeText(active.row)}</dd></div>
              <div><dt>平台接收时间</dt><dd>{alarmReceivedText(active.row)}</dd></div>
              <div><dt>累计上报 / 最近</dt><dd>{alarmGroupCount(active.row)} 次 · {alarmGroupLastText(active.row)}</dd></div>
            </dl>
            {!active.reviewed && canReview && <form className="form-stack" onSubmit={event => void submitReview(event, active)}>
              <div className="field"><Label htmlFor={`monitor-conclusion-${active.key}`}>复核结论</Label>
                <select id={`monitor-conclusion-${active.key}`} className="native-select" value={activeDraft.conclusion} disabled={busyKey === active.key} required onChange={event => { updateDraft(active.key, { conclusion: event.target.value }); setSubmitErrors(prev => { const next = { ...prev }; delete next[active.key]; return next }) }}>
                  <option value="">请选择现场核查结论</option>
                  {selectable.map(item => <option key={item.code} value={item.code}>{item.label}{item.require_remark ? '（备注必填）' : ''}</option>)}
                </select>
                {reasons.error != null && <p className="muted-note">复核结论目录读取失败，当前显示平台默认选项；提交仍以服务端校验为准。</p>}
              </div>
              <div className="field"><Label htmlFor={`monitor-remark-${active.key}`}>现场情况 / 处置备注</Label>
                <textarea id={`monitor-remark-${active.key}`} value={activeDraft.remark} maxLength={2000} rows={2} placeholder="请填写现场核查情况与处置过程" disabled={busyKey === active.key} onChange={event => updateDraft(active.key, { remark: event.target.value })}/>
              </div>
              {activeError && <div className="notice" role="alert">{activeError}</div>}
              <div className="fire-reminder-actions">
                <Button type="button" variant="outline" onClick={() => openDetail(active)}>完整详情</Button>
                <Button type="submit" variant="destructive" disabled={busyKey === active.key}>{busyKey === active.key ? '正在提交…' : '提交复核结论'}</Button>
              </div>
            </form>}
            {!active.reviewed && !canReview && <div className="fire-reminder-actions">
              <Button variant="outline" onClick={() => openDetail(active)}>查看报警</Button>
            </div>}
            {active.reviewed && <div className="fire-reminder-actions">
              <Button variant="outline" onClick={() => openDetail(active)}>查看详情</Button>
            </div>}
            {activeError && !(!active.reviewed && canReview) && <div className="notice" role="alert">{activeError}</div>}
          </div>
        </div>
        <p className="muted-note">关闭提醒不等于处置报警或设备恢复。仅新上报触发弹窗；同一组在复核有效期内不重复提醒。</p>
      </div>}
    </Modal>
    <AlarmDetail alarmId={detailId} startReview={false} onClose={() => { setDetailId(null); refresh.current() }} onChanged={() => refresh.current()}/>
  </>
}
