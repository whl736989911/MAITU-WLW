import { ApiError, request } from './api'
import { alarmItemsResponse, alarmResponse, alarmsResponse } from './alarm-json'
import { useSession } from './store'
import type { Alarm, Audience, Conclusion, Paginated } from './types'

export type AlarmGroupView = 'PENDING' | 'CONTINUING' | 'ALL'
export type AlarmExportFormat = 'GROUPED' | 'RAW' | 'BOTH'

export interface AlarmReviewHistoryEntry {
  id: string
  alarm_id: string
  group_id: string | null
  review_round: number
  action: 'REVIEW' | 'CORRECT'
  before_conclusion: string | null
  before_remark: string | null
  after_conclusion: string
  after_remark: string | null
  actor_label: string
  actor_name?: string | null
  actor_id?: string | null
  revision_before: number
  revision_after: number
  recorded_at: string
}
export interface AlarmReviewHistory { items: AlarmReviewHistoryEntry[] }
export interface AlarmReviewBody { expected_revision: number; conclusion: string; remark: string }
export interface AlarmBatchItem { id: string; expected_revision: number }
export interface AlarmBatchReviewBody { items: AlarmBatchItem[]; conclusion: string; remark: string }

const audiencePath = () => `/${useSession.getState().audience}`
const jsonBody = (value: unknown) => JSON.stringify(value)
const historyAction = (value: unknown): value is 'REVIEW' | 'CORRECT' => value === 'REVIEW' || value === 'CORRECT'
function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error('review-history 文本字段未确认')
  return value
}
function safeRevision(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
/** Review/correction history is a closed projection: customer payloads never carry actor_name/actor_id. */
export function alarmReviewHistoryResponse(text: string, audience: Audience): AlarmReviewHistory {
  const parsed = JSON.parse(text) as { items?: unknown }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) throw new ApiError(200, 'REVIEW_HISTORY_UNCONFIRMED', '复核历史响应未确认')
  const items = parsed.items.map<AlarmReviewHistoryEntry>(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ApiError(200, 'REVIEW_HISTORY_UNCONFIRMED', '复核历史条目未确认')
    const value = raw as Record<string, unknown>
    if (typeof value.id !== 'string' || !value.id || typeof value.alarm_id !== 'string' || !value.alarm_id || (value.group_id !== null && typeof value.group_id !== 'string') || !safeRevision(value.review_round) || !historyAction(value.action) || typeof value.after_conclusion !== 'string' || !value.after_conclusion || !safeRevision(value.revision_before) || !safeRevision(value.revision_after) || typeof value.actor_label !== 'string' || !value.actor_label || typeof value.recorded_at !== 'string' || !Number.isFinite(Date.parse(value.recorded_at))) throw new ApiError(200, 'REVIEW_HISTORY_UNCONFIRMED', '复核历史条目未确认')
    const entry: AlarmReviewHistoryEntry = {
      id: value.id, alarm_id: value.alarm_id, group_id: value.group_id, review_round: value.review_round, action: value.action,
      before_conclusion: nullableText(value.before_conclusion), before_remark: nullableText(value.before_remark),
      after_conclusion: value.after_conclusion, after_remark: nullableText(value.after_remark),
      actor_label: value.actor_label, revision_before: value.revision_before, revision_after: value.revision_after, recorded_at: value.recorded_at,
    }
    if (audience === 'management') {
      if (value.actor_name !== undefined && value.actor_name !== null && typeof value.actor_name !== 'string') throw new ApiError(200, 'REVIEW_HISTORY_UNCONFIRMED', '复核历史操作者未确认')
      if (value.actor_id !== undefined && value.actor_id !== null && typeof value.actor_id !== 'string') throw new ApiError(200, 'REVIEW_HISTORY_UNCONFIRMED', '复核历史操作者未确认')
      entry.actor_name = (value.actor_name as string | null | undefined) ?? null
      entry.actor_id = (value.actor_id as string | null | undefined) ?? null
    }
    return entry
  })
  return { items }
}

/** Alarm APIs defined for 007/008/031/063/065; tenant headers follow the existing management/customer contract. */
export const alarmApi = {
  members: (id: string, page: number, size?: number, signal?: AbortSignal, tenantId?: string) => {
    const params = new URLSearchParams({ page: String(page) })
    if (size !== undefined) params.set('size', String(size))
    return request<Paginated<Alarm>>(`${audiencePath()}/alarms/${encodeURIComponent(id)}/members?${params}`, { tenantScoped: true, tenantId, signal, decode: alarmsResponse })
  },
  review: (id: string, body: AlarmReviewBody, key: string, signal?: AbortSignal, tenantId?: string) =>
    request<Alarm>(`${audiencePath()}/alarms/${encodeURIComponent(id)}/review`, { tenantScoped: true, tenantId, method: 'POST', headers: { 'Idempotency-Key': key }, body: jsonBody(body), signal, decode: alarmResponse }),
  correct: (id: string, body: AlarmReviewBody, key: string, signal?: AbortSignal, tenantId?: string) =>
    request<Alarm>(`${audiencePath()}/alarms/${encodeURIComponent(id)}/corrections`, { tenantScoped: true, tenantId, method: 'POST', headers: { 'Idempotency-Key': key }, body: jsonBody(body), signal, decode: alarmResponse }),
  batchReview: (body: AlarmBatchReviewBody, key: string, signal?: AbortSignal, tenantId?: string) =>
    request<{ items: Alarm[] }>(`${audiencePath()}/alarms/batch-review`, { tenantScoped: true, tenantId, method: 'POST', headers: { 'Idempotency-Key': key }, body: jsonBody(body), signal, decode: text => ({ items: alarmItemsResponse(text) }) }),
  reviewHistory: (id: string, signal?: AbortSignal, tenantId?: string) => {
    const audience = useSession.getState().audience
    return request<AlarmReviewHistory>(`${audiencePath()}/alarms/${encodeURIComponent(id)}/review-history`, { tenantScoped: true, tenantId, signal, decode: text => alarmReviewHistoryResponse(text, audience) })
  },
}

/** Existing review endpoint kept for callers that still use api.review; typed conclusion is compatible. */
export type ReviewConclusion = Conclusion | string
