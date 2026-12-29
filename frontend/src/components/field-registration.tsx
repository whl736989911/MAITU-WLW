import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ScanBarcode } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { hikvisionRegistrationApi } from '@/lib/hikvision-config'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import type { Device } from '@/lib/types'
import {
  fieldRegistrationApi, fieldRegistrationStorage,
  type FieldCommissionBody, type FieldCreateRegistrationBody, type FieldHikvisionModel, type FieldPendingRequest,
} from '@/lib/field-registration'
import type { RegistrationDetail } from '@/lib/device-registrations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ErrorNotice, Loading } from '@/components/common'
import { OperationConfirmation, useMutationAction } from '@/components/identity-common'

type Detector = new () => { detect(image: ImageBitmap): Promise<{ rawValue: string }[]> }
const Barcode = (globalThis as typeof globalThis & { BarcodeDetector?: Detector }).BarcodeDetector

const cloudStateLabel: Record<string, string> = {
  NOT_REQUIRED: '无云端步骤', NOT_ATTEMPTED: '尚未提交云端', IN_FLIGHT: '云端提交中/结果未确认',
  SUCCEEDED: '云端已接受（不代表激活/上线）', FAILED: '云端步骤失败', UNKNOWN: '云端结果未知（需核对）',
}
const localStateLabel: Record<string, string> = {
  NOT_READY: '本地验收未就绪', READY: '可本地验收', SUCCEEDED: '本地验收完成', FAILED: '本地验收失败',
}
const serialPattern = /^[!-~]{1,64}$/
const uncertainError = (error: unknown) => error != null && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500)

function modelSummary(model: FieldHikvisionModel) {
  return `${model.model} · 设备类型 ${model.device_type} · 通信方式 ${model.communication_type}`
}

/**
 * Field/H5 registration modal.
 * - Without `device`: field new-device add (Hikvision cloud add + local commission).
 * - With `device`: register a new machine from the original device's real unit/place and commission it
 *   into that unit's MAINTENANCE place so the caller can re-match the spare and continue replacement.
 * Offline drafts stay on this device; nothing is submitted automatically. UNKNOWN or cloud-succeeded
 * local interruptions continue the same registration and never open a second cloud write.
 */
export function FieldRegistration({ device, serial: initialSerial, close, saved }: {
  device?: Device
  serial?: string
  close: () => void
  saved: (serial: string) => void
}) {
  const audience = useSession(state => state.audience)
  const permissions = useSession(state => state.permissions)
  const userId = useSession(state => state.user?.id ?? 'anonymous')
  const management = audience === 'management'
  const scopeKey = fieldRegistrationStorage.scopeKey(audience, userId, device?.id)
  const options = useResource(`field-registration-options:${audience}:${scopeKey}`, signal => management
    ? hikvisionRegistrationApi.options(device?.id, signal)
    : fieldRegistrationApi.options(device?.id, signal))
  const scope = useResource(`field-registration-scope:${audience}`, signal => management ? api.scopeTree(signal) : fieldRegistrationApi.scopeTree(signal), !device)
  const createAction = useMutationAction()
  const followAction = useMutationAction()
  const alive = useRef(true)
  const restored = useRef(false)
  const [savedTarget, setSavedTarget] = useState(() => device ? fieldRegistrationStorage.readDraft(scopeKey) : null)
  const resultRef = useRef<RegistrationDetail | null>(null)
  const savedRef = useRef(saved)
  savedRef.current = saved
  const [serial, setSerial] = useState('')
  const [name, setName] = useState('')
  const [modelId, setModelId] = useState('')
  const [tenantId, setTenantId] = useState('')
  const [placeId, setPlaceId] = useState('')
  const [address, setAddress] = useState('')
  const [latitude, setLatitude] = useState('')
  const [longitude, setLongitude] = useState('')
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null)
  const [storageError, setStorageError] = useState(false)
  const [pending, setPending] = useState<RegistrationDetail | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [pendingTenantId, setPendingTenantId] = useState('')
  const [pendingLoading, setPendingLoading] = useState(false)
  const [pendingError, setPendingError] = useState<unknown>()
  const [pendingRequest, setPendingRequest] = useState<FieldPendingRequest | null>(null)
  const [followKind, setFollowKind] = useState<'resume' | 'reconcile' | 'commission' | null>(null)
  const [reading, setReading] = useState(false)
  const [warning, setWarning] = useState('')

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const loadPending = useCallback((id: string, tenant: string) => {
    setPendingLoading(true); setPendingError(undefined)
    const load = management ? hikvisionRegistrationApi.detail(id, tenant) : fieldRegistrationApi.detail(id)
    load.then(detail => {
      if (!alive.current) return
      if (detail.registration.status === 'COMMISSIONED' && detail.registration.device_id) { applyDetail(detail); return }
      setPending(detail); setPendingLoading(false)
    }, error => {
      if (!alive.current) return
      setPendingError(error); setPendingLoading(false)
    })
  }, [management])

  useEffect(() => {
    if (restored.current) return
    restored.current = true
    const draft = fieldRegistrationStorage.readDraft(scopeKey)
    if (draft) {
      setSerial(draft.serial); setName(draft.name); setModelId(draft.modelId)
      setTenantId(draft.tenantId); setPlaceId(draft.placeId); setAddress(draft.address)
      setLatitude(draft.latitude); setLongitude(draft.longitude); setDraftSavedAt(draft.savedAt)
    } else if (initialSerial) setSerial(initialSerial)
    const request = fieldRegistrationStorage.readRequest(scopeKey)
    if (request) setPendingRequest(request)
    const storedPending = fieldRegistrationStorage.readPending(scopeKey)
    if (storedPending) {
      const tenant = storedPending.tenantId ?? device?.tenant_id ?? ''
      setPendingId(storedPending.id); setPendingTenantId(tenant); loadPending(storedPending.id, tenant)
    }
  }, [device?.tenant_id, initialSerial, loadPending, scopeKey])

  const models = options.data?.models ?? []
  const selectedModel = models.find(item => item.id === modelId) ?? options.data?.default_model ?? null
  const cloudUnit = options.data?.vendor_unit_id ?? ''
  const original = options.data?.original ?? null
  const originalName = device?.name ?? original?.name ?? null
  const originalSerial = device?.device_eui ?? original?.device_eui ?? null
  const originalTenantName = device?.tenant_name ?? original?.tenant_name ?? null
  const originalPlaceName = device?.place_name ?? original?.place_name ?? null
  const units = scope.data ?? []
  const unit = units.find(item => item.id === tenantId)
  const places = unit?.places ?? []
  const targetTenantId = device ? (device.tenant_id ?? original?.tenant_id ?? '') : tenantId
  const targetPlaceId = device ? (device.place_id ?? original?.place_id ?? '') : placeId
  const targetRevision = device ? (Number.isSafeInteger(device.revision) ? device.revision : original?.revision ?? null) : null
  const busy = createAction.busy || followAction.busy || pendingLoading
  const targetChanged = device && savedTarget && (savedTarget.tenantId !== targetTenantId
    || savedTarget.placeId !== targetPlaceId || savedTarget.originalRevision !== targetRevision)

  useEffect(() => {
    const data = options.data
    if (!data) return
    if (!modelId) {
      const fallback = data.default_model ?? (data.models.length === 1 ? data.models[0] : null)
      if (fallback) setModelId(fallback.id)
    } else if (data.default_model && modelId !== data.default_model.id && !data.models.some(item => item.id === modelId)) {
      setModelId(data.default_model.id)
    }
  }, [modelId, options.data])

  useEffect(() => {
    if (device || !scope.data) return
    if (!tenantId && scope.data.length === 1) setTenantId(scope.data[0].id)
    else if (tenantId && !scope.data.some(item => item.id === tenantId)) { setTenantId(''); setPlaceId('') }
  }, [device, scope.data, tenantId])

  useEffect(() => {
    if (pendingId || pendingRequest || createAction.confirming || targetChanged) return
    if (!serial && !name && !placeId && !address && !latitude && !longitude) return
    const timer = window.setTimeout(() => {
      if (!alive.current) return
      const draft = { serial, name, modelId, tenantId: targetTenantId, placeId: targetPlaceId, originalRevision: targetRevision, address, latitude, longitude, savedAt: new Date().toISOString() }
      const saved = fieldRegistrationStorage.writeDraft(scopeKey, draft)
      if (saved) { setStorageError(false); setDraftSavedAt(draft.savedAt) }
      else { setStorageError(true); setDraftSavedAt(null) }
    }, 300)
    return () => window.clearTimeout(timer)
  }, [address, createAction.confirming, latitude, longitude, modelId, name, pendingId, pendingRequest, placeId, scopeKey, serial, targetChanged, targetTenantId, targetPlaceId, targetRevision])

  function touch() { createAction.touch(); setWarning('') }
  function changeSerial(value: string) { touch(); setSerial(value) }
  function changeModel(value: string) { touch(); setModelId(value) }
  function changeTenant(value: string) { touch(); setTenantId(value); setPlaceId('') }
  function clearDraft() {
    fieldRegistrationStorage.clearDraft(scopeKey)
    setSavedTarget(null)
    setSerial(''); setName(''); setModelId(''); setTenantId(''); setPlaceId(''); setAddress(''); setLatitude(''); setLongitude('')
    setDraftSavedAt(null); setWarning(''); createAction.touch()
  }

  function validate(): string | null {
    if (!navigator.onLine) return '当前离线，草稿仅保存在本机。联网后请手动核对提交。'
    if (targetChanged) return '原设备归属、位置或版本已变化，请核实后清除原草稿再登记'
    if (options.loading) return '正在读取登记选项，请稍候'
    if (options.error != null) return '登记选项未确认，请刷新后重试'
    const value = serial.trim()
    if (!value) return '请填写或扫描新设备编号'
    if (!serialPattern.test(value)) return '设备编号须为1–64位安全ASCII字符'
    if (device && value === originalSerial) return '新设备编号不能与原设备相同'
    if (name.trim().length > 200) return '设备名称不超过200字符'
    if (address.trim().length > 500) return '安装地址不超过500字符'
    if (storageError) return '本机无法保存草稿或原请求编号，不能发起云端新增；请检查浏览器存储权限后重试'
    if (!permissions.includes('device:write')) return '当前端没有设备写入权限，不能发起登记'
    if (management && !permissions.includes('integrations:write')) return '当前账户没有云接入写入权限，不能发起云端新增'
    if (!cloudUnit) return '未配置统一海康云单位，不能发起云端新增'
     if (!selectedModel) return models.length ? '请选择海康设备型号' : '未配置可用的海康型号登记参数，不能发起云端新增'
    if (!Number.isSafeInteger(selectedModel.device_type) || !Number.isSafeInteger(selectedModel.communication_type)) return '海康型号登记参数未确认'
    if (device) {
      if (!targetTenantId) return '原设备归属单位未确认，不能登记新机'
      if (targetRevision == null || (original && (original.device_id !== device.id || original.tenant_id !== targetTenantId
        || original.place_id !== targetPlaceId || original.revision !== targetRevision))) return '原设备已变化，请刷新后重新核对'
      if (!targetPlaceId) return '原设备安装点未确认，不能登记新机'
      if (options.data?.maintenance_place_id === null) return '本单位维护位置未配置，不能转入维护备机'
    } else {
      if (!tenantId) return '请明确选择归属单位'
      if (!unit || !places.some(place => place.id === placeId)) return '请选择归属单位中的实际安装位置'
      if ((latitude.trim() === '') !== (longitude.trim() === '')) return '经纬度必须同时填写或同时留空'
      if (latitude.trim() !== '' && (!Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude)))) return '经纬度必须是数值'
    }
    return null
  }

  function buildBody(): FieldCreateRegistrationBody {
    const value = serial.trim()
    const body: FieldCreateRegistrationBody = {
      mode: 'NEW_VENDOR', driver_key: 'HIKVISION_FIRECLOUD',
      external_serial: value, device_name: name.trim() || value,
      device_model: selectedModel!.model,
      device_type: selectedModel!.device_type,
      communication_type: selectedModel!.communication_type,
      vendor_unit_id: cloudUnit,
      tenant_id: targetTenantId,
      place_id: targetPlaceId,
    }
    if (selectedModel!.access_mode != null) body.access_mode = selectedModel!.access_mode
    if (selectedModel!.producter_id != null) body.producter_id = selectedModel!.producter_id
    if (selectedModel!.product_model_id != null) body.product_model_id = selectedModel!.product_model_id
    if (address.trim()) body.location = address.trim()
    if (!device && latitude.trim() !== '') { body.latitude = Number(latitude); body.longitude = Number(longitude) }
    if (device) {
      body.original_device_id = device.id
      if (targetRevision != null) body.expected_revision = targetRevision
      body.into_maintenance = true
    }
    return body
  }

  function applyDetail(detail: RegistrationDetail) {
    const registration = detail.registration
    if (registration.status === 'COMMISSIONED' && registration.device_id) {
      fieldRegistrationStorage.clearDraft(scopeKey)
      fieldRegistrationStorage.clearRequest(scopeKey)
      fieldRegistrationStorage.clearPending(scopeKey)
      setPending(null); setPendingId(null); setPendingTenantId(''); setPendingRequest(null); setDraftSavedAt(null); setStorageError(false)
      savedRef.current(registration.external_serial || serial.trim())
      return
    }
    const tenant = registration.tenant_id ?? targetTenantId
    const persisted = fieldRegistrationStorage.writePending(scopeKey, { id: registration.id, serial: registration.external_serial, savedAt: new Date().toISOString(), tenantId: tenant || undefined })
    if (persisted) {
      fieldRegistrationStorage.clearDraft(scopeKey)
      fieldRegistrationStorage.clearRequest(scopeKey)
    }
    setStorageError(!persisted)
    setPending(detail); setPendingId(registration.id); setPendingTenantId(tenant)
    if (persisted) { setPendingRequest(null); setDraftSavedAt(null) }
  }

  async function submitCreate(body: FieldCreateRegistrationBody, key: string, signal: AbortSignal) {
    const request: FieldPendingRequest = { key, body, serial: body.external_serial, savedAt: new Date().toISOString() }
    if (!fieldRegistrationStorage.writeRequest(scopeKey, request)) {
      if (alive.current) { setStorageError(true); createAction.setConfirming(false) }
      throw new Error('本机无法保存原请求编号，已停止云端新增；请检查浏览器存储权限后重试')
    }
    if (alive.current) { setStorageError(false); setPendingRequest(request) }
    try {
      const tenant = body.tenant_id ?? targetTenantId
      const detail = management
        ? await hikvisionRegistrationApi.create(body, key, tenant, signal)
        : await fieldRegistrationApi.create(body, key, signal)
      resultRef.current = detail
    } catch (error) {
      if (error instanceof ApiError && (error.status === 400 || error.status === 403)) {
        fieldRegistrationStorage.clearRequest(scopeKey)
        if (alive.current) { setPendingRequest(null); createAction.setConfirming(false) }
      }
      throw error
    }
  }

  function submit(event?: FormEvent) {
    event?.preventDefault()
    if (busy) return
    const problem = validate()
    if (problem) { createAction.setError(new Error(problem)); return }
    if (!createAction.confirming) { createAction.setError(undefined); createAction.setConfirming(true); return }
    const body = buildBody()
    resultRef.current = null
    void createAction.run((key, signal) => submitCreate(body, key, signal), () => {
      createAction.setConfirming(false)
      const detail = resultRef.current
      if (detail) applyDetail(detail)
    })
  }

  function replayOriginal() {
    if (!pendingRequest || busy) return
    resultRef.current = null
    void createAction.run((_key, signal) => submitCreate(pendingRequest.body, pendingRequest.key, signal), () => {
      createAction.setConfirming(false)
      const detail = resultRef.current
      if (detail) applyDetail(detail)
    })
  }

  function commissionBody(detail: RegistrationDetail): FieldCommissionBody {
    const registration = detail.registration
    const body: FieldCommissionBody = {
      tenant_id: registration.tenant_id || targetTenantId || pendingTenantId,
      place_id: registration.place_id || targetPlaceId,
      acceptance_note: device ? '现场登记新机并转入本单位维护备机' : '现场新增设备登记',
      device_name: registration.device_name || registration.external_serial,
    }
    if (address.trim()) body.address = address.trim()
    if (device) {
      body.into_maintenance = true
      body.original_device_id = device.id
      if (targetRevision != null) body.expected_revision = targetRevision
    }
    return body
  }

  function runFollow(kind: 'resume' | 'reconcile' | 'commission') {
    if (!pending || busy) return
    const id = pending.registration.id
    if (kind !== 'reconcile' && !followAction.confirming) {
      followAction.setError(undefined); setFollowKind(kind); followAction.setConfirming(true); return
    }
    setFollowKind(kind)
    resultRef.current = null
    const tenant = pending.registration.tenant_id ?? pendingTenantId ?? targetTenantId
    void followAction.run(async (key, signal) => {
      const detail = kind === 'resume'
        ? management ? await hikvisionRegistrationApi.resume(id, key, tenant, signal) : await fieldRegistrationApi.resume(id, key, signal)
        : kind === 'reconcile'
          ? management ? await hikvisionRegistrationApi.reconcile(id, key, tenant, signal) : await fieldRegistrationApi.reconcile(id, key, signal)
          : management ? await hikvisionRegistrationApi.commission(id, commissionBody(pending), key, tenant, signal) : await fieldRegistrationApi.commission(id, commissionBody(pending), key, signal)
      resultRef.current = detail
    }, () => {
      followAction.setConfirming(false); setFollowKind(null)
      const detail = resultRef.current
      if (detail) applyDetail(detail)
    })
  }

  async function scan(file: File) {
    if (!Barcode) return
    setReading(true); setWarning('')
    let image: ImageBitmap | undefined
    try {
      image = await createImageBitmap(file)
      const codes = await new Barcode().detect(image)
      if (codes.length !== 1 || !serialPattern.test(codes[0].rawValue)) { setWarning('请只拍摄一个清晰的设备编号，或手动输入。'); return }
      if (device && codes[0].rawValue === originalSerial) { setWarning('识别到原设备编号，请扫描新设备编号或手动输入。'); return }
      changeSerial(codes[0].rawValue)
    } catch { setWarning('无法识别，请手动输入设备编号。') }
    finally { image?.close(); setReading(false) }
  }

  function pendingActions(detail: RegistrationDetail) {
    const registration = detail.registration
    const cloudDone = registration.cloud_state === 'SUCCEEDED'
    const open = registration.status !== 'COMMISSIONED' && registration.status !== 'ABANDONED'
    const canReconcile = open && (registration.cloud_state === 'IN_FLIGHT' || registration.cloud_state === 'UNKNOWN' || registration.status === 'UNKNOWN')
    const canResume = open && !canReconcile && (registration.cloud_state === 'NOT_ATTEMPTED' || registration.cloud_state === 'FAILED')
    const canCommission = open && !canReconcile && cloudDone
    const confirming = followAction.confirming && followKind !== null
    if (confirming) {
      const title = followKind === 'resume' ? '二次确认 · 继续原单提交云端' : followKind === 'commission' ? (device ? '二次确认 · 本地验收并转入维护备机' : '二次确认 · 本地验收建档') : '二次确认 · 核对云端结果'
      const warning = followKind === 'resume'
        ? '只继续当前登记单，不会另开新单；结果未知时只能核对，不能重复开户。'
        : followKind === 'commission'
          ? (device ? '只完成本地建档并转入本单位维护位置；不会再次调用海康云新增，也不代表设备已激活或验收。' : '只完成本地建档；不会再次调用海康云新增，也不代表设备已激活或验收。')
          : '只读核对当前登记单的云端结果，不会创建或删除云端记录。'
      return <form className="form-stack" onSubmit={event => { event.preventDefault(); runFollow(followKind!) }}>
        <OperationConfirmation action={followAction} title={title} submitLabel={followKind === 'resume' ? '确认继续原单' : followKind === 'commission' ? '确认本地验收' : '确认核对'} refresh={() => { followAction.setConfirming(false); setFollowKind(null) }} warning={warning}>
          <p>登记单：{registration.id} · 序列号：{registration.external_serial}</p>
          <p>云端：{cloudStateLabel[registration.cloud_state] ?? registration.cloud_state} · 本地：{localStateLabel[registration.local_state] ?? registration.local_state}</p>
          {device && <p>原设备：{originalName || '未命名'} · {originalSerial || device.id} · 转入 {options.data?.maintenance_place_name || '本单位维护位置'}</p>}
        </OperationConfirmation>
      </form>
    }
    return <>
      {storageError && <p className="notice" role="alert">本机无法保存原登记单编号；请记录登记单 {registration.id} 后继续核对。</p>}
      <div className="notice" role="status">
        <strong>原登记单 {registration.id} · {registration.external_serial}</strong>
        <p>云端：{cloudStateLabel[registration.cloud_state] ?? registration.cloud_state} · 本地：{localStateLabel[registration.local_state] ?? registration.local_state}{registration.device_id ? ` · 设备 ${registration.device_id}` : ''}</p>
        {registration.cloud_state === 'UNKNOWN' || registration.status === 'UNKNOWN'
          ? <p>云端结果未知：只能核对原单，不能再次提交开户。核对为只读查询。</p>
          : cloudDone
            ? <p>云端已成功，本地尚未完成：继续原单完成本地验收，不会再次调用云端新增。</p>
            : <p>原单尚未完成：继续原单提交云端或核对结果，不会另开新单。</p>}
      </div>
      {followAction.error != null && <ErrorNotice error={followAction.error}/>}
      <div className="identity-form-actions">
        {canResume && <Button type="button" variant="outline" disabled={busy} onClick={() => runFollow('resume')}>{followAction.busy && followKind === 'resume' ? '正在继续…' : '继续原单提交云端'}</Button>}
        {canReconcile && <Button type="button" variant="outline" disabled={busy} onClick={() => runFollow('reconcile')}>{followAction.busy && followKind === 'reconcile' ? '正在核对…' : '核对云端结果'}</Button>}
        {canCommission && <Button type="button" disabled={busy} onClick={() => runFollow('commission')}>{followAction.busy && followKind === 'commission' ? '正在本地验收…' : device ? '完成本地验收并转入维护备机' : '完成本地验收建档'}</Button>}
      </div>
    </>
  }

  const confirming = createAction.confirming
  const error = createAction.error
  const uncertain = uncertainError(error)
  const selectedPlace = places.find(place => place.id === placeId)

  return <Sheet open onOpenChange={open => { if (!open && !busy && !confirming) close() }}>
    <SheetContent className="review-sheet sm:max-w-xl">
      <SheetHeader className="review-header">
        <SheetTitle>{device ? '登记新机并转入维护备机' : '现场新增设备'}</SheetTitle>
        <SheetDescription>{device
          ? '从原设备的真实单位和安装点登记海康新机，完成后转入本单位维护位置作为可核对备机；不会直接替换原设备。'
          : '现场登记海康云新机并建立本地档案。草稿只保存在本机，联网后需手动核对提交；扫码不自动提交。'}</SheetDescription>
      </SheetHeader>
      <div className="review-body"><div className="form-stack" style={{ overflowWrap: 'anywhere' }}>
        {device && <div className="notice">
          <strong>原设备：{originalName || '未命名设备'} · {originalSerial || device.id}</strong>
          <p>{originalTenantName || targetTenantId || '单位未确认'} / {originalPlaceName || targetPlaceId || '安装点未确认'}{device.address || original?.address ? ` · ${device.address || original?.address}` : ''}</p>
          <p>新机登记完成后转入本单位维护位置，再由换机流程核对并接替原设备。</p>
        </div>}
        {pending ? pendingActions(pending) : pendingId ? (pendingError != null ? <ErrorNotice error={pendingError} retry={() => loadPending(pendingId, pendingTenantId || targetTenantId)}/> : <Loading/>) : pendingRequest ? <>
          <div className="notice" role="status">
            <strong>上次提交结果未确认 · {pendingRequest.serial}</strong>
            <p>已保留原请求编号，不会另开新单。请核对原请求；若云端已成功，将返回原登记单继续本地验收。</p>
          </div>
          {error != null && <ErrorNotice error={error}/>}
          {uncertain && <p role="alert">结果未确认，请先核对原请求。再次提交只会使用原请求编号。</p>}
          {storageError && <p className="notice" role="alert">本机无法保存原请求编号；请记录当前待核对信息，不要另开新单。</p>}
          <div className="identity-form-actions">
            <Button type="button" disabled={busy} onClick={replayOriginal}>{createAction.busy ? '正在核对原请求…' : '核对原请求'}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>关闭</Button>
          </div>
        </> : <form className="form-stack" onSubmit={submit}>
          {options.loading ? <Loading/> : <>
            {options.error != null && <ErrorNotice error={options.error} retry={options.refresh}/>}
            {targetChanged && <p role="alert">原设备归属、位置或版本已变化，请核实后清除原草稿再登记。</p>}
             {options.data && !cloudUnit && <p className="notice" role="alert">未配置统一海康云单位，不能发起云端新增。请联系管理员在「技术管理 → 海康云接入 → 连接配置」设置云单位。</p>}
             {options.data && !models.length && <p className="notice" role="alert">未配置可用的海康型号登记参数，不能发起云端新增。请联系管理员在「技术管理 → 海康云接入 → 连接配置」添加型号。</p>}
            {device && options.data?.maintenance_place_id === null && <p className="notice" role="alert">本单位维护位置未配置，不能转入维护备机。</p>}
            {confirming ? <div className="notice" data-field-registration-mode={device ? 'replace' : 'new'}>
              <strong>确认调用海康云新增并登记：{serial.trim()}</strong>
              {device ? <p>原设备编号：{originalSerial || device.id} · 新设备编号：{serial.trim()}</p> : <p>新设备编号：{serial.trim()}</p>}
              <p>归属单位：{device ? (originalTenantName || targetTenantId) : (unit?.name || tenantId || '未选择')} · {device ? (originalPlaceName || targetPlaceId) : (selectedPlace ? selectedPlace.name : '未选择位置')}</p>
              <p>海康云目标单位：{cloudUnit || '未配置'}</p>
              <p>型号与参数：{selectedModel ? modelSummary(selectedModel) : '未配置'}</p>
              {device && <p>登记后转入：{options.data?.maintenance_place_name || '本单位维护位置'}（不直接替换原设备）</p>}
              <p>本次确认授权海康云新增一次及本地登记；不代表设备已激活或现场验收。结果未知时只核对原单，不重复开户。</p>
            </div> : <>
              <div className="field"><label htmlFor="field-registration-serial">新设备编号</label><Input id="field-registration-serial" autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={reading || busy} value={serial} maxLength={64} onChange={event => changeSerial(event.target.value.trim())}/></div>
              {Barcode && <label className="field"><span><ScanBarcode size={18}/> {reading ? '识别中…' : '拍照识别条码或二维码'}</span><input type="file" accept="image/*" capture="environment" disabled={reading || busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void scan(file) }}/></label>}
              {warning && <p role="alert">{warning}</p>}
              {serial && !serialPattern.test(serial.trim()) && <p role="alert">设备编号须为1–64位安全ASCII字符。</p>}
              {device && serial.trim() === originalSerial && <p role="alert">新设备编号不能与原设备相同。</p>}
              <div className="field"><label htmlFor="field-registration-name">设备名称（可选，默认使用编号）</label><Input id="field-registration-name" autoComplete="off" maxLength={200} disabled={busy} value={name} onChange={event => { touch(); setName(event.target.value) }}/></div>
              <div className="field"><label htmlFor="field-registration-model">海康设备型号</label><select id="field-registration-model" className="native-select" disabled={busy || !models.length} value={selectedModel?.id ?? ''} onChange={event => changeModel(event.target.value)}>
                 {!selectedModel && <option value="" disabled>{models.length ? '请选择海康设备型号' : '未配置可用型号'}</option>}
                {models.map(item => <option key={item.id} value={item.id}>{modelSummary(item)}{item.is_default ? '（默认）' : ''}</option>)}
              </select>{selectedModel && <p className="muted-note">登记参数随型号带入：设备类型 {selectedModel.device_type} · 通信方式 {selectedModel.communication_type}。默认值仅用于预填，可在确认前改选。</p>}</div>
              {!device && <>
                <div className="field"><label htmlFor="field-registration-tenant">归属单位</label><select id="field-registration-tenant" className="native-select" disabled={busy || scope.loading} value={tenantId} onChange={event => changeTenant(event.target.value)}><option value="">请明确选择归属单位</option>{units.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>{scope.loading ? <p className="muted-note">正在读取本端授权范围…</p> : scope.error != null ? <ErrorNotice error={scope.error} retry={scope.refresh}/> : !units.length && <p className="muted-note">当前端没有可用的授权单位。</p>}</div>
                <div className="field"><label htmlFor="field-registration-place">实际安装位置</label><select id="field-registration-place" className="native-select" disabled={busy || !unit} value={placeId} onChange={event => { touch(); setPlaceId(event.target.value) }}><option value="">{unit ? '请选择实际安装位置' : '请先选择归属单位'}</option>{places.map(place => <option key={place.id} value={place.id}>{place.name}</option>)}</select></div>
                <div className="field"><label htmlFor="field-registration-address">安装地址（可选）</label><Input id="field-registration-address" autoComplete="off" maxLength={500} disabled={busy} value={address} onChange={event => { touch(); setAddress(event.target.value) }}/></div>
                <div className="field"><label>经纬度（可选，成对）</label><div className="inline-fields"><Input aria-label="纬度" inputMode="decimal" disabled={busy} value={latitude} onChange={event => { touch(); setLatitude(event.target.value) }}/><Input aria-label="经度" inputMode="decimal" disabled={busy} value={longitude} onChange={event => { touch(); setLongitude(event.target.value) }}/></div></div>
              </>}
              <div className="notice"><strong>云端目标</strong><p>海康云单位：{cloudUnit || '未配置（不能发起云端新增）'}</p><p>{device ? '登记完成后转入本单位维护位置，不直接替换原设备。' : '确认后调用海康云新增并建立本地档案；不代表设备已激活或现场验收。'}</p></div>
            </>}
            {storageError && <p className="notice" role="alert">本机无法保存草稿（浏览器存储不可用）；不能发起云端新增。</p>}
            {draftSavedAt && !confirming && <p className="muted-note" role="status">草稿已暂存于本机（{draftSavedAt}），尚未提交；联网后请手动核对提交。</p>}
            {error != null && <ErrorNotice error={error}/>}
            {uncertain && <p role="alert">结果未确认，请先核对原请求。再次提交只会使用原请求编号。</p>}
            {confirming ? <>
              <Button type="submit" disabled={busy}>{createAction.busy ? '正在提交…' : '确认云端新增并登记'}</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => { createAction.setConfirming(false); createAction.setError(undefined) }}>返回修改</Button>
            </> : <>
              <Button type="submit" disabled={reading || busy || !!targetChanged || !cloudUnit || !selectedModel}>{createAction.busy ? '正在提交…' : '核对并登记'}</Button>
              {draftSavedAt && <Button type="button" variant="outline" disabled={busy} onClick={clearDraft}>清除草稿</Button>}
            </>}
          </>}
        </form>}
      </div></div>
    </SheetContent>
  </Sheet>
}
