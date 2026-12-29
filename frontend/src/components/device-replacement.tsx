import { lazy, Suspense, useState } from 'react'
import { ScanBarcode } from 'lucide-react'
import { ApiError, request } from '@/lib/api'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { useMaintenanceOptions } from '@/lib/maintenance-options'
import { discardReplacementDraft, replacementFor, saveReplacementDraft, submitReplacement, useReplacementQueue, type ReplacementDraft, type ReplacementRequest, type ReplacementTarget } from '@/lib/replacement-intent'
import type { Device } from '@/lib/types'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet'
import { ErrorNotice, Loading } from './common'
import { useMutationAction } from './identity-common'
import { ReplacementAlarms } from './replacement-alarms'
import { installationApi, type SpareDevice } from './device-assignments'

const FieldRegistration = lazy(() => import('./field-registration').then(m => ({ default: m.FieldRegistration })))
type Detector = new () => { detect(image: ImageBitmap): Promise<{ rawValue: string }[]> }
const Barcode = (globalThis as typeof globalThis & { BarcodeDetector?: Detector }).BarcodeDetector
const validSerial = (serial: string) => /^[!-~]{1,64}$/.test(serial)

export function ReplacementQueue({ openDraft, saved }: { openDraft?: (id: string) => void; saved: (serial: string) => void }) {
  const items = useReplacementQueue()
  const action = useMutationAction()
  if (!items) return <p role="alert">本机换机记录不可读，请先核查浏览器存储与原请求。</p>
  if (!items.length) return null
  return <section aria-label="本机待核对换机" className="form-stack">
    <strong>本机待核对换机</strong>
    {items.map(item => <div className="installation-actions" key={item.deviceId}>
      <span>{item.oldSerial} → {item.serial} · {item.point?.address || '需核对原点'}</span>
      {'key' in item ? <Button disabled={action.busy} onClick={() => { if (window.confirm(`仅按原请求核对 ${item.oldSerial} → ${item.serial}。若此前未提交成功，将执行这次原点换机。继续？`)) void action.run((_, signal) => submitReplacement(item, signal, true), () => saved(item.serial)) }}>核对原请求</Button> : <>
        <Button onClick={() => openDraft?.(item.deviceId)}>打开换机草稿</Button>
        <Button variant="ghost" onClick={() => { if (window.confirm('仅删除本机未提交的换机草稿？')) { try { discardReplacementDraft(item) } catch (error) { action.setError(error) } } }}>删除草稿</Button>
      </>}
    </div>)}
    {action.error != null && <ErrorNotice error={action.error}/>}
  </section>
}

export function DeviceReplacement({ device, close, saved }: { device: Device; close: () => void; saved: (serial: string) => void }) {
  const tenantId = device.tenant_id, audience = useSession(s => s.audience)
  const [initial] = useState<ReturnType<typeof replacementFor> | undefined>(() => {
    try { return replacementFor(device.id) } catch { return undefined }
  })
  const [serial, setSerial] = useState(initial?.serial ?? '')
  const [reasonId, setReasonId] = useState(initial?.reasonId ?? '')
  const [note, setNote] = useState(initial?.note ?? '')
  const [reading, setReading] = useState(false)
  const [registration, setRegistration] = useState(false)
  const [noMatch, setNoMatch] = useState(false)
  const [checked, setChecked] = useState<{ intent: ReplacementRequest; spare: SpareDevice }>()
  const [pending, setPending] = useState(initial && 'key' in initial ? initial : null)
  const [notice, setNotice] = useState('')
  const action = useMutationAction()
  const options = useMaintenanceOptions('REPLACE')
  const reasons = options.data?.filter(item => item.enabled) ?? []
  const reason = reasonId ? reasons.find(item => item.id === reasonId) : reasons.find(item => item.is_default)
  const context = useResource(`replacement:${audience}:${tenantId}:${device.id}`, signal => request<ReplacementTarget>(`/${audience}/devices/${encodeURIComponent(device.id)}/assignment-context`, { tenantScoped: true, tenantId, signal }), !!tenantId && !pending)
  const point = context.data
  const serialValid = validSerial(serial) && serial !== device.device_eui
  const changed = initial && (initial.tenantId !== tenantId || initial.oldSerial !== device.device_eui || initial.expectedRevision !== device.revision || (initial.point && point && (initial.point.point_id !== point.point_id || initial.point.point_revision !== point.point_revision)))
  function draft(): ReplacementDraft {
    if (initial === undefined) throw new Error('本机换机记录不可读，不能覆盖原请求')
    if (changed) throw new Error('原设备或安装点已改变，请核实原草稿，不能直接提交')
    if (!tenantId || !device.device_eui || !Number.isSafeInteger(device.revision) || device.revision! < 0 || !serialValid) throw new Error('请核对设备归属、版本和完整编号')
    return { deviceId: device.id, tenantId, oldSerial: device.device_eui, serial, expectedRevision: device.revision!, reasonId: reason?.id ?? reasonId, note: note.trim(), point: point ?? initial?.point ?? null }
  }
  function changeSerial(value: string) { action.touch(); setSerial(value); setNoMatch(false); setNotice('') }
  function check() {
    let input: ReplacementDraft
    try { input = draft() } catch (error) { action.setError(error); return }
    if (!point?.point_id || !Number.isSafeInteger(point.point_revision) || point.point_revision < 0 || !(point.active_count > 0) || point.place_id !== device.place_id) { action.setError(new Error('原安装点未确认，请刷新设备后重试')); return }
    if (!reason) { action.setError(new Error('请重新选择有效的更换原因')); return }
    setNotice(''); setNoMatch(false)
    let spare: SpareDevice | undefined
    void action.run(async (_, signal) => {
      try { spare = await installationApi.spare(device.id, input.tenantId, serial, signal) }
      catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error }
    }, () => {
      if (!spare) { setNoMatch(true); return }
      setChecked({ spare, intent: { ...input, point, key: crypto.randomUUID(), reason: reason.name, reasonRevision: reason.revision, spareId: spare.id, spareRevision: spare.revision } })
    })
  }
  function submit(item: ReplacementRequest) {
    void action.run(async (_, signal) => {
      try { await submitReplacement(item, signal, !!pending) }
      catch (error) {
        if (!signal.aborted) {
          const stored = replacementFor(device.id)
          setPending(stored && 'key' in stored ? stored : null)
          setChecked(undefined)
        }
        throw error
      }
    }, () => saved(item.serial))
  }
  async function scan(file: File) {
    if (!Barcode) return
    setReading(true)
    let image: ImageBitmap | undefined
    try {
      image = await createImageBitmap(file)
      const codes = await new Barcode().detect(image)
      if (codes.length !== 1 || !validSerial(codes[0].rawValue)) throw new Error('请只拍摄一个清晰的设备编号，或手动输入。')
      changeSerial(codes[0].rawValue)
    } catch { changeSerial(''); action.setError(new Error('未识别出唯一有效编号，请重新拍照或手动输入。')) }
    finally { image?.close(); setReading(false) }
  }
  const intent = pending ?? checked?.intent
  const locked = action.busy || reading
  return <Sheet open onOpenChange={open => { if (!open && !action.busy) close() }}>
    <SheetContent className="review-sheet sm:max-w-xl">
      <SheetHeader className="review-header"><SheetTitle>更换设备</SheetTitle>
        <SheetDescription>同一安装点等量替换，原设备转入本单位归档。更改位置请另办换点。</SheetDescription>
      </SheetHeader>
      <div className="review-body"><div className="form-stack" style={{ overflowWrap: 'anywhere' }}>
        <strong>{device.name} · {device.model} · {device.device_eui}</strong>
        <p>{device.tenant_name || tenantId} / {device.place_name || device.place_id || '位置未设置'} / {intent?.point.address || point?.address || device.address}</p>
        {intent ? <>
          <div className="notice">
            <strong>已登记维护备机：{checked?.spare.name || intent.spareId} · {intent.serial}</strong>
            <p>原点 {intent.point.point_id} · {intent.point.locked ? '已锁定，仅原点替换' : '未锁定'} · 在用 {intent.point.active_count} 台不变</p>
            <p>更换原因：{intent.reason}{intent.note && ` · ${intent.note}`}</p>
            <p>备机沿用自身档案与型号，不继承旧机的绑定、屏蔽和复核。旧警仍需按原归属处理。</p>
          </div>
          {!pending && !action.busy && <ReplacementAlarms device={device}/>}
          {pending && <p role="alert">结果未确认。仅使用原请求核对，若此前未提交成功将执行原换机。</p>}
          <Button disabled={locked} onClick={() => submit(intent)}>{action.busy ? '正在核对…' : pending ? '核对原请求' : '确认更换'}</Button>
          {!pending && <Button variant="outline" disabled={locked} onClick={() => { setChecked(undefined); action.touch() }}>返回修改</Button>}
        </> : <>
          {context.error != null && <ErrorNotice error={context.error} retry={context.refresh}/>}
          {options.error != null && <ErrorNotice error={options.error} retry={options.refresh}/>}
          {changed && <p role="alert">原设备或安装点已变化，请核实草稿后重新办理。</p>}
          <label className="field">新设备编号<Input autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={locked} value={serial} maxLength={64} onChange={e => changeSerial(e.target.value.trim())}/></label>
          {Barcode && <label className="field"><span><ScanBarcode size={18}/> {reading ? '识别中…' : '拍照识别条码或二维码'}</span><input type="file" accept="image/*" capture="environment" disabled={locked} onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void scan(file) }}/></label>}
          <label className="field">更换原因<select className="native-select" disabled={locked} value={reason?.id ?? ''} onChange={event => { action.touch(); setReasonId(event.target.value) }}>
            <option value="" disabled>请选择有效原因</option>{reasons.map(item => <option key={item.id} value={item.id}>{item.name}{item.is_default ? '（默认）' : ''}</option>)}
          </select></label>
          <label className="field">附加备注（可选）<Input autoComplete="off" maxLength={900} disabled={locked} value={note} onChange={event => setNote(event.target.value)}/></label>
          {serial && !serialValid && <p role="alert">请输入与原编号不同的有效设备编号。</p>}
          {noMatch && <><p role="alert">未找到本单位可用维护备机。请核对编号。在用设备须先单独转入维护，归档设备须先恢复。</p>
            <Button variant="outline" disabled={locked} onClick={() => setRegistration(true)}>登记海康新机</Button></>}
          {audience === 'field' && <Button variant="outline" disabled={locked || !serialValid} onClick={() => { try { saveReplacementDraft(draft()); setNotice('已存本机，未提交换机、不占用备机。') } catch (error) { action.setError(error) } }}>保存换机草稿</Button>}
          <Button disabled={locked || !serialValid || context.loading || options.loading || !!changed} onClick={check}>{action.busy ? '正在核对备机…' : '核对更换信息'}</Button>
        </>}
        {notice && <p role="status">{notice}</p>}
        {action.error != null && <ErrorNotice error={action.error}/>}
        {registration && <Suspense fallback={<Loading/>}><FieldRegistration device={device} serial={serial} close={() => setRegistration(false)} saved={next => { setRegistration(false); changeSerial(next); context.refresh(); setNotice('新机已登记，尚未换机。请重新核对备机与原点。') }}/></Suspense>}
      </div></div>
    </SheetContent>
  </Sheet>
}
