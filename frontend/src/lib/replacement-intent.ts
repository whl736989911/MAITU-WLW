import { useSyncExternalStore } from 'react'
import { ApiError, request } from './api'
import { useSession } from './store'
import type { Device } from './types'

export interface ReplacementTarget {
  point_id: string
  point_revision: number
  address: string | null
  place_id: string | null
  active_count: number
  locked: boolean
}
export interface ReplacementDraft {
  deviceId: string
  tenantId: string
  oldSerial: string
  serial: string
  reasonId: string
  note: string
  expectedRevision: number
  point: ReplacementTarget | null
}
export interface ReplacementRequest extends ReplacementDraft {
  point: ReplacementTarget
  key: string
  reason: string
  reasonRevision: number
  spareId: string
  spareRevision: number
}
export type ReplacementIntent = ReplacementDraft | ReplacementRequest

const eventName = 'fire:replacement-intent'
function prefix() {
  const { user, audience } = useSession.getState()
  if (!user || audience === 'customer') throw new Error('当前登录不能操作换机记录')
  return `fire.replace.v1:${audience}:${encodeURIComponent(user.id)}:`
}
function storageKey(id: string) { return prefix() + encodeURIComponent(id) }
function read(key: string): ReplacementIntent | null {
  const text = localStorage.getItem(key)
  if (!text) return null
  const item: ReplacementIntent = JSON.parse(text)
  if (!item.deviceId || !item.tenantId || storageKey(item.deviceId) !== key || typeof item.serial !== 'string' || !Number.isSafeInteger(item.expectedRevision)) throw new Error('本机换机记录损坏，请核查原请求后再操作')
  return item
}
export function replacementFor(id: string) { return read(storageKey(id)) }
function notify() { window.dispatchEvent(new Event(eventName)) }
function subscribe(listener: () => void) {
  window.addEventListener('storage', listener)
  window.addEventListener(eventName, listener)
  return () => { window.removeEventListener('storage', listener); window.removeEventListener(eventName, listener) }
}
export function useReplacementQueue() {
  const actor = prefix()
  const text = useSyncExternalStore(subscribe, () => {
    try {
      const items: ReplacementIntent[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (key?.startsWith(actor)) {
          const item = read(key)
          if (item) items.push(item)
        }
      }
      return JSON.stringify(items)
    } catch { return '' }
  })
  return text ? JSON.parse(text) as ReplacementIntent[] : null
}
export function saveReplacementDraft(draft: ReplacementDraft) {
  const key = storageKey(draft.deviceId)
  const current = read(key)
  if (current && 'key' in current) throw new Error('原换机结果未确认，请先核对原请求')
  localStorage.setItem(key, JSON.stringify(draft))
  notify()
}
export function discardReplacementDraft(item: ReplacementDraft) {
  const key = storageKey(item.deviceId)
  if (localStorage.getItem(key) !== JSON.stringify(item)) throw new Error('草稿已改变，请重新核对')
  localStorage.removeItem(key)
  notify()
}

export async function submitReplacement(item: ReplacementRequest, signal: AbortSignal, replay: boolean) {
  const key = storageKey(item.deviceId), existing = read(key)
  const frozen = JSON.stringify(item)
  if (replay ? JSON.stringify(existing) !== frozen : existing && 'key' in existing) throw new Error('换机请求已变化，请从原请求重新核对')
  if (!replay) {
    // Persist before sending: closing the tab or losing the response must not create a second intent.
    localStorage.setItem(key, frozen)
    notify()
  }
  const { audience } = useSession.getState()
  try {
    const result = await request<Device>(`/${audience}/devices/${encodeURIComponent(item.deviceId)}/replace`, {
      method: 'POST', tenantScoped: true, tenantId: item.tenantId, signal, headers: { 'Idempotency-Key': item.key },
      body: JSON.stringify({ expected_revision: item.expectedRevision, point_id: item.point.point_id, point_revision: item.point.point_revision,
        serial: item.serial, spare_id: item.spareId, spare_revision: item.spareRevision, reason_id: item.reasonId, reason_revision: item.reasonRevision, note: item.note }),
    })
    if (result?.device_eui !== item.serial || result.tenant_id !== item.tenantId) throw new Error('未收到匹配的更换回执')
    if (result.id !== item.spareId) throw new Error('更换回执与已登记备机不一致')
  } catch (error) {
    if (error instanceof ApiError && [400, 409, 422].includes(error.status) && error.code !== 'IDEMPOTENCY_CONFLICT' && localStorage.getItem(key) === frozen) {
      localStorage.removeItem(key)
      notify()
    }
    throw error
  }
  if (localStorage.getItem(key) === frozen) localStorage.removeItem(key)
  notify()
}
