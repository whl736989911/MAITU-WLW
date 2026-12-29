import { useEffect, useState, type FormEvent } from 'react'
import { Alert, Button as AntButton, Card, Space, Tag, message } from 'antd'
import { hikvisionRegistrationConfigApi } from '../lib/hikvision-config'
import { useResource } from '../lib/use-resource'
import { useSession } from '../lib/store'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { ErrorNotice, Loading } from './common'
import { useMutationAction } from './identity-common'
import { HikvisionModels } from './hikvision-models'

/** Unified Hikvision cloud unit shared by management and field registration. */
export function HikvisionRegistrationConfig() {
  const permissions = useSession(state => state.permissions)
  const canWrite = permissions.includes('integrations:write')
  const config = useResource('hikvision-registration-config', signal => hikvisionRegistrationConfigApi.get(signal))
  const [vendorUnitId, setVendorUnitId] = useState('')
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null)
  const action = useMutationAction()
  useEffect(() => {
    if (!config.data || config.data.revision === loadedRevision) return
    setVendorUnitId(config.data.vendor_unit_id ?? '')
    setLoadedRevision(config.data.revision)
  }, [config.data, loadedRevision])
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canWrite) { action.setError(new Error('当前账户没有 integrations:write 权限')); return }
    if (!config.data) { action.setError(new Error('统一云单位配置未确认，请刷新后重试')); return }
    const value = vendorUnitId.trim()
    if (value.length > 64) { action.setError(new Error('统一海康云单位标识不能超过64字符')); return }
    if (!action.confirming) { action.setError(undefined); action.setConfirming(true); return }
    void action.run((key, signal) => hikvisionRegistrationConfigApi.save({ expected_revision: config.data!.revision, vendor_unit_id: value || null }, key, signal), () => {
      action.setConfirming(false); config.refresh(); message.success('统一海康云单位已保存')
    })
  }
  return <Card title="统一海康云单位与默认型号">
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Alert type="info" showIcon message="所有海康设备统一登记在同一个海康云单位下，不按本地单位分别映射；管理端和现场端新增/换机自动带入。未配置或无法确认云端目标时不得发起云端新增。共用云端单位不扩大本地授权范围。" />
      {config.loading ? <Loading/> : config.error != null ? <ErrorNotice error={config.error} retry={config.refresh}/> : config.data && <>
        <Space wrap>
          <span>当前统一云单位：{config.data.vendor_unit_id ? <Tag color="green">{config.data.vendor_unit_id}</Tag> : <Tag color="red">未配置，禁止云端新增</Tag>}</span>
          <span className="mono">revision {config.data.revision}</span>
        </Space>
        {!canWrite && <Alert type="warning" showIcon message="当前账户没有 integrations:write 权限，只能查看。" />}
        <form className="form-stack" onSubmit={submit}>
          <div className="field"><label htmlFor="hik-registration-vendor-unit">统一海康云单位标识</label><Input id="hik-registration-vendor-unit" maxLength={64} autoComplete="off" disabled={!canWrite || action.busy} value={vendorUnitId} onChange={event => { setVendorUnitId(event.target.value); action.touch() }} placeholder="填写海康云目标单位的真实标识；留空表示未配置"/><p className="muted-note">留空保存会清除统一云单位；未配置时管理端和现场端都不能发起云端新增。</p></div>
          {action.error != null && <ErrorNotice error={action.error}/>}
          {action.confirming ? <div className="notice">
            <strong>二次确认 · 保存统一海康云单位</strong>
            <p>目标单位：{vendorUnitId.trim() || '未配置（将禁止云端新增）'}</p>
            <p>只影响后续新增/换机的云端目标，不改动已登记设备、登记单或本地授权范围。</p>
            <div className="identity-form-actions">
              <Button type="button" variant="outline" disabled={action.busy} onClick={() => action.setConfirming(false)}>返回修改</Button>
              <Button type="submit" disabled={action.busy}>{action.busy ? '正在保存…' : '确认保存'}</Button>
            </div>
          </div> : <div className="identity-form-actions">
            <Button type="submit" disabled={!canWrite || action.busy}>{action.busy ? '正在保存…' : '保存统一云单位'}</Button>
            {config.data.vendor_unit_id && <AntButton onClick={() => { setVendorUnitId(''); action.touch() }} disabled={!canWrite || action.busy}>清空</AntButton>}
          </div>}
        </form>
      </>}
      <HikvisionModels/>
    </Space>
  </Card>
}
