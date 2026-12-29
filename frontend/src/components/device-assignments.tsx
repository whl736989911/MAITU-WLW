import { lazy, Suspense, useState, type FormEvent } from 'react'
import { ApiError, api, request } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { dateTime } from '@/lib/format'
import { placePath } from '@/lib/place-tree'
import { publishObjectChange } from '@/lib/object-events'
import type { Device, Paginated, PlaceNode, ScopeUnit } from '@/lib/types'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import { OperationConfirmation, useMutationAction } from './identity-common'
const DeviceReplacement = lazy(() => import('./device-replacement').then(m => ({ default: m.DeviceReplacement })))
const MaintenanceEntry = lazy(() => import('./maintenance-entry').then(m => ({ default: m.MaintenanceEntry })))
import './installation-points.css'

export type SegmentKind = 'POINT' | 'MAINTENANCE' | 'ARCHIVE' | 'UNKNOWN'
export type AssignmentAction = 'MOVE' | 'MAINTENANCE' | 'ARCHIVE' | 'RESTORE'
export type PointAction = 'LOCK' | 'UNLOCK' | 'CORRECT'
export type StockKind = 'MAINTENANCE' | 'ARCHIVE'
export type AssignmentSourceKind = SegmentKind | null

export interface InstallationPoint {
  id: string
  tenant_id: string
  place_id: string | null
  address: string | null
  locked: boolean
  revision: number
  active_count: number
  retired_at: string | null
}
export interface AssignmentSegment {
  id: string
  kind: SegmentKind
  point_id: string | null
  place_id: string | null
  address: string | null
  started_at: string | null
  ended_at: string | null
  action: string
  reason: string | null
  operation_id: string
  point: InstallationPoint | null
  device_id?: string
  device_name?: string | null
  device_eui?: string | null
}
export interface DeviceAssignments { current: AssignmentSegment | null; items: AssignmentSegment[] }
export interface PointHistoryItem extends AssignmentSegment { device_id: string; device_name: string | null; device_eui: string | null }
export interface PointCorrection { revision: number; address_before: string | null; address_after: string | null; occurred_at: string | null }
export interface InstallationPointFile { point: InstallationPoint; items: PointHistoryItem[]; corrections: PointCorrection[] }
export interface SpareDevice { id: string; device_eui: string; name: string | null; revision: number }
export interface AssignmentPayload {
  action: AssignmentAction
  expected_revision: number
  reason: string
  retire_source: boolean
  source_point_id?: string
  source_point_revision?: number
  point_id?: string
  point_revision?: number
  place_id?: string
  address?: string
  confirm_add?: boolean
}
export interface PointChangePayload { action: PointAction; expected_revision: number; reason: string; address?: string }
export interface BatchLocksPayload { points: { id: string; expected_revision: number }[]; locked: boolean; reason: string }

export const segmentKindLabels: Record<SegmentKind, string> = {
  POINT: '普通安装点',
  MAINTENANCE: '维护位置',
  ARCHIVE: '归档位置',
  UNKNOWN: '安装位置未知',
}
const segmentKinds: SegmentKind[] = ['POINT', 'MAINTENANCE', 'ARCHIVE', 'UNKNOWN']
const segmentActionLabels: Record<string, string> = {
  REGISTER: '登记安装',
  MOVE: '移动安装点',
  MAINTENANCE: '移入维护',
  ARCHIVE: '移入归档',
  RESTORE: '恢复维护',
  REPLACE_OUT: '原点换机移出',
  REPLACE_IN: '原点换机接入',
}
export function segmentActionLabel(action: string) { return segmentActionLabels[action] ?? action }
export const pointActionLabels: Record<PointAction, string> = { LOCK: '锁定', UNLOCK: '解锁', CORRECT: '原地纠错' }

export function assignmentTransitionAllowed(action: AssignmentAction, sourceKind: AssignmentSourceKind): boolean {
  if (action === 'RESTORE') return sourceKind === 'ARCHIVE'
  if (sourceKind === 'ARCHIVE') return false
  if (action === 'MAINTENANCE') return sourceKind !== 'MAINTENANCE'
  return true
}
export function assignmentActionAllowed(action: AssignmentAction, sourceKind: AssignmentSourceKind, permissions: string[]): boolean {
  if (!permissions.includes('device:write') || !assignmentTransitionAllowed(action, sourceKind)) return false
  const maintenance = permissions.includes('installation:maintenance')
  const archive = permissions.includes('installation:archive')
  if (action === 'RESTORE') return archive && maintenance
  if (action === 'MAINTENANCE') return maintenance
  if (action === 'ARCHIVE') return archive
  return sourceKind !== 'MAINTENANCE' || maintenance
}
export function assignmentActionLabel(action: AssignmentAction, sourceKind: AssignmentSourceKind): string {
  if (action === 'MOVE') return sourceKind === 'MAINTENANCE' ? '恢复安装' : '换点'
  return { MAINTENANCE: '移入维护', ARCHIVE: '移入归档', RESTORE: '恢复维护' }[action]
}
export function availableAssignmentActions(sourceKind: AssignmentSourceKind, permissions: string[]): AssignmentAction[] {
  return (['MOVE', 'MAINTENANCE', 'ARCHIVE', 'RESTORE'] as AssignmentAction[]).filter(action => assignmentActionAllowed(action, sourceKind, permissions))
}
export function placeLabel(placeId: string | null | undefined, places: PlaceNode[]): string {
  if (!placeId) return '位置未登记'
  const place = places.find(item => item.id === placeId)
  return place ? placePath(place, places) : placeId
}
export function segmentTimeText(value: string | null, unknown: string) { return value ? dateTime(value) : unknown }

function fail(message: string): never { throw new ApiError(200, 'INSTALLATION_RESPONSE_UNCONFIRMED', message) }
function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) }
function parse(value: string, message: string): unknown {
  try { return JSON.parse(value) } catch { return fail(message) }
}
function requiredText(value: unknown, message: string): string {
  if (typeof value !== 'string' || !value) return fail(message)
  return value
}
function nullableText(value: unknown, message: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return fail(message)
  return value
}
function nullableTimestamp(value: unknown, message: string): string | null {
  const text = nullableText(value, message)
  if (text !== null && !Number.isFinite(Date.parse(text))) return fail(message)
  return text
}
function requiredInteger(value: unknown, message: string, min = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < min) return fail(message)
  return value as number
}
function requiredBoolean(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') return fail(message)
  return value
}

export function readPoint(value: unknown, tenantId?: string): InstallationPoint {
  if (!isRecord(value)) return fail('安装点响应未确认')
  const tenant = requiredText(value.tenant_id, '安装点响应未确认')
  if (tenantId !== undefined && tenant !== tenantId) return fail('安装点归属未确认')
  return {
    id: requiredText(value.id, '安装点响应未确认'),
    tenant_id: tenant,
    place_id: nullableText(value.place_id, '安装点响应未确认'),
    address: nullableText(value.address, '安装点响应未确认'),
    locked: requiredBoolean(value.locked, '安装点响应未确认'),
    revision: requiredInteger(value.revision, '安装点响应未确认'),
    active_count: requiredInteger(value.active_count, '安装点响应未确认'),
    retired_at: nullableTimestamp(value.retired_at, '安装点响应未确认'),
  }
}
export function readSegment(value: unknown, tenantId?: string): AssignmentSegment {
  if (!isRecord(value)) return fail('安装履历响应未确认')
  const kind = value.kind
  if (typeof kind !== 'string' || !segmentKinds.includes(kind as SegmentKind)) return fail('安装归属类型未确认')
  const segment: AssignmentSegment = {
    id: requiredText(value.id, '安装履历响应未确认'),
    kind: kind as SegmentKind,
    point_id: nullableText(value.point_id, '安装履历响应未确认'),
    place_id: nullableText(value.place_id, '安装履历响应未确认'),
    address: nullableText(value.address, '安装履历响应未确认'),
    started_at: nullableTimestamp(value.started_at, '安装履历时间未确认'),
    ended_at: nullableTimestamp(value.ended_at, '安装履历时间未确认'),
    action: requiredText(value.action, '安装履历响应未确认'),
    reason: nullableText(value.reason, '安装履历响应未确认'),
    operation_id: requiredText(value.operation_id, '安装履历响应未确认'),
    point: value.point == null ? null : readPoint(value.point, tenantId),
  }
  if (typeof value.device_id === 'string' && value.device_id) segment.device_id = value.device_id
  if (typeof value.device_name === 'string') segment.device_name = value.device_name
  else if (value.device_name === null) segment.device_name = null
  if (typeof value.device_eui === 'string') segment.device_eui = value.device_eui
  else if (value.device_eui === null) segment.device_eui = null
  return segment
}
export function readPointHistoryItem(value: unknown, tenantId: string): PointHistoryItem {
  if (!isRecord(value)) return fail('点位履历响应未确认')
  const segment = readSegment(value, tenantId)
  return {
    ...segment,
    device_id: requiredText(value.device_id, '点位履历设备未确认'),
    device_name: nullableText(value.device_name, '点位履历设备未确认'),
    device_eui: nullableText(value.device_eui, '点位履历设备未确认'),
  }
}
export function readAssignments(raw: string, deviceId: string, tenantId: string): DeviceAssignments {
  const value = parse(raw, '设备安装履历响应未确认')
  if (!isRecord(value) || !Array.isArray(value.items)) return fail('设备安装履历响应未确认')
  const read = (item: unknown) => {
    const segment = readSegment(item, tenantId)
    if (segment.device_id && segment.device_id !== deviceId) return fail('设备安装履历归属未确认')
    return segment
  }
  return { current: value.current == null ? null : read(value.current), items: value.items.map(read) }
}
export function readPointFile(raw: string, tenantId: string, pointId: string): InstallationPointFile {
  const value = parse(raw, '安装点详情响应未确认')
  if (!isRecord(value) || !isRecord(value.point) || !Array.isArray(value.items)) return fail('安装点详情响应未确认')
  const point = readPoint(value.point, tenantId)
  if (point.id !== pointId) return fail('安装点详情与请求不一致')
  const items = value.items.map(item => readPointHistoryItem(item, tenantId))
  let corrections: PointCorrection[] = []
  if (value.corrections !== undefined) {
    if (!Array.isArray(value.corrections)) return fail('安装点地址更正记录未确认')
    corrections = value.corrections.map(item => {
      if (!isRecord(item)) return fail('安装点地址更正记录未确认')
      return {
        revision: requiredInteger(item.revision, '安装点地址更正记录未确认'),
        address_before: nullableText(item.address_before, '安装点地址更正记录未确认'),
        address_after: nullableText(item.address_after, '安装点地址更正记录未确认'),
        occurred_at: nullableTimestamp(item.occurred_at, '安装点地址更正记录未确认'),
      }
    })
  }
  return { point, items, corrections }
}
function readPage<T>(raw: string, message: string, requestedPage: number, readItem: (item: unknown) => T): Paginated<T> {
  const value = parse(raw, message)
  if (!isRecord(value) || !Array.isArray(value.items) || !Number.isSafeInteger(value.page) || value.page !== requestedPage || !Number.isSafeInteger(value.size) || (value.size as number) < 1 || !Number.isSafeInteger(value.total) || (value.total as number) < 0 || value.items.length > (value.size as number) || value.items.length > (value.total as number)) return fail(message)
  return { items: value.items.map(readItem), total: value.total as number, page: value.page as number, size: value.size as number }
}
function readStockDevice(value: unknown, tenantId: string): Device {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || value.tenant_id !== tenantId) return fail('库存设备归属未确认')
  requiredInteger(value.revision, '库存设备版本未确认')
  if (value.device_eui !== null && value.device_eui !== undefined && typeof value.device_eui !== 'string') return fail('库存设备编号未确认')
  return value as unknown as Device
}
export function readSpare(raw: string, serial: string): SpareDevice {
  const value = parse(raw, '备机响应未确认')
  if (!isRecord(value) || value.device_eui !== serial) return fail('备机响应未确认')
  return {
    id: requiredText(value.id, '备机响应未确认'),
    device_eui: serial,
    name: nullableText(value.name, '备机响应未确认'),
    revision: requiredInteger(value.revision, '备机响应未确认'),
  }
}

type InstallOptions = RequestInit & { tenantScoped?: boolean; tenantId?: string; signal?: AbortSignal }
async function decoded<T>(path: string, options: InstallOptions, decode: (raw: string) => T, message: string): Promise<T> {
  try {
    return await request<T>(path, { ...options, decode })
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INVALID_RESPONSE') throw new ApiError(200, 'INSTALLATION_RESPONSE_UNCONFIRMED', message)
    throw error
  }
}
const json = (value: unknown) => JSON.stringify(value)
const enc = encodeURIComponent

function installationAudience() {
  return useSession.getState().audience === 'field' ? 'field' : 'management'
}

export const installationApi = {
  assignments: (deviceId: string, tenantId: string, signal?: AbortSignal) => decoded<DeviceAssignments>(`/${installationAudience()}/devices/${enc(deviceId)}/assignments`, { tenantScoped: true, tenantId, signal }, raw => readAssignments(raw, deviceId, tenantId), '设备安装履历响应未确认'),
  assign: (deviceId: string, tenantId: string, body: AssignmentPayload, key: string, signal?: AbortSignal) => decoded<AssignmentSegment>(`/${installationAudience()}/devices/${enc(deviceId)}/assignments`, { method: 'POST', tenantScoped: true, tenantId, headers: { 'Idempotency-Key': key }, body: json(body), signal }, raw => {
    const segment = readSegment(parse(raw, '设备安装变更响应未确认'), tenantId)
    if (segment.device_id !== deviceId || segment.action !== body.action || (body.point_id && segment.point_id !== body.point_id)) throw new Error('安装变更回执与请求不一致')
    return segment
  }, '设备安装变更响应未确认'),
  points: (tenantId: string, query: { keyword?: string; page: number; size?: number; placeId?: string; retired?: boolean }, signal?: AbortSignal) => {
    if (!Number.isSafeInteger(query.page) || query.page < 1 || (query.size !== undefined && (!Number.isSafeInteger(query.size) || query.size < 1 || query.size > 100))) return Promise.reject(new ApiError(400, 'INSTALLATION_PAGE_INVALID', '安装点分页未确认'))
    const params = new URLSearchParams({ keyword: query.keyword ?? '', page: String(query.page), size: String(query.size ?? 20) })
    if (query.placeId) params.set('place_id', query.placeId)
    if (query.retired) params.set('retired', 'true')
    const audience = installationAudience()
    if (audience === 'field') params.set('tenant_id', tenantId)
    return decoded<Paginated<InstallationPoint>>(`/${audience}/installation-points?${params}`, { tenantScoped: true, tenantId, signal }, raw => readPage(raw, '安装点列表响应未确认', query.page, item => readPoint(item, tenantId)), '安装点列表响应未确认')
  },
  point: (pointId: string, tenantId: string, signal?: AbortSignal) => decoded<InstallationPointFile>(`/management/installation-points/${enc(pointId)}`, { tenantScoped: true, tenantId, signal }, raw => readPointFile(raw, tenantId, pointId), '安装点详情响应未确认'),
  changePoint: (pointId: string, tenantId: string, body: PointChangePayload, key: string, signal?: AbortSignal) => decoded<InstallationPoint>(`/management/installation-points/${enc(pointId)}`, { method: 'POST', tenantScoped: true, tenantId, headers: { 'Idempotency-Key': key }, body: json(body), signal }, raw => readPoint(parse(raw, '安装点操作响应未确认'), tenantId), '安装点操作响应未确认'),
  batchLocks: (tenantId: string, body: BatchLocksPayload, key: string, signal?: AbortSignal) => decoded<InstallationPoint[]>('/management/installation-points/locks', { method: 'POST', tenantScoped: true, tenantId, headers: { 'Idempotency-Key': key }, body: json(body), signal }, raw => {
    const value = parse(raw, '批量锁定响应未确认')
    if (!Array.isArray(value)) return fail('批量锁定响应未确认')
    return value.map(item => readPoint(item, tenantId))
  }, '批量锁定响应未确认'),
  stock: (tenantId: string, kind: StockKind, keyword: string, page: number, signal?: AbortSignal) => {
    if (!Number.isSafeInteger(page) || page < 1) return Promise.reject(new ApiError(400, 'INSTALLATION_PAGE_INVALID', '库存分页未确认'))
    const params = new URLSearchParams({ kind, keyword, page: String(page), size: '20' })
    return decoded<Paginated<Device>>(`/management/installation-stock?${params}`, { tenantScoped: true, tenantId, signal }, raw => readPage(raw, '特殊位置库存响应未确认', page, item => readStockDevice(item, tenantId)), '特殊位置库存响应未确认')
  },
  spare: (deviceId: string, tenantId: string, serial: string, signal?: AbortSignal) => decoded<SpareDevice>(`/${installationAudience()}/devices/${enc(deviceId)}/spare?${new URLSearchParams({ serial })}`, { tenantScoped: true, tenantId, signal }, raw => readSpare(raw, serial), '备机响应未确认'),
}

export function useUnitPlaces(tenantId: string | null, enabled = true) {
  const audience = installationAudience()
  const resource = useResource<ScopeUnit[]>(`installation-unit-places:${audience}:${tenantId ?? ''}`, signal => audience === 'field' ? request<ScopeUnit[]>('/field/scope-tree', { signal }) : api.scopeTree(signal), !!tenantId && enabled)
  const unit = resource.data?.find(item => item.id === tenantId)
  return { places: unit?.places ?? [], loading: resource.loading, error: resource.error, refresh: resource.refresh }
}

function SelectedPointSummary({ point, places }: { point: InstallationPoint | null; places: PlaceNode[] }) {
  if (!point) return null
  return <p className="notice" data-selected-point-id={point.id}>已选安装点：<strong>{point.address ?? '地址未登记'}</strong> · {placeLabel(point.place_id, places)} · 在用 {point.active_count} 台 · rev {point.revision}</p>
}

export function PointPicker({ tenantId, places, selected, onSelect, excludePointId, disabled = false }: {
  tenantId: string
  places: PlaceNode[]
  selected: InstallationPoint | null
  onSelect: (point: InstallationPoint) => void
  excludePointId?: string | null
  disabled?: boolean
}) {
  const [draft, setDraft] = useState('')
  const [keyword, setKeyword] = useState('')
  const [placeId, setPlaceId] = useState('')
  const [page, setPage] = useState(1)
  const resource = useResource(`target-point-picker:${tenantId}:${keyword}:${placeId}:${page}`, signal => installationApi.points(tenantId, { keyword, page, placeId: placeId || undefined }, signal))
  function search() { setPage(1); setKeyword(draft.trim()) }
  return <div className="installation-picker">
    <div className="installation-picker-search" role="search">
      <Input aria-label="搜索目标安装点" placeholder="安装点地址或编号" maxLength={100} value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); search() } }}/>
      <select aria-label="目标安装点位置筛选" className="native-select" value={placeId} onChange={event => { setPlaceId(event.target.value); setPage(1) }}>
        <option value="">全部位置</option>
        {places.map(place => <option key={place.id} value={place.id}>{placePath(place, places)}</option>)}
      </select>
      <Button type="button" size="sm" variant="outline" onClick={search}>查询安装点</Button>
    </div>
    <SelectedPointSummary point={selected} places={places}/>
    {resource.loading ? <Loading/> : resource.error != null ? <ErrorNotice error={resource.error} retry={resource.refresh}/> : resource.data ? <>
      {resource.data.items.length ? <div role="radiogroup" aria-label="目标安装点" className="installation-option-list">
        {resource.data.items.map(point => {
          const unavailable = point.locked || point.retired_at !== null || point.id === excludePointId
          const status = [point.locked ? '已锁定' : '未锁定', point.active_count > 0 ? `在用${point.active_count}台` : '空置', point.retired_at !== null ? '已撤销' : '', point.id === excludePointId ? '当前点' : ''].filter(Boolean).join(' · ')
          return <label key={point.id} className="installation-option" data-installation-point-option={point.id}>
            <input type="radio" name="assignment-existing-point" value={point.id} checked={selected?.id === point.id} disabled={disabled || unavailable} onChange={() => onSelect(point)}/>
            <span><strong>{point.address ?? '地址未登记'}</strong><small>{placeLabel(point.place_id, places)} · {status} · rev {point.revision}</small></span>
          </label>
        })}
      </div> : <Empty title="没有匹配的普通安装点">可新建安装点，或调整位置及关键字。</Empty>}
      <Pager page={resource.data.page} size={resource.data.size} total={resource.data.total} onChange={setPage}/>
    </> : null}
  </div>
}

export function AssignmentActionSheet({ deviceId, tenantId, deviceName, deviceEui, deviceRevision, current, sourceKind, action, onClose, onSaved, onRefresh }: {
  deviceId: string
  tenantId: string
  deviceName?: string | null
  deviceEui?: string | null
  deviceRevision: number
  current?: AssignmentSegment | null
  sourceKind?: AssignmentSourceKind
  action: AssignmentAction
  onClose: () => void
  onSaved: () => void
  onRefresh?: () => void
}) {
  const effectiveKind = current?.kind ?? sourceKind ?? null
  const needsTarget = action === 'MOVE'
  const sourcePoint = current?.point ?? null
  const sourceHasPoint = current?.point_id != null
  const sourceLocked = action !== 'RESTORE' && sourcePoint?.locked === true
  const retireChoiceNeeded = action !== 'RESTORE' && sourceHasPoint && (sourcePoint?.active_count ?? 1) <= 1
  const label = assignmentActionLabel(action, effectiveKind)
  const title = action === 'MOVE'
    ? (effectiveKind === 'MAINTENANCE' ? '恢复安装（选择安装点）' : '换点（更换安装点）')
    : action === 'MAINTENANCE' ? '移入维护位置' : action === 'ARCHIVE' ? '移入归档位置' : '恢复维护（归档 → 维护）'
  const actionState = useMutationAction()
  const { places, loading: placesLoading, error: placesError, refresh: refreshPlaces } = useUnitPlaces(tenantId, needsTarget)
  const [reason, setReason] = useState('')
  const [targetMode, setTargetMode] = useState<'existing' | 'new'>('existing')
  const [targetPoint, setTargetPoint] = useState<InstallationPoint | null>(null)
  const [placeId, setPlaceId] = useState('')
  const [address, setAddress] = useState('')
  const [retireChoice, setRetireChoice] = useState<'' | 'keep' | 'retire'>('')

  function touch() { actionState.touch() }
  function buildPayload(): AssignmentPayload {
    if (!tenantId) throw new Error('设备归属单位未确认')
    if (!Number.isSafeInteger(deviceRevision) || deviceRevision < 0) throw new Error('设备版本未确认，请刷新后重试')
    if (!assignmentTransitionAllowed(action, effectiveKind)) throw new Error(effectiveKind === 'ARCHIVE' ? '归档设备必须先恢复维护，不能直接安装或重复归档' : '当前归属状态不支持此操作')
    const trimmed = reason.trim()
    if (!trimmed) throw new Error('必须填写变更原因')
    if (sourceLocked) throw new Error('当前普通安装点已锁定，请先解锁后再移出或换点；原点换机不受此限制')
    if (retireChoiceNeeded && !retireChoice) throw new Error('当前点位仅剩本台在用设备，请选择保留原点或撤销原点')
    const payload: AssignmentPayload = { action, expected_revision: deviceRevision, reason: trimmed, retire_source: retireChoice === 'retire' }
    if (sourceHasPoint) {
      if (!sourcePoint || sourcePoint.id !== current?.point_id || sourcePoint.tenant_id !== tenantId) throw new Error('原安装点版本未确认，请刷新履历后再操作')
      payload.source_point_id = sourcePoint.id
      payload.source_point_revision = sourcePoint.revision
    }
    if (!needsTarget) return payload
    if (targetMode === 'existing') {
      if (!targetPoint) throw new Error('请选择目标普通安装点')
      if (targetPoint.tenant_id !== tenantId) throw new Error('目标安装点不属于本单位')
      if (targetPoint.id === current?.point_id) throw new Error('目标不能是原安装点，原地修正请使用点位纠错')
      if (targetPoint.locked) throw new Error('目标安装点已锁定，不能增装；请先解锁目标点')
      if (targetPoint.retired_at !== null) throw new Error('目标安装点已撤销，不能用于安装')
      if (!Number.isSafeInteger(targetPoint.revision) || targetPoint.revision < 0) throw new Error('目标安装点版本未确认，请刷新点位列表')
      payload.point_id = targetPoint.id
      payload.point_revision = targetPoint.revision
      if (targetPoint.active_count > 0) payload.confirm_add = true
    } else {
      if (!placeId) throw new Error('请选择新安装点所属位置')
      if (!address.trim()) throw new Error('请填写新安装点地址')
      payload.place_id = placeId
      payload.address = address.trim()
    }
    return payload
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (actionState.confirming) {
      let payload: AssignmentPayload
      try { payload = buildPayload() } catch (error) { actionState.setError(error); actionState.setConfirming(false); return }
      void actionState.run((key, signal) => installationApi.assign(deviceId, tenantId, payload, key, signal), () => { onSaved(); onClose() })
      return
    }
    try {
      buildPayload()
      actionState.setError(undefined)
      actionState.setConfirming(true)
    } catch (error) { actionState.setError(error) }
  }
  const sourceSummary = current
    ? `${segmentKindLabels[current.kind]}${current.point_id ? ` · ${current.point?.address ?? current.address ?? current.point_id}` : ''}`
    : sourceKind ? segmentKindLabels[sourceKind] : '未确认'
  return <Sheet open onOpenChange={open => { if (!open && !actionState.busy) onClose() }}>
    <SheetContent className="review-sheet sm:max-w-xl">
      <SheetHeader className="review-header">
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>归属和安装段由服务端事务写入；确认时按提交版本重验权限、点位锁定、占用和可用备机状态。</SheetDescription>
      </SheetHeader>
      <div className="review-body">
        <form className="form-stack" onSubmit={submit}>
          {actionState.confirming ? <OperationConfirmation action={actionState} title={`二次确认 · ${label}`} submitLabel={`确认${label}`} warning="服务端会按提交的设备版本、点位版本重新校验；同一请求编号重试不会重复写入安装段或重复操作。" refresh={() => { actionState.touch(); onRefresh?.(); onClose() }}>
            <p>目标设备：{deviceName ?? deviceId} · {deviceEui ?? '编号未提供'} · revision {deviceRevision}</p>
            <p>当前归属：{sourceSummary}</p>
            {needsTarget && targetMode === 'existing' && targetPoint && <p>目标安装点：{targetPoint.address ?? '地址未登记'}（{targetPoint.id} · rev {targetPoint.revision}）</p>}
            {needsTarget && targetMode === 'new' && <p>目标安装点：新建 · {placeLabel(placeId, places)} · {address.trim()}</p>}
            {needsTarget && targetMode === 'existing' && targetPoint && targetPoint.active_count > 0 && <p role="alert">该安装点已有 {targetPoint.active_count} 台在用设备，确认后为增装，原在用设备继续在用（confirm_add）。</p>}
            {retireChoiceNeeded && <p>原点去留：{retireChoice === 'retire' ? '撤销原点（退出当前统计，历史仍可查）' : '保留原点（便于以后再次安装）'}</p>}
            {action === 'MAINTENANCE' && <p>移入本单位维护位置：解绑和 archived_at 不变；期间新火警仅内部留档，不外发不扣次。</p>}
            {action === 'ARCHIVE' && <p>移入本单位归档位置：保留档案和历史，不注销厂商云端记录；恢复须先回到维护位置。</p>}
            {action === 'RESTORE' && <p>归档库存恢复到本单位维护位置；不选择普通安装点。之后可从维护库存再选择安装点重新安装。</p>}
            {action === 'MOVE' && effectiveKind === 'MAINTENANCE' && <p>从维护位置恢复到普通安装点并开启新的安装段；原维护段结束。</p>}
            <p>原因：{reason.trim()}</p>
          </OperationConfirmation> : <>
            <div className="notice">
              <strong>目标设备</strong>
              <p>{deviceName ?? '未命名设备'} · {deviceEui ?? deviceId} · 归属 {tenantId} · rev {deviceRevision}</p>
              <p>当前归属：{sourceSummary}{sourcePoint ? ` · 在用 ${sourcePoint.active_count} 台 · ${sourcePoint.locked ? '已锁定' : '未锁定'}` : ''}</p>
            </div>
            {sourceLocked && <p role="alert" className="notice">当前普通安装点已锁定，不能移出或换点；请先解锁。原点换机（更换设备）不受此限制。</p>}
            <Label className="field">变更原因
              <Input required maxLength={1000} disabled={actionState.busy} value={reason} onChange={event => { setReason(event.target.value); touch() }}/>
            </Label>
            {retireChoiceNeeded && <fieldset className="installation-choice">
              <legend>原点去留（当前点位仅剩本台在用设备）</legend>
              <label className="installation-option"><input type="radio" name="retire-source" value="keep" checked={retireChoice === 'keep'} disabled={actionState.busy} onChange={() => { setRetireChoice('keep'); touch() }}/><span>保留原点（便于以后再次安装）</span></label>
              <label className="installation-option"><input type="radio" name="retire-source" value="retire" checked={retireChoice === 'retire'} disabled={actionState.busy} onChange={() => { setRetireChoice('retire'); touch() }}/><span>撤销原点（退出当前统计，历史仍可查）</span></label>
            </fieldset>}
            {!retireChoiceNeeded && action !== 'RESTORE' && sourceHasPoint && <p className="muted-note">原点仍有其他在用设备，自动保留原点。</p>}
            {needsTarget && <>
              <fieldset className="installation-choice">
                <legend>目标安装点方式</legend>
                <label className="installation-option"><input type="radio" name="assignment-target-mode" value="existing" checked={targetMode === 'existing'} disabled={actionState.busy} onChange={() => { setTargetMode('existing'); setTargetPoint(null); touch() }}/><span>选择已有普通安装点</span></label>
                <label className="installation-option"><input type="radio" name="assignment-target-mode" value="new" checked={targetMode === 'new'} disabled={actionState.busy} onChange={() => { setTargetMode('new'); setTargetPoint(null); touch() }}/><span>新建安装点（随提交自动建档）</span></label>
              </fieldset>
              {targetMode === 'existing' ? <PointPicker tenantId={tenantId} places={places} selected={targetPoint} disabled={actionState.busy} excludePointId={current?.point_id} onSelect={point => { setTargetPoint(point); touch() }}/> : <>
                <Label className="field">新安装点所属位置
                  <select className="native-select" required disabled={actionState.busy || placesLoading} value={placeId} onChange={event => { setPlaceId(event.target.value); touch() }}>
                    <option value="">请选择位置</option>
                    {places.map(place => <option key={place.id} value={place.id}>{placePath(place, places)}</option>)}
                  </select>
                </Label>
                {placesLoading && <Loading/>}
                {placesError != null && <ErrorNotice error={placesError} retry={refreshPlaces}/>}
                <Label className="field">新安装点地址（详细位置）
                  <Input required maxLength={500} disabled={actionState.busy} value={address} onChange={event => { setAddress(event.target.value); touch() }}/>
                </Label>
              </>}
              {targetMode === 'existing' && targetPoint && targetPoint.active_count > 0 && <p className="notice">目标安装点已有 {targetPoint.active_count} 台在用设备，确认后为增装，原设备继续在用。</p>}
            </>}
            {action === 'MAINTENANCE' && <p className="notice">移入本单位维护位置：不解绑来源、不改 archived_at；期间新火警仅内部留档，不外发、不扣次。</p>}
            {action === 'ARCHIVE' && <p className="notice">移入本单位归档位置：保留设备档案、报警与全部历史；不等同注销厂商记录。</p>}
            {action === 'RESTORE' && <p className="notice">将归档库存恢复到本单位维护位置，不选择安装点；之后可在维护库存中选择安装点重新安装。</p>}
            {action === 'MOVE' && effectiveKind === 'MAINTENANCE' && <p className="notice">从维护位置恢复到普通安装点：维护段结束，新安装段开始；历史保持可查。</p>}
            {actionState.error != null && <ErrorNotice error={actionState.error}/>}
            <div className="identity-form-actions">
              <Button type="button" variant="outline" disabled={actionState.busy} onClick={onClose}>取消</Button>
              <Button type="submit" disabled={actionState.busy || sourceLocked}>核对{label}</Button>
            </div>
          </>}
        </form>
      </div>
    </SheetContent>
  </Sheet>
}

export function PointActionSheet({ point, tenantId, action, onClose, onSaved, onRefresh }: {
  point: InstallationPoint
  tenantId: string
  action: PointAction
  onClose: () => void
  onSaved: () => void
  onRefresh?: () => void
}) {
  const actionState = useMutationAction()
  const [reason, setReason] = useState('')
  const [address, setAddress] = useState(action === 'CORRECT' ? point.address ?? '' : '')
  const label = action === 'CORRECT' ? '原地纠错（修正安装点地址）' : `${pointActionLabels[action]}安装点`
  function touch() { actionState.touch() }
  function buildPayload(): PointChangePayload {
    if (!tenantId) throw new Error('安装点归属单位未确认')
    if (point.tenant_id !== tenantId) throw new Error('安装点不属于当前单位')
    if (!Number.isSafeInteger(point.revision) || point.revision < 0) throw new Error('安装点版本未确认，请刷新后重试')
    const trimmed = reason.trim()
    if (!trimmed) throw new Error('必须填写操作原因')
    if (action === 'CORRECT') {
      const next = address.trim()
      if (!next) throw new Error('纠正后的安装点地址不能为空')
      if (next === (point.address ?? '').trim()) throw new Error('新地址与当前地址一致，无需重复纠错')
      return { action, expected_revision: point.revision, reason: trimmed, address: next }
    }
    return { action, expected_revision: point.revision, reason: trimmed }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (actionState.confirming) {
      let payload: PointChangePayload
      try { payload = buildPayload() } catch (error) { actionState.setError(error); actionState.setConfirming(false); return }
      void actionState.run((key, signal) => installationApi.changePoint(point.id, tenantId, payload, key, signal), () => { onSaved(); onClose() })
      return
    }
    try { buildPayload(); actionState.setError(undefined); actionState.setConfirming(true) } catch (error) { actionState.setError(error) }
  }
  return <Sheet open onOpenChange={open => { if (!open && !actionState.busy) onClose() }}>
    <SheetContent className="review-sheet sm:max-w-xl">
      <SheetHeader className="review-header">
        <SheetTitle>{label}</SheetTitle>
        <SheetDescription>只修改该普通安装点的锁定状态或地址词条，不改变点位编号、历史设备或安装段。</SheetDescription>
      </SheetHeader>
      <div className="review-body">
        <form className="form-stack" onSubmit={submit}>
          {actionState.confirming ? <OperationConfirmation action={actionState} title={`二次确认 · ${action === 'CORRECT' ? '原地纠错' : pointActionLabels[action]}`} submitLabel={action === 'CORRECT' ? '确认原地纠错' : `确认${pointActionLabels[action]}`} warning="服务端会重验点位归属、当前权限与 revision；同一请求编号重试不会重复写入修订记录。" refresh={() => { actionState.touch(); onRefresh?.(); onClose() }}>
            <p>安装点：{point.address ?? '地址未登记'}（{point.id} · rev {point.revision}）</p>
            <p>所属单位：{tenantId} · 所属位置：{point.place_id ?? '未登记'}</p>
            {action === 'CORRECT' ? <p>地址变更：{point.address ?? '未登记'} → <strong>{address.trim()}</strong></p> : <p>锁定状态：{point.locked ? '已锁定' : '未锁定'} → <strong>{action === 'LOCK' ? '已锁定' : '未锁定'}</strong></p>}
            <p>原因：{reason.trim()}</p>
            {action === 'CORRECT' && <p>仅修正该点位地址词条并保留修订记录，不新建点位、不改动原位设备的历史时段。</p>}
            {action === 'LOCK' && <p>锁定后禁止该普通点增装、移入、移出或纠错；原点换机允许等量替换。特殊位置不参与点位锁定。</p>}
          </OperationConfirmation> : <>
            <div className="notice"><strong>目标安装点</strong><p>{point.address ?? '地址未登记'} · {point.id} · {point.tenant_id} · 在用 {point.active_count} 台 · {point.locked ? '已锁定' : '未锁定'} · rev {point.revision}</p></div>
            <Label className="field">操作原因<Input aria-label="点位操作原因" required maxLength={1000} disabled={actionState.busy} value={reason} onChange={event => { setReason(event.target.value); touch() }}/></Label>
            {action === 'CORRECT' && <Label className="field">纠正后的安装点地址<Input required maxLength={500} disabled={actionState.busy} value={address} onChange={event => { setAddress(event.target.value); touch() }}/></Label>}
            {actionState.error != null && <ErrorNotice error={actionState.error}/>}
            <div className="identity-form-actions">
              <Button type="button" variant="outline" disabled={actionState.busy} onClick={onClose}>取消</Button>
              <Button type="submit" disabled={actionState.busy}>核对{action === 'CORRECT' ? '原地纠错' : pointActionLabels[action]}</Button>
            </div>
          </>}
        </form>
      </div>
    </SheetContent>
  </Sheet>
}

export function BatchLockSheet({ tenantId, points, locked, onClose, onSaved, onRefresh }: {
  tenantId: string
  points: InstallationPoint[]
  locked: boolean
  onClose: () => void
  onSaved: () => void
  onRefresh?: () => void
}) {
  const actionState = useMutationAction()
  const [reason, setReason] = useState('')
  const label = locked ? '批量锁定安装点' : '批量解锁安装点'
  function touch() { actionState.touch() }
  function buildPayload(): BatchLocksPayload {
    if (!tenantId) throw new Error('安装点归属单位未确认')
    if (!points.length) throw new Error('请选择普通安装点')
    if (points.length > 100) throw new Error('单次批量最多 100 个安装点，请缩小位置范围或分批选择')
    const seen = new Set<string>()
    for (const point of points) {
      if (seen.has(point.id)) throw new Error('批量选择中存在重复安装点')
      seen.add(point.id)
      if (point.tenant_id !== tenantId) throw new Error('所选安装点不属于当前单位')
      if (!Number.isSafeInteger(point.revision) || point.revision < 0) throw new Error('安装点版本未确认，请刷新后重试')
      if (point.retired_at !== null) throw new Error('已撤销点位不能参与锁定或解锁')
    }
    const trimmed = reason.trim()
    if (!trimmed) throw new Error('必须填写批量操作原因')
    return { points: points.map(point => ({ id: point.id, expected_revision: point.revision })), locked, reason: trimmed }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (actionState.confirming) {
      let payload: BatchLocksPayload
      try { payload = buildPayload() } catch (error) { actionState.setError(error); actionState.setConfirming(false); return }
      void actionState.run((key, signal) => installationApi.batchLocks(tenantId, payload, key, signal), () => { onSaved(); onClose() })
      return
    }
    try { buildPayload(); actionState.setError(undefined); actionState.setConfirming(true) } catch (error) { actionState.setError(error) }
  }
  return <Sheet open onOpenChange={open => { if (!open && !actionState.busy) onClose() }}>
    <SheetContent className="review-sheet sm:max-w-xl">
      <SheetHeader className="review-header">
        <SheetTitle>{label}</SheetTitle>
        <SheetDescription>对选中或位置范围内的普通安装点逐点按提交 revision 校验后统一设置锁定状态；特殊位置不参与锁定。</SheetDescription>
      </SheetHeader>
      <div className="review-body">
        <form className="form-stack" onSubmit={submit}>
          {actionState.confirming ? <OperationConfirmation action={actionState} title={`二次确认 · ${label}`} submitLabel={`确认${locked ? '批量锁定' : '批量解锁'}`} warning="服务端会逐点重验权限、归属与 revision；任一冲突整批不落。同一请求编号重试不会重复写入。" refresh={() => { actionState.touch(); onRefresh?.(); onClose() }}>
            <p>目标单位：{tenantId} · 共 {points.length} 个普通安装点</p>
            <ul className="installation-batch-list">{points.slice(0, 20).map(point => <li key={point.id}>{point.address ?? '地址未登记'} · {point.id} · rev {point.revision}</li>)}{points.length > 20 && <li>及其余 {points.length - 20} 个点位</li>}</ul>
            <p>目标状态：{locked ? '锁定' : '解锁'}</p>
            <p>原因：{reason.trim()}</p>
            {locked && <p>锁定后这些普通点禁止增装、移入、移出或纠错；原点换机仍允许等量替换。</p>}
          </OperationConfirmation> : <>
            <div className="notice"><strong>批量对象</strong><p>归属单位 {tenantId} · {points.length} 个普通安装点 · {locked ? '锁定' : '解锁'}</p>
              <ul className="installation-batch-list">{points.slice(0, 10).map(point => <li key={point.id}>{point.address ?? '地址未登记'} · rev {point.revision}</li>)}{points.length > 10 && <li>及其余 {points.length - 10} 个点位</li>}</ul>
            </div>
            <Label className="field">操作原因<Input aria-label="批量操作原因" required maxLength={1000} disabled={actionState.busy} value={reason} onChange={event => { setReason(event.target.value); touch() }}/></Label>
            {actionState.error != null && <ErrorNotice error={actionState.error}/>}
            <div className="identity-form-actions">
              <Button type="button" variant="outline" disabled={actionState.busy} onClick={onClose}>取消</Button>
              <Button type="submit" disabled={actionState.busy}>核对{locked ? '批量锁定' : '批量解锁'}</Button>
            </div>
          </>}
        </form>
      </div>
    </SheetContent>
  </Sheet>
}

export function DeviceAssignmentsPanel({ device, tenantId, onChanged, onRemoved, resume }: {
  device: Device; tenantId: string; onChanged?: () => void; onRemoved?: (message: string) => void
  resume?: 'replace' | 'maintain'
}) {
  const permissions = useSession(s => s.permissions)
  const management = useSession(s => s.audience === 'management')
  const canWrite = management && permissions.includes('device:write')
  const canLock = management && permissions.includes('installation:lock')
  const canUnlock = management && permissions.includes('installation:unlock')
  const field = useSession(s => s.audience === 'field')
  const canMaintain = permissions.includes('maintenance:write')
  const [maintaining, setMaintaining] = useState(resume === 'maintain')
  const [notice, setNotice] = useState('')
  const resource = useResource(`device-assignments:${tenantId}:${device.id}`, signal => installationApi.assignments(device.id, tenantId, signal), management || field)
  const current = resource.data?.current ?? null
  const items = resource.data?.items ?? []
  const sourceKind = current?.kind ?? null
  const revision = device.revision
  const revisionValid = Number.isSafeInteger(revision) && (revision as number) >= 0
  const actions = availableAssignmentActions(sourceKind, permissions)
  const [assignmentAction, setAssignmentAction] = useState<AssignmentAction | null>(null)
  const [pointAction, setPointAction] = useState<{ action: PointAction; point: InstallationPoint } | null>(null)
  const [replacing, setReplacing] = useState(resume === 'replace' && permissions.includes('device:write'))
  function removed(message: string) {
    onRemoved?.(message)
    publishObjectChange('devices', 'organization')
  }
  function saved() {
    setAssignmentAction(null); setPointAction(null); setReplacing(false)
    if (onRemoved && (assignmentAction === 'MAINTENANCE' || assignmentAction === 'ARCHIVE')) {
      removed(`设备 ${device.device_eui} 已移入${assignmentAction === 'MAINTENANCE' ? '维护' : '归档'}库存。`)
      return
    }
    resource.refresh()
    publishObjectChange('devices', 'organization')
    onChanged?.()
  }
  function refreshAll() { resource.refresh(); onChanged?.() }
  if (!management && !field) return null
  const currentPoint = current?.point ?? null
  return <section className="installation-assignments" aria-label="本设备安装履历">
    <div className="device-detail-toolbar">
      <strong>安装点与归属</strong>
      <Button type="button" size="sm" variant="outline" onClick={resource.refresh}>刷新安装履历</Button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {resource.loading ? <Loading/> : resource.error != null ? <ErrorNotice error={resource.error} retry={resource.refresh}/> : <>
      <div className="installation-current" data-device-assignment-kind={sourceKind ?? 'NONE'} data-device-assignment-current={current?.id ?? ''}>
        {current ? <dl className="detail-list">
          <div><dt>当前归属</dt><dd>{segmentKindLabels[current.kind]}</dd></div>
          <div><dt>安装点</dt><dd>{currentPoint?.address ?? current.address ?? '未记录'}{current.point_id ? `（${current.point_id}）` : ''}</dd></div>
          <div><dt>所属位置</dt><dd>{currentPoint?.place_id ?? current.place_id ?? '未记录'}</dd></div>
          <div><dt>起始时间</dt><dd>{segmentTimeText(current.started_at, '起点未知（不推为历史证据）')}</dd></div>
          <div><dt>结束时间</dt><dd>{segmentTimeText(current.ended_at, '当前在用')}</dd></div>
          <div><dt>动作 / 原因</dt><dd>{segmentActionLabel(current.action)} · {current.reason ?? '未记录原因'}</dd></div>
          <div><dt>操作编号</dt><dd className="mono">{current.operation_id}</dd></div>
          {currentPoint && <div><dt>点位锁定 / 在用</dt><dd>{currentPoint.locked ? '已锁定' : '未锁定'} · 在用 {currentPoint.active_count} 台 · rev {currentPoint.revision}</dd></div>}
        </dl> : <Empty title="尚无当前安装归属记录">旧记录起点未知时不会补造历史；请通过服务端真实安装或库存操作处理。</Empty>}
        {!revisionValid && <p role="alert" className="notice">设备 revision 未确认，请刷新设备详情后再操作。</p>}
        {currentPoint?.locked && <p role="alert" className="notice">当前普通安装点已锁定：不能移出、换点或重复归档；原点换机不受锁定影响。</p>}
        <div className="installation-actions">
          {actions.map(action => <Button key={action} type="button" size="sm" variant="outline" disabled={!revisionValid} onClick={() => setAssignmentAction(action)}>{assignmentActionLabel(action, sourceKind)}</Button>)}
          {canMaintain && revisionValid && <Button type="button" size="sm" onClick={() => setMaintaining(true)}>登记维护</Button>}
          {permissions.includes('device:write') && current?.kind === 'POINT' && current.point_id && revisionValid && <Button type="button" size="sm" variant="outline" onClick={() => setReplacing(true)}>更换设备</Button>}
          {currentPoint && !currentPoint.locked && canLock && <Button type="button" size="sm" variant="outline" onClick={() => setPointAction({ action: 'LOCK', point: currentPoint })}>锁定</Button>}
          {currentPoint && currentPoint.locked && canUnlock && <Button type="button" size="sm" variant="outline" onClick={() => setPointAction({ action: 'UNLOCK', point: currentPoint })}>解锁</Button>}
          {currentPoint && !currentPoint.locked && canWrite && <Button type="button" size="sm" variant="outline" onClick={() => setPointAction({ action: 'CORRECT', point: currentPoint })}>原地纠错</Button>}
        </div>
      </div>
      <h4>历次安装段</h4>
      {items.length ? <Table className="installation-history-table">
        <TableHeader><TableRow><TableHead>类型</TableHead><TableHead>安装点 / 地址</TableHead><TableHead>起始</TableHead><TableHead>结束</TableHead><TableHead>动作 / 原因</TableHead><TableHead>操作编号</TableHead></TableRow></TableHeader>
        <TableBody>{items.map(item => <TableRow key={item.id} data-assignment-segment-id={item.id}>
          <TableCell>{segmentKindLabels[item.kind]}</TableCell>
          <TableCell><strong>{item.point?.address ?? item.address ?? '未登记'}</strong><div className="table-sub">{item.point?.place_id ?? item.place_id ?? '位置未记录'}</div></TableCell>
          <TableCell>{segmentTimeText(item.started_at, '起点未知（不推为历史证据）')}</TableCell>
          <TableCell>{segmentTimeText(item.ended_at, '当前/未结束')}</TableCell>
          <TableCell>{segmentActionLabel(item.action)}{item.reason ? <div className="table-sub">{item.reason}</div> : null}</TableCell>
          <TableCell className="mono">{item.operation_id}</TableCell>
        </TableRow>)}</TableBody>
      </Table> : <Empty title="暂无安装履历段"/>}
    </>}
    {assignmentAction && <AssignmentActionSheet key={`${assignmentAction}:${device.id}`} deviceId={device.id} tenantId={tenantId} deviceName={device.name} deviceEui={device.device_eui} deviceRevision={revision as number} current={current} action={assignmentAction} onClose={() => setAssignmentAction(null)} onSaved={saved} onRefresh={refreshAll}/>}
    {pointAction && <PointActionSheet key={`${pointAction.action}:${pointAction.point.id}:${pointAction.point.revision}`} point={pointAction.point} tenantId={tenantId} action={pointAction.action} onClose={() => setPointAction(null)} onSaved={saved} onRefresh={refreshAll}/>}
    <Suspense fallback={<Loading/>}>
      {maintaining && canMaintain && <MaintenanceEntry device={{ ...device, tenant_id: device.tenant_id ?? tenantId }} close={() => setMaintaining(false)} saved={() => { setMaintaining(false); setNotice('已登记维护。'); publishObjectChange('devices'); onChanged?.() }}/>}
      {replacing && revisionValid && <DeviceReplacement device={{ ...device, tenant_id: device.tenant_id ?? tenantId }} close={() => setReplacing(false)} saved={serial => { setReplacing(false); removed(`设备已更换：${device.device_eui} → ${serial}。旧设备历史已保留。`) }}/>}
    </Suspense>
  </section>
}
