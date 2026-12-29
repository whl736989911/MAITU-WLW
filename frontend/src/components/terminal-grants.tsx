import { useState, type FormEvent } from 'react'
import { request } from '@/lib/api'
import { useSession } from '@/lib/store'
import type { ManagedUser } from '@/lib/types'
import { useResource } from '@/lib/use-resource'
import { Button } from './ui/button'
import { ErrorNotice, Loading } from './common'
import { OperationConfirmation, useMutationAction } from './identity-common'
import { TargetUnitSelect } from './asset-picker'
import { DeviceScopePicker, PlaceSubtreePicker } from './device-scope-picker'

const labels = { customer: '用户端', field: 'H5 维护端', admin: '超级管理员交接' }
type Terminal = keyof typeof labels
type Grant = { role: string; tenant_ids: string[]; place_ids: string[]; device_ids: string[]; permissions?: string[]; revision: number }
type Status = { enabled: boolean; can_manage: boolean; revision: number }
type Props = { target: ManagedUser; reload: () => void }
const specialPermissions = [
  { key: 'installation:maintenance', label: '额外浏览本单位维护库' },
  { key: 'installation:archive', label: '额外浏览本单位归档库' },
] as const
const fieldRoles = [
  { key: 'FIELD_READER', label: '只读查机' },
  { key: 'FIELD_OPERATOR', label: '现场维护、换机与维护记录写入' },
] as const

export function TerminalGrants({ target, reload }: Props) {
  const [tab, setTab] = useState<Terminal>()
  const path = `/management/platform-users/${encodeURIComponent(target.id)}/${tab === 'admin' ? 'super-admin' : `terminals/${tab}`}`
  const state = useResource(path, signal => request<Grant | Status>(path, { signal }), !!tab)
  return <section className="field permission-field"><h3>其他登录端与身份</h3>
    <p>每端独立授权，不继承管理端设备。切换前请先完成或取消本次操作。</p>
    {!tab ? <div className="filter-row">{(Object.keys(labels) as Terminal[]).map(key => <Button type="button" variant="outline" key={key} onClick={() => setTab(key)}>{labels[key]}</Button>)}</div>
      : state.loading ? <Loading/> : state.error != null ? <><ErrorNotice error={state.error} retry={state.refresh}/><Button type="button" onClick={() => setTab(undefined)}>返回选择</Button></>
      : state.data && <GrantEditor target={target} reload={reload} tab={tab} path={path} initial={state.data} cancel={() => setTab(undefined)}/>}
  </section>
}

function GrantEditor({ target, tab, path, initial, cancel, reload }: Props & { tab: Terminal; path: string; initial: Grant | Status; cancel: () => void }) {
  const permissions = useSession(s => s.permissions)
  const action = useMutationAction()
  const grant = 'role' in initial ? initial : null
  const [enabled, setEnabled] = useState(grant ? grant.role !== 'NONE' : !target.is_protected)
  const [units, setUnits] = useState(grant?.tenant_ids ?? [])
  const [places, setPlaces] = useState(grant?.place_ids ?? [])
  const [devices, setDevices] = useState(grant?.device_ids ?? [])
  const [selectedRole, setSelectedRole] = useState(grant && grant.role !== 'NONE' ? grant.role : 'FIELD_READER')
  const [extraPermissions, setExtraPermissions] = useState<string[]>(grant?.permissions ?? [])
  const [unit, setUnit] = useState('')
  const [reason, setReason] = useState('')
  const allowed = 'can_manage' in initial ? initial.can_manage : ['platform-users:assign-roles','platform-users:assign-scope','device:read'].every(key => permissions.includes(key))
  const operatorAllowed = ['device:write','maintenance:read','maintenance:write'].every(key => permissions.includes(key))
  const role = !enabled ? 'NONE' : tab === 'field' ? selectedRole : 'CUSTOMER_READER'
  const body = { expected_revision: initial.revision, reason: reason.trim(), ...(grant ? { role, tenant_ids: enabled ? units : [], place_ids: enabled ? places : [], device_ids: enabled ? devices : [], permissions: enabled && tab === 'field' ? extraPermissions : [] } : { enabled }) }
  const scopeSummary = `全单位：${units.join('、') || '无'}；动态位置：${places.join('、') || '无'}；固定设备：${devices.join('、') || '无'}。`
  const browseSummary = extraPermissions.length ? `额外浏览：${specialPermissions.filter(item => extraPermissions.includes(item.key)).map(item => item.label).join('、')}。` : '未开放维护库或归档库浏览。'
  const summary = grant ? enabled ? `${tab === 'field' && role === 'FIELD_OPERATOR' ? '现场维护与换机写入' : '只读查机'}。${scopeSummary}${tab === 'field' ? browseSummary : ''}` : '撤销此端全部授权和会话。'
    : enabled ? '替换现有管理端权限及范围，授予全部管理权限及全单位设备。' : '清除超级管理员身份及管理端全部权限、范围和会话。'
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!allowed || !body.reason || (role === 'FIELD_OPERATOR' && !operatorAllowed)) return
    if (!action.confirming) { action.setConfirming(true); return }
    void action.run(async (key, signal) => {
      const saved = await request<Grant | Status>(path, { method: 'PUT', headers: { 'Idempotency-Key': key }, signal, body: JSON.stringify(body) })
      if (saved?.revision !== initial.revision + 1 || ('role' in saved ? saved.role !== role : saved.enabled !== enabled)) throw new Error('授权结果未确认，请重新读取后核对')
    }, reload)
  }
  return <form className="form-stack" onSubmit={submit}>
    <strong>{labels[tab]} · {target.username}</strong>
    {initial.revision !== target.revision ? <Button type="button" onClick={reload}>账号版本已变化，刷新后重新打开</Button> : action.confirming ?
      <OperationConfirmation action={action} title={`核对${labels[tab]} · ${target.username}`} submitLabel="确认变更" refresh={reload} warning="仅影响本次指定端，其他端授权不变。"><p>{summary}</p><p>理由：{reason}</p></OperationConfirmation> : <>
      <fieldset className="form-stack" disabled={!allowed} onChange={action.touch}>
        {grant && <label><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> 允许登录{tab === 'field' ? '并办理现场业务' : '并只读查机'}</label>}
        {grant && enabled && tab === 'field' && <label className="field">现场角色<select className="select-control" aria-label="现场角色" value={selectedRole} onChange={e => setSelectedRole(e.target.value)}>
          {fieldRoles.map(item => <option key={item.key} value={item.key} disabled={item.key === 'FIELD_OPERATOR' && !operatorAllowed}>{item.label}</option>)}
        </select></label>}
        {grant && enabled && <>
          <TargetUnitSelect audience="management" permissions={permissions} value={unit} onChange={setUnit}/>
          {unit && <><label><input type="checkbox" checked={units.includes(unit)} onChange={e => setUnits(e.target.checked ? [...units, unit] : units.filter(id => id !== unit))}/> 全单位（含未来设备）</label>
            <PlaceSubtreePicker key={`place-${unit}`} tenantId={unit} value={places} onChange={setPlaces}/>
            <DeviceScopePicker key={unit} tenantId={unit} value={devices} onChange={setDevices}/></>}
          {units.map(id => <Button type="button" key={id} variant="outline" onClick={() => { setUnits(units.filter(x => x !== id)); action.touch() }}>移除全单位授权 · {id}</Button>)}
        </>}
        {grant && enabled && tab === 'field' && <fieldset className="form-stack"><legend>特殊位置整库浏览（独立授权，不随角色赠送）</legend>
          {specialPermissions.map(item => <label key={item.key}><input type="checkbox" checked={extraPermissions.includes(item.key)} disabled={!permissions.includes(item.key)} onChange={e => setExtraPermissions(e.target.checked ? [...extraPermissions, item.key] : extraPermissions.filter(key => key !== item.key))}/> {item.label}</label>)}
          <p className="muted-note">两张库互不联动；换机按完整编号选用备机不要求开启此两项。</p>
        </fieldset>}
        {allowed && <><p>{summary}</p><label className="field">变更理由<input className="select-control" value={reason} required maxLength={1000} onChange={e => setReason(e.target.value)}/></label></>}
      </fieldset>
      <div className="filter-row"><Button type="button" variant="outline" onClick={cancel}>返回选择</Button>{allowed && <Button type="submit" disabled={!reason.trim()}>核对变更</Button>}</div>
    </>}
  </form>
}
