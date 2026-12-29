import { request } from './api'
import { detailResponse, type CommissionBody, type CreateRegistrationBody, type RegistrationDetail } from './device-registrations'
import { parseFieldRegistrationOptions, type FieldRegistrationOptions } from './field-registration'

export interface HikvisionConfiguration {
  configured: boolean
  enabled: boolean
  endpoint: string | null
  app_key_masked: string | null
  secret_configured: boolean
  poll_interval_seconds: number
  model_scope: string
  revision: number
  configuration_source: 'DATABASE' | 'ENVIRONMENT'
  secret_storage_ready: boolean
}
export interface HikvisionRegistrationConfig {
  vendor_unit_id: string | null
  default_model_id: string | null
  revision: number
}
export interface HikvisionModel {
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
export interface HikvisionModelInput {
  model: string
  device_type: number
  communication_type: number
  access_mode?: number | null
  producter_id?: number | null
  product_model_id?: number | null
  is_default?: boolean
}
function modelListResponse(raw: string): { items: HikvisionModel[]; default_id: string | null } {
  const value: unknown = JSON.parse(raw)
  const root = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  const list = Array.isArray(value) ? value : root && Array.isArray(root.items) ? root.items : null
  if (!list) throw new Error('海康型号配置响应未确认')
  const items = list.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('海康型号配置响应未确认')
    const row = item as Record<string, unknown>
    if (typeof row.id !== 'string' || !row.id || typeof row.model !== 'string' || !row.model || typeof row.device_type !== 'number' || typeof row.communication_type !== 'number') throw new Error('海康型号配置响应未确认')
    return {
      id: row.id, model: row.model, device_type: row.device_type, communication_type: row.communication_type,
      access_mode: typeof row.access_mode === 'number' ? row.access_mode : null,
      producter_id: typeof row.producter_id === 'number' ? row.producter_id : null,
      product_model_id: typeof row.product_model_id === 'number' ? row.product_model_id : null,
      is_default: row.is_default === true,
      revision: typeof row.revision === 'number' ? row.revision : 0,
    }
  })
  const defaultId = root && typeof root.default_id === 'string' ? root.default_id : items.find(item => item.is_default)?.id ?? null
  return { items, default_id: defaultId }
}
export const hikvisionConfigApi = {
  get: (signal?: AbortSignal) => request<HikvisionConfiguration>('/management/hikvision/configuration', { signal }),
  save: (body: { expected_revision: number; endpoint: string; app_key: string; app_secret?: string; enabled: boolean; poll_interval_seconds: number; model_scope: string }, idempotencyKey: string, signal?: AbortSignal) => request<HikvisionConfiguration>('/management/hikvision/configuration', { method: 'PUT', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body), signal }),
  validateReadOnly: (signal?: AbortSignal) => request<{ result: 'READ_ONLY_OK' }>('/management/hikvision/configuration/validate', { method: 'POST', signal }),
}
export const hikvisionRegistrationConfigApi = {
  get: (signal?: AbortSignal) => request<HikvisionRegistrationConfig>('/management/hikvision/registration-config', { signal }),
  save: (body: { expected_revision: number; vendor_unit_id: string | null }, idempotencyKey: string, signal?: AbortSignal) => request<HikvisionRegistrationConfig>('/management/hikvision/registration-config', { method: 'PUT', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body), signal }),
}
export type HikvisionRegistrationOptions = FieldRegistrationOptions
export interface HikvisionCreateRegistrationBody extends CreateRegistrationBody {
  original_device_id?: string
  expected_revision?: number
  into_maintenance?: boolean
}
export interface HikvisionCommissionBody extends CommissionBody {
  into_maintenance?: boolean
  original_device_id?: string
  expected_revision?: number
}
const managementPost = <T,>(path: string, body: unknown, key: string, tenantId: string, signal: AbortSignal | undefined, decode: (raw: string) => T) =>
  request<T>(path, { tenantScoped: true, tenantId, method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(body), signal, decode })
export const hikvisionRegistrationApi = {
  options: (deviceId: string | undefined, signal?: AbortSignal) =>
    request<HikvisionRegistrationOptions>(`/management/hikvision/registration-options${deviceId ? `?${new URLSearchParams({ device_id: deviceId })}` : ''}`, { signal, decode: parseFieldRegistrationOptions }),
  create: (body: HikvisionCreateRegistrationBody, key: string, tenantId: string, signal?: AbortSignal) =>
    managementPost<RegistrationDetail>('/management/hikvision/registrations', body, key, tenantId, signal, detailResponse),
  detail: (id: string, tenantId: string, signal?: AbortSignal) =>
    request<RegistrationDetail>(`/management/hikvision/registrations/${encodeURIComponent(id)}`, { tenantScoped: true, tenantId, signal, decode: detailResponse }),
  resume: (id: string, key: string, tenantId: string, signal?: AbortSignal) =>
    managementPost<RegistrationDetail>(`/management/hikvision/registrations/${encodeURIComponent(id)}/resume`, {}, key, tenantId, signal, detailResponse),
  reconcile: (id: string, key: string, tenantId: string, signal?: AbortSignal) =>
    managementPost<RegistrationDetail>(`/management/hikvision/registrations/${encodeURIComponent(id)}/reconcile`, {}, key, tenantId, signal, detailResponse),
  commission: (id: string, body: HikvisionCommissionBody, key: string, tenantId: string, signal?: AbortSignal) =>
    managementPost<RegistrationDetail>(`/management/hikvision/registrations/${encodeURIComponent(id)}/commission`, body, key, tenantId, signal, detailResponse),
}
export const hikvisionModelsApi = {
  list: (signal?: AbortSignal) => request<{ items: HikvisionModel[]; default_id: string | null }>('/management/hikvision/registration-models', { signal, decode: modelListResponse }),
  create: (body: HikvisionModelInput, idempotencyKey: string, signal?: AbortSignal) => request<HikvisionModel>('/management/hikvision/registration-models', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body), signal }),
  update: (id: string, body: HikvisionModelInput & { expected_revision: number }, idempotencyKey: string, signal?: AbortSignal) => request<HikvisionModel>(`/management/hikvision/registration-models/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body), signal }),
  remove: (id: string, expectedRevision: number, idempotencyKey: string, signal?: AbortSignal) => request<void>(`/management/hikvision/registration-models/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ expected_revision: expectedRevision }), signal }),
}
