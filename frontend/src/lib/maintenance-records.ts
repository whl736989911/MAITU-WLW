import { ApiError } from './api'
import { useSession } from './store'

export const maintenanceKinds = {
  ADD: '新增设备', REPLACE: '更换设备', ARCHIVE: '归档设备', FAULT: '复核故障', MAINTENANCE: '普通维护',
}

export interface MaintenanceRecordItem {
  id: string
  name: string
  requires_note: boolean
}

export interface MaintenanceRecordPhoto {
  id: string
  name: string
  content_type: string
  size: number
  created_at?: string | null
}

/**
 * Shared maintenance record row shape used by management records, field history and the entry form.
 * Old device-operation rows carry items:[], photos:[], actual_at:null, reason_name:null.
 */
export interface MaintenanceRecordEntry {
  id: string
  kind: keyof typeof maintenanceKinds
  occurred_at: string
  actual_at: string | null
  tenant_id: string
  tenant_name: string
  device_id: string
  device_name: string | null
  serial: string | null
  next_device_id: string | null
  next_serial: string | null
  place_name: string | null
  point_id: string | null
  location_address: string | null
  username: string | null
  actor_name: string | null
  event_id: string | null
  note: string | null
  reason_id?: string | null
  reason_name?: string | null
  items: MaintenanceRecordItem[]
  photos: MaintenanceRecordPhoto[]
}

export function maintenanceRecordPhotoPath(audience: 'management' | 'field', recordId: string, photoId: string): string {
  return `/${audience}/maintenance/records/${encodeURIComponent(recordId)}/photos/${encodeURIComponent(photoId)}`
}

/**
 * Downloads photo bytes with the live session only; the token is never stored in drafts or query strings.
 * A late response from a previous session never clears a new login.
 */
export async function downloadMaintenancePhoto(
  audience: 'management' | 'field',
  recordId: string,
  photoId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const session = useSession.getState()
  const token = session.token
  const generation = session.authGeneration
  if (!token) throw new ApiError(401, 'SESSION_REQUIRED', '请先登录')
  let response: Response
  try {
    response = await fetch(`/api${maintenanceRecordPhotoPath(audience, recordId, photoId)}`, {
      signal, headers: { Authorization: `Bearer ${token}`, Accept: 'image/*' }, cache: 'no-store', credentials: 'omit', redirect: 'error',
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接服务端读取照片')
  }
  if (response.status === 401 && useSession.getState().token === token && useSession.getState().authGeneration === generation) {
    useSession.getState().clear('登录已失效，请重新登录。')
  }
  if (!response.ok) {
    let code = `HTTP_${response.status}`, message = `照片读取失败（HTTP ${response.status}）`, requestId: string | null = null
    try {
      const body: unknown = JSON.parse(await response.text())
      if (body && typeof body === 'object') {
        const row = body as Record<string, unknown>
        if (typeof row.code === 'string') code = row.code
        if (typeof row.message === 'string') message = row.message
        if (typeof row.request_id === 'string') requestId = row.request_id
      }
    } catch { /* keep status fallback */ }
    throw new ApiError(response.status, code, message, requestId)
  }
  const type = response.headers.get('content-type') || ''
  if (!type.startsWith('image/')) throw new ApiError(response.status, 'INVALID_RESPONSE', '照片响应不是图片')
  return response.blob()
}

/** Lenient item/photo decoding for rows; records without maintenance payloads keep empty arrays. */
export function readMaintenanceItems(raw: unknown): MaintenanceRecordItem[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const row = item as Record<string, unknown>
    if (typeof row.id !== 'string' || typeof row.name !== 'string') return []
    return [{ id: row.id, name: row.name, requires_note: row.requires_note === true }]
  })
}
export function readMaintenancePhotos(raw: unknown): MaintenanceRecordPhoto[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(photo => {
    if (!photo || typeof photo !== 'object' || Array.isArray(photo)) return []
    const row = photo as Record<string, unknown>
    if (typeof row.id !== 'string' || typeof row.content_type !== 'string') return []
    return [{
      id: row.id,
      name: typeof row.name === 'string' ? row.name : '现场照片',
      content_type: row.content_type,
      size: typeof row.size === 'number' && Number.isFinite(row.size) ? row.size : 0,
      created_at: typeof row.created_at === 'string' ? row.created_at : null,
    }]
  })
}

