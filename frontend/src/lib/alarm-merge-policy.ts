import { request } from './api'

export type AlarmMergeMode = 'GAP' | 'FIXED'
export type AlarmMergeSource = 'PLATFORM' | 'UNIT'

export type AlarmMergePlatform = {
  mode: AlarmMergeMode
  gap_seconds: number
  fixed_seconds: number
  repeat_seconds: number
  review_seconds: number
  revision: number
  updated_at: string | null
}

export type AlarmMergeOverride = {
  mode: AlarmMergeMode | null
  gap_seconds: number | null
  fixed_seconds: number | null
  repeat_seconds: number | null
  review_seconds: number | null
  revision: number
  updated_at: string | null
}

export type AlarmMergeEffective = {
  mode: AlarmMergeMode
  mode_source: AlarmMergeSource
  gap_seconds: number
  gap_seconds_source: AlarmMergeSource
  fixed_seconds: number
  fixed_seconds_source: AlarmMergeSource
  repeat_seconds: number
  repeat_seconds_source: AlarmMergeSource
  review_seconds: number
  review_seconds_source: AlarmMergeSource
}

export type AlarmMergeUnit = {
  tenant_id: string
  revision: number
  platform: AlarmMergePlatform
  override: AlarmMergeOverride
  effective: AlarmMergeEffective
  effective_revision: number
}

export type AlarmMergePlatformSave = {
  expected_revision: number
  mode: AlarmMergeMode
  gap_seconds: number
  fixed_seconds: number
  repeat_seconds: number
  review_seconds: number
  reason: string
}

export type AlarmMergeUnitSave = {
  expected_revision: number
  mode: AlarmMergeMode | null
  gap_seconds: number | null
  fixed_seconds: number | null
  repeat_seconds: number | null
  review_seconds: number | null
  reason: string
}

export const alarmMergePolicyApi = {
  platform: (signal?: AbortSignal) =>
    request<AlarmMergePlatform>('/management/alarm-merge-policy/platform', { signal }),
  savePlatform: (body: AlarmMergePlatformSave, key: string, signal?: AbortSignal) =>
    request<AlarmMergePlatform>('/management/alarm-merge-policy/platform', {
      method: 'PUT', headers: { 'Idempotency-Key': key }, body: JSON.stringify(body), signal,
    }),
  unit: (signal?: AbortSignal, tenantId?: string) =>
    request<AlarmMergeUnit>('/management/alarm-merge-policy/unit', { tenantScoped: true, tenantId, signal }),
  saveUnit: (body: AlarmMergeUnitSave, key: string, signal?: AbortSignal, tenantId?: string) =>
    request<AlarmMergeUnit>('/management/alarm-merge-policy/unit', {
      tenantScoped: true, tenantId, method: 'PUT', headers: { 'Idempotency-Key': key }, body: JSON.stringify(body), signal,
    }),
}
