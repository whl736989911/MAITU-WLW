import { request } from './api'
import { detailResponse, type CommissionBody, type CreateRegistrationBody, type RegistrationDetail } from './device-registrations'
import type { ScopeUnit } from './types'

/** One verified Hikvision smoke-detector model and its official registration parameters. */
export interface FieldHikvisionModel {
  id: string
  model: string
  device_type: number
  communication_type: number
  access_mode: number | null
  producter_id: number | null
  product_model_id: number | null
  is_default: boolean
  revision: number
}

export interface FieldRegistrationOriginal {
  device_id: string
  tenant_id: string
  tenant_name: string | null
  name: string | null
  device_eui: string | null
  place_id: string | null
  place_name: string | null
  point_id: string | null
  address: string | null
  revision: number | null
}
export interface FieldRegistrationOptions {
  /** Unified Hikvision cloud unit configured by management; null/empty blocks cloud add. */
  vendor_unit_id: string | null
  default_model: FieldHikvisionModel | null
  models: FieldHikvisionModel[]
  /** Present for replacement: the original device's real unit/place as confirmed by the server. */
  original: FieldRegistrationOriginal | null
  /** Present for replacement: the unit's MAINTENANCE place, when the server exposes it. */
  maintenance_place_id?: string | null
  maintenance_place_name?: string | null
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
function bad(): never { throw new Error('现场登记选项响应未确认') }
function nullableInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) bad()
  return value
}
function model(raw: unknown): FieldHikvisionModel {
  if (!object(raw)) return bad()
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.model !== 'string' || !raw.model) bad()
  if (typeof raw.device_type !== 'number' || !Number.isSafeInteger(raw.device_type)) bad()
  if (typeof raw.communication_type !== 'number' || !Number.isSafeInteger(raw.communication_type)) bad()
  return {
    id: raw.id,
    model: raw.model,
    device_type: raw.device_type,
    communication_type: raw.communication_type,
    access_mode: nullableInteger(raw.access_mode),
    producter_id: nullableInteger(raw.producter_id),
    product_model_id: nullableInteger(raw.product_model_id),
    is_default: raw.is_default === true,
    revision: typeof raw.revision === 'number' && Number.isSafeInteger(raw.revision) ? raw.revision : 0,
  }
}
export function parseFieldRegistrationOptions(raw: string): FieldRegistrationOptions {
  const parsed: unknown = JSON.parse(raw)
  if (!object(parsed)) return bad()
  const list = Array.isArray(parsed.models) ? parsed.models : Array.isArray(parsed.items) ? parsed.items : []
  const models = list.map(model)
  const defaultRaw = parsed.default_model ?? models.find(item => item.is_default) ?? null
  const defaultModel = defaultRaw == null ? null : model(defaultRaw)
  const unit = parsed.vendor_unit_id ?? parsed.cloud_unit_id
  if (unit !== null && unit !== undefined && typeof unit !== 'string') bad()
  const rawOriginal = parsed.original
  if (rawOriginal !== null && rawOriginal !== undefined && !object(rawOriginal)) bad()
  const original = rawOriginal ? (() => {
    const row = rawOriginal as Record<string, unknown>
    if (typeof row.device_id !== 'string' || !row.device_id || typeof row.tenant_id !== 'string' || !row.tenant_id) bad()
    return {
      device_id: row.device_id, tenant_id: row.tenant_id,
      tenant_name: typeof row.tenant_name === 'string' ? row.tenant_name : null,
      name: typeof row.name === 'string' ? row.name : null,
      device_eui: typeof row.device_eui === 'string' ? row.device_eui : null,
      place_id: typeof row.place_id === 'string' ? row.place_id : null,
      place_name: typeof row.place_name === 'string' ? row.place_name : null,
      point_id: typeof row.point_id === 'string' ? row.point_id : null,
      address: typeof row.address === 'string' ? row.address : null,
      revision: typeof row.revision === 'number' && Number.isSafeInteger(row.revision) ? row.revision : null,
    }
  })() : null
  return {
    vendor_unit_id: typeof unit === 'string' && unit.trim() ? unit.trim() : null,
    default_model: defaultModel,
    models,
    original,
    maintenance_place_id: typeof parsed.maintenance_place_id === 'string' ? parsed.maintenance_place_id : parsed.maintenance_place_id === null ? null : undefined,
    maintenance_place_name: typeof parsed.maintenance_place_name === 'string' ? parsed.maintenance_place_name : null,
  }
}

export interface FieldCreateRegistrationBody extends CreateRegistrationBody {
  original_device_id?: string
  expected_revision?: number
  into_maintenance?: boolean
}
export interface FieldCommissionBody extends CommissionBody {
  into_maintenance?: boolean
  original_device_id?: string
  expected_revision?: number
}

const post = <T,>(path: string, body: unknown, key: string, signal: AbortSignal | undefined, decode: (raw: string) => T) =>
  request<T>(path, { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(body), signal, decode })

/**
 * Field terminal registration. Never sends X-Tenant-Id: the field session and the original
 * device/place records determine the real unit, and every write is re-authorized server-side.
 */
export const fieldRegistrationApi = {
  options: (deviceId: string | undefined, signal?: AbortSignal) =>
    request<FieldRegistrationOptions>(`/field/devices/registration-options${deviceId ? `?${new URLSearchParams({ device_id: deviceId })}` : ''}`, { signal, decode: parseFieldRegistrationOptions }),
  scopeTree: (signal?: AbortSignal) => request<ScopeUnit[]>('/field/scope-tree', { signal }),
  create: (body: FieldCreateRegistrationBody, key: string, signal?: AbortSignal) =>
    post<RegistrationDetail>('/field/devices/registrations', body, key, signal, detailResponse),
  detail: (id: string, signal?: AbortSignal) =>
    request<RegistrationDetail>(`/field/devices/registrations/${encodeURIComponent(id)}`, { signal, decode: detailResponse }),
  resume: (id: string, key: string, signal?: AbortSignal) =>
    post<RegistrationDetail>(`/field/devices/registrations/${encodeURIComponent(id)}/resume`, {}, key, signal, detailResponse),
  reconcile: (id: string, key: string, signal?: AbortSignal) =>
    post<RegistrationDetail>(`/field/devices/registrations/${encodeURIComponent(id)}/reconcile`, {}, key, signal, detailResponse),
  commission: (id: string, body: FieldCommissionBody, key: string, signal?: AbortSignal) =>
    post<RegistrationDetail>(`/field/devices/registrations/${encodeURIComponent(id)}/commission`, body, key, signal, detailResponse),
}

/** Offline draft kept only on this device; never contains a verification code or cloud result. */
export interface FieldRegistrationDraft {
  originalRevision?: number | null
  serial: string
  name: string
  modelId: string
  tenantId: string
  placeId: string
  address: string
  latitude: string
  longitude: string
  savedAt: string
}
export interface FieldPendingRequest {
  key: string
  body: FieldCreateRegistrationBody
  serial: string
  savedAt: string
}
export interface FieldPendingRegistration {
  id: string
  serial: string
  savedAt: string
  tenantId?: string
}

const DRAFT_PREFIX = 'fire.field-registration.draft:'
const REQUEST_PREFIX = 'fire.field-registration.request:'
const PENDING_PREFIX = 'fire.field-registration.pending:'

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' ? value as T : null
  } catch { return null }
}
function writeJson(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true }
  catch { return false }
}
function removeKey(key: string) {
  try { localStorage.removeItem(key) } catch { /* ignore */ }
}

export interface FieldLocalRegistrationTask {
  scope: string
  deviceId: string | null
  draft: FieldRegistrationDraft | null
  request: FieldPendingRequest | null
  pending: FieldPendingRegistration | null
}

export const fieldRegistrationStorage = {
  /** Strictly account + terminal + device isolation; never share a draft or key across sessions. */
  scopeKey: (audience: string, userId: string, deviceId?: string) => `${audience}:${userId}:${deviceId ? `replace:${deviceId}` : 'new'}`,
  draftKey: (scope: string) => `${DRAFT_PREFIX}${scope}`,
  requestKey: (scope: string) => `${REQUEST_PREFIX}${scope}`,
  pendingKey: (scope: string) => `${PENDING_PREFIX}${scope}`,
  readDraft: (scope: string) => readJson<FieldRegistrationDraft>(`${DRAFT_PREFIX}${scope}`),
  writeDraft: (scope: string, draft: FieldRegistrationDraft) => writeJson(`${DRAFT_PREFIX}${scope}`, draft),
  clearDraft: (scope: string) => removeKey(`${DRAFT_PREFIX}${scope}`),
  readRequest: (scope: string) => readJson<FieldPendingRequest>(`${REQUEST_PREFIX}${scope}`),
  writeRequest: (scope: string, request: FieldPendingRequest) => writeJson(`${REQUEST_PREFIX}${scope}`, request),
  clearRequest: (scope: string) => removeKey(`${REQUEST_PREFIX}${scope}`),
  readPending: (scope: string) => readJson<FieldPendingRegistration>(`${PENDING_PREFIX}${scope}`),
  writePending: (scope: string, pending: FieldPendingRegistration) => writeJson(`${PENDING_PREFIX}${scope}`, pending),
  clearPending: (scope: string) => removeKey(`${PENDING_PREFIX}${scope}`),
  /** Local drafts / unresolved original requests / pending registration ids for this account+terminal. */
  listLocal: (audience: string, userId: string): FieldLocalRegistrationTask[] => {
    const prefix = `${audience}:${userId}:`
    const scopes = new Map<string, FieldLocalRegistrationTask>()
    const ensure = (scope: string) => {
      const existing = scopes.get(scope)
      if (existing) return existing
      const deviceId = scope.startsWith('replace:') ? scope.slice('replace:'.length) : null
      const next: FieldLocalRegistrationTask = { scope, deviceId, draft: null, request: null, pending: null }
      scopes.set(scope, next); return next
    }
    if (typeof localStorage === 'undefined') return []
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (!key) continue
        if (key.startsWith(DRAFT_PREFIX + prefix)) {
          const scope = key.slice((DRAFT_PREFIX + prefix).length)
          const value = readJson<FieldRegistrationDraft>(key)
          if (scope && value) ensure(scope).draft = value
        } else if (key.startsWith(REQUEST_PREFIX + prefix)) {
          const scope = key.slice((REQUEST_PREFIX + prefix).length)
          const value = readJson<FieldPendingRequest>(key)
          if (scope && value) ensure(scope).request = value
        } else if (key.startsWith(PENDING_PREFIX + prefix)) {
          const scope = key.slice((PENDING_PREFIX + prefix).length)
          const value = readJson<FieldPendingRegistration>(key)
          if (scope && value) ensure(scope).pending = value
        }
      }
    } catch { return [] }
    return [...scopes.values()].sort((a, b) => {
      const left = a.pending?.savedAt ?? a.request?.savedAt ?? a.draft?.savedAt ?? ''
      const right = b.pending?.savedAt ?? b.request?.savedAt ?? b.draft?.savedAt ?? ''
      return right.localeCompare(left)
    })
  },
}
