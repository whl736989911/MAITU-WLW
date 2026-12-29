import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { api } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { allowedPage, type Alarm, type AlarmWorkbenchFilters, type AlarmWorkbenchMetrics, type AlarmWorkbench } from '@/lib/types'
import { compileAlarmDraft, emptyAlarmDraft, emptyAlarmFilters, validateAlarmWorkbench, type AlarmFilterDraft } from '@/lib/alarm-workbench'
import { alarmGroupCount, alarmGroupKey } from '@/lib/alarm-time'
import { defaultReviewReasons, conclusionLabel, catalogItems } from '@/lib/alarm-conclusions'
import type { AlarmReviewReasons } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import type { AlarmGroupView, AlarmExportFormat } from '@/lib/alarm-api'
import { AlarmTable } from '@/components/data-tables'
import { AlarmGroupTable } from '@/components/alarm-group-table'
import { AlarmReview } from '@/components/alarm-review'
import { AlarmDetail } from '@/components/alarm-detail'
import { AlarmMembers } from '@/components/alarm-members'
import { AlarmBatchReview } from '@/components/alarm-batch-review'
import { AlarmConfigVoice } from '@/components/alarm-config-voice'
import { DataTransferActions } from '@/components/data-transfer-actions'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PageHelp } from '@/components/page-tools'
import { useObjectRevision } from '@/lib/object-events'
import { publishObjectChange } from '@/lib/object-events'
import { useReviewListReturn } from '@/components/use-review-list-return'
import { Empty, ErrorNotice, Loading, PageHeading, Pager, RefreshButton } from '@/components/common'
const AlarmChangesPanel = lazy(() => import('@/components/alarm-changes').then(m => ({ default: m.AlarmChangesPanel })))
interface ChangeBridge { nonce: number; query: string; generation: number; authorityEpoch: number; signal: AbortSignal; controller: AbortController; stop: () => void; resolve: () => void; reject: (error: unknown) => void }
const metricLabels: [keyof AlarmWorkbenchMetrics, string][] = [['alarm_total', '匹配报警总数'], ['unhandled', '人工未处理'], ['handled', '人工已处理'], ['unrecovered', '物理未恢复（FIRE）'], ['recovered', '物理已恢复（NORMAL）'], ['true_fire', '当前复核为真实火警']]
const groupViews: [AlarmGroupView, string][] = [['PENDING', '待复核'], ['CONTINUING', '持续报警'], ['ALL', '全部报警']]
const exportFormats: [AlarmExportFormat, string][] = [['GROUPED', '归并记录（每组一行）'], ['RAW', '逐条原始记录'], ['BOTH', '归并 + 原始两个工作表（仅 XLSX）']]
export function AlarmsPage() {
  const { user, audience, permissions, generation, token } = useSession()
  const identity = useRef({ token, permissions: permissions.join('|'), audience, userId: user?.id, userTenantId: user?.tenant_id, userType: user?.user_type, revision: 0 })
  if (identity.current.token !== token || identity.current.permissions !== permissions.join('|') || identity.current.audience !== audience || identity.current.userId !== user?.id || identity.current.userTenantId !== user?.tenant_id || identity.current.userType !== user?.user_type) identity.current = { token, permissions: permissions.join('|'), audience, userId: user?.id, userTenantId: user?.tenant_id, userType: user?.user_type, revision: identity.current.revision + 1 }
  if (!user || user.must_change_password || !allowedPage('alarms', audience, permissions)) return <Empty title="当前账户无报警查看权限"/>
  return <AlarmWorkbenchContent key={`${generation}:${identity.current.revision}`} management={audience === 'management'}/>
}
function FilterSummary({ filters, confirmed, reasons }: { filters: AlarmWorkbenchFilters; confirmed: boolean; reasons?: AlarmReviewReasons }) {
  const names: Record<string, string> = { FIRE: '火警', NORMAL: '正常', UNHANDLED: '未处理', HANDLED: '已处理', UNREVIEWED: '未复核（结论NULL）' }
  const conclusionText = filters.conclusion === null ? '全部' : filters.conclusion === 'UNREVIEWED' ? names.UNREVIEWED : conclusionLabel(filters.conclusion, reasons)
  return <section className="alarm-applied-filters">
<h3>{confirmed ? '实际应用条件（服务端已确认）' : '当前请求条件（等待服务端确认）'}</h3>
<dl>
<div><dt>字面关键字</dt><dd>{filters.keyword || '无条件'}</dd></div>
<div><dt>物理状态</dt><dd>{filters.physical_state === null ? '全部' : names[filters.physical_state] ?? filters.physical_state}</dd></div>
<div><dt>人工处置</dt><dd>{filters.response_state === null ? '全部' : names[filters.response_state] ?? filters.response_state}</dd></div>
<div><dt>复核结论</dt><dd>{conclusionText}</dd></div>
<div><dt>开始含</dt><dd>{filters.occurred_from ?? '无开始条件'}</dd></div>
<div><dt>结束不含</dt><dd>{filters.occurred_to ?? '无结束条件'}</dd></div>
</dl>
</section>
}
function AlarmWorkbenchContent({ management }: { management: boolean }) {
  const scopeTenantIds = useSession(s => s.scopeTenantIds), scopePlaceIds = useSession(s => s.scopePlaceIds), scopeInitialized = useSession(s => s.scopeInitialized)
  const scopeEmpty = scopeInitialized && scopeTenantIds.length === 0 && scopePlaceIds.length === 0
  const canBatch = useSession(s => s.permissions.includes('alarm:batch-review'))
  const transferEntitled = useSession(s => s.permissions.some(permission => permission.startsWith('imports:') || permission.startsWith('exports:')))
  const reasons = useReviewReasons()
  const reasonItems = catalogItems(reasons.data)
  const allowedConclusions = useMemo(() => [...new Set([...catalogItems(reasons.data).map(item => item.code), ...defaultReviewReasons.items.map(item => item.code)])], [reasons.data])
  const [page, setPage] = useState(1), [size, setSize] = useState<number | undefined>()
  const [draft, setDraft] = useState<AlarmFilterDraft>({ ...emptyAlarmDraft }), [appliedDraft, setAppliedDraft] = useState<AlarmFilterDraft>({ ...emptyAlarmDraft })
  const [applied, setApplied] = useState<AlarmWorkbenchFilters>({ ...emptyAlarmFilters }), [filterError, setFilterError] = useState<unknown>()
  const [selected, setSelected] = useState<Alarm | null>(null), [detailId, setDetailId] = useState<string | null>(null), [detailTenantId, setDetailTenantId] = useState<string | undefined>(), [detailRepresentative, setDetailRepresentative] = useState<Alarm | null>(null), [notice, setNotice] = useState('')
  const [groupView, setGroupView] = useState<AlarmGroupView>('PENDING'), [exportFormat, setExportFormat] = useState<AlarmExportFormat>('GROUPED')
  const [membersGroup, setMembersGroup] = useState<Alarm | null>(null), [membersEpoch, setMembersEpoch] = useState(0)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set()), [batchOpen, setBatchOpen] = useState(false), [batchNotice, setBatchNotice] = useState('')
  const { generation } = useSession()
  const [changesOpen, setChangesOpen] = useState(false), [changeRefreshNonce, setChangeRefreshNonce] = useState(0), [knownDirty, setKnownDirty] = useState(false)
  const [authorityState, setAuthorityState] = useState({ epoch: 0, blocked: false, recovering: false })
  const authority = useRef(authorityState), recovery = useRef<{ epoch: number; nonce: number; query: string; generation: number; started: boolean; completed: boolean } | null>(null), alive = useRef(true)
  const dirtyEpoch = useRef(0), nextNonce = useRef(0), bridge = useRef<ChangeBridge | null>(null), starts = useRef(new WeakMap<AlarmWorkbench, { epoch: number; nonce: number; query: string; generation: number; authorityEpoch: number }>())
  const eventRevision = useObjectRevision('events'), handledEventRevision = useRef(eventRevision)
  const groupViewKey = management ? groupView : null
  const query = JSON.stringify([applied, page, size, scopeTenantIds, scopePlaceIds, groupViewKey])
  useEffect(() => { setPage(1); setSelectedKeys(new Set()); setMembersGroup(null); setBatchOpen(false); setBatchNotice('') }, [scopeTenantIds.join(','), scopePlaceIds.join(',')])
  function cancelBridge() { const pending = bridge.current; if (!pending) return; bridge.current = null; pending.signal.removeEventListener('abort', pending.stop); pending.controller.abort(); pending.reject(new DOMException('本次变更检查工作台重读已取消，请明确重新初始化', 'AbortError')) }
  function refreshWorkbench(signal: AbortSignal) {
    cancelBridge(); if (signal.aborted || authority.current.blocked || selected || detailId) return Promise.reject(new DOMException('请先关闭详情或复核再重建检查基线', 'AbortError'))
    return new Promise<void>((resolve, reject) => { const nonce = ++nextNonce.current, pending: ChangeBridge = { nonce, query, generation, authorityEpoch: authority.current.epoch, signal, controller: new AbortController(), stop: cancelBridge, resolve, reject }; bridge.current = pending; signal.addEventListener('abort', pending.stop, { once: true }); setChangeRefreshNonce(nonce) })
  }
  const alarms = useResource(`alarm-workbench:${query}:change-refresh:${changeRefreshNonce}:authority:${authorityState.epoch}:${scopeEmpty}`, signal => {
    const epoch = dirtyEpoch.current, authorityEpoch = authority.current.epoch, pending = bridge.current, matched = pending?.nonce === changeRefreshNonce && pending.query === query && pending.generation === generation && pending.authorityEpoch === authorityEpoch ? pending : null
    const attempt = recovery.current, restoring = attempt && attempt.epoch === authorityEpoch && attempt.nonce === changeRefreshNonce && attempt.query === query && attempt.generation === generation ? attempt : null
    if (restoring) restoring.started = true
    const combined = matched ? new AbortController() : null, stop = () => combined?.abort()
    const inputs = matched ? [signal, matched.controller.signal] : []; inputs.forEach(input => { if (input.aborted) stop(); else input.addEventListener('abort', stop, { once: true }) })
    const readSignal = combined?.signal ?? signal
    return api.alarmWorkbench(applied, page, size, readSignal, scopeTenantIds, scopePlaceIds, management ? groupView : undefined).then(value => { if (readSignal.aborted) throw new DOMException('本次工作台重读已取消', 'AbortError'); if (value && typeof value === 'object') starts.current.set(value, { epoch, nonce: changeRefreshNonce, query, generation, authorityEpoch }); return value }).finally(() => { inputs.forEach(input => input.removeEventListener('abort', stop)); if (restoring) restoring.completed = true })
  }, !scopeEmpty && (!authorityState.blocked || authorityState.recovering))
  useEffect(() => {
    if (handledEventRevision.current === eventRevision) return
    if (selected || detailId || authority.current.blocked) return
    handledEventRevision.current = eventRevision
    cancelBridge(); alarms.refresh()
  }, [eventRevision, selected, detailId, alarms.refresh, authorityState.blocked])
  const conclusionsKey = allowedConclusions.join('|')
  const invalid = useMemo(() => alarms.data ? validateAlarmWorkbench(alarms.data, applied, page, size, { conclusions: conclusionsKey.split('|'), groupView: management ? groupView : undefined }) : null, [alarms.data, applied, page, size, groupView, management, conclusionsKey])
  const candidate = !alarms.loading && !alarms.error && !invalid ? alarms.data : undefined
  const candidateProof = candidate ? starts.current.get(candidate) : undefined
  const data = !authority.current.blocked && candidateProof?.authorityEpoch === authority.current.epoch ? candidate : undefined
  const listReturn = useReviewListReturn(`${authorityState.epoch}:${query}`, !alarms.loading && !selected && !detailId && handledEventRevision.current === eventRevision)
  useEffect(() => {
    const attempt = recovery.current
    if (!attempt || !attempt.started || !attempt.completed || alarms.loading || !authority.current.recovering || attempt.epoch !== authority.current.epoch || attempt.nonce !== changeRefreshNonce || attempt.query !== query || attempt.generation !== generation) return
    recovery.current = null
    const success = !!candidate && candidateProof?.authorityEpoch === attempt.epoch && candidateProof.nonce === attempt.nonce && candidateProof.query === attempt.query && candidateProof.generation === attempt.generation
    const next = { epoch: attempt.epoch, blocked: !success, recovering: false }; authority.current = next; setAuthorityState(next)
  }, [candidate, candidateProof, alarms.loading, alarms.error, invalid, changeRefreshNonce, query, generation])
  useEffect(() => {
    const proof = data ? starts.current.get(data) : undefined
    if (!authority.current.blocked && knownDirty && proof?.authorityEpoch === authority.current.epoch && proof.epoch === dirtyEpoch.current) setKnownDirty(false)
    const pending = bridge.current
    if (authority.current.blocked || !pending || pending.authorityEpoch !== authority.current.epoch || pending.nonce !== changeRefreshNonce || pending.query !== query || pending.generation !== generation || alarms.loading) return
    bridge.current = null; pending.signal.removeEventListener('abort', pending.stop)
    if (data && proof?.nonce === pending.nonce && proof.query === pending.query && proof.generation === pending.generation) pending.resolve()
    else pending.reject(new Error('本次工作台重读未确认；不能用旧结果建立变更检查基线'))
  }, [data, alarms.loading, alarms.error, invalid, knownDirty, changeRefreshNonce, query, generation])
  useEffect(() => { alive.current = true; return () => { alive.current = false; cancelBridge() } }, [])
  useEffect(() => {
    if (!membersGroup || !data) return
    const fresh = data.items.find(item => alarmGroupKey(item) === alarmGroupKey(membersGroup))
    if (fresh && (fresh.id !== membersGroup.id || fresh.revision !== membersGroup.revision || fresh.group_last_at !== membersGroup.group_last_at)) setMembersGroup(fresh)
  }, [data, membersGroup])
  function loseAuthority(capturedEpoch: number) {
    if (!alive.current || capturedEpoch !== authority.current.epoch || authority.current.blocked) return
    const next = { epoch: capturedEpoch + 1, blocked: true, recovering: false }; authority.current = next; setAuthorityState(next); recovery.current = null; dirtyEpoch.current++; cancelBridge(); setChangesOpen(false); setSelected(null); setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null); setNotice(''); setFilterError(undefined)
    setDraft({ ...emptyAlarmDraft }); setAppliedDraft({ ...emptyAlarmDraft }); setApplied({ ...emptyAlarmFilters }); setPage(1); setSize(undefined); setGroupView('PENDING'); setMembersGroup(null); setSelectedKeys(new Set()); setBatchOpen(false); setBatchNotice('')
  }
  function recoverAuthority() {
    if (!authority.current.blocked || authority.current.recovering) return
    const nonce = ++nextNonce.current, next = { ...authority.current, recovering: true }; recovery.current = { epoch: next.epoch, nonce, query, generation, started: false, completed: false }; authority.current = next; setAuthorityState(next); setChangeRefreshNonce(nonce)
  }
  function refresh() { if (authority.current.blocked) return; cancelBridge(); alarms.refresh() }
  function markChanged() { if (authority.current.blocked) return; dirtyEpoch.current++; setKnownDirty(true) }
  function closeChanges() { cancelBridge(); setChangesOpen(false) }
  const dirty = JSON.stringify(draft) !== JSON.stringify(appliedDraft)
  function update(field: keyof AlarmFilterDraft, value: string) { setDraft(old => ({ ...old, [field]: value })); setFilterError(undefined) }
  function apply(event: FormEvent) { event.preventDefault(); cancelBridge(); try { const next = compileAlarmDraft(draft, allowedConclusions); setApplied(next); setAppliedDraft({ ...draft }); setPage(1); setFilterError(undefined); setNotice(''); setSelected(null); setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null); setSelectedKeys(new Set()); setMembersGroup(null); setBatchOpen(false); setBatchNotice(''); alarms.refresh() } catch (error) { setFilterError(error) } }
  function clear() { cancelBridge(); setDraft({ ...emptyAlarmDraft }); setAppliedDraft({ ...emptyAlarmDraft }); setApplied({ ...emptyAlarmFilters }); setPage(1); setFilterError(undefined); setNotice(''); setSelected(null); setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null); setSelectedKeys(new Set()); setMembersGroup(null); setBatchOpen(false); setBatchNotice(''); alarms.refresh() }
  function switchTab(next: AlarmGroupView) {
    if (next === groupView || authority.current.blocked) return
    cancelBridge(); setGroupView(next); setPage(1); setSelected(null); setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null); setSelectedKeys(new Set()); setMembersGroup(null); setBatchOpen(false); setBatchNotice(''); setNotice('')
  }
  function afterReview(publishedByDetail = false) {
    if (authority.current.blocked || authorityState.epoch !== authority.current.epoch) return
    if (publishedByDetail) alarms.refresh()
    else {
      publishObjectChange('events')
      listReturn.restore()
    }
    cancelBridge(); setMembersEpoch(value => value + 1); setSelectedKeys(new Set()); setBatchNotice(''); setNotice('已请求重读当前已应用条件的统计与列表；移出只表示不再匹配，不代表报警删除或物理恢复。')
  }
  function toggleSelected(alarm: Alarm) {
    if (!canBatch) return
    const key = alarmGroupKey(alarm)
    if (selectedKeys.has(key)) { const next = new Set(selectedKeys); next.delete(key); setSelectedKeys(next); setBatchNotice(''); return }
    if (alarm.history_only === true) { setBatchNotice('历史补传报警不参与批量复核选择。'); return }
    if (alarm.response_state !== 'UNHANDLED') { setBatchNotice('批量复核仅选择待复核的报警组；已复核记录如需改判须使用更正权限。'); return }
    const existing = data?.items.find(item => selectedKeys.has(alarmGroupKey(item)))
    if (existing && existing.tenant_id !== alarm.tenant_id) { setBatchNotice('批量复核须仅选择同一单位的报警组；请先取消已选的其他单位组。'); return }
    setBatchNotice(''); setSelectedKeys(new Set([...selectedKeys, key]))
  }
  function afterBatch(count: number) {
    if (authority.current.blocked || authorityState.epoch !== authority.current.epoch) return
    setSelectedKeys(new Set()); setBatchOpen(false); setBatchNotice(`已确认批量复核 ${count} 组；正在重读统计与列表。`); setMembersEpoch(value => value + 1)
    cancelBridge(); publishObjectChange('events'); alarms.refresh()
  }
  if (scopeEmpty) return <><PageHeading eyebrow="ALARMS · 报警管理" title="报警筛选与口径统计" description="当前单位/位置范围未选择。"/><Empty title="当前范围未选择">请在单位与位置筛选选择至少一个单位或位置。</Empty></>
  if (authorityState.blocked) return <><PageHeading eyebrow="ALARMS · 权限未确认" title="当前报警范围权限未确认" description="授权变化，旧行、统计、确认时间与敏感详情已隐藏；检查和草稿已销毁，不自动重读或退出仍在的会话。"/><div className="notice" role="alert" data-alarm-authority-blocked>当前范围已进入安全屏障，需显式真实重读确认权限；此前筛选草稿已清除。</div><Button type="button" disabled={authorityState.recovering} onClick={recoverAuthority}>重新读取当前工作台确认权限</Button>{authorityState.recovering && <Loading/>}{alarms.error != null && <ErrorNotice error={alarms.error}/>}<p>失败或未确认仍隐藏旧缓存；恢复成功也不会重开旧详情、备注、检查位置或信号通道。</p></>
  const selectedAlarms = data ? data.items.filter(alarm => selectedKeys.has(alarmGroupKey(alarm))) : []
  const exportFilters = management ? {
    unit_ids: scopeTenantIds.join(','), place_ids: scopePlaceIds.join(','),
    keyword: applied.keyword, physical_state: applied.physical_state ?? '', response_state: applied.response_state ?? '', conclusion: applied.conclusion ?? '',
    occurred_from: applied.occurred_from ?? '', occurred_to: applied.occurred_to ?? '', group_view: groupView, alarm_format: exportFormat,
  } : undefined
  return <>
<PageHeading eyebrow="ALARMS · 报警管理" title="报警管理" description="按待复核、持续报警和全部报警查看归并归组；逐条原始记录在成员明细中核对。复核、更正与物理恢复分别留痕。">
<PageHelp title="报警归并与复核口径"><div className="form-stack"><p>默认展示待复核报警组；持续报警为已复核但同组仍有未恢复的有效新报；全部报警按组一行展示。归并和复核不改变设备物理状态。</p><p>首次、最近和累计次数来自归并组；时间优先使用可信设备上报时间，缺失或不可信时按平台接收时间回退并标明依据，详情保留原始设备时间。</p><p>复核有效期从完成复核起算；到期后首次同组有效新报重新进入待复核。更正保留逐次原记录，不重算有效期。批量复核须明确列出对象并二次确认，不授予更正权限。</p><p>条件按 AND 组合；默认不设置“今天”或“近七天”窗口。统计覆盖全部匹配页，不只是当前页。北京时间范围开始含、结束不含。</p></div></PageHelp>
<RefreshButton onClick={refresh}/><Button type="button" variant="outline" onClick={() => { if (!authority.current.blocked) setChangesOpen(true) }}><SlidersHorizontal/>打开报警变更检查</Button>
{management && transferEntitled && <>
<label className="field">导出内容<select aria-label="导出内容" className="native-select" value={exportFormat} onChange={event => setExportFormat(event.target.value as AlarmExportFormat)}>{exportFormats.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
<DataTransferActions kind="ALARMS" label="导出报警记录" filters={exportFilters} exportFormat={exportFormat === 'BOTH' ? 'XLSX' : undefined} exportFormats={exportFormat === 'BOTH' ? ['XLSX'] : undefined}/>
</>}
</PageHeading>
{management && <nav className="alarm-group-tabs" role="tablist" aria-label="报警管理页签">{groupViews.map(([id, label]) => <Button key={id} type="button" role="tab" aria-selected={groupView === id} variant={groupView === id ? 'default' : 'outline'} onClick={() => switchTab(id)}>{label}</Button>)}</nav>}
{knownDirty && <p className="notice" role="status" data-alarm-change-dirty>已知有已发布报警变更；当前工作台需刷新。提示不是报警数，关闭检查面板不会清除本提示。</p>}
{changesOpen && <Suspense fallback={<Loading/>}><AlarmChangesPanel refreshWorkbench={refreshWorkbench} onHint={markChanged} close={closeChanges} blocked={!!selected || !!detailId} authorityEpoch={authorityState.epoch} onAuthorityLost={loseAuthority}/></Suspense>}
<details className="secondary-controls alarm-filter-panel">
<summary>筛选报警{(applied.keyword || applied.physical_state || applied.response_state || applied.conclusion || applied.occurred_from || applied.occurred_to) && ' · 已提交筛选'}{dirty && ' · 修改未应用'}</summary>
<div className="secondary-controls-body">
<form onSubmit={apply} className="alarm-filter-form">
<div className="alarm-filter-grid">
<div className="field alarm-keyword">
<Label htmlFor="alarm-keyword">关键字（报警ID/名称/地址快照）</Label>
<Input id="alarm-keyword" value={draft.keyword} onChange={e => update('keyword', e.target.value)} placeholder="字面包含查询，不查当前设备目录或EUI"/>
</div>
<div className="field">
<Label htmlFor="alarm-physical">物理状态筛选</Label>
<select id="alarm-physical" className="native-select" value={draft.physical_state} onChange={e => update('physical_state', e.target.value)}>
<option value="">全部物理状态</option>
<option value="FIRE">未恢复（FIRE）</option>
<option value="NORMAL">已恢复（NORMAL）</option>
</select>
</div>
<div className="field">
<Label htmlFor="alarm-response">人工处置筛选</Label>
<select id="alarm-response" className="native-select" value={draft.response_state} onChange={e => update('response_state', e.target.value)}>
<option value="">全部人工状态</option>
<option value="UNHANDLED">未处理（UNHANDLED）</option>
<option value="HANDLED">已处理（HANDLED）</option>
</select>
</div>
<div className="field">
<Label htmlFor="alarm-conclusion">复核结论筛选</Label>
<select id="alarm-conclusion" className="native-select" value={draft.conclusion} onChange={e => update('conclusion', e.target.value)}>
<option value="">全部复核结论</option>
<option value="UNREVIEWED">未复核（结论NULL）</option>{reasonItems.map(item => <option key={item.code} value={item.code}>{item.label}（{item.code}）</option>)}</select>
</div>
<div className="field">
<Label htmlFor="alarm-from">开始时间（北京时间）</Label>
<Input id="alarm-from" type="datetime-local" step="0.000001" value={draft.occurred_from} onChange={e => update('occurred_from', e.target.value)}/>
</div>
<div className="field">
<Label htmlFor="alarm-to">结束时间（北京时间）</Label>
<Input id="alarm-to" type="datetime-local" step="0.000001" value={draft.occurred_to} onChange={e => update('occurred_to', e.target.value)}/>
</div>
</div>
<p className="muted-note">北京时间 UTC+08:00，开始含/结束不含，按报警发生时间（occurred_at 为空时服务端按 received_at 回退并标明依据）；仅填一侧也合法。字面补明确+08:00，不依赖浏览器本地时区，不自动换边界/取今天。%_!与SQL片段只作普通文本。</p>{filterError != null && <>
<ErrorNotice error={filterError}/>
<p className="muted-note">草稿未应用；当前已确认统计仍使用之前已应用条件。</p>
</>}<div className="alarm-filter-actions">
<Button type="submit">应用筛选</Button>
<Button type="button" variant="outline" onClick={clear}>清空筛选</Button>
<label className="size-picker">
<SlidersHorizontal size={15}/>
<select aria-label="每页报警条数" value={size ?? ''} onChange={e => { const next = e.target.value; if (next === '' || ['20', '50', '100'].includes(next)) { cancelBridge(); setPage(1); setSize(next === '' ? undefined : Number(next)); setSelectedKeys(new Set()); setMembersGroup(null); setBatchOpen(false) } }}>
<option value="">服务端默认条数</option>
<option value="20">20 条 / 页</option>
<option value="50">50 条 / 页</option>
<option value="100">100 条 / 页</option>
</select>
</label>
</div>{dirty && <p className="notice" role="status">草稿修改未应用；统计与列表仍沿用已应用条件，翻页不会偷偷采用新草稿。</p>}</form>
</div>
</details><div {...listReturn.listProps} role="region" aria-label="报警查询结果">{notice && <div className="notice" role="status">{notice}</div>}<section className="alarm-query-results" aria-busy={alarms.loading}>
<h2>本次查询统计（所有匹配页）</h2>
{!!data?.metrics.history_only && <p className="muted-note">含历史补传 {data.metrics.history_only} 条，仅留档，不计入人工待办。</p>}
<div className="alarm-metric-grid">{metricLabels.map(([key, label]) => <Card key={key} className="alarm-query-metric">
<CardContent>
<span>{label}</span>
<strong data-workbench-metric={key}>{data ? data.metrics[key] : '未确认'}</strong>
</CardContent>
</Card>)}</div>{!data && <>{alarms.loading ? <Loading/> : alarms.error != null ? <ErrorNotice error={alarms.error} retry={refresh}/> : invalid ? <div className="notice" role="alert">
<strong>本次查询统计未确认</strong>
<p>{invalid}；不显示权威指标或错配列表，不补0。请刷新或核对已应用条件。</p>
</div> : null}</>}</section>{data && <Card className="list-card">
<CardContent>
<div className="section-header alarm-list-title">
<h2>{management ? '当前筛选报警组（每组一行）' : '当前筛选报警记录'}</h2>
<span className="muted-note">按最近报警时间倒序排列</span>
</div>
{canBatch && <div className="alarm-batch-bar" role="region" aria-label="批量复核选择">
<span>已选择 {selectedAlarms.length} 个待复核报警组</span>
<Button type="button" disabled={selectedAlarms.length === 0} onClick={() => setBatchOpen(true)}>批量复核（{selectedAlarms.length} 组）</Button>
{batchNotice && <p className="notice" role="status">{batchNotice}</p>}
</div>}
{data.items.length ? (management
  ? <AlarmGroupTable items={data.items} reasons={reasons.data} selectable={canBatch} selectedKeys={selectedKeys} onToggle={toggleSelected}
      onSelect={alarm => { if (authority.current.blocked || authorityState.epoch !== authority.current.epoch) return; cancelBridge(); setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null); setSelected(alarm) }}
      onDetailSelect={alarm => { if (authority.current.blocked || authorityState.epoch !== authority.current.epoch || !alarm.tenant_id) return; cancelBridge(); setSelected(null); setDetailId(alarm.id); setDetailTenantId(alarm.tenant_id); setDetailRepresentative(alarm) }}
      onMembersSelect={alarm => { if (authority.current.blocked || authorityState.epoch !== authority.current.epoch) return; cancelBridge(); setSelected(null); setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null); setMembersGroup(alarm) }}/>
  : <>{canBatch && <fieldset className="alarm-batch-select"><legend>批量复核选择（仅待复核组；历史补传不可选）</legend>{data.items.map(alarm => { const key = alarmGroupKey(alarm), selectable = alarm.response_state === 'UNHANDLED' && alarm.history_only !== true; return <label key={key}><input type="checkbox" aria-label={`选择报警组 ${alarm.device_name?.trim() || alarm.id}`} checked={selectedKeys.has(key)} disabled={!selectable} onChange={() => toggleSelected(alarm)}/> {alarm.device_name?.trim() || '未登记名称'} · {alarm.address?.trim() || '未登记地址'} · 累计 {alarmGroupCount(alarm)} 次{alarm.history_only === true ? '（历史补传不可选）' : alarm.response_state === 'HANDLED' ? '（已复核）' : ''}</label> })}</fieldset>}<AlarmTable items={data.items} onSelect={alarm => { if (authority.current.blocked || authorityState.epoch !== authority.current.epoch) return; cancelBridge(); setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null); setSelected(alarm) }} onDetailSelect={alarm => { if (authority.current.blocked || authorityState.epoch !== authority.current.epoch || !alarm.tenant_id) return; cancelBridge(); setSelected(null); setDetailId(alarm.id); setDetailTenantId(alarm.tenant_id); setDetailRepresentative(alarm) }}/></>) : data.total === 0 ? <Empty title="当前条件无匹配报警">真实聚合为0，不改写/删除任何报警或补造记录。</Empty> : <Empty title="当前页无记录，匹配总量仍非0">
<Button type="button" variant="outline" onClick={() => { cancelBridge(); setPage(1); setSelectedKeys(new Set()); setMembersGroup(null) }}>返回第1页（沿用已应用条件）</Button>
</Empty>}<Pager page={data.page} size={data.size} total={data.total} onChange={next => { cancelBridge(); setPage(next); setSelectedKeys(new Set()); setMembersGroup(null); setBatchOpen(false); setBatchNotice('') }}/>
</CardContent>
</Card>}
</div>
{management && membersGroup && <AlarmMembers key={`${alarmGroupKey(membersGroup)}:${membersGroup.revision}:${membersEpoch}`} group={membersGroup} onOpen={(member, representative) => { if (authority.current.blocked || authorityState.epoch !== authority.current.epoch) return; cancelBridge(); setSelected(null); setDetailId(member.id); setDetailTenantId(member.tenant_id ?? representative.tenant_id); setDetailRepresentative(representative) }}/>}
{batchOpen && selectedAlarms.length > 0 && <AlarmBatchReview items={selectedAlarms} onClose={() => setBatchOpen(false)} onCompleted={() => afterBatch(selectedAlarms.length)}/>}
<details className="secondary-controls">
<summary>查询条件与统计说明{!data && ' · 尚未确认'}</summary>
<div className="secondary-controls-body">
{data && <p className="alarm-query-asof">查询评估时刻 as_of（服务端原值）：<time dateTime={data.as_of}>{data.as_of}</time> · timezone {data.timezone}。不是设备上报/报警新建时间。</p>}
<FilterSummary filters={data?.filters ?? applied} confirmed={!!data} reasons={reasons.data}/>
<p className="muted-note">时间字段 ALARM_OCCURRED_AT · 开始含/结束不含 · FILTERED_ALL_PAGES；人工、物理独立。当前复核为真实火警按当前有效结论TRUE_FIRE，可改判，不把每条FIRE或发生日期当已核实火灾。</p>
</div>
</details>
<AlarmReview alarm={selected} onClose={() => setSelected(null)} afterClose={listReturn.restore} onReviewed={afterReview}/>
<AlarmDetail alarmId={detailId} tenantId={detailTenantId} representative={detailRepresentative} onClose={() => { setDetailId(null); setDetailTenantId(undefined); setDetailRepresentative(null) }} afterClose={listReturn.restore} onChanged={() => afterReview(true)}/>
{selected?.event_type === 'FIRE' && selected.tenant_id && <AlarmConfigVoice tenantId={selected.tenant_id} sourceId={selected.id} eventType="FIRE" occurredAt={selected.occurred_at ?? '发生时间未知'}/>}
</>
}
