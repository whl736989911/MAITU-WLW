import { useState, type FormEvent } from 'react'
import { request } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { ErrorNotice, Loading } from './common'
import { OperationConfirmation, useMutationAction } from './identity-common'
import { Button } from './ui/button'

type Policy = { top_down: boolean; fallback: boolean; revision: number }
const path = '/management/notification-resources/debit-policy'
const order = (top: boolean) => top ? '单位 → 上级位置 → 所属位置 → 安装点' : '安装点 → 所属位置 → 上级位置 → 单位'

export function NotificationDebitPolicy({ tenantId, name }: { tenantId: string; name: string }) {
  const canWrite = useSession(s => s.permissions.includes('notification-resources:write'))
  const policy = useResource(`debit:${tenantId}`, signal => request<Policy>(path, { tenantId, tenantScoped: true, signal }))
  const [saved, setSaved] = useState(false)
  return <section className="form-stack" aria-label="扣费设置">
    <h3>扣费设置</h3>
    {saved && <p role="status">已保存，后续火警按新设置预留次数。</p>}
    {policy.loading ? <Loading/> : policy.error != null ? <ErrorNotice error={policy.error} retry={policy.refresh}/> : policy.data &&
      <Editor key={`${tenantId}:${policy.data.revision}`} tenantId={tenantId} name={name} policy={policy.data} canWrite={canWrite} refresh={policy.refresh} onSaved={() => { setSaved(true); policy.refresh() }} onEdit={() => setSaved(false)}/>}
  </section>
}

function Editor({ tenantId, name, policy, canWrite, refresh, onSaved, onEdit }: {
  tenantId: string; name: string; policy: Policy; canWrite: boolean; refresh: () => void; onSaved: () => void; onEdit: () => void
}) {
  const [top, setTop] = useState(policy.top_down)
  const [fallback, setFallback] = useState(policy.fallback)
  const action = useMutationAction()
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canWrite || action.busy) return
    if (!action.confirming) { action.setConfirming(true); return }
    void action.run((key, signal) => request<Policy>(path, {
      tenantScoped: true, tenantId, method: 'PUT', headers: { 'Idempotency-Key': key }, signal,
      body: JSON.stringify({ top_down: top, fallback, expected_revision: policy.revision }),
    }), onSaved)
  }
  return <form className="form-stack" onSubmit={submit}>
    <fieldset disabled={!canWrite || action.busy || action.confirming} className="form-stack">
      <label>扣次顺序<select className="native-select" value={top ? 'top' : 'bottom'} onChange={event => { action.touch(); onEdit(); setTop(event.target.value === 'top') }}>
        <option value="bottom">{order(false)}</option><option value="top">{order(true)}</option>
      </select></label>
      <label><input type="checkbox" checked={fallback} onChange={event => { action.touch(); onEdit(); setFallback(event.target.checked) }}/> 余额不足时继续使用下一优先级账户</label>
    </fieldset>
    <p className="muted-note">只沿报警发生时的归属路径，跳过未建或停用的账户。短信和语音分别扣次，不互用。</p>
    {action.error != null && !action.confirming && <ErrorNotice error={action.error}/>}
    {canWrite && !action.confirming && <Button type="submit" disabled={action.busy || (top === policy.top_down && fallback === policy.fallback)}>核对扣费设置</Button>}
    {action.confirming && <OperationConfirmation action={action} title="确认变更扣费设置" submitLabel="确认保存扣费设置" refresh={refresh} warning="影响该单位后续火警的短信及语音预留，不改变已记账的次数。">
      <p>{name} · {tenantId}</p><p>{order(top)} · {fallback ? '允许逐级补扣' : '仅使用首选账户'}</p>
    </OperationConfirmation>}
  </form>
}
