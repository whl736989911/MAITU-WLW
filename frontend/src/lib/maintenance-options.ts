import { ApiError, request } from './api'
import { parseJsonDocument } from './json-document'
import { useSession } from './store'
import { useResource } from './use-resource'
import type { Audience } from './types'

export type MaintenanceOptionKind = 'REPLACE' | 'MAINTENANCE'

export interface MaintenanceOption {
  id: string
  name: string
  revision: number
  is_default: boolean
  requires_note: boolean
  enabled: boolean
  sort_order: number
}

function fail(): never {
  throw new ApiError(200, 'MAINTENANCE_OPTION_RESPONSE_UNCONFIRMED', '维护选项响应格式未确认；不推断默认值或成功。')
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail()
  return value as Record<string, unknown>
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) fail()
  return value
}
function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') fail()
  return value
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) fail()
  return value
}
function decodeOption(value: unknown): MaintenanceOption {
  const row = record(value)
  return {
    id: text(row.id),
    name: text(row.name),
    revision: integer(row.revision),
    is_default: flag(row.is_default),
    requires_note: flag(row.requires_note),
    enabled: flag(row.enabled),
    sort_order: integer(row.sort_order),
  }
}
export function decodeMaintenanceOptions(raw: string): MaintenanceOption[] {
  const value = parseJsonDocument(raw)
  if (!Array.isArray(value)) fail()
  const options = value.map(decodeOption)
  const ids = new Set(options.map(option => option.id))
  if (ids.size !== options.length) fail()
  return options
}
export function decodeMaintenanceOption(raw: string): MaintenanceOption {
  return decodeOption(parseJsonDocument(raw))
}

export function optionPath(audience: Audience, suffix = ''): string {
  return `/${audience}/maintenance-options${suffix}`
}

export function getMaintenanceOptions(kind: MaintenanceOptionKind, signal?: AbortSignal) {
  const audience = useSession.getState().audience
  return request<MaintenanceOption[]>(`${optionPath(audience)}?kind=${encodeURIComponent(kind)}`, {
    signal,
    decode: decodeMaintenanceOptions,
  })
}

/** Shared option source for management and field forms. Field never sends a tenant header. */
export function useMaintenanceOptions(kind: MaintenanceOptionKind) {
  const audience = useSession(s => s.audience)
  return useResource<MaintenanceOption[]>(
    `${audience}:maintenance-options:${kind}`,
    signal => getMaintenanceOptions(kind, signal),
  )
}

/** Enabled options in configured order, used by both management and field selection forms. */
export function enabledOptions(options: MaintenanceOption[] | undefined): MaintenanceOption[] {
  return (options ?? []).filter(option => option.enabled).sort((left, right) => left.sort_order - right.sort_order || left.id.localeCompare(right.id))
}

export interface MaintenanceOptionCreate {
  kind: MaintenanceOptionKind
  name: string
  requires_note: boolean
  enabled: boolean
}
export interface MaintenanceOptionUpdate {
  expected_revision: number
  name: string
  requires_note: boolean
  enabled: boolean
  is_default?: boolean
}

export function createMaintenanceOption(input: MaintenanceOptionCreate, signal?: AbortSignal) {
  return request<MaintenanceOption>('/management/maintenance-options', {
    method: 'POST',
    body: JSON.stringify(input),
    signal,
    decode: decodeMaintenanceOption,
  })
}
export function updateMaintenanceOption(id: string, input: MaintenanceOptionUpdate, signal?: AbortSignal) {
  return request<MaintenanceOption>(`/management/maintenance-options/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
    signal,
    decode: decodeMaintenanceOption,
  })
}
export function deleteMaintenanceOption(id: string, expectedRevision: number, signal?: AbortSignal) {
  return request<void>(`/management/maintenance-options/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: JSON.stringify({ expected_revision: expectedRevision }),
    signal,
  })
}
export function reorderMaintenanceOptions(
  kind: MaintenanceOptionKind,
  items: { id: string; expected_revision: number }[],
  signal?: AbortSignal,
) {
  return request<MaintenanceOption[]>('/management/maintenance-options/reorder', {
    method: 'POST',
    body: JSON.stringify({ kind, items }),
    signal,
    decode: decodeMaintenanceOptions,
  })
}
