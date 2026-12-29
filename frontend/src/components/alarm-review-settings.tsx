import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { fetchReviewSettings, saveReviewSettings, type ReviewReason } from '@/lib/alarm-review-reasons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { ErrorNotice, Loading } from '@/components/common'
import { useMutationAction } from '@/components/identity-common'

interface EditableReason {
  key: string
  code: string | null
  label: string
  require_remark: boolean
  enabled: boolean
}

function editable(items: ReviewReason[]): EditableReason[] {
  return items.map(item => ({
    key: item.code,
    code: item.code,
    label: item.label,
    require_remark: item.require_remark,
    enabled: item.enabled,
  }))
}

export function AlarmReviewSettings() {
  const canRead = useSession(state => state.permissions.includes('alarm-base:read'))
  if (!canRead) return <ErrorNotice error={new Error('当前账户没有报警基础配置读取权限')}/>
  return <AlarmReviewSettingsContent/>
}

function AlarmReviewSettingsContent() {
  const canWrite = useSession(state => state.permissions.includes('alarm-base:write'))
  const resource = useResource('alarm-review-settings', signal => fetchReviewSettings(signal))
  const [items, setItems] = useState<EditableReason[]>([])
  const nextKey = useRef(1)
  const action = useMutationAction()
  useEffect(() => {
    if (resource.data) setItems(editable(resource.data.items))
  }, [resource.data])

  function touch() { action.touch() }
  function update(index: number, patch: Partial<EditableReason>) {
    if (!canWrite) return
    setItems(current => current.map((item, position) => position === index ? { ...item, ...patch } : item))
    touch()
  }
  function add() {
    if (!canWrite) return
    setItems(current => [...current, { key: `new-${nextKey.current++}`, code: null, label: '', require_remark: false, enabled: true }])
    touch()
  }
  function move(index: number, offset: -1 | 1) {
    if (!canWrite) return
    const target = index + offset
    setItems(current => {
      if (target < 0 || target >= current.length) return current
      const next = current.slice()
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return next
    })
    touch()
  }
  function save(event: FormEvent) {
    event.preventDefault()
    if (!canWrite || action.busy) return
    if (items.length === 0) { action.setError(new Error('至少保留一个复核结论')); return }
    if (items.some(item => !item.label.trim())) { action.setError(new Error('复核结论名称不能为空')); return }
    if (items.some(item => item.label.trim().length > 100)) { action.setError(new Error('复核结论名称不能超过100个字符')); return }
    if (!items.some(item => item.enabled)) { action.setError(new Error('至少保留一个启用的复核结论')); return }
    const revision = resource.data?.revision ?? 0
    void action.run(async (key, signal) => {
      const payload = items.map((item, index) => {
        const base = {
          label: item.label.trim(),
          require_remark: item.require_remark,
          enabled: item.enabled,
          sort_order: (index + 1) * 10,
        }
        return item.code ? { ...base, code: item.code } : base
      })
      await saveReviewSettings({ expected_revision: revision, items: payload }, key, signal)
    }, () => {
      if (resource.data) resource.refresh()
      action.touch()
    })
  }

  return <Card><CardContent><h2>复核结论设置</h2>
    <p className="muted-note">全平台统一配置，不按单位另设分类。复核结论用于人工处置记录，不改变设备火情状态；历史“误报”“设备报警”只读保留，不参与新复核。</p>
    {resource.loading && !resource.data ? <Loading/> : resource.error != null ? <ErrorNotice error={resource.error} retry={resource.refresh}/> : <form className="form-stack" onSubmit={save}>
      <div className="notice">
        <strong>{resource.data?.revision === 0 ? '尚未保存（使用平台内置六项）' : `当前配置 revision ${resource.data?.revision}`}</strong>
        <p>“备注必填”逐项配置；默认仅“其他”必填。停用不会删除历史结论名称，重新启用即可再次选择。新增项代码由服务端生成。</p>
        {resource.data?.updated_at && <p className="table-sub">最近更新：{resource.data.updated_at}</p>}
      </div>
      <div className="review-reason-list">
        {items.map((item, index) => <div className="review-reason-row" key={item.key}>
          <div className="field">
            <Label>结论名称{item.code ? `（${item.code}）` : '（新增）'}</Label>
            <Input id={`review-label-${item.key}`} aria-label={item.code ? `结论名称 ${item.code}` : '新结论名称'} value={item.label}
              maxLength={100} disabled={!canWrite} onChange={event => update(index, { label: event.target.value })}/>
          </div>
          <label className="notification-checkbox"><input type="checkbox" aria-label={`备注必填 ${item.code ?? '新结论'}`} checked={item.require_remark}
            disabled={!canWrite} onChange={event => update(index, { require_remark: event.target.checked })}/>备注必填</label>
          <label className="notification-checkbox"><input type="checkbox" aria-label={`启用 ${item.code ?? '新结论'}`} checked={item.enabled}
            disabled={!canWrite} onChange={event => update(index, { enabled: event.target.checked })}/>启用</label>
          {canWrite && <div className="identity-form-actions">
            <Button type="button" variant="outline" aria-label={`上移 ${item.label || item.code || '新结论'}`} disabled={index === 0} onClick={() => move(index, -1)}>上移</Button>
            <Button type="button" variant="outline" aria-label={`下移 ${item.label || item.code || '新结论'}`} disabled={index === items.length - 1} onClick={() => move(index, 1)}>下移</Button>
          </div>}
          {!item.code && <span className="table-sub">保存后生成代码</span>}
        </div>)}
      </div>
      {canWrite && <div className="identity-form-actions">
        <Button type="button" variant="outline" disabled={action.busy} onClick={add}>新增复核结论</Button>
        <Button type="submit" disabled={action.busy}>保存复核设置</Button>
      </div>}
      {action.error != null && <ErrorNotice error={action.error}/>}
      {action.conflict && <div className="notice">设置已被他人更新。请刷新后重新编辑。<Button type="button" variant="outline" onClick={() => { action.touch(); resource.refresh() }}>刷新配置</Button></div>}
    </form>}
  </CardContent></Card>
}
