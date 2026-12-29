import { afterEach, expect, it, vi } from 'vitest'
import { useRetentionPolicyIntent, useRetentionRunIntent } from '@/lib/retention-intent'
import { useSession } from '@/lib/store'
import { management, response } from './fixtures'

afterEach(() => {
  useSession.getState().clear()
  vi.unstubAllGlobals()
})

it('策略回执可用于试算，删除回执缺字段时仅沿原单位和原键确认', async () => {
  useSession.getState().login({ ...management, permissions: ['retention:read', 'retention:write'] }, 'management')
  const time = '2026-12-01T00:00:00Z'
  const target = { tenant_id: 'tenant-a', tenant_name: '甲', kind: 'RAW_MESSAGES', keep_days: 30 }
  const policy = { ...target, enabled: true, configured: true, updated_at: time, revision: 1 }
  const preview = { ...target, id: 'preview', dry_run: true, cutoff_at: '2026-11-01T00:00:00Z', scanned: 3, eligible: 1,
    deleted: 0, legacy_potential_count: false, candidate_fingerprint: 'a'.repeat(64), policy_revision: 1,
    expires_at: '2026-12-01T00:15:00Z', source_preview_id: null, reason: null, created_at: time }
  const executed = { ...preview, id: 'execution', dry_run: false, deleted: 1, expires_at: null, source_preview_id: 'preview', reason: '到期' }
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response(policy)).mockResolvedValueOnce(response(preview))
    .mockResolvedValueOnce(response({ id: 'execution' })).mockResolvedValueOnce(response(executed))
  vi.stubGlobal('fetch', fetcher)
  const request = { tenant: target.tenant_id, method: 'POST' as const, display: '甲' }
  await useRetentionPolicyIntent.getState().perform({ ...request, path: '/retention/policies',
    body: { kind: target.kind, keep_days: 30, enabled: true, expected_revision: 0, reason: '配置' } })
  expect(useRetentionPolicyIntent.getState().completion?.result).toEqual(policy)
  const run = useRetentionRunIntent.getState
  await run().perform({ ...request, path: '/retention/preview', body: { kind: target.kind } })
  expect(run().completion?.result).toEqual(preview)
  await run().perform({ ...request, path: '/retention/execute',
    body: { kind: target.kind, preview_id: 'preview', expected_revision: 1, reason: '到期' } })
  expect(run().phase).toBe('UNCERTAIN')
  expect(run().completion).toBeNull()
  const key = run().key
  expect(key).toBeTruthy()
  await run().retry()
  expect(run().completion?.result).toEqual(executed)
  for (const [, init] of fetcher.mock.calls.slice(2)) {
    const headers = new Headers(init?.headers)
    expect(headers.get('Idempotency-Key')).toBe(key)
    expect(headers.get('X-Tenant-Id')).toBe('tenant-a')
    expect(JSON.parse(String(init?.body)).preview_id).toBe('preview')
  }
})
