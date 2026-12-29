import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '@/App'
import { useSession } from '@/lib/store'
import { allowedPage, type AuthResponse } from '@/lib/types'
import { AuditRecordsPage } from '@/pages/audit-records'
import { auditActionDefinitions, auditCoverage, auditOutcomeDefinitions, canonicalAuditUuid, compileAuditDraft, compileAuditSearch, emptyAuditDraft, emptyAuditFilters, emptyAuditSearch, exportAuditRecords, getAuditRecords, readAuditRecords, type AuditFilters, type AuditRecord } from '@/lib/audit-records'
import { canonicalAlarmInstant } from '@/lib/alarm-workbench'
// Dedicated P8d1 fixtures: no changes to any baseline fixture/test file.
const profile: AuthResponse = { access_token: 'synthetic-audit-token', user: { id: 'bootstrap-admin', username: 'audit-only', name: '审计测试主体', user_type: 'PLATFORM', tenant_id: null, must_change_password: false }, permissions: ['audit:read'] }
const at = '2026-10-26T08:00:00.123456Z', actor = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', target = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const uid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const one: AuditRecord = { id: uid(1), tenant_id: 'tenant-a', tenant_name: '单位A', occurred_at: at, action: 'CUSTOMER-CREATE', outcome: 'SUCCESS', actor_ref: null, actor_reference_state: 'WITHHELD', target_ref: target, target_reference_state: 'UUID' }
const rows: AuditRecord[] = [one, { ...one, id: uid(2), action: 'device-register', actor_ref: actor, actor_reference_state: 'UUID' }, { ...one, id: uid(3), action: 'UNCLASSIFIED', outcome: 'UNCLASSIFIED', actor_ref: null, actor_reference_state: 'NOT_RECORDED', target_ref: null, target_reference_state: 'WITHHELD' }]
const response = (body: unknown, status = 200) => new Response(body === undefined ? undefined : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
function result(items: AuditRecord[] = [one], filters = { ...emptyAuditFilters }, page = 1, size = 5, tenant = 'tenant-a') { const visible = items.slice((page - 1) * size, page * size); return { items: visible, total: items.length, page, size, as_of: at, timezone: 'Asia/Shanghai', scope: { kind: 'AUTHORIZED_UNITS', tenant_ids: [tenant], selected_tenant_ids: ['tenant-a'], selected_place_ids: [], audience: 'management' }, filters, action_definitions: auditActionDefinitions.map(d => ({ ...d })), outcome_definitions: auditOutcomeDefinitions.map(d => ({ ...d })), coverage: { ...auditCoverage }, search: { ...emptyAuditSearch }, details: Object.fromEntries(visible.map(item => [item.id, { actor_username: null, module: item.action === 'CUSTOMER-CREATE' ? 'IDENTITY' : item.action.startsWith('device-') ? 'DEVICE' : 'UNCLASSIFIED', platform: 'UNKNOWN' }])) } }
const raw = (v: unknown) => JSON.stringify(v)
const selection = { tenantIds: ['tenant-a'], placeIds: [] }
const read = (v: unknown, filters = emptyAuditFilters, page = 1, size?: number) => readAuditRecords(raw(v), filters, page, size, selection)
function login() { useSession.getState().login(profile, 'management'); useSession.getState().setScope(['tenant-a'], [], true); useSession.getState().navigate('audit-records') }
function server(url: string, _init?: RequestInit) { const u = new URL(url, 'http://fixture'), f = { ...emptyAuditFilters, ...Object.fromEntries(Object.keys(emptyAuditFilters).filter(k => u.searchParams.has(k)).map(k => [k, u.searchParams.get(k)])) } as AuditFilters; const filtered = rows.filter(r => (!f.action || r.action === f.action) && (!f.outcome || r.outcome === f.outcome) && (!f.actor_ref || r.actor_ref === f.actor_ref) && (!f.target_ref || r.target_ref === f.target_ref) && (!f.occurred_from || canonicalAlarmInstant(r.occurred_at) >= canonicalAlarmInstant(f.occurred_from)) && (!f.occurred_to || canonicalAlarmInstant(r.occurred_at) < canonicalAlarmInstant(f.occurred_to))); return response(result(filtered, f, Number(u.searchParams.get('page') || 1), 2)) }
function setup(override?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) { login(); const fetcher = vi.fn().mockImplementation((url: string, init?: RequestInit) => override?.(url, init) ?? server(url, init)); vi.stubGlobal('fetch', fetcher); const view = render(<AuditRecordsPage/>); return { fetcher, view } }
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter(c => c[0].includes('/audit-records'))
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }
beforeEach(() => { useSession.getState().clear(); localStorage.clear(); sessionStorage.clear() })
afterEach(() => { vi.useRealTimers() })

describe('P8d1 Frozen v1 raw projection, definitions and filters', () => {
  it('exact result and authorized-unit scope retains unit identity and unclassified rows', () => { const r = read(result(rows)); expect(r.items[2]).toMatchObject({ tenant_id: 'tenant-a', action: 'UNCLASSIFIED', outcome: 'UNCLASSIFIED' }); expect(r.scope.tenant_ids).toEqual(['tenant-a']); expect(r.total).toBe(3); expect(read(result([])).total).toBe(0); const f = { ...emptyAuditFilters, action: 'UNCLASSIFIED' as const }; expect(read(result([rows[2]], f), f).total).toBe(1) })
  it('UUID/NOT_RECORDED/WITHHELD三态严格，bootstrap/空串原文不在wire，不能SYSTEM', () => { expect(read(result(rows)).items[0].actor_reference_state).toBe('WITHHELD'); const invalid = [{ actor_ref: actor, actor_reference_state: 'WITHHELD' }, { actor_ref: null, actor_reference_state: 'UUID' }, { actor_ref: 'bootstrap-admin' }, { actor_ref: actor.toUpperCase(), actor_reference_state: 'UUID' }, { target_ref: null, target_reference_state: 'SYSTEM' }, { target_ref: 'private/path?secret=x', target_reference_state: 'UUID' }, { id: 'not-uuid' }, { id: `${uid(1)}\n` }]; for (const bad of invalid) expect(() => read(result([{ ...one, ...bad } as AuditRecord]))).toThrow('未确认'); for (const bad of ['1-1-1-1-1', actor.toUpperCase(), `${actor}\n`, ` ${actor}`, '']) expect(canonicalAuditUuid(bad)).toBe(false) })
  it('unknown wire/数组类型/extra/缺键/private raw字段整包拒，不前端分类后hide', () => { const base = result(); const { target_ref: _ref, ...missing } = one; const poisons = [{ ...base, request_id: 'private-id' }, { ...base, items: [{ ...one, actor_id: 'private-actor', body: 'private-body' }] }, { ...base, items: [missing] }, { ...base, items: [{ ...one, action: 'PRIVATE_RAW_ACTION' }] }, { ...base, items: [{ ...one, action: ['CUSTOMER-CREATE'] }] }, { ...base, items: [{ ...one, outcome: ['SUCCESS'] }] }, { ...base, coverage: { ...base.coverage, raw_request_id: 'EXPOSED' } }, { ...base, scope: { tenant_id: 'tenant-b', audience: 'management' } }, { ...base, scope: { tenant_id: 'tenant-a', audience: 'customer' } }]; for (const v of poisons) expect(() => read(v)).toThrow('未确认') })
  it('known definitions标签/代码/顺序/重复/extra/缺项坏包拒而非喷DOM', () => { for (const change of [(d: typeof auditActionDefinitions) => d.slice(1), (d: typeof auditActionDefinitions) => d.slice().reverse(), (d: typeof auditActionDefinitions) => [{ ...d[0], label: '<img private-secret>' }, ...d.slice(1)], (d: typeof auditActionDefinitions) => [d[0], d[0], ...d.slice(2)], (d: typeof auditActionDefinitions) => [{ ...d[0], raw: 'secret' }, ...d.slice(1)], (d: typeof auditActionDefinitions) => [...d.slice(0, -1), { code: 'UNKNOWN', label: '未知' }]]) { const v = result(); v.action_definitions = change(v.action_definitions); expect(() => read(v)).toThrow() }; const v = result(); v.outcome_definitions[0].label = 'bad'; expect(() => read(v)).toThrow() })
  it('escaped duplicate keys and unsafe integer tokens remain rejected', () => { for (const poisoned of [raw(result()).replace('"total":1', '"total":1,"to\\u0074al":1'), raw(result()).replace('"action":"CUSTOMER-CREATE"', '"action":"CUSTOMER-CREATE","act\\u0069on":"LOGIN"')]) expect(() => readAuditRecords(poisoned, emptyAuditFilters, 1, undefined, selection)).toThrow(); for (const token of ['9007199254740993', '1.0000000000000000001', '1e0', '-0', 'true', '"1"']) for (const field of ['"total":1', '"page":1', '"size":5']) expect(() => readAuditRecords(raw(result()).replace(field, `${field.split(':')[0]}:${token}`), emptyAuditFilters, 1, undefined, selection)).toThrow() })
  it('页长/总数/请求页与size/重复ID/UTC微秒降序同刻ASCII UUID升序', () => { expect(read(result(rows, emptyAuditFilters, 2, 2), emptyAuditFilters, 2).items[0].id).toBe(uid(3)); for (const v of [{ ...result(), items: [] }, { ...result(), page: 2 }, { ...result(), size: 101 }, result([one, one]), result([rows[1], one]), result([{ ...one, occurred_at: '2026-10-26T08:00:00.123455Z' }, rows[1]])]) expect(() => read(v)).toThrow(); expect(() => read(result(), emptyAuditFilters, 1, 2)).toThrow(); expect(read(result([{ ...one, occurred_at: '2026-10-27T00:00:00Z' }])).items).toHaveLength(1) })
  it('JSON对象键序无语义，filters重排仍接受；仅definitions数组顺序冻结', () => { const v = result(); v.filters = { occurred_to: null, occurred_from: null, target_ref: null, actor_ref: null, outcome: null, action: null }; expect(read(v).filters).toEqual(emptyAuditFilters) })
  it('filters六键回显/AND/UUID canonical/µs [含,不含)与无默认日期', () => { expect(compileAuditDraft(emptyAuditDraft)).toEqual(emptyAuditFilters); const f = compileAuditDraft({ ...emptyAuditDraft, action: 'CUSTOMER-CREATE', actor_ref: actor, occurred_from: '2026-10-26T16:00:00.123456', occurred_to: '2026-10-26T16:00:00.123457' }); expect(f.occurred_from).toBe('2026-10-26T08:00:00.123456000Z'); expect(read(result([{ ...one, actor_ref: actor, actor_reference_state: 'UUID' }], f), f).total).toBe(1); expect(() => read(result([{ ...one, actor_ref: actor, actor_reference_state: 'UUID', occurred_at: '2026-10-26T08:00:00.123457Z' }], f), f)).toThrow(); expect(() => read(result([one], f), f)).toThrow(); expect(() => read(result(), { ...emptyAuditFilters, outcome: 'SUCCESS' })).toThrow(); for (const d of [{ action: 'customer-create' }, { action: 'CUSTOMER_CREATE' }, { outcome: 'UNKNOWN' }, { actor_ref: 'bootstrap-admin' }, { actor_ref: actor.toUpperCase() }, { occurred_from: '2026-02-30T00:00' }, { occurred_from: '2026-10-26T16:00:00.1234561' }, { occurred_from: '2026-10-27T00:00', occurred_to: '2026-10-26T00:00' }]) expect(() => compileAuditDraft({ ...emptyAuditDraft, ...d })).toThrow() })
})

describe('P8d1 scope-local status/body barriers', () => {
  it('authenticated management audit read uses explicit tree selection without a tenant header', async () => { login(); const fetcher = vi.fn().mockResolvedValue(response(result())); vi.stubGlobal('fetch', fetcher); await getAuditRecords(emptyAuditFilters, 1, undefined, new AbortController().signal, () => true); const [, init] = fetcher.mock.calls[0]; expect(init).toMatchObject({ method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error' }); expect(init.body).toBeUndefined(); expect((init.headers as Headers).has('X-Tenant-Id')).toBe(false); expect((init.headers as Headers).has('Origin')).toBe(false) })
  it.each([401, 403, 503])('current %s不读秘密错误body，403/503不logout，仅401清当前会话', async status => { login(); const reply = response({ secret: 'private-error' }, status), text = vi.spyOn(reply, 'text'); vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply)); await expect(getAuditRecords(emptyAuditFilters, 1, undefined, new AbortController().signal, () => true)).rejects.toMatchObject({ status }); expect(text).not.toHaveBeenCalled(); expect(useSession.getState().token === null).toBe(status === 401) })
  const changes: [string, () => void][] = [['generation', () => { useSession.getState().login(profile, 'management'); useSession.getState().setScope(['tenant-a'], [], true); useSession.getState().navigate('audit-records') }], ['tenant', () => useSession.getState().setScope(['tenant-b'], [], true)], ['permissions', () => useSession.setState({ permissions: ['audit:read', 'alarm:read'] })], ['user', () => useSession.setState(s => ({ user: { ...s.user!, id: 'other-opaque-user' } }))], ['force-password', () => useSession.setState(s => ({ user: { ...s.user!, must_change_password: true } }))], ['user-type', () => useSession.setState(s => ({ user: { ...s.user!, user_type: 'CUSTOMER' } }))], ['audience', () => useSession.setState({ audience: 'customer' })], ['token', () => useSession.setState({ token: 'next-synthetic-token' })], ['page-active', () => useSession.getState().navigate('devices')]]
  it.each(changes)('%s改变后旧401 status先guard，不依赖effect cleanup或清新owner', async (_name, mutate) => { login(); let deliver!: (r: Response) => void; vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>(r => { deliver = r }))); const pending = getAuditRecords(emptyAuditFilters, 1, undefined, new AbortController().signal, () => true); mutate(); const token = useSession.getState().token, reply = response({}, 401), status = vi.spyOn(reply, 'status', 'get'); deliver(reply); await expect(pending).rejects.toMatchObject({ name: 'AbortError' }); expect(status).not.toHaveBeenCalled(); expect(useSession.getState().token).toBe(token) })
  it.each([401, 403, 200])('同步op失效挡旧%s headers，无需signal abort', async status => { login(); let live = true, deliver!: (r: Response) => void; const c = new AbortController(); vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>(r => { deliver = r }))); const pending = getAuditRecords(emptyAuditFilters, 1, undefined, c.signal, () => live); live = false; const reply = response(result(), status), getter = vi.spyOn(reply, 'status', 'get'); deliver(reply); await expect(pending).rejects.toMatchObject({ name: 'AbortError' }); expect(c.signal.aborted).toBe(false); expect(getter).not.toHaveBeenCalled(); expect(useSession.getState().token).toBe(profile.access_token) })
  it.each(['owner', 'op', 'abort', 'page'])('真实Response body已读中，%s后晚敏感/非法body不parse/采用', async kind => { login(); let stream!: ReadableStreamDefaultController<Uint8Array>, live = true; const c = new AbortController(), reply = new Response(new ReadableStream<Uint8Array>({ start(s) { stream = s } })), text = vi.spyOn(reply, 'text'); vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply)); const pending = getAuditRecords(emptyAuditFilters, 1, undefined, c.signal, () => live); await flush(); expect(text).toHaveBeenCalledTimes(1); if (kind === 'owner') useSession.getState().setScope(['tenant-b'], [], true); else if (kind === 'op') live = false; else if (kind === 'abort') c.abort(); else useSession.getState().navigate('messages'); stream.enqueue(new TextEncoder().encode('{private invalid body')); stream.close(); await expect(pending).rejects.toMatchObject({ name: 'AbortError' }) })
  it('无默认timeout或自动请求链，手动abort后不可采用；无权/坏页预先拒', async () => { login(); vi.useFakeTimers(); let deliver!: (r: Response) => void; const f = vi.fn().mockImplementation(() => new Promise<Response>(r => { deliver = r })); vi.stubGlobal('fetch', f); const c = new AbortController(), p = getAuditRecords(emptyAuditFilters, 1, undefined, c.signal, () => true); await vi.advanceTimersByTimeAsync(600000); expect(f).toHaveBeenCalledTimes(1); c.abort(); deliver(response(result())); await expect(p).rejects.toMatchObject({ name: 'AbortError' }); useSession.setState({ permissions: [] }); await expect(getAuditRecords(emptyAuditFilters, 1, undefined, new AbortController().signal, () => true)).rejects.toMatchObject({ status: 403 }); await expect(getAuditRecords(emptyAuditFilters, 0, undefined, new AbortController().signal, () => true)).rejects.toMatchObject({ status: 400 }); expect(f).toHaveBeenCalledTimes(1) })
  it('export body is discarded after directory permission revocation', async () => {
    login(); useSession.setState({ permissions: ['audit:read', 'exports:read', 'users:read'] })
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const reply = new Response(new ReadableStream<Uint8Array>({ start(value) { stream = value } }), { headers: { 'Content-Type': 'text/csv' } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply))
    const pending = exportAuditRecords(emptyAuditFilters, emptyAuditSearch, new AbortController().signal, () => true)
    await flush()
    useSession.setState({ permissions: ['audit:read', 'exports:read'] })
    stream.enqueue(new TextEncoder().encode('private-directory-name')); stream.close()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('P8d1 real page/navigation, draft and bounded scope', () => {
  it('management-first page gate，customer伪grant/管理audience伪客户type均0GET', () => { expect(allowedPage('audit-records', 'customer', ['audit:read'])).toBe(false); expect(allowedPage('audit-records', 'management', ['notifications:read'])).toBe(false); expect(allowedPage('audit-records', 'management', ['audit:read'])).toBe(true); login(); useSession.setState(s => ({ user: { ...s.user!, user_type: 'CUSTOMER' } })); const f = vi.fn(); vi.stubGlobal('fetch', f); render(<AuditRecordsPage/>); expect(f).not.toHaveBeenCalled(); expect(screen.queryByRole('region')).not.toBeInTheDocument() })
  it('draft0GET/apply/page/refresh只applied，reset回page1/无默认日期/size，未补其它catalog', async () => { const r = setup(), user = userEvent.setup(); await screen.findByText(uid(1)); change('目标UUID引用', target); expect(calls(r.fetcher)).toHaveLength(1); await user.click(screen.getByRole('button', { name: '应用审计筛选' })); await waitFor(() => expect(calls(r.fetcher)).toHaveLength(2)); change('操作者UUID引用', actor); await user.click(screen.getByRole('button', { name: '刷新审计记录' })); await waitFor(() => expect(calls(r.fetcher)).toHaveLength(3)); const q = new URL(calls(r.fetcher).at(-1)![0], 'http://fixture').searchParams; expect(q.get('target_ref')).toBe(target); expect(q.has('actor_ref')).toBe(false); expect(screen.getByLabelText('操作者UUID引用')).toHaveValue(actor); await user.click(screen.getByRole('button', { name: '清空审计条件' })); await waitFor(() => expect(calls(r.fetcher)).toHaveLength(4)); const resetQuery = new URL(calls(r.fetcher).at(-1)![0], 'http://fixture').searchParams; expect(resetQuery.get('page')).toBe('1'); expect(resetQuery.has('occurred_from')).toBe(false); expect(resetQuery.has('occurred_to')).toBe(false); expect(resetQuery.has('size')).toBe(false); expect(screen.getByLabelText('发生开始（北京时间，含）')).toHaveValue('') })
  it('六位文本控件DOM不丢微秒，精准含/排URL；非法日期/UUID不请求或删界', async () => { const r = setup(), user = userEvent.setup(); await screen.findByText(uid(1)); const from = '2026-10-26T16:00:00.123456', to = '2026-10-26T16:00:00.123457'; change('发生开始（北京时间，含）', from); change('发生结束（北京时间，不含）', to); expect(screen.getByLabelText('发生开始（北京时间，含）')).toHaveValue(from); await user.click(screen.getByRole('button', { name: '应用审计筛选' })); await waitFor(() => expect(calls(r.fetcher)).toHaveLength(2)); const q = new URL(calls(r.fetcher).at(-1)![0], 'http://fixture').searchParams; expect(q.get('occurred_from')).toBe('2026-10-26T08:00:00.123456000Z'); expect(q.get('occurred_to')).toBe('2026-10-26T08:00:00.123457000Z'); change('操作者UUID引用', 'bootstrap-admin'); await user.click(screen.getByRole('button', { name: '应用审计筛选' })); expect(calls(r.fetcher)).toHaveLength(2); expect(screen.getByRole('alert')).toBeInTheDocument(); expect(screen.getByLabelText('发生结束（北京时间，不含）')).toHaveValue(to) })
  it('current403/坏definition不留旧行/不显示private body或伪0，403保登录', async () => { let n = 0; const r = setup(() => ++n > 1 ? response({ private: 'secret-body' }, 403) : undefined), user = userEvent.setup(); await screen.findByText(uid(1)); await user.click(screen.getByRole('button', { name: '刷新审计记录' })); await screen.findByRole('alert'); expect(document.querySelector('[data-audit-record-id]')).toBeNull(); expect(document.body.textContent).not.toContain('secret-body'); expect(useSession.getState().token).toBe(profile.access_token); expect(calls(r.fetcher)).toHaveLength(2) })
  it('刷新known definition坏200隐藏旧行与计数，不把恶意label喷DOM或补0', async () => { let n = 0; setup(() => { if (++n === 1) return undefined; const bad = result(); bad.action_definitions[0].label = '<img src=x onerror=private-label>'; return response(bad) }); const user = userEvent.setup(); await screen.findByText(uid(1)); await user.click(screen.getByRole('button', { name: '刷新审计记录' })); await screen.findByRole('alert'); expect(document.querySelector('[data-audit-record-id]')).toBeNull(); expect(document.body.textContent).not.toContain('private-label'); expect(screen.queryByText(/共 0 条匹配审计/)).not.toBeInTheDocument() })
  it('cancel同步abort，无旧body/401副作用、不自动补链，显式refresh才新GET', async () => { let deliver!: (r: Response) => void, signal!: AbortSignal, pending = true; const r = setup((_url, init) => pending ? (signal = init!.signal!, new Promise<Response>(done => { deliver = done })) : undefined), user = userEvent.setup(); await waitFor(() => expect(signal).toBeDefined()); await user.click(screen.getByRole('button', { name: '取消本次读取' })); expect(signal.aborted).toBe(true); await act(async () => { deliver(response({}, 401)); await flush() }); expect(useSession.getState().token).toBe(profile.access_token); expect(calls(r.fetcher)).toHaveLength(1); pending = false; await user.click(screen.getByRole('button', { name: '刷新审计记录' })); await screen.findByText(uid(1)); expect(calls(r.fetcher)).toHaveLength(2) })
  it('revoking audit access removes an open record detail and its references', async () => {
    setup(); const user = userEvent.setup()
    await screen.findByText(uid(1))
    await user.click(screen.getAllByRole('button', { name: '查看记录' })[0])
    expect(await screen.findByRole('dialog')).toHaveTextContent(uid(1))
    act(() => useSession.setState({ permissions: [] }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByText(uid(1))).not.toBeInTheDocument()
  })
  it('search preserves literal wildcard characters and rejects invalid classifications', () => {
    expect(compileAuditSearch({ keyword: '  %_\\  ', username: ' audit.user ', module: 'DEVICE', platform: 'WEB' })).toEqual({ keyword: '%_\\', username: 'audit.user', module: 'DEVICE', platform: 'WEB' })
    expect(() => compileAuditSearch({ ...emptyAuditSearch, keyword: 'bad\0text' })).toThrow()
    expect(() => compileAuditSearch({ ...emptyAuditSearch, module: 'unknown' })).toThrow()
  })
})

async function shell(client = false) {
  const p = client ? { ...profile, user: { ...profile.user, id: 'customer-opaque', user_type: 'CUSTOMER' as const, tenant_id: 'tenant-a' } } : profile
  const f = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (url === '/api/health') return response({ status: 'ok', storage_mode: 'h2-dev', roles: ['api'] })
    if (url === '/api/auth/login') return response(p)
    if (url === '/api/auth/logout') return response(undefined, 204)
    if (url === '/api/me') return response({ ...p.user, roles: [], scopes: [] })
    if (url === '/api/me/sessions') return response([])
    if (url === '/api/management/scope-tree') return response([{ id: 'tenant-a', name: '单位A', enabled: true, revision: 1, places: [] }])
    if (url.startsWith('/api/management/audit-records?')) return server(url, init)
    throw new Error('Unexpected audit-only shell endpoint')
  })
  vi.stubGlobal('fetch', f)
  history.replaceState(null, '', client ? '/customer/login' : '/management/login')
  render(<App/>)
  const user = userEvent.setup()
  change('账户', 'audit-only')
  change('密码', 'Synthetic!Audit123')
  await user.click(screen.getByRole('button', { name: client ? '登录用户端' : '登录管理端' }))
  await screen.findByRole('button', { name: '退出登录' })
  return { f, user }
}
describe('P8d1 real App lazy navigation without private scope injection', () => {
  it('导航进入授权单位审计范围，且默认不注入私有范围', async () => {
    const { f } = await shell()
    expect(screen.queryByLabelText('选择租户')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '设备管理' })).not.toBeInTheDocument()
    await screen.findByText(uid(1))
    expect(calls(f)).toHaveLength(1)
    const [, init] = calls(f)[0]
    expect((init.headers as Headers).has('X-Tenant-Id')).toBe(false)
    expect(f.mock.calls.some(c => c[0] === '/api/management/scope-tree')).toBe(true)
  })
  it('客户登录即使伪造审计授权也只进入个人中心，不读取管理数据', async () => {
    const { f } = await shell(true)
    await screen.findByText('登录账号')
    expect(screen.queryByRole('button', { name: '单位操作审计' })).not.toBeInTheDocument()
    expect(calls(f)).toHaveLength(0)
    expect(f.mock.calls.every(([url]) => ['/api/health', '/api/auth/login', '/api/me', '/api/me/sessions'].includes(url))).toBe(true)
  })
})
