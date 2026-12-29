import { useSyncExternalStore } from 'react'
import type { Audience } from './types'

/**
 * Offline maintenance drafts are isolated by account + terminal + device in localStorage.
 * Only business input, the original idempotency key and an already-submitted request body are stored.
 * No token, password, cookie or other credential is ever written here.
 */
export type MaintenanceDraftPhase = 'DRAFT' | 'UNCERTAIN'

export interface MaintenanceDraftPhoto {
  id: string
  name: string
  content_type: string
  data_url: string
  bytes: number
}

export interface MaintenanceFrozenRequest {
  body: {
    expected_revision: number
    actual_time: string
    items: { id: string; revision: number }[]
    note: string
  }
  names: string[]
}

export interface MaintenanceDraft {
  version: 1
  audience: Audience
  actorId: string
  deviceId: string
  deviceName: string | null
  serial: string | null
  tenantId: string | null
  /** Device revision captured when the draft started; reopening never re-targets a changed device. */
  deviceRevision: number | null
  occurredAt: string
  optionIds: string[]
  note: string
  photos: MaintenanceDraftPhoto[]
  phase: MaintenanceDraftPhase
  key: string | null
  frozenRequest: MaintenanceFrozenRequest | null
  savedAt: string
}

export interface MaintenanceDraftSummary {
  deviceId: string
  deviceName: string | null
  serial: string | null
  occurredAt: string
  savedAt: string
  phase: MaintenanceDraftPhase
  optionCount: number
  photoCount: number
}

const PREFIX = 'fire.maintenance.draft.v1:'
const PHOTO_LIMIT = 4
const PHOTO_MAX_BYTES = 300 * 1024
const listeners = new Set<() => void>()
let version = 0
const emit = () => { version += 1; for (const listener of listeners) listener() }

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null }
}
export function draftStorageKey(audience: Audience, actorId: string, deviceId: string): string {
  return `${PREFIX}${audience}:${actorId}:${deviceId}`
}

function validDraft(value: unknown, audience: Audience, actorId: string, deviceId: string): value is MaintenanceDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  const photoOk = Array.isArray(row.photos) && row.photos.every(photo => {
    if (!photo || typeof photo !== 'object' || Array.isArray(photo)) return false
    const item = photo as Record<string, unknown>
    return typeof item.id === 'string' && typeof item.name === 'string' && typeof item.content_type === 'string'
      && typeof item.data_url === 'string' && item.data_url.startsWith('data:image/') && typeof item.bytes === 'number'
  })
  const frozen = row.frozenRequest
  const frozenOk = row.phase === 'DRAFT' ? frozen === null && row.key === null
    : typeof row.key === 'string' && !!row.key && !!frozen && typeof frozen === 'object'
      && 'names' in frozen && Array.isArray(frozen.names) && frozen.names.every(name => typeof name === 'string')
      && 'body' in frozen && !!frozen.body && typeof frozen.body === 'object'
      && 'items' in frozen.body && Array.isArray(frozen.body.items)
      && 'expected_revision' in frozen.body && frozen.body.expected_revision === row.deviceRevision
  return row.version === 1 && row.audience === audience && row.actorId === actorId && row.deviceId === deviceId
    && (row.deviceName === null || typeof row.deviceName === 'string')
    && (row.serial === null || typeof row.serial === 'string')
    && (row.tenantId === null || typeof row.tenantId === 'string')
    && (row.deviceRevision === null || (typeof row.deviceRevision === 'number' && Number.isSafeInteger(row.deviceRevision) && row.deviceRevision >= 0))
    && typeof row.occurredAt === 'string' && Array.isArray(row.optionIds) && row.optionIds.every(id => typeof id === 'string')
    && typeof row.note === 'string' && photoOk
    && (row.phase === 'DRAFT' || row.phase === 'UNCERTAIN')
    && (row.key === null || typeof row.key === 'string')
    && frozenOk && typeof row.savedAt === 'string'
}

export function readMaintenanceDraft(audience: Audience, actorId: string, deviceId: string): MaintenanceDraft | null {
  const store = storage()
  if (!store) return null
  try {
    const raw = store.getItem(draftStorageKey(audience, actorId, deviceId))
    if (!raw) return null
    const value: unknown = JSON.parse(raw)
    if (!validDraft(value, audience, actorId, deviceId)) { store.removeItem(draftStorageKey(audience, actorId, deviceId)); return null }
    return value
  } catch { return null }
}

export function saveMaintenanceDraft(draft: Omit<MaintenanceDraft, 'version' | 'savedAt'>): MaintenanceDraft | null {
  const store = storage()
  if (!store) return null
  const saved: MaintenanceDraft = { ...draft, version: 1, savedAt: new Date().toISOString() }
  try { store.setItem(draftStorageKey(saved.audience, saved.actorId, saved.deviceId), JSON.stringify(saved)) }
  catch { return null }
  emit()
  return saved
}

export function removeMaintenanceDraft(audience: Audience, actorId: string, deviceId: string): void {
  const store = storage()
  if (!store) return
  try { store.removeItem(draftStorageKey(audience, actorId, deviceId)) } catch {}
  emit()
}

/** Lists only pending drafts of this account and terminal; device order is most recently saved first. */
export function listMaintenanceDrafts(audience: Audience, actorId: string): MaintenanceDraftSummary[] {
  const store = storage()
  if (!store || !actorId) return []
  const scope = `${PREFIX}${audience}:${actorId}:`
  const result: MaintenanceDraftSummary[] = []
  try {
    for (let index = 0; index < store.length; index++) {
      const key = store.key(index)
      if (!key?.startsWith(scope)) continue
      const value: unknown = JSON.parse(store.getItem(key) ?? 'null')
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const deviceId = key.slice(scope.length)
      if (!validDraft(value, audience, actorId, deviceId)) continue
      result.push({
        deviceId,
        deviceName: value.deviceName,
        serial: value.serial,
        occurredAt: value.occurredAt,
        savedAt: value.savedAt,
        phase: value.phase,
        optionCount: value.optionIds.length,
        photoCount: value.photos.length,
      })
    }
  } catch { /* unreadable storage is treated as no drafts */ }
  return result.sort((left, right) => right.savedAt.localeCompare(left.savedAt))
}

export function subscribeMaintenanceDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useMaintenanceDrafts(audience: Audience, actorId: string | null): MaintenanceDraftSummary[] {
  useSyncExternalStore(subscribeMaintenanceDrafts, () => version, () => version)
  return actorId ? listMaintenanceDrafts(audience, actorId) : []
}

/** Asia/Shanghai wall-clock input value; actual maintenance time is kept unchanged in the draft. */
export function shanghaiInputTime(date = new Date()): string {
  const shifted = new Date(date.getTime() + 8 * 3600_000)
  return shifted.toISOString().slice(0, 16)
}
export function validInputTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false
  const parsed = Date.parse(`${value}:00+08:00`)
  return Number.isFinite(parsed) && new Date(parsed + 8 * 3600_000).toISOString().slice(0, 16) === value
}
export function inputTimeToOffset(value: string): string {
  return `${value}:00+08:00`
}

export function photoDataBase64(photo: MaintenanceDraftPhoto): string {
  return photo.data_url.slice(photo.data_url.indexOf(',') + 1)
}
export function photoDataUrl(photo: { content_type: string; data_base64: string }): string {
  return `data:${photo.content_type};base64,${photo.data_base64}`
}

/** Compress a camera image to a bounded JPEG; returns null when the browser cannot decode it. */
export async function compressDraftPhoto(file: File): Promise<Omit<MaintenanceDraftPhoto, 'id'> | null> {
  if (!file.type.startsWith('image/')) return null
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await createImageBitmap(file)
    const longest = Math.max(bitmap.width, bitmap.height)
    const scale = longest > 1600 ? 1600 / longest : 1
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return null
    context.fillStyle = '#fff'; context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0, width, height)
    for (const quality of [0.82, 0.7, 0.58, 0.45, 0.32]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality)
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
      const bytes = Math.floor(base64.length * 3 / 4)
      if (bytes <= PHOTO_MAX_BYTES) {
        const base = (file.name || '现场照片').replace(/[/\\\p{Cc}]/gu, '_').replace(/\.[^.]+$/, '').slice(0, 190) || '现场照片'
        return { name: `${base}.jpg`, content_type: 'image/jpeg', data_url: dataUrl, bytes }
      }
    }
    return null
  } catch { return null }
  finally { bitmap?.close() }
}

export const MAINTENANCE_PHOTO_LIMIT = PHOTO_LIMIT
export const MAINTENANCE_PHOTO_MAX_BYTES = PHOTO_MAX_BYTES
