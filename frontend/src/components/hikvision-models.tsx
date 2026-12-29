import { useState, type FormEvent } from 'react'
import { Alert, Button as AntButton, Card, Space, Tag, Typography, message } from 'antd'
import { hikvisionModelsApi, type HikvisionModel, type HikvisionModelInput } from '../lib/hikvision-config'
import { useResource } from '../lib/use-resource'
import { useSession } from '../lib/store'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { ErrorNotice } from './common'
import { useMutationAction } from './identity-common'

function optionalInteger(value: string, label: string): number | null {
  if (!value.trim()) return null
  if (!/^\d+$/.test(value.trim())) throw new Error(`${label}须填写正整数代码`)
  const parsed = Number(value.trim())
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`${label}须填写正整数代码`)
  return parsed
}
function requiredInteger(value: string, label: string): number {
  const parsed = optionalInteger(value, label)
  if (parsed === null) throw new Error(`${label}不能为空`)
  return parsed
}
function modelInput(form: { model: string; deviceType: string; communicationType: string; accessMode: string; producterId: string; productModelId: string; isDefault: boolean }): HikvisionModelInput {
  const model = form.model.trim()
  if (!model || model.length > 100) throw new Error('海康设备型号不能为空且不超过100字符')
  return {
    model,
    device_type: requiredInteger(form.deviceType, '设备类型代码'),
    communication_type: requiredInteger(form.communicationType, '通信方式代码'),
    access_mode: optionalInteger(form.accessMode, '接入方式代码'),
    producter_id: optionalInteger(form.producterId, '厂商ID'),
    product_model_id: optionalInteger(form.productModelId, '产品型号ID'),
    is_default: form.isDefault,
  }
}

const emptyForm = { model: '', deviceType: '', communicationType: '', accessMode: '', producterId: '', productModelId: '', isDefault: false }

/** Management configuration for verified Hikvision smoke-detector models and the default prefill. */
export function HikvisionModels() {
  const permissions = useSession(state => state.permissions)
  const canWrite = permissions.includes('integrations:write')
  const list = useResource('hikvision-models', signal => hikvisionModelsApi.list(signal))
  const [editing, setEditing] = useState<HikvisionModel | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const action = useMutationAction()
  const removeAction = useMutationAction()
  const [removing, setRemoving] = useState<HikvisionModel | null>(null)

  function startCreate() { setEditing(null); setCreating(true); setForm(emptyForm); action.touch() }
  function startEdit(item: HikvisionModel) {
    setCreating(false); setEditing(item)
    setForm({
      model: item.model, deviceType: String(item.device_type), communicationType: String(item.communication_type),
      accessMode: item.access_mode == null ? '' : String(item.access_mode),
      producterId: item.producter_id == null ? '' : String(item.producter_id),
      productModelId: item.product_model_id == null ? '' : String(item.product_model_id),
      isDefault: item.is_default,
    })
    action.touch()
  }
  function cancel() { setCreating(false); setEditing(null); action.touch() }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canWrite) { action.setError(new Error('当前账户没有海康配置写入权限')); return }
    let input: HikvisionModelInput
    try { input = modelInput(form) } catch (error) { action.setError(error); return }
    if (!action.confirming) { action.setError(undefined); action.setConfirming(true); return }
    void action.run(async (key, signal) => {
      if (editing) await hikvisionModelsApi.update(editing.id, { ...input, expected_revision: editing.revision }, key, signal)
      else await hikvisionModelsApi.create(input, key, signal)
    }, () => {
      action.setConfirming(false); setCreating(false); setEditing(null); list.refresh()
      message.success(editing ? '海康型号已更新' : '海康型号已新增')
    })
  }
  function setDefault(item: HikvisionModel) {
    if (!canWrite || action.busy) return
    void action.run((key, signal) => hikvisionModelsApi.update(item.id, {
      model: item.model, device_type: item.device_type, communication_type: item.communication_type,
      access_mode: item.access_mode, producter_id: item.producter_id, product_model_id: item.product_model_id,
      is_default: true, expected_revision: item.revision,
    }, key, signal), () => { list.refresh(); message.success('默认海康型号已更新；不会改动已登记设备或历史') })
  }
  function confirmRemove() {
    if (!removing || !canWrite) return
    void removeAction.run((key, signal) => hikvisionModelsApi.remove(removing.id, removing.revision, key, signal), () => {
      setRemoving(null); list.refresh(); message.success('海康型号已删除；不会改动已登记设备或历史')
    })
  }

  return <Card title="默认海康烟感型号" loading={list.loading}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Alert type="info" showIcon message="默认型号仅用于新增/换机时预填，不是设备身份依据；调整默认型号不改动已登记设备或历史记录。登记参数随型号带入，现场人员可在确认前改选。" />
      {!canWrite && <Alert type="warning" showIcon message="当前账户没有 integrations:write 权限，只能查看。" />}
      {list.error != null ? <ErrorNotice error={list.error} retry={list.refresh}/> : list.data && <>
        {!list.data.items.length && <Typography.Paragraph type="secondary">尚未配置海康型号登记参数；未配置时管理端和现场端都不能发起云端新增。</Typography.Paragraph>}
         {list.data.items.length > 1 && !list.data.default_id && <Typography.Paragraph type="secondary">未指定默认型号，新增或换机登记时需手动选择。</Typography.Paragraph>}
        {list.data.items.map(item => <div key={item.id} className="notice" data-hikvision-model={item.model}>
          <Space wrap>
            <strong>{item.model}</strong>
            {item.is_default && <Tag color="green">默认</Tag>}
            <span>设备类型 {item.device_type} · 通信方式 {item.communication_type}</span>
            {item.access_mode != null && <span>接入方式 {item.access_mode}</span>}
            {item.producter_id != null && <span>厂商ID {item.producter_id}</span>}
            {item.product_model_id != null && <span>产品型号ID {item.product_model_id}</span>}
            <span className="mono">revision {item.revision}</span>
          </Space>
          {canWrite && <Space wrap style={{ marginTop: 8 }}>
            {!item.is_default && <AntButton size="small" onClick={() => setDefault(item)} disabled={action.busy}>设为默认</AntButton>}
            <AntButton size="small" onClick={() => startEdit(item)} disabled={action.busy}>编辑</AntButton>
            <AntButton size="small" danger onClick={() => { removeAction.touch(); setRemoving(item) }} disabled={action.busy}>删除</AntButton>
          </Space>}
        </div>)}
        {canWrite && !creating && !editing && <Button type="button" variant="outline" onClick={startCreate}>新增海康型号</Button>}
      </>}
      {(creating || editing) && <form className="form-stack" onSubmit={submit}>
        <div className="field"><label htmlFor="hik-model-name">海康设备型号</label><Input id="hik-model-name" maxLength={100} value={form.model} onChange={event => { setForm({ ...form, model: event.target.value }); action.touch() }}/></div>
        <div className="field"><label htmlFor="hik-model-type">设备类型代码（官方字段）</label><Input id="hik-model-type" inputMode="numeric" value={form.deviceType} onChange={event => { setForm({ ...form, deviceType: event.target.value }); action.touch() }}/></div>
        <div className="field"><label htmlFor="hik-model-comm">通信方式代码（官方字段）</label><Input id="hik-model-comm" inputMode="numeric" value={form.communicationType} onChange={event => { setForm({ ...form, communicationType: event.target.value }); action.touch() }}/></div>
        <div className="field"><label htmlFor="hik-model-access">接入方式代码（可选）</label><Input id="hik-model-access" inputMode="numeric" value={form.accessMode} onChange={event => { setForm({ ...form, accessMode: event.target.value }); action.touch() }}/></div>
        <div className="field"><label htmlFor="hik-model-producer">厂商ID（可选）</label><Input id="hik-model-producer" inputMode="numeric" value={form.producterId} onChange={event => { setForm({ ...form, producterId: event.target.value }); action.touch() }}/></div>
        <div className="field"><label htmlFor="hik-model-product">产品型号ID（可选）</label><Input id="hik-model-product" inputMode="numeric" value={form.productModelId} onChange={event => { setForm({ ...form, productModelId: event.target.value }); action.touch() }}/></div>
        <label className="confirmation"><input type="checkbox" checked={form.isDefault} onChange={event => { setForm({ ...form, isDefault: event.target.checked }); action.touch() }}/>设为默认海康烟感型号</label>
        {action.error != null && <ErrorNotice error={action.error}/>}
        {action.confirming ? <div className="notice">
          <strong>二次确认 · {editing ? '更新' : '新增'}海康型号</strong>
          <p>型号：{form.model.trim()} · 设备类型 {form.deviceType} · 通信方式 {form.communicationType}{form.isDefault ? ' · 设为默认' : ''}</p>
          <p>只影响后续新增/换机的预填，不改动已登记设备或历史记录。</p>
          <div className="identity-form-actions">
            <Button type="button" variant="outline" disabled={action.busy} onClick={() => action.setConfirming(false)}>返回修改</Button>
            <Button type="submit" disabled={action.busy}>{action.busy ? '正在保存…' : '确认保存'}</Button>
          </div>
        </div> : <div className="identity-form-actions">
          <Button type="submit" disabled={action.busy}>{action.busy ? '正在保存…' : editing ? '保存修改' : '新增型号'}</Button>
          <Button type="button" variant="outline" disabled={action.busy} onClick={cancel}>取消</Button>
        </div>}
      </form>}
      {removing && <div className="notice" role="status">
        <strong>二次确认 · 删除海康型号 {removing.model}</strong>
        <p>删除后不能再用于新增/换机预填；不会改动已登记设备或历史记录。</p>
        {removeAction.error != null && <ErrorNotice error={removeAction.error}/>}
        <div className="identity-form-actions">
          <Button type="button" variant="outline" disabled={removeAction.busy} onClick={() => { setRemoving(null); removeAction.setError(undefined) }}>取消</Button>
          <Button type="button" disabled={removeAction.busy} onClick={confirmRemove}>{removeAction.busy ? '正在删除…' : '确认删除'}</Button>
        </div>
      </div>}
    </Space>
  </Card>
}
