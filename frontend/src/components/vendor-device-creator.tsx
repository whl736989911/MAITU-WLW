import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { scopeTargetTenantId } from '@/lib/operation-target'
import { api } from '@/lib/api'
import { RegistrationPointPicker, pointFields, type RegistrationPoint } from './registration-point'
import { placePath } from '@/lib/place-tree'
import type { Device, ScopeUnit } from '@/lib/types'
import { vendorDevicesApi, type CreateVendorDeviceBody, type LegacyRealtimeProfile, type VendorDeviceSource } from '@/lib/vendor-devices'
import { hikvisionRegistrationApi } from '@/lib/hikvision-config'
import type { CreateRegistrationBody, RegistrationDetail } from '@/lib/device-registrations'
import { VendorDeviceImporter } from '@/components/vendor-device-importer'
import { LegacyProfilePicker } from '@/components/vendor-device-profile-picker'
import { useMutationAction, OperationConfirmation } from '@/components/identity-common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ErrorNotice, Loading } from '@/components/common'

export function VendorDeviceCreator({ onCreated, onPending, onBatchCreated, initialMode = 'manual' }: {
  onCreated: (device: Device) => void
  onPending: (detail: RegistrationDetail) => void
  onBatchCreated: (devices: Device[]) => void
  initialMode?: 'manual' | 'import'
}) {
  const session = useSession()
  const scopeTenantIds = useSession(s => s.scopeTenantIds), scopePlaceIds = useSession(s => s.scopePlaceIds)
  const [mode, setMode] = useState<'manual' | 'import'>(initialMode)
  const [source, setSource] = useState<VendorDeviceSource>('LEGACY_REALTIME')
  const [tenantId, setTenantId] = useState('')
  const [name, setName] = useState(''), [serial, setSerial] = useState(''), [address, setAddress] = useState('')
  const [placeId, setPlaceId] = useState(''), [profile, setProfile] = useState<LegacyRealtimeProfile | null>(null), [upstreamId, setUpstreamId] = useState('')
  const [modelId, setModelId] = useState(''), [verificationCode, setVerificationCode] = useState('')
  const hikOptions = useResource('hikvision-registration-options', signal => hikvisionRegistrationApi.options(undefined, signal), source === 'HIKVISION_FIRECLOUD')
  const hikModels = hikOptions.data?.models ?? []
  const selectedModel = hikModels.find(item => item.id === modelId) ?? hikOptions.data?.default_model ?? null
  const cloudUnit = hikOptions.data?.vendor_unit_id ?? ''
  useEffect(() => {
    const data = hikOptions.data
    if (!data) return
    if (!modelId) { const fallback = data.default_model ?? (data.models.length === 1 ? data.models[0] : null); if (fallback) setModelId(fallback.id) }
    else if (data.default_model && modelId !== data.default_model.id && !data.models.some(item => item.id === modelId)) setModelId(data.default_model.id)
  }, [hikOptions.data, modelId])
  const created = useRef<Device | null>(null)
  const registration = useRef<RegistrationDetail | null>(null), hikvisionDevice = useRef<Device | null>(null), deviceReadError = useRef<unknown>(undefined)
  const action = useMutationAction()
  const [point, setPoint] = useState<RegistrationPoint>()
  const writable = session.audience === 'management' && session.permissions.includes('device:write')
  const units = useResource('vendor-device-creator-scope', signal => api.scopeTree(signal), writable)
  const unit = units.data?.find((item: ScopeUnit) => item.id === tenantId)
  const initialScope = useRef({ tenantIds: [...scopeTenantIds], placeIds: [...scopePlaceIds] })
  const targetPrefilled = useRef(false)
  useEffect(() => {
    if (targetPrefilled.current || !units.data) return
    targetPrefilled.current = true
    setTenantId(scopeTargetTenantId(units.data, initialScope.current.tenantIds, initialScope.current.placeIds) ?? '')
  }, [units.data])

  function changeSource(next: VendorDeviceSource) {
    if (next === source) return
    if (point) { setPoint(undefined); setAddress('') } setSource(next); setProfile(null); setUpstreamId(''); setVerificationCode(''); setModelId(''); action.touch()
  }
  function changeTenant(value: string) { setTenantId(value); if (point) { setPoint(undefined); setAddress('') } setPlaceId(''); action.touch() }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!writable) { action.setError(new Error('当前账户没有设备新增权限')); return }
    if (!tenantId) { action.setError(new Error('请明确选择目标单位')); return }
    if (!unit?.places.some(place => place.id === placeId)) { action.setError(new Error('请从目标单位位置树中选择实际位置')); return }
    if (name.trim().length > 200) { action.setError(new Error('设备名称不超过200字符')); return }
    if (!/^[\x21-\x7e]{1,64}$/.test(serial.trim())) { action.setError(new Error('EUI/SN需为1–64位安全ASCII字符')); return }
    if (address.length > 500) { action.setError(new Error('地址不能超过500字符')); return }
    if (source === 'LEGACY_REALTIME' && !profile) { action.setError(new Error('请选择当前目录中已有的设备型号/协议定义')); return }
    if (source === 'LEGACY_REALTIME' && upstreamId.trim().length > 128) { action.setError(new Error('上报标识不能超过128字符')); return }
    if (source === 'HIKVISION_FIRECLOUD' && !session.permissions.includes('integrations:write')) { action.setError(new Error('海康云新增需要设备管理和云接入管理权限')); return }
    if (source === 'HIKVISION_FIRECLOUD' && hikOptions.loading) { action.setError(new Error('正在读取海康登记选项，请稍候')); return }
    if (source === 'HIKVISION_FIRECLOUD' && hikOptions.error != null) { action.setError(new Error('海康登记选项未确认，请刷新后重试')); return }
    if (source === 'HIKVISION_FIRECLOUD' && !cloudUnit) { action.setError(new Error('未配置统一海康云单位，不能发起云端新增')); return }
     if (source === 'HIKVISION_FIRECLOUD' && !selectedModel) { action.setError(new Error(hikModels.length ? '请选择海康设备型号' : '未配置可用的海康型号登记参数，不能发起云端新增')); return }
    if (source === 'HIKVISION_FIRECLOUD' && verificationCode.length > 200) { action.setError(new Error('校验码不能超过200字符')); return }
    let body: CreateVendorDeviceBody | CreateRegistrationBody
    try {
      body = source === 'LEGACY_REALTIME'
        ? { source, ...pointFields(point), name: name.trim() || serial.trim(), serial: serial.trim(), place_id: placeId, ...(address.trim() ? { address: address.trim() } : {}), legacy_profile_id: profile!.id, ...(upstreamId.trim() ? { upstream_device_id: upstreamId.trim() } : {}) }
        : {
          mode: 'NEW_VENDOR', driver_key: 'HIKVISION_FIRECLOUD', external_serial: serial.trim(), device_name: name.trim() || serial.trim(), device_model: selectedModel!.model,
          device_type: selectedModel!.device_type, communication_type: selectedModel!.communication_type,
          ...(selectedModel!.access_mode != null ? { access_mode: selectedModel!.access_mode } : {}),
          ...(selectedModel!.producter_id != null ? { producter_id: selectedModel!.producter_id } : {}),
          ...(selectedModel!.product_model_id != null ? { product_model_id: selectedModel!.product_model_id } : {}),
          vendor_unit_id: cloudUnit, ...(verificationCode ? { verification_code: verificationCode } : {}),
          ...(address.trim() ? { location: address.trim() } : {}), tenant_id: tenantId, place_id: placeId,
        }
    } catch (error) { action.setError(error instanceof Error ? error : new Error('官方字段无效')); return }
    if ((source === 'HIKVISION_FIRECLOUD' || (point && point.active_count > 0)) && !action.confirming) { action.setError(undefined); action.setConfirming(true); return }
    created.current = null; registration.current = null; hikvisionDevice.current = null; deviceReadError.current = undefined
    void action.run(async (key, signal) => {
      if (source === 'LEGACY_REALTIME') created.current = await vendorDevicesApi.create(body as CreateVendorDeviceBody, key, tenantId, signal)
      else {
        registration.current = await hikvisionRegistrationApi.create(body as CreateRegistrationBody, key, tenantId, signal)
        const current = registration.current
        if (current.registration.status === 'COMMISSIONED' && current.registration.device_id) {
          try { hikvisionDevice.current = await api.device(current.registration.device_id, signal, tenantId) }
          catch (error) { deviceReadError.current = error }
        }
      }
    }, () => {
      if (created.current) { onCreated(created.current); return }
      const detail = registration.current
      if (!detail) return
      if (hikvisionDevice.current) { onCreated(hikvisionDevice.current); return }
      if (deviceReadError.current) action.setError(deviceReadError.current instanceof Error ? deviceReadError.current : new Error('已建档设备详情暂不可读取；登记仍保留在待完成接入中'))
      onPending(detail)
    })
  }

  if (!writable) return <ErrorNotice error={new Error('此入口仅向具备 device:write 权限的管理账户开放')}/>
  const selectedPlace = unit?.places.find(place => place.id === placeId)
  const missingRequired = [
    !tenantId && '归属单位', mode === 'manual' && !placeId && '实际位置', mode === 'manual' && !serial.trim() && '设备序列号 / EUI',
    mode === 'manual' && source === 'LEGACY_REALTIME' && !profile && '设备型号',
    mode === 'manual' && source === 'HIKVISION_FIRECLOUD' && !cloudUnit && '统一海康云单位配置',
     mode === 'manual' && source === 'HIKVISION_FIRECLOUD' && !selectedModel && '海康设备型号',
  ].filter(Boolean)
  return <>
    <header className="review-header"><div className="eyebrow">DIRECT DEVICE CREATION · 设备直连新增</div><h2>新增设备</h2><p>{mode === 'import' ? '旧烟感 Excel 可在表内选单位、位置和型号。海康模板只关联已发现的设备。' : '本平台填写设备资料并确定单位、位置。旧烟感通过网关或运营商直接向本平台上报；海康烟感先在海康云新增，再保存本地资产。建档不表示设备已上线或完成现场验收。'}</p></header>
    <div className="review-body">
      {mode === 'manual' && <section className="form-stack" aria-label="本次目标单位与实际位置">
        <div className="field"><Label htmlFor="vendor-device-tenant">归属单位</Label><select id="vendor-device-tenant" className="native-select" value={tenantId} onChange={event => changeTenant(event.target.value)} disabled={units.loading || units.error != null || action.busy || action.confirming}><option value="">请明确选择目标单位</option>{(units.data ?? []).map((item: ScopeUnit) => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}</select>{units.error != null && <ErrorNotice error={units.error} retry={units.refresh}/>}<p className="muted-note">当前单位/位置筛选不会自动成为写入目标；本次新增以此处选择为准。</p></div>
        <div className="field"><Label htmlFor="vendor-device-place">实际位置</Label><select id="vendor-device-place" className="native-select" value={placeId} onChange={event => { if (point) { setPoint(undefined); setAddress('') } setPlaceId(event.target.value); action.touch() }} disabled={!unit || units.loading || units.error != null || action.busy || action.confirming}><option value="">{unit ? '请选择目标单位中的实际位置' : '请先选择归属单位'}</option>{(unit?.places ?? []).map(place => <option key={place.id} value={place.id}>{placePath(place, unit!.places)}</option>)}</select>{unit && !unit.places.length && <p className="muted-note">该单位暂无可选位置，请先维护真实位置。</p>}</div>
      </section>}
      <div className="identity-row-actions" role="group" aria-label="设备资料录入方式">
        <Button type="button" variant={mode === 'manual' ? 'default' : 'outline'} disabled={action.busy || action.confirming} onClick={() => { action.setError(undefined); setMode('manual') }}>单台新增</Button>
        <Button type="button" variant={mode === 'import' ? 'default' : 'outline'} disabled={action.busy || action.confirming} onClick={() => { action.setError(undefined); setMode('import') }}>批量导入 / 已有设备关联</Button>
      </div>
      {mode === 'import' ? <>{units.error != null && <ErrorNotice error={units.error} retry={units.refresh}/>}<VendorDeviceImporter units={units.data ?? []} onImported={onBatchCreated}/></> : <form className="form-stack" onSubmit={submit}>
        {!action.confirming ? <fieldset className="form-stack" disabled={action.busy}>
          <div className="field"><Label htmlFor="vendor-device-source">新增方式</Label><select id="vendor-device-source" className="native-select" value={source} onChange={event => changeSource(event.target.value as VendorDeviceSource)}><option value="LEGACY_REALTIME">旧烟感直连本平台</option><option value="HIKVISION_FIRECLOUD" disabled={!session.permissions.includes('integrations:write')}>海康云烟感新增（调用海康云）</option></select></div>
          <div className="field"><Label htmlFor="vendor-device-name">设备名称</Label><Input id="vendor-device-name" placeholder={serial || '默认使用设备编号'} maxLength={200} value={name} onChange={event => { setName(event.target.value); action.touch() }}/></div>
          <div className="field"><Label htmlFor="vendor-device-serial">设备序列号 / EUI</Label><Input id="vendor-device-serial" required maxLength={64} autoComplete="off" value={serial} onChange={event => { setSerial(event.target.value); action.touch() }}/><p className="muted-note">按设备真实EUI或序列号填写；不会推测或自动生成云端标识。</p></div>
          <div className="field"><Label htmlFor="vendor-device-address">安装位置（可选）</Label><Input id="vendor-device-address" maxLength={500} readOnly={!!point} value={address} onChange={event => { setAddress(event.target.value); action.touch() }}/></div>
          {source === 'LEGACY_REALTIME' && tenantId && placeId && <RegistrationPointPicker key={JSON.stringify([tenantId, placeId])} tenant={tenantId} place={placeId} value={point} choose={value => { setPoint(value); setAddress(value?.address ?? ''); action.touch() }}/>}
          {source === 'LEGACY_REALTIME' && <section className="form-stack" aria-label="旧烟感本地直连配置">
            <details className="form-stack"><summary>直连接入说明</summary><p className="muted-note">网关、MQTT或运营商回调须直接向本平台上报，不调用旧业务平台。建档不会自动改写网络配置；鉴权HTTP入口为 <code>/api/notify/v1/&#123;接入token&#125;/&#123;协议类型&#125;/telemetry</code>，需由接入管理员配置。</p></details>
            <LegacyProfilePicker value={profile} onChange={value => { setProfile(value); action.touch() }} note="只需在此选择一次设备型号，上方搜索框可以留空。"/>
            <div className="field"><Label htmlFor="vendor-device-upstream-id">本平台上报别名（可选）</Label><Input id="vendor-device-upstream-id" maxLength={128} value={upstreamId} onChange={event => { setUpstreamId(event.target.value); action.touch() }} placeholder="仅当上报标识与设备序列号不同时填写"/></div>
          </section>}
          {source === 'HIKVISION_FIRECLOUD' && <section className="form-stack" aria-label="海康云开户字段">
            <p className="notice">一次确认将调用海康云新增设备，再保存本地资产/登记。统一云单位和默认型号由管理端配置自动带入；未配置或无法确认时不能发起云端新增。未知结果会保留登记，不能盲目重试。</p>
            {hikOptions.loading ? <Loading/> : hikOptions.error != null ? <ErrorNotice error={hikOptions.error} retry={hikOptions.refresh}/> : <>
               {!cloudUnit && <p className="notice" role="alert">未配置统一海康云单位，不能发起云端新增。请先在「技术管理 → 海康云接入 → 连接配置」设置云单位。</p>}
               {!hikModels.length && <p className="notice" role="alert">未配置可用的海康型号登记参数，不能发起云端新增。请先在「技术管理 → 海康云接入 → 连接配置」添加型号。</p>}
              <div className="field"><Label htmlFor="hik-vendor-unit">海康云目标单位（统一配置）</Label><Input id="hik-vendor-unit" readOnly value={cloudUnit || '未配置'}/><p className="muted-note">所有海康设备统一登记在该云端单位下，不按本地单位分别映射；现场人员无需逐台填写。</p></div>
               <div className="field"><Label htmlFor="hik-device-model">海康设备型号</Label><select id="hik-device-model" className="native-select" required value={selectedModel?.id ?? ''} onChange={event => { setModelId(event.target.value); action.touch() }} disabled={!hikModels.length}>
                 {!selectedModel && <option value="" disabled>{hikModels.length ? '请选择海康设备型号' : '未配置可用型号'}</option>}
                 {hikModels.map(item => <option key={item.id} value={item.id}>{item.model} · 设备类型 {item.device_type} · 通信方式 {item.communication_type}{item.is_default ? '（默认）' : ''}</option>)}
               </select><p className="muted-note">默认型号仅用于预填，确认前可改选；登记参数随型号带入，不沿用旧机型号。</p></div>
              {selectedModel && <p className="muted-note">当前登记参数：设备类型 {selectedModel.device_type} · 通信方式 {selectedModel.communication_type}{selectedModel.access_mode != null ? ` · 接入方式 ${selectedModel.access_mode}` : ''}{selectedModel.producter_id != null ? ` · 厂商ID ${selectedModel.producter_id}` : ''}{selectedModel.product_model_id != null ? ` · 产品型号ID ${selectedModel.product_model_id}` : ''}</p>}
              <div className="field"><Label htmlFor="hik-verification-code">海康校验码（可选）</Label><Input id="hik-verification-code" type="password" maxLength={200} autoComplete="new-password" value={verificationCode} onChange={event => { setVerificationCode(event.target.value); action.touch() }}/><p className="muted-note">敏感字段仅提交保存，不在响应中回传。</p></div>
            </>}
          </section>}
          {action.error != null && <ErrorNotice error={action.error}/>}
          {missingRequired.length > 0 && <p id="vendor-device-required" className="muted-note" role="status" aria-live="polite">尚未完成：{missingRequired.join('、')}。点击{source === 'HIKVISION_FIRECLOUD' ? '核对' : '保存'}可定位必填项。</p>}
          <Button type="submit" disabled={action.busy} aria-describedby={missingRequired.length ? 'vendor-device-required' : undefined}>{action.busy ? '正在提交…' : source === 'HIKVISION_FIRECLOUD' ? '核对新增设备' : '保存设备'}</Button>
        </fieldset> : point ? <OperationConfirmation action={action} title="确认在此安装点增装" submitLabel="确认增装" refresh={() => action.setConfirming(false)} warning="原设备继续在用，本次新增不会替换原设备。"><p>{unit?.name} · {point.address} · 已有 {point.active_count} 台</p><p>点位编号：{point.id}</p><p>新设备：{serial}</p></OperationConfirmation> : <OperationConfirmation action={action} title="确认调用海康云新增并保存本地登记" submitLabel="确认新增" refresh={() => action.setConfirming(false)} warning="本次确认授权海康云新增及本地资产/登记保存，不代表设备已激活或现场已验收。未知结果请进入待完成接入核对，不要再次提交。">
          <p>方式：海康云开户并保存本地资产</p><p>设备：{name.trim() || serial.trim()} · {serial.trim()}</p><p>归属单位：{unit?.name ?? tenantId} · 位置：{selectedPlace ? placePath(selectedPlace, unit!.places) : placeId}</p><p>地址：{address.trim() || '未填写'}</p><p>海康设备型号：{selectedModel?.model || '未配置'} · 官方设备类型/通信代码：{selectedModel?.device_type ?? '未配置'} / {selectedModel?.communication_type ?? '未配置'} · 云单位：{cloudUnit || '未配置'}</p>
        </OperationConfirmation>}
      </form>}
    </div>
  </>
}
