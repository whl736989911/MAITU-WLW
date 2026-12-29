import { request } from './api'
import { useSession } from './store'
import { useResource } from './use-resource'

/** Platform-wide review conclusion catalog. Legacy codes stay visible for display/history only. */
export interface ReviewReason {
  code: string
  label: string
  require_remark: boolean
  enabled: boolean
  built_in: boolean
  legacy: boolean
  sort_order: number
}

export interface ReviewReasonCatalog {
  revision: number
  items: ReviewReason[]
}

export interface ReviewSettings extends ReviewReasonCatalog {
  updated_at: string | null
  updated_by: string | null
}

export interface SaveReviewReason {
  code?: string | null
  label: string
  require_remark: boolean
  enabled: boolean
  sort_order?: number | null
}

export interface SaveReviewSettings {
  expected_revision: number
  items: SaveReviewReason[]
}

export async function fetchReviewReasons(signal?: AbortSignal): Promise<ReviewReasonCatalog> {
  const audience = useSession.getState().audience
  return request<ReviewReasonCatalog>(`/${audience}/alarm-review-reasons`, { signal })
}

/** Shared read hook for review forms and filters; legacy reasons remain included with enabled=false. */
export function useReviewReasons(enabled = true) {
  const audience = useSession(state => state.audience)
  return useResource<ReviewReasonCatalog>(`alarm-review-reasons:${audience}`, signal => fetchReviewReasons(signal), enabled)
}

export async function fetchReviewSettings(signal?: AbortSignal): Promise<ReviewSettings> {
  return request<ReviewSettings>('/management/alarm-review-settings', { signal })
}

export async function saveReviewSettings(body: SaveReviewSettings, key: string, signal?: AbortSignal): Promise<ReviewSettings> {
  return request<ReviewSettings>('/management/alarm-review-settings', {
    method: 'PUT',
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify(body),
    signal,
  })
}

/** Printable label for a condition conclusion, including dynamic and legacy catalog codes. */
export function reviewReasonLabel(reasons: readonly ReviewReason[] | undefined, code: string | null | undefined) {
  if (!code) return '未复核'
  return reasons?.find(reason => reason.code === code)?.label ?? code
}
