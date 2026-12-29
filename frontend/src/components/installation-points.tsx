import { useRef, useState, type FormEvent } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Records } from '@/pages/maintenance-records'
import { api, request } from '@/lib/api'
import type { AnomalyEvent } from '@/lib/duty-api'
import { DataTransferActions } from './data-transfer-actions'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { dateTime } from '@/lib/format'
import { placePath } from '@/lib/place-tree'
import { publishObjectChange } from '@/lib/object-events'
import type { Alarm, Paginated, Device, PlaceNode, ScopeUnit } from '@/lib/types'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import {
  AssignmentActionSheet, BatchLockSheet, PointActionSheet, assignmentActionAllowed,
  assignmentActionLabel, installationApi, placeLabel, segmentActionLabel, segmentKindLabels,
  segmentTimeText, type AssignmentAction, type InstallationPoint, type PointAction, type StockKind,
} from './device-assignments'

type LedgerView = 'POINTS' | StockKind
import { LocalAnalysis } from './local-analysis'

function PointEvents({ tenantId, pointId, kind }: { tenantId: string; pointId: string; kind: 'ALARMS' | 'FAULTS' }) {
  const [page, setPage] = useState(1)
  const alarm = kind === 'ALARMS'
  const label = alarm ? '报警' : '异常'
  const params = new URLSearchParams({ point_id: pointId, page: String(page), size: '10' })
  const path = '/management/' + (alarm ? 'alarms' : 'duty/anomalies') + '?' + params
  const events = useResource(tenantId + ':' + path, signal => request<Paginated<Alarm | AnomalyEvent>>(path, { tenantScoped: true, tenantId, signal }))
  if (events.loading) return <Loading/>
  if (events.error != null) return <ErrorNotice error={events.error} retry={events.refresh}/>
  const data = events.data
  if (!data?.total) return <Empty title={'本点暂无可见' + label}/>
  return <>
    <DataTransferActions kind={kind} tenantId={tenantId} filters={{ unit_ids: tenantId, place_ids: '', point_id: pointId }} label={'导出本点' + label}/>
    <Table><TableHeader><TableRow><TableHead>发生时间</TableHead><TableHead>设备</TableHead><TableHead>事发地址</TableHead><TableHead>事件</TableHead><TableHead>状态</TableHead></TableRow></TableHeader>
      <TableBody>{data.items.map(event => {
        const fault = 'type_label' in event
        return <TableRow key={event.id}>
          <TableCell>{dateTime(fault ? event.first_at : event.occurred_at ?? event.received_at)}</TableCell>
          <TableCell>{event.device_name ?? event.device_id}</TableCell>
          <TableCell>{(fault ? event.device_address : event.address) ?? '未记录'}</TableCell>
          <TableCell>{fault ? event.type_label : event.physical_state === 'FIRE' ? '火警' : event.physical_state === 'NORMAL' ? '火警已恢复' : '报警'}</TableCell>
          <TableCell>{fault ? event.recovered ? '已恢复' : '未恢复' : event.history_only ? '历史补传（仅留档）' : event.response_state === 'HANDLED' ? '已复核' : '待复核'}</TableCell>
        </TableRow>
      })}</TableBody>
    </Table>
    <Pager page={data.page} total={data.total} size={data.size} onChange={setPage}/>
  </>
}

function PointDetailPanel({ pointId, tenantId, places, permissions, onBack, onChanged }: {
  pointId: string
  tenantId: string
  places: PlaceNode[]
  permissions: string[]
  onBack: () => void
  onChanged: () => void
}) {
  const resource = useResource(`installation-point-detail:${tenantId}:${pointId}`, signal => installationApi.point(pointId, tenantId, signal))
  const [action, setAction] = useState<PointAction | null>(null)
  const [showRecords, setShowRecords] = useState(false)
  const [events, setEvents] = useState<'ALARMS' | 'FAULTS' | null>(null)
  const canLock = permissions.includes('installation:lock')
  const canUnlock = permissions.includes('installation:unlock')
  const canCorrect = permissions.includes('device:write')
  const point = resource.data?.point
  const items = resource.data?.items ?? []
  const corrections = resource.data?.corrections ?? []
  function saved() { setAction(null); resource.refresh(); onChanged() }
  return <section className="installation-detail" aria-label="安装点详情">
    <div className="device-detail-toolbar">
      <Button type="button" size="sm" variant="outline" onClick={onBack}><ArrowLeft/>返回点位列表</Button>
      <Button type="button" size="sm" variant="outline" onClick={resource.refresh}>刷新点位详情</Button>
    </div>
    {resource.loading ? <Loading/> : resource.error != null ? <ErrorNotice error={resource.error} retry={resource.refresh}/> : !point ? <Empty title="安装点详情未确认"/> : <>
      <div className="installation-current" data-installation-point-detail={point.id}>
        <h3>{point.address ?? '地址未登记'}</h3>
        <dl className="detail-list">
          <div><dt>点位 ID</dt><dd className="mono">{point.id}</dd></div>
          <div><dt>所属单位</dt><dd>{point.tenant_id}</dd></div>
          <div><dt>所属位置</dt><dd>{placeLabel(point.place_id, places)}</dd></div>
          <div><dt>安装地址</dt><dd>{point.address ?? '未登记'}</dd></div>
          <div><dt>锁定状态</dt><dd>{point.locked ? '已锁定（禁止日常增减、移入移出或纠错）' : '未锁定'}</dd></div>
          <div><dt>在用设备数</dt><dd>{point.active_count} 台</dd></div>
          <div><dt>版本</dt><dd>rev {point.revision}</dd></div>
          <div><dt>撤销时间</dt><dd>{point.retired_at ? dateTime(point.retired_at) : '未撤销（当前保留）'}</dd></div>
        </dl>
        <div className="installation-actions">
          {!point.locked && point.retired_at === null && canLock && <Button type="button" size="sm" variant="outline" disabled={!Number.isSafeInteger(point.revision)} onClick={() => setAction('LOCK')}>锁定</Button>}
          {point.locked && point.retired_at === null && canUnlock && <Button type="button" size="sm" variant="outline" disabled={!Number.isSafeInteger(point.revision)} onClick={() => setAction('UNLOCK')}>解锁</Button>}
          {canCorrect && !point.locked && point.retired_at === null && <Button type="button" size="sm" variant="outline" disabled={!Number.isSafeInteger(point.revision)} onClick={() => setAction('CORRECT')}>原地纠错</Button>}
        </div>
      </div>
      {corrections.length > 0 && <>
        <h4>地址更正记录</h4>
        <ol className="installation-corrections">{corrections.map(correction => <li key={`${correction.revision}:${correction.occurred_at ?? ''}`}>
          <time dateTime={correction.occurred_at ?? undefined}>{correction.occurred_at ? dateTime(correction.occurred_at) : '时间未记录'}</time>
          <span>rev {correction.revision} · {correction.address_before ?? '未记录'} → <strong>{correction.address_after ?? '未记录'}</strong></span>
        </li>)}</ol>
      </>}
      <h4>历任设备安装段</h4>
      {items.length ? <Table className="installation-history-table">
        <TableHeader><TableRow><TableHead>设备</TableHead><TableHead>类型</TableHead><TableHead>地址</TableHead><TableHead>起始</TableHead><TableHead>结束</TableHead><TableHead>动作 / 原因</TableHead><TableHead>操作编号</TableHead></TableRow></TableHeader>
        <TableBody>{items.map(item => <TableRow key={item.id} data-point-history-id={item.id}>
          <TableCell><strong>{item.device_name ?? '未命名设备'}</strong><div className="table-sub mono">{item.device_eui ?? item.device_id}</div></TableCell>
          <TableCell>{segmentKindLabels[item.kind]}</TableCell>
          <TableCell>{item.address ?? '未登记'}</TableCell>
          <TableCell>{segmentTimeText(item.started_at, '起点未知（不推为历史证据）')}</TableCell>
          <TableCell>{segmentTimeText(item.ended_at, '当前/未结束')}</TableCell>
          <TableCell>{segmentActionLabel(item.action)}{item.reason ? <div className="table-sub">{item.reason}</div> : null}</TableCell>
          <TableCell className="mono">{item.operation_id}</TableCell>
        </TableRow>)}</TableBody>
      </Table> : <Empty title="该安装点暂无设备安装段"/>}
      <div className="installation-actions">
        {permissions.includes('alarm:read') && <Button type="button" variant="outline" aria-expanded={events === 'ALARMS'} onClick={() => setEvents(events === 'ALARMS' ? null : 'ALARMS')}>本点报警</Button>}
        <Button type="button" variant="outline" aria-expanded={events === 'FAULTS'} onClick={() => setEvents(events === 'FAULTS' ? null : 'FAULTS')}>本点故障</Button>
      </div>
    <LocalAnalysis tenantId={tenantId} pointId={point.id}/>
      {events && <PointEvents key={events} tenantId={tenantId} pointId={point.id} kind={events}/>}
      {permissions.includes('maintenance:read') && <>
        <Button type="button" variant="outline" aria-expanded={showRecords} onClick={() => setShowRecords(!showRecords)}>
          {showRecords ? '收起本点维护记录' : '查看本点维护记录'}
        </Button>
        {showRecords && <Records key={point.id} point={point}/>}
      </>}
    </>}
    {action && point && <PointActionSheet key={`${action}:${point.id}:${point.revision}`} point={point} tenantId={tenantId} action={action} onClose={() => setAction(null)} onSaved={saved} onRefresh={() => { resource.refresh(); onChanged() }}/>}
  </section>
}

export function InstallationLedger({ onChanged, onBack }: { onChanged?: () => void; onBack?: () => void } = {}) {
  const permissions = useSession(s => s.permissions)
  const units = useResource<ScopeUnit[]>('installation-ledger-units', signal => api.scopeTree(signal))
  const canWrite = permissions.includes('device:write')
  const canLock = permissions.includes('installation:lock')
  const canUnlock = permissions.includes('installation:unlock')
  const canMaintenance = permissions.includes('installation:maintenance')
  const canArchive = permissions.includes('installation:archive')
  const [unitId, setUnitId] = useState('')
  const [retired, setRetired] = useState(false)
  const [view, setView] = useState<LedgerView>('POINTS')
  const [pointDraft, setPointDraft] = useState('')
  const [pointKeyword, setPointKeyword] = useState('')
  const [pointPlaceId, setPointPlaceId] = useState('')
  const [pointPage, setPointPage] = useState(1)
  const [selectedPoints, setSelectedPoints] = useState<Map<string, InstallationPoint>>(new Map())
  const [detailPointId, setDetailPointId] = useState<string | null>(null)
  const [stockDraft, setStockDraft] = useState('')
  const [stockKeyword, setStockKeyword] = useState('')
  const [stockPage, setStockPage] = useState(1)
  const [batch, setBatch] = useState<{ points: InstallationPoint[]; locked: boolean } | null>(null)
  const [pointAction, setPointAction] = useState<{ action: PointAction; point: InstallationPoint } | null>(null)
  const [restore, setRestore] = useState<{ device: Device; action: AssignmentAction; kind: StockKind } | null>(null)
  const [scopeBusy, setScopeBusy] = useState(false)
  const [scopeError, setScopeError] = useState<unknown>()
  const scopeRun = useRef(0)
  const unit = units.data?.find(item => item.id === unitId)
  const places = unit?.places ?? []
  const activeView: LedgerView = view === 'POINTS' || (view === 'MAINTENANCE' && canMaintenance) || (view === 'ARCHIVE' && canArchive) ? view : 'POINTS'
  const points = useResource(`installation-points-ledger:${unitId}:${retired}:${pointKeyword}:${pointPlaceId}:${pointPage}`, signal => installationApi.points(unitId, { retired, keyword: pointKeyword, page: pointPage, placeId: pointPlaceId || undefined }, signal), !!unitId && activeView === 'POINTS' && !detailPointId)
  const stock = useResource(`installation-stock-ledger:${unitId}:${activeView}:${stockKeyword}:${stockPage}`, signal => installationApi.stock(unitId, activeView as StockKind, stockKeyword, stockPage, signal), !!unitId && (activeView === 'MAINTENANCE' || activeView === 'ARCHIVE'))

  function changed() {
    if (activeView === 'POINTS') points.refresh()
    if (activeView === 'MAINTENANCE' || activeView === 'ARCHIVE') stock.refresh()
    publishObjectChange('devices', 'organization')
    onChanged?.()
  }
  function resetForUnit(nextUnit: string) {
    scopeRun.current += 1
    setUnitId(nextUnit)
    setView('POINTS')
    setPointDraft(''); setPointKeyword(''); setPointPlaceId(''); setPointPage(1)
    setSelectedPoints(new Map()); setDetailPointId(null); setStockDraft(''); setStockKeyword(''); setStockPage(1)
    setRetired(false)
    setBatch(null); setPointAction(null); setRestore(null); setScopeError(undefined); setScopeBusy(false)
  }
  function switchView(next: LedgerView) {
    if (next !== 'POINTS' && !(next === 'MAINTENANCE' ? canMaintenance : canArchive)) return
    setView(next); setDetailPointId(null); setBatch(null); setPointAction(null); setRestore(null); setScopeError(undefined)
    setSelectedPoints(new Map()); setPointPage(1); setStockPage(1)
    if (next === 'POINTS') { setPointKeyword(''); setPointDraft(''); setPointPlaceId('') }
    else { setStockKeyword(''); setStockDraft('') }
  }
  function pointFilter(event: FormEvent) {
    event.preventDefault(); setPointPage(1); setPointKeyword(pointDraft.trim()); setSelectedPoints(new Map())
  }
  function resetPointFilter() {
    setRetired(false)
    setPointDraft(''); setPointKeyword(''); setPointPlaceId(''); setPointPage(1); setSelectedPoints(new Map())
  }
  function stockFilter(event: FormEvent) { event.preventDefault(); setStockPage(1); setStockKeyword(stockDraft.trim()) }
  function resetStockFilter() { setStockDraft(''); setStockKeyword(''); setStockPage(1) }
  function toggleSelected(point: InstallationPoint, checked: boolean) {
    setSelectedPoints(current => { const next = new Map(current); if (checked) next.set(point.id, point); else next.delete(point.id); return next })
  }
  function togglePage(items: InstallationPoint[], checked: boolean) {
    setSelectedPoints(current => { const next = new Map(current); for (const point of items) { if (checked) next.set(point.id, point); else next.delete(point.id) } return next })
  }
  async function loadPlaceScope(locked: boolean) {
    if (!unitId || !pointPlaceId) return
    const token = ++scopeRun.current
    setScopeBusy(true); setScopeError(undefined)
    try {
      const result = await installationApi.points(unitId, { keyword: '', page: 1, size: 100, placeId: pointPlaceId })
      if (token !== scopeRun.current) return
      if (result.total > 100) throw new Error(`该位置共有 ${result.total} 个普通安装点，单次批量最多 100 个；请选择更下级位置或逐行勾选。`)
      if (!result.items.length) throw new Error('该位置没有可批量操作的普通安装点')
      setBatch({ points: result.items, locked })
    } catch (error) {
      if (token === scopeRun.current) setScopeError(error)
    } finally {
      if (token === scopeRun.current) setScopeBusy(false)
    }
  }
  const selectedList = [...selectedPoints.values()]
  const pageItems = points.data?.items ?? []
  const allPageSelected = pageItems.length > 0 && pageItems.every(point => selectedPoints.has(point.id))
  return <section className="installation-ledger-page" aria-labelledby="installation-ledger-title">
    <div className="page-heading device-ledger-heading">
      <div>
        <h1 id="installation-ledger-title">点位与库存</h1>
        <p className="muted-note">安装点档案与特殊位置库存分开授权。浏览及写入前必须明确选择单位，不沿用设备列表筛选、不猜默认单位。</p>
      </div>
      {onBack && <div className="heading-actions"><Button type="button" variant="outline" onClick={onBack}><ArrowLeft/>返回设备台账</Button></div>}
    </div>
    <div className="installation-ledger-toolbar">
      <label className="field">管理单位（必须明确选择）
        <select aria-label="选择管理单位" className="native-select" value={unitId} onChange={event => resetForUnit(event.target.value)}>
          <option value="">请选择单位</option>
          {units.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      {units.loading && <Loading/>}
      {units.error != null && <ErrorNotice error={units.error} retry={units.refresh}/>}
      {!units.loading && units.error == null && units.data && units.data.length === 0 && <Empty title="当前账号没有可管理的单位"/>}
    </div>
    {!unitId ? <Empty title="请先选择单位">选定已授权单位后，再浏览该单位的普通安装点或已获准的特殊位置库存。</Empty> : <>
      <div className="installation-tabs" role="group" aria-label="点位与库存视图">
        <Button type="button" size="sm" variant={activeView === 'POINTS' ? 'default' : 'outline'} aria-pressed={activeView === 'POINTS'} onClick={() => switchView('POINTS')}>普通安装点</Button>
        {canMaintenance && <Button type="button" size="sm" variant={activeView === 'MAINTENANCE' ? 'default' : 'outline'} aria-pressed={activeView === 'MAINTENANCE'} onClick={() => switchView('MAINTENANCE')}>维护库存</Button>}
        {canArchive && <Button type="button" size="sm" variant={activeView === 'ARCHIVE' ? 'default' : 'outline'} aria-pressed={activeView === 'ARCHIVE'} onClick={() => switchView('ARCHIVE')}>归档库存</Button>}
      </div>
      {activeView === 'POINTS' ? (detailPointId ? <PointDetailPanel pointId={detailPointId} tenantId={unitId} places={places} permissions={permissions} onBack={() => { setDetailPointId(null); points.refresh() }} onChanged={changed}/> : <>
        <div className="installation-filters">
          <form className="search-form" onSubmit={pointFilter}>
            <div className="input-icon"><Input aria-label="搜索安装点" placeholder="搜索安装点地址或点位编号" maxLength={100} value={pointDraft} onChange={event => setPointDraft(event.target.value)}/></div>
            <select aria-label="按位置筛选安装点" className="native-select" value={pointPlaceId} onChange={event => { setPointPlaceId(event.target.value); setPointPage(1); setSelectedPoints(new Map()) }}>
              <option value="">全部位置</option>
              {places.map(place => <option key={place.id} value={place.id}>{placePath(place, places)}</option>)}
            </select>
            <label><input type="checkbox" checked={retired} onChange={event => { setRetired(event.target.checked); setPointPage(1); setSelectedPoints(new Map()) }}/>仅查已撤销</label>
            <Button type="submit" variant="outline" size="sm">查询安装点</Button>
            <Button type="button" variant="ghost" size="sm" onClick={resetPointFilter}>重置点位筛选</Button>
          </form>
          {!retired && (canLock || canUnlock) && <div className="installation-batch-tools">
            {canLock && <Button type="button" variant="outline" size="sm" disabled={!selectedList.length} onClick={() => setBatch({ points: selectedList, locked: true })}>批量锁定所选点位</Button>}
            {canUnlock && <Button type="button" variant="outline" size="sm" disabled={!selectedList.length} onClick={() => setBatch({ points: selectedList, locked: false })}>批量解锁所选点位</Button>}
            {canLock && <Button type="button" variant="outline" size="sm" disabled={!pointPlaceId || scopeBusy} title={pointPlaceId ? undefined : '请先选择位置筛选'} onClick={() => void loadPlaceScope(true)}>锁定该位置全部点位</Button>}
            {canUnlock && <Button type="button" variant="outline" size="sm" disabled={!pointPlaceId || scopeBusy} title={pointPlaceId ? undefined : '请先选择位置筛选'} onClick={() => void loadPlaceScope(false)}>解锁该位置全部点位</Button>}
            {scopeBusy && <span role="status" className="muted-note">正在读取该位置全部点位…</span>}
          </div>}
          {scopeError != null && <ErrorNotice error={scopeError}/>}
        </div>
        {points.loading ? <Loading/> : points.error != null ? <ErrorNotice error={points.error} retry={points.refresh}/> : points.data ? <>
          {points.data.items.length ? <Table className="installation-points-table">
            <TableHeader><TableRow>
              {!retired && (canLock || canUnlock) && <TableHead><input type="checkbox" aria-label="全选当前页安装点" checked={allPageSelected} onChange={event => togglePage(pageItems, event.target.checked)}/></TableHead>}
              <TableHead>安装点</TableHead><TableHead>所属位置</TableHead><TableHead>在用设备</TableHead><TableHead>锁定</TableHead><TableHead>版本</TableHead><TableHead>操作</TableHead>
            </TableRow></TableHeader>
            <TableBody>{points.data.items.map(point => <TableRow key={point.id} data-installation-point-id={point.id}>
              {!retired && (canLock || canUnlock) && <TableCell><input type="checkbox" aria-label={`选择点位 ${point.address ?? point.id}`} checked={selectedPoints.has(point.id)} onChange={event => toggleSelected(point, event.target.checked)}/></TableCell>}
              <TableCell><strong>{point.address ?? '地址未登记'}</strong><div className="table-sub mono">{point.id}</div></TableCell>
              <TableCell>{placeLabel(point.place_id, places)}</TableCell>
              <TableCell>{point.active_count} 台</TableCell>
              <TableCell>{retired ? '已撤销' : point.locked ? '已锁定' : '未锁定'}</TableCell>
              <TableCell>rev {point.revision}</TableCell>
              <TableCell><div className="identity-row-actions">
                <Button type="button" variant="link" size="sm" onClick={() => setDetailPointId(point.id)}>查看详情</Button>
                {!retired && !point.locked && canLock && <Button type="button" variant="link" size="sm" onClick={() => setPointAction({ action: 'LOCK', point })}>锁定</Button>}
                {!retired && point.locked && canUnlock && <Button type="button" variant="link" size="sm" onClick={() => setPointAction({ action: 'UNLOCK', point })}>解锁</Button>}
                {!retired && !point.locked && canWrite && <Button type="button" variant="link" size="sm" onClick={() => setPointAction({ action: 'CORRECT', point })}>原地纠错</Button>}
              </div></TableCell>
            </TableRow>)}</TableBody>
          </Table> : <Empty title={pointKeyword || pointPlaceId ? '没有匹配的普通安装点' : '该单位暂无普通安装点'}/>}
          <Pager page={points.data.page} size={points.data.size} total={points.data.total} onChange={next => { setPointPage(next); setSelectedPoints(new Map()) }}/>
        </> : <Empty title="安装点列表未确认"/>}
      </>) : <>
        <p className="muted-note">维护/归档位置不参与点位锁定，不增加用户端在用设备数；期间新火警仅内部留档，不外发、不扣次。归档设备须先恢复维护，再从维护选择安装点重新安装。</p>
        <form className="search-form" onSubmit={stockFilter}>
          <div className="input-icon"><Input aria-label="搜索库存设备" placeholder="搜索设备名称、完整编号或型号" maxLength={100} value={stockDraft} onChange={event => setStockDraft(event.target.value)}/></div>
          <Button type="submit" variant="outline" size="sm">查询库存</Button>
          <Button type="button" variant="ghost" size="sm" onClick={resetStockFilter}>重置库存筛选</Button>
        </form>
        {stock.loading ? <Loading/> : stock.error != null ? <ErrorNotice error={stock.error} retry={stock.refresh}/> : stock.data ? <>
          {stock.data.items.length ? <Table className="installation-stock-table">
            <TableHeader><TableRow><TableHead>设备名称</TableHead><TableHead>设备编号</TableHead><TableHead>型号</TableHead><TableHead>最近有效上报</TableHead><TableHead>版本</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
            <TableBody>{stock.data.items.map(device => {
              const restoreAction: AssignmentAction = activeView === 'ARCHIVE' ? 'RESTORE' : 'MOVE'
              const canRestore = assignmentActionAllowed(restoreAction, activeView as StockKind, permissions)
              const revisionValid = Number.isSafeInteger(device.revision) && (device.revision as number) >= 0
              return <TableRow key={device.id} data-stock-device-id={device.id}>
                <TableCell><strong>{device.name ?? '未命名设备'}</strong><div className="table-sub mono">{device.id}</div></TableCell>
                <TableCell className="mono">{device.device_eui ?? '未登记'}</TableCell>
                <TableCell>{device.model ?? '未登记'}</TableCell>
                <TableCell>{device.last_message_at ? dateTime(device.last_message_at) : '未上报'}</TableCell>
                <TableCell>rev {device.revision ?? '未确认'}</TableCell>
                <TableCell>{canRestore ? <Button type="button" variant="outline" size="sm" disabled={!revisionValid} onClick={() => setRestore({ device, action: restoreAction, kind: activeView as StockKind })}>{assignmentActionLabel(restoreAction, activeView as StockKind)}</Button> : <span className="muted-note">无恢复写入权限</span>}</TableCell>
              </TableRow>
            })}</TableBody>
          </Table> : <Empty title={stockKeyword ? '没有匹配的库存设备' : activeView === 'ARCHIVE' ? '归档库存为空' : '维护库存为空'}/>}
          <Pager page={stock.data.page} size={stock.data.size} total={stock.data.total} onChange={setStockPage}/>
        </> : <Empty title="库存列表未确认"/>}
      </>}
    </>}
    {batch && unitId && <BatchLockSheet key={`${batch.locked}:${batch.points.map(point => point.id).join(',')}`} tenantId={unitId} points={batch.points} locked={batch.locked} onClose={() => setBatch(null)} onSaved={() => { setBatch(null); setSelectedPoints(new Map()); changed() }} onRefresh={changed}/>}
    {pointAction && unitId && <PointActionSheet key={`${pointAction.action}:${pointAction.point.id}:${pointAction.point.revision}`} point={pointAction.point} tenantId={unitId} action={pointAction.action} onClose={() => setPointAction(null)} onSaved={() => { setPointAction(null); changed() }} onRefresh={changed}/>}
    {restore && unitId && <AssignmentActionSheet key={`${restore.action}:${restore.device.id}:${restore.device.revision}`} deviceId={restore.device.id} tenantId={unitId} deviceName={restore.device.name} deviceEui={restore.device.device_eui} deviceRevision={restore.device.revision as number} current={null} sourceKind={restore.kind} action={restore.action} onClose={() => setRestore(null)} onSaved={() => { setRestore(null); changed() }} onRefresh={changed}/>}
  </section>
}
