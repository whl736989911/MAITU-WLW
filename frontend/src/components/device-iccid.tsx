import { useState } from 'react'
import { ApiError, request } from '@/lib/api'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { dateTime } from '@/lib/format'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet'
import { ErrorNotice } from './common'
import { useMutationAction } from './identity-common'

const path = '/management/embedded-sim-profiles/iccid'
const number = /^89[0-9]{17,18}$/
type Profile = {
  device_id: string; tenant_id: string; revision: number; iccid: string | null; source: 'MANUAL' | 'REPORTED' | null
  reported: string | null; observed_at: string | null; previous_device_id: string | null; previous_serial: string | null; previous_revision: number | null; blocked: boolean
}
function decode(raw: string, device: string, tenant: string): Profile {
  const row = JSON.parse(raw)
  if (!row || row.device_id !== device || row.tenant_id !== tenant || !Number.isSafeInteger(row.revision) || row.revision < 0 || typeof row.blocked !== 'boolean'
    || (row.iccid === null ? row.source !== null : typeof row.iccid !== 'string' || !['MANUAL', 'REPORTED'].includes(row.source))
    || (row.reported === null ? row.observed_at !== null : typeof row.reported !== 'string' || !number.test(row.reported) || !Number.isFinite(Date.parse(row.observed_at)))
    || (row.previous_device_id === null ? row.previous_revision !== null || row.previous_serial !== null
      : !row.previous_device_id || typeof row.previous_device_id !== 'string' || typeof row.previous_serial !== 'string' || !row.previous_serial.trim() || !Number.isSafeInteger(row.previous_revision)))
    throw new Error('卡号归属未确认')
  return row
}
export function EmbeddedSimField({ deviceId, tenantId, serial, unit }: { deviceId: string; tenantId: string; serial: string; unit: string }) {
  const canRead = useSession(s => s.audience === 'management' && s.permissions.includes('sim-embedded:read'))
  const canWrite = useSession(s => s.permissions.includes('sim-embedded:write'))
  const profile = useResource(`detail-sim:${tenantId}:${deviceId}`, signal => request<Profile>(
    `${path}?${new URLSearchParams({ device_id: deviceId })}`, { tenantScoped: true, tenantId, signal, decode: raw => decode(raw, deviceId, tenantId) },
  ), canRead)
  const [editing, setEditing] = useState<Profile>()
  if (!canRead) return null
  const row = profile.data
  const pending = row?.reported && row.reported !== row.iccid
  return <div><dt>ICCID</dt><dd>
    {profile.loading ? '查询中' : !row || profile.error != null ? <Button size="sm" variant="link" onClick={profile.refresh}>资料未确认，重试</Button> : <>
      <span className="mono">{row.iccid ?? '尚未登记'}</span>
      {row.source && <small className="block text-muted-foreground">{row.source === 'REPORTED' ? '设备上报' : '人工补录'}</small>}
      {pending && <p>待核实：<span className="mono block">{row.reported}</span></p>}
      {row.blocked ? <p>存在其他登记或更新的证据，暂不能更改。</p> : canWrite && (pending || !row.iccid) &&
        <Button type="button" size="sm" variant="link" onClick={() => setEditing(row)}>{pending ? '核实卡号' : '补录卡号'}</Button>}
    </>}
    {editing && <CardEditor row={editing} serial={serial} unit={unit} close={refresh => { setEditing(undefined); if (refresh) profile.refresh() }}/>}
  </dd></div>
}

function CardEditor({ row, serial, unit, close }: { row: Profile; serial: string; unit: string; close: (refresh: boolean) => void }) {
  const action = useMutationAction()
  const [value, setValue] = useState(row.reported ?? '')
  const uncertain = action.error != null && (!(action.error instanceof ApiError) || action.error.status < 400 || action.error.status >= 500)
  const submit = () => action.run(async (key, signal) => {
    const result = await request<Profile>(path, { tenantScoped: true, tenantId: row.tenant_id, method: 'POST', signal,
      headers: { 'Idempotency-Key': key }, body: JSON.stringify({ device_id: row.device_id, expected_revision: row.revision,
        action: row.reported ? 'ACCEPT' : 'SUPPLEMENT', iccid: value, previous_device_id: row.previous_device_id, previous_revision: row.previous_revision }),
      decode: raw => decode(raw, row.device_id, row.tenant_id) })
    if (result.iccid !== value || result.revision !== row.revision + 1) throw new Error('登记结果未确认')
  }, () => close(true))
  return <Sheet open onOpenChange={open => { if (!open && !action.busy) close(uncertain || action.conflict) }}>
    <SheetContent className="review-sheet sm:max-w-xl">
      <SheetHeader className="review-header"><SheetTitle>{row.reported ? '核实卡号' : '补录卡号'}</SheetTitle>
        <SheetDescription>{unit} · 设备 {serial}</SheetDescription></SheetHeader>
      <div className="review-body"><form className="form-stack" onSubmit={e => { e.preventDefault(); if (number.test(value) && !action.conflict) void submit() }}>
        {row.reported ? <>
          <p>已登记：{row.iccid ?? '无'}</p><p>设备实报：<strong>{value}</strong> · {dateTime(row.observed_at)}</p>
          {row.previous_device_id && <p className="notice">确认后将解除原设备 {row.previous_serial} 的卡号关联。</p>}
          <p>请核对现场卡号，确认后更新本设备登记，保留原记录。</p>
        </> : <label>ICCID（89 开头，19 或 20 位数字）<Input aria-label="补录 ICCID" required inputMode="numeric" maxLength={20} value={value}
          disabled={action.busy || uncertain || action.conflict} onChange={e => { setValue(e.target.value.trim()); action.touch() }}/></label>}
        {action.error != null && <ErrorNotice error={action.error}/>}
        {uncertain && <p role="alert">结果未确认，请先刷新核对。重试只会提交原请求。</p>}
        <div className="identity-form-actions"><Button type="button" variant="outline" disabled={action.busy} onClick={() => close(uncertain || action.conflict)}>{uncertain || action.conflict ? '刷新核对' : '取消'}</Button>
          <Button type="submit" disabled={action.busy || action.conflict || !number.test(value)}>{uncertain ? '重试原请求' : row.reported ? '确认使用实报卡号' : '保存卡号'}</Button></div>
      </form></div>
    </SheetContent>
  </Sheet>
}
