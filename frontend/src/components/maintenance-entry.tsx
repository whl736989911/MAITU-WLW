import { useEffect, useMemo, useRef, useState } from 'react'
import { Camera, CheckCheck, RotateCcw, Save, Trash2 } from 'lucide-react'
import { ApiError, request } from '@/lib/api'
import type { Device } from '@/lib/types'
import { useSession } from '@/lib/store'
import { enabledOptions, useMaintenanceOptions } from '@/lib/maintenance-options'
import {
  MAINTENANCE_PHOTO_LIMIT,
  compressDraftPhoto,
  inputTimeToOffset,
  photoDataBase64,
  readMaintenanceDraft,
  removeMaintenanceDraft,
  saveMaintenanceDraft,
  shanghaiInputTime,
  validInputTime,
  type MaintenanceDraft,
  type MaintenanceDraftPhoto,
  type MaintenanceFrozenRequest,
} from '@/lib/maintenance-draft'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ErrorNotice } from '@/components/common'

const NOTE_LIMIT = 900

function blankDraft(device: Device, audience: 'management' | 'field', actorId: string): MaintenanceDraft {
  return {
    version: 1,
    audience,
    actorId,
    deviceId: device.id,
    deviceName: device.name ?? null,
    serial: device.device_eui ?? null,
    tenantId: device.tenant_id ?? null,
    deviceRevision: Number.isSafeInteger(device.revision) && (device.revision as number) >= 0 ? device.revision as number : null,
    occurredAt: shanghaiInputTime(),
    optionIds: [],
    note: '',
    photos: [],
    phase: 'DRAFT',
    key: null,
    frozenRequest: null,
    savedAt: '',
  }
}

function recordId(raw: string, draft: MaintenanceDraft): string {
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new Error('维护记录响应格式未确认') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('维护记录响应格式未确认')
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !row.id || row.kind !== 'MAINTENANCE' ||
      row.device_id !== draft.deviceId || row.tenant_id !== draft.tenantId) throw new Error('未收到匹配的维护记录回执')
  return row.id
}

function isUncertainError(error: unknown): boolean {
  if (error instanceof ApiError) return ![400, 409, 422].includes(error.status) || error.code === 'IDEMPOTENCY_CONFLICT'
  return true
}

export function MaintenanceEntry({ device, close, saved }: { device: Device; close: () => void; saved: () => void }) {
  const session = useSession()
  const audience = session.audience === 'field' ? 'field' : 'management'
  const actorId = session.user?.id ?? ''
  const options = useMaintenanceOptions('MAINTENANCE')
  const [draft, setDraft] = useState<MaintenanceDraft>(() => readMaintenanceDraft(audience, actorId, device.id) ?? blankDraft(device, audience, actorId))
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [photoError, setPhotoError] = useState('')
  const [reading, setReading] = useState(false)
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine)
  const pending = useRef<AbortController | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    const update = () => setOnline(typeof navigator === 'undefined' ? true : navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      alive.current = false
      pending.current?.abort()
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  useEffect(() => {
    if (draft.phase === 'UNCERTAIN') setConfirming(false)
  }, [draft.phase])
  useEffect(() => {
    setDraft(readMaintenanceDraft(audience, actorId, device.id) ?? blankDraft(device, audience, actorId))
    setConfirming(false); setError(undefined); setNotice(''); setPhotoError('')
  }, [device.id, actorId, audience])

  const usable = useMemo(() => enabledOptions(options.data), [options.data])
  const byId = useMemo(() => new Map(usable.map(option => [option.id, option])), [usable])
  const selected = useMemo(() => usable.filter(option => draft.optionIds.includes(option.id)), [usable, draft.optionIds])
  const missing = options.data ? draft.optionIds.filter(id => !byId.has(id)) : []
  const requiresNote = selected.some(option => option.requires_note)
  const liveRevision = Number.isSafeInteger(device.revision) && (device.revision as number) >= 0 ? device.revision as number : null
  const targetChanged = draft.deviceRevision !== liveRevision || draft.tenantId !== (device.tenant_id ?? null)
  const revisionValid = draft.deviceRevision !== null
  const occurredValid = validInputTime(draft.occurredAt)
  const noteMissing = requiresNote && !draft.note.trim()
  const uncertain = draft.phase === 'UNCERTAIN'
  const frozen = draft.frozenRequest
  const selectedNames = selected.map(option => option.name)

  function persist(next: MaintenanceDraft, silent = false) {
    const stored = saveMaintenanceDraft(next)
    setDraft(stored ?? next)
    if (!stored) { setNotice('本机无法保存草稿（存储空间不足或已禁用）；未落盘的原请求不会发送。'); return null }
    if (!silent) setNotice('草稿已保存在本机，仅当前账号在此端可见；不会自动提交。')
    return stored
  }
  function touch(patch: Partial<MaintenanceDraft>) {
    if (draft.phase === 'UNCERTAIN') return
    setError(undefined); setNotice('')
    setConfirming(false)
    const next: MaintenanceDraft = { ...draft, ...patch, phase: 'DRAFT', frozenRequest: null, key: null }
    persist(next, true)
  }
  function toggleOption(id: string) {
    if (draft.phase === 'UNCERTAIN') return
    const optionIds = draft.optionIds.includes(id) ? draft.optionIds.filter(value => value !== id) : [...draft.optionIds, id]
    touch({ optionIds })
  }
  function dropMissing() { touch({ optionIds: draft.optionIds.filter(id => byId.has(id)) }) }
  async function addPhotos(files: FileList | File[]) {
    if (draft.phase === 'UNCERTAIN') return
    setPhotoError('')
    const list = Array.from(files)
    if (!list.length) return
    const slots = MAINTENANCE_PHOTO_LIMIT - draft.photos.length
    if (slots <= 0) { setPhotoError(`最多保存 ${MAINTENANCE_PHOTO_LIMIT} 张现场照片。`); return }
    if (list.length > slots) setPhotoError(`最多保存 ${MAINTENANCE_PHOTO_LIMIT} 张现场照片，仅保留前 ${slots} 张。`)
    setReading(true)
    try {
      const added: MaintenanceDraftPhoto[] = []
      for (const file of list.slice(0, slots)) {
        const compressed = await compressDraftPhoto(file)
        if (!compressed) { setPhotoError('照片无法识别或压缩后仍过大，请重新拍摄。'); continue }
        added.push({ id: crypto.randomUUID(), ...compressed })
      }
      if (added.length && alive.current && persist({ ...draft, photos: [...draft.photos, ...added] }, true)) {
        setNotice('照片已压缩为 JPEG 并随草稿保存在本机；提交时上传，不会自动提交。')
      }
    } finally { if (alive.current) setReading(false) }
  }
  function removePhoto(id: string) {
    touch({ photos: draft.photos.filter(photo => photo.id !== id) })
  }

  function buildRequest(current: MaintenanceDraft): MaintenanceFrozenRequest | null {
    if (current.deviceRevision === null || !current.tenantId) { setError(new Error('设备归属或版本未确认，请刷新设备后再登记维护')); return null }
    if (targetChanged) { setError(new Error('设备归属单位或版本已变化，不能把原草稿提交到变化后的设备；请清除原草稿后重新登记')); return null }
    if (!occurredValid) { setError(new Error('实际维护时间格式无效，请重新填写')); return null }
    if (!current.optionIds.length) { setError(new Error('请至少选择一项维护内容')); return null }
    const active = enabledOptions(options.data)
    const map = new Map(active.map(option => [option.id, option]))
    const chosen = current.optionIds.map(id => map.get(id))
    if (chosen.some(option => !option)) { setError(new Error('草稿中有已停用或删除的维护内容，请先移除或重新选择')); return null }
    const items = (chosen as NonNullable<(typeof chosen)[number]>[]).map(option => ({ id: option.id, revision: option.revision }))
    if (chosen.some(option => option?.requires_note) && !current.note.trim()) {
      setError(new Error('所选维护内容要求填写公共备注'))
      return null
    }
    return {
      body: { expected_revision: current.deviceRevision, actual_time: inputTimeToOffset(current.occurredAt), items, note: current.note.trim() },
      names: selectedNames,
    }
  }

  function prepare() {
    if (busy || draft.phase === 'UNCERTAIN') return
    setError(undefined); setNotice('')
    const built = buildRequest(draft)
    if (!built) return
    setConfirming(true)
  }

  async function send(current: MaintenanceDraft, key: string, frozenRequest: MaintenanceFrozenRequest) {
    if (pending.current) return
    // Never send a request whose original key/content could not be persisted for later UNKNOWN reconciliation.
    const latest = readMaintenanceDraft(audience, actorId, device.id)
    if (latest?.phase === 'UNCERTAIN' && latest.key !== key) {
      setDraft(latest)
      setError(new Error('已有待核对的原请求，未发送新的维护登记'))
      return
    }
    const stored = saveMaintenanceDraft({ ...current, phase: 'UNCERTAIN', key, frozenRequest })
    if (!stored) {
      setError(new Error('本机无法保存原请求与幂等键，未发送任何请求；请清理本机存储或移除部分照片后重试'))
      setNotice('')
      return
    }
    setDraft(stored)
    const controller = new AbortController()
    pending.current = controller
    setBusy(true); setError(undefined); setConfirming(false); setNotice('')
    try {
      // The immutable draft already contains the photos. Don't duplicate their base64 in local storage.
      const photos = current.photos.map(photo => ({ name: photo.name, content_type: photo.content_type, data_base64: photoDataBase64(photo) }))
      await request<string>(`/${audience}/devices/${encodeURIComponent(current.deviceId)}/maintenance`, {
        method: 'POST',
        tenantScoped: audience === 'management',
        tenantId: current.tenantId ?? undefined,
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ ...frozenRequest.body, photos }),
        signal: controller.signal,
        decode: raw => recordId(raw, current),
      })
      if (!alive.current || controller.signal.aborted) return
      removeMaintenanceDraft(audience, actorId, device.id)
      saved()
    } catch (caught) {
      if (!alive.current || controller.signal.aborted) return
      if (isUncertainError(caught)) {
        setError(caught)
        setNotice('提交结果未知：已保留原请求与幂等键，请核对原请求，不会生成第二条新记录。')
      } else {
        // Explicit rejection: the server did not accept the request; return to an editable draft and rotate the key on the next change.
        const rejected: MaintenanceDraft = { ...current, phase: 'DRAFT', frozenRequest: null, key: null }
        saveMaintenanceDraft(rejected)
        setDraft(rejected)
        setError(caught)
      }
    } finally {
      pending.current = null
      if (alive.current && !controller.signal.aborted) setBusy(false)
    }
  }

  function submit() {
    if (busy || uncertain) return
    if (!online) { setError(new Error('当前处于离线状态，请保存草稿，联网后核对再手动提交')); return }
    if (!confirming) { prepare(); return }
    const built = buildRequest(draft)
    if (!built) { setConfirming(false); return }
    const key = draft.key ?? crypto.randomUUID()
    void send({ ...draft, key }, key, built)
  }

  function verifyOriginal() {
    if (busy || !uncertain || !draft.key || !draft.frozenRequest) return
    if (!online) { setError(new Error('当前处于离线状态，联网后再核对原请求')); return }
    void send(draft, draft.key, draft.frozenRequest)
  }

  function saveAndClose() {
    if (busy) return
    if (uncertain) { close(); return }
    const stored = persist(draft)
    if (stored) close()
  }

  function resetChangedDraft() {
    removeMaintenanceDraft(audience, actorId, device.id)
    setDraft(blankDraft(device, audience, actorId))
    setError(undefined); setConfirming(false); setNotice('已清除变化前的原草稿；请按当前设备重新登记，不会复用旧版本或旧单位。')
  }

  const canSubmit = !targetChanged && revisionValid && occurredValid && !noteMissing && selected.length > 0 && missing.length === 0

  return <Sheet open onOpenChange={open => { if (!open && !busy) close() }}>
    <SheetContent className="review-sheet sm:max-w-xl">
      <SheetHeader className="review-header">
        <SheetTitle>登记维护 · {device.name || device.device_eui || '设备'}</SheetTitle>
        <SheetDescription>按本次实际完成的维护内容多选并共用一份备注；只登记一次，不清除设备异常。离线可保存草稿，联网后手动核对提交。</SheetDescription>
      </SheetHeader>
      <div className="review-body"><div className="form-stack" style={{ overflowWrap: 'anywhere' }}>
        <strong>{device.name || '未命名设备'} {device.device_eui ? `· ${device.device_eui}` : ''}</strong>
        <p>{device.tenant_name || device.tenant_id || '归属单位未确认'} / {device.place_name || device.place_id || '位置未设置'}<br/>{device.address}</p>
        {uncertain ? <>
          <div className="notice" role="alert">
            <strong>结果未确认：请核对原请求</strong>
            <p>原请求已保留，不会自动重发或改内容。点击“核对原请求”只会使用原幂等键查询/重放同一请求，成功则记为同一条维护记录。</p>
          </div>
          <div className="confirmation-summary">
            <p>实际维护时间：{draft.occurredAt}（北京时间）</p>
            <p>维护内容：{frozen?.names.join('、')}</p>
            <p>公共备注：{frozen?.body.note || '（未填写）'}</p>
            <p>照片：{draft.photos.length} 张</p>
          </div>
          {error != null && <ErrorNotice error={error}/>}
          {!online && <p role="alert">当前离线，联网后再核对原请求。</p>}
          <Button type="button" disabled={busy || !online} onClick={verifyOriginal}><RotateCcw/> {busy ? '正在核对…' : '核对原请求'}</Button>
        </> : confirming ? <>
          <div className="confirmation-summary">
            <p>设备：{device.name || '未命名设备'} · {device.device_eui || '编号未记录'}（rev {device.revision}）</p>
            <p>实际维护时间：{draft.occurredAt}（北京时间）</p>
            <p>维护内容：{selected.length ? selected.map(option => option.name).join('、') : '未选择'}</p>
            <p>公共备注：{requiresNote ? draft.note.trim() || '未填写' : draft.note.trim() || '（未填写）'}</p>
            <p>现场照片：{draft.photos.length} 张</p>
          </div>
          <p className="muted-note">确认提交会重新读取当前账号权限、设备归属及版本；成功后另记提交时间，实际维护时间保持不变。提交后不在现场历史中自动重发。</p>
          {error != null && <ErrorNotice error={error}/>}
          {!online && <p role="alert">当前离线，不能提交；请先保存草稿。</p>}
          <div className="version-actions">
            <Button type="button" disabled={busy || !online} onClick={submit}><CheckCheck/> {busy ? '正在提交…' : '确认提交'}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>返回修改</Button>
          </div>
        </> : <>
          <div aria-label="维护内容选项" className="field">
            <span>维护内容（多选，必选）</span>
            {options.loading && !options.data ? <p role="status">正在读取维护内容选项…</p>
              : options.error != null && !options.data ? <ErrorNotice error={options.error} retry={options.refresh}/>
                : !usable.length ? <p role="alert">当前没有可用的维护内容选项，请联系管理员在管理设置中启用。</p>
                  : <div className="option-grid flex flex-col gap-2">
                    {usable.map(option => {
                      const checked = draft.optionIds.includes(option.id)
                      return <label key={option.id} className="option-row flex items-center gap-2">
                        <input type="checkbox" checked={checked} disabled={busy || reading} onChange={() => toggleOption(option.id)}/>
                        <span>{option.name}{option.requires_note ? '（必填备注）' : ''}</span>
                      </label>
                    })}
                  </div>}
            {missing.length > 0 && <div role="alert" className="notice">草稿中有 {missing.length} 项维护内容已停用、删除或不在当前授权范围，请移除后重新选择。<Button type="button" variant="outline" size="sm" disabled={busy || reading} onClick={dropMissing}>移除失效选项</Button></div>}
          </div>
          <label className="field">公共备注{requiresNote ? '（必填）' : '（选填）'}
            <Input aria-label="公共备注" autoComplete="off" maxLength={NOTE_LIMIT} value={draft.note} disabled={busy || reading}
              onChange={event => touch({ note: event.target.value })}/>
          </label>
          {requiresNote && !draft.note.trim() && <p role="alert">所选维护内容要求填写公共备注。</p>}
          <label className="field">实际维护时间（北京时间，可调整）
            <Input aria-label="实际维护时间" type="datetime-local" value={draft.occurredAt} disabled={busy || reading}
              onChange={event => touch({ occurredAt: event.target.value })}/>
          </label>
          {!occurredValid && <p role="alert">请填写有效的实际维护时间。</p>}
          {!revisionValid && <p role="alert">设备版本未确认，请刷新设备后再登记维护。</p>}
          {targetChanged && revisionValid && <div role="alert" className="notice">
            <strong>设备归属单位或版本已变化，当前草稿不能提交。</strong>
            <p>草稿记录：rev {draft.deviceRevision} · 单位 {draft.tenantId || '未记录'}；当前设备：rev {liveRevision ?? '未确认'} · 单位 {device.tenant_id || '未记录'}。草稿不会自动改用变化后的目标。</p>
            <Button type="button" variant="outline" size="sm" disabled={busy || reading} onClick={resetChangedDraft}>清除原草稿并重新登记</Button>
          </div>}
          <div className="field">
            <span>现场照片（选填，最多 {MAINTENANCE_PHOTO_LIMIT} 张，自动压缩为 JPEG 后随草稿保存）</span>
            <label className="photo-capture flex items-center gap-2"><span className="inline-flex items-center gap-1"><Camera size={18}/> {reading ? '正在压缩照片…' : '拍照或选择图片'}</span>
              <input aria-label="拍照或选择图片" type="file" accept="image/*" capture="environment" disabled={busy || reading || draft.photos.length >= MAINTENANCE_PHOTO_LIMIT}
                onChange={event => { const files = event.target.files; if (files?.length) void addPhotos(files); event.target.value = '' }}/>
            </label>
            {photoError && <p role="alert">{photoError}</p>}
            {draft.photos.length > 0 && <div className="photo-list flex flex-wrap gap-3">
              {draft.photos.map(photo => <figure key={photo.id} className="photo-item flex flex-col gap-1">
                <img src={photo.data_url} alt={photo.name} style={{ maxWidth: 140, maxHeight: 105, objectFit: 'cover' }}/>
                <figcaption>{photo.name} · {Math.ceil(photo.bytes / 1024)}KB</figcaption>
                <Button type="button" variant="outline" size="sm" disabled={busy || reading} onClick={() => removePhoto(photo.id)}><Trash2/>删除照片</Button>
              </figure>)}
            </div>}
          </div>
          {error != null && <ErrorNotice error={error}/>}
          {notice && <p role="status">{notice}</p>}
          {!online && <p role="alert">当前离线：可填写并保存草稿，联网后需重新核对再手动提交，不会自动提交。</p>}
          <div className="version-actions">
            <Button type="button" disabled={busy || reading || !canSubmit} onClick={submit}><CheckCheck/> 核对并提交</Button>
            <Button type="button" variant="outline" disabled={busy || reading} onClick={saveAndClose}><Save/> 保存草稿</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={close}>关闭</Button>
          </div>
          {draft.savedAt && <p className="muted-note">本机草稿保存于 {new Date(draft.savedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}；仅当前账号（{actorId}）在{audience === 'field' ? '现场端' : '管理端'}可见。</p>}
        </>}
      </div></div>
    </SheetContent>
  </Sheet>
}

