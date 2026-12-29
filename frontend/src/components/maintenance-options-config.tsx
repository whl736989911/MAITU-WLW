import { useMemo, useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, CheckCheck, Plus, Save, Star, Trash2 } from 'lucide-react'
import { Modal } from 'antd'
import { useSession } from '@/lib/store'
import {
  createMaintenanceOption,
  deleteMaintenanceOption,
  reorderMaintenanceOptions,
  updateMaintenanceOption,
  useMaintenanceOptions,
  type MaintenanceOption,
  type MaintenanceOptionKind,
} from '@/lib/maintenance-options'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, ErrorNotice, Loading } from '@/components/common'

const SECTIONS: { kind: MaintenanceOptionKind; title: string; description: string; noteHint: string }[] = [
  {
    kind: 'REPLACE',
    title: '更换原因配置',
    description: '仅用于换机确认前单选，初始依次为“设备故障”“设备丢失”“人为破坏”“其他”，默认选中“设备故障”。必须保留一个有效默认项，不能删除最后一个可用的更换原因。',
    noteHint: '更换原因不要求另选普通维护内容；备注始终选填。',
  },
  {
    kind: 'MAINTENANCE',
    title: '维护内容配置',
    description: '用于普通维护多选，一次维护只生成一条记录，所有选中项共用一份备注。初始依次为“更换电池、补装电池、清洁设备、重新固定、重新安装、设备测试、现场检查、其他”，默认仅“其他”要求填写备注。',
    noteHint: '多选时任一选中项要求备注，就必须填写同一份公共备注。',
  },
]

export function MaintenanceOptionsConfig() {
  return <section className="maintenance-options-config" aria-labelledby="maintenance-options-heading">
    <div className="page-heading" style={{ marginTop: 24 }}>
      <div>
        <div className="eyebrow">MAINTENANCE OPTIONS · 管理设置</div>
        <h2 id="maintenance-options-heading">更换原因与维护内容配置</h2>
        <p>两套选项独立维护，即使同名也不联动修改、删除或备注规则；管理端与现场端共用同一份配置。改名、停用或删除不改变历史记录中已保存的名称快照。</p>
      </div>
    </div>
    <div className="settings-grid">
      {SECTIONS.map(section => <OptionSection key={section.kind} {...section}/>)}
    </div>
  </section>
}

function OptionSection({ kind, title, description, noteHint }: { kind: MaintenanceOptionKind; title: string; description: string; noteHint: string }) {
  const canWrite = useSession(s => s.permissions.includes('settings:write'))
  const options = useMaintenanceOptions(kind)
  const [name, setName] = useState('')
  const [requiresNote, setRequiresNote] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [editing, setEditing] = useState<MaintenanceOption | null>(null)
  const [deleting, setDeleting] = useState<MaintenanceOption | null>(null)

  const rows = useMemo(() => (options.data ?? []).slice().sort((left, right) => left.sort_order - right.sort_order || left.id.localeCompare(right.id)), [options.data])

  async function run(action: () => Promise<unknown>, success: string) {
    if (busy) return
    setBusy(true); setError(undefined); setNotice('')
    try {
      await action()
      setNotice(success)
      options.refresh()
      return true
    } catch (caught) { setError(caught); return false }
    finally { setBusy(false) }
  }

  async function add(event: FormEvent) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) { setError(new Error('请填写选项名称')); return }
    const ok = await run(() => createMaintenanceOption({ kind, name: trimmed, requires_note: kind === 'MAINTENANCE' && requiresNote, enabled: true }), `已新增「${trimmed}」`)
    if (ok) { setName(''); setRequiresNote(false) }
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault()
    if (!editing) return
    const trimmed = editing.name.trim()
    if (!trimmed) { setError(new Error('请填写选项名称')); return }
    const body = {
      expected_revision: editing.revision,
      name: trimmed,
      requires_note: editing.requires_note,
      enabled: editing.enabled,
      ...(kind === 'REPLACE' ? { is_default: editing.is_default } : {}),
    }
    const ok = await run(() => updateMaintenanceOption(editing.id, body), `已保存「${trimmed}」`)
    if (ok) setEditing(null)
  }

  async function toggleEnabled(option: MaintenanceOption) {
    const body = { expected_revision: option.revision, name: option.name, requires_note: option.requires_note, enabled: !option.enabled }
    await run(() => updateMaintenanceOption(option.id, body), option.enabled ? `已停用「${option.name}」，不再用于新记录` : `已启用「${option.name}」`)
  }

  async function makeDefault(option: MaintenanceOption) {
    const body = { expected_revision: option.revision, name: option.name, requires_note: option.requires_note, enabled: option.enabled, is_default: true }
    await run(() => updateMaintenanceOption(option.id, body), `已设「${option.name}」为默认更换原因`)
  }

  async function move(index: number, delta: -1 | 1) {
    const target = index + delta
    if (target < 0 || target >= rows.length) return
    const reordered = rows.slice()
    const [item] = reordered.splice(index, 1)
    reordered.splice(target, 0, item)
    await run(() => reorderMaintenanceOptions(kind, reordered.map(option => ({ id: option.id, expected_revision: option.revision }))), '已保存排序')
  }

  async function confirmDelete() {
    if (!deleting) return
    const target = deleting
    const ok = await run(() => deleteMaintenanceOption(target.id, target.revision), `已删除「${target.name}」；历史记录保留当时的名称`)
    if (ok) setDeleting(null)
  }

  return <Card>
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <p className="muted-note">{description}</p>
      <p className="muted-note">{noteHint}</p>
    </CardHeader>
    <CardContent>
      {error != null && <ErrorNotice error={error}/>}
      {notice && <p role="status">{notice}</p>}
      {options.loading && !options.data ? <Loading/>
        : options.error != null && !options.data ? <ErrorNotice error={options.error} retry={options.refresh}/>
          : !rows.length ? <Empty title={`暂无${title.replace('配置', '')}选项`}/>
            : <ol className="option-list">
              {rows.map((option, index) => <li key={option.id} className="option-list-row" data-option-id={option.id}>
                {editing?.id === option.id ? <form className="form-stack" onSubmit={saveEdit}>
                  <label className="field">{title.replace('配置', '')}名称
                    <Input aria-label={`编辑${title.replace('配置', '')}名称`} autoComplete="off" maxLength={100} value={editing.name}
                      onChange={event => setEditing({ ...editing, name: event.target.value })}/>
                  </label>
                  {kind === 'MAINTENANCE' && <label className="option-row"><input type="checkbox" checked={editing.requires_note}
                    onChange={event => setEditing({ ...editing, requires_note: event.target.checked })}/><span>要求填写备注</span></label>}
                  <label className="option-row"><input type="checkbox" checked={editing.enabled}
                    onChange={event => setEditing({ ...editing, enabled: event.target.checked })}/><span>启用（停用后不再用于新记录）</span></label>
                  {kind === 'REPLACE' && <label className="option-row"><input type="checkbox" checked={editing.is_default}
                    onChange={event => setEditing({ ...editing, is_default: event.target.checked })}/><span>设为默认更换原因</span></label>}
                  <div className="version-actions">
                    <Button type="submit" disabled={busy}><Save/>{busy ? '保存中…' : '保存修改'}</Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => { setEditing(null); setError(undefined) }}>取消编辑</Button>
                  </div>
                </form> : <>
                  <div className="option-row">
                    <strong>{option.name}</strong>
                    {kind === 'REPLACE' && option.is_default && option.enabled && <span className="badge-default">默认</span>}
                    {option.requires_note && <span className="badge-note">备注必填</span>}
                    {!option.enabled && <span className="badge-disabled">已停用</span>}
                    <span className="muted-note">顺序 {option.sort_order} · revision {option.revision}</span>
                  </div>
                  {canWrite && <div className="version-actions option-actions">
                    <Button type="button" variant="outline" size="sm" aria-label={`上移 ${option.name}`} disabled={busy || index === 0} onClick={() => void move(index, -1)}><ArrowUp/>上移</Button>
                    <Button type="button" variant="outline" size="sm" aria-label={`下移 ${option.name}`} disabled={busy || index === rows.length - 1} onClick={() => void move(index, 1)}><ArrowDown/>下移</Button>
                    <Button type="button" variant="outline" size="sm" aria-label={`编辑 ${option.name}`} onClick={() => { setEditing(option); setError(undefined); setNotice('') }}>编辑</Button>
                    {kind === 'REPLACE' && option.enabled && !option.is_default && <Button type="button" variant="outline" size="sm" aria-label={`设为默认 ${option.name}`} disabled={busy} onClick={() => void makeDefault(option)}><Star/>设为默认</Button>}
                    <Button type="button" variant="outline" size="sm" aria-label={`${option.enabled ? '停用' : '启用'} ${option.name}`} disabled={busy} onClick={() => void toggleEnabled(option)}>{option.enabled ? '停用' : '启用'}</Button>
                    <Button type="button" variant="outline" size="sm" aria-label={`删除 ${option.name}`} disabled={busy} onClick={() => { setDeleting(option); setError(undefined) }}><Trash2/>删除</Button>
                  </div>}
                </>}
              </li>)}
            </ol>}
      {canWrite
        ? <form className="form-stack maintenance-option-add" onSubmit={add}>
          <h3>新增{title.replace('配置', '')}</h3>
          <label className="field">名称
            <Input aria-label={`新增${title.replace('配置', '')}名称`} autoComplete="off" maxLength={100} placeholder="输入自定义名称" value={name}
              onChange={event => { setName(event.target.value); setError(undefined) }}/>
          </label>
          {kind === 'MAINTENANCE' && <label className="option-row"><input type="checkbox" checked={requiresNote}
            onChange={event => setRequiresNote(event.target.checked)}/><span>要求填写备注</span></label>}
          <Button type="submit" aria-label={`新增${title.replace('配置', '')}`} disabled={busy}><Plus/>{busy ? '保存中…' : '新增选项'}</Button>
        </form>
        : <p className="muted-note">当前账号没有管理设置写权限，仅可查看选项配置。</p>}
    </CardContent>
    {deleting && <Modal open title={`确认删除「${deleting.name}」？`} onCancel={() => { if (!busy) setDeleting(null) }} footer={null} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}>
      <div className="form-stack">
        <p>删除后不再用于新记录；历史维护记录、详情和导出仍保留操作时的选项名称，不因删除丢失原有事实。</p>
        {kind === 'REPLACE' && deleting.enabled && <p role="alert">若这是最后一个可用的更换原因或默认项，服务端会拒绝删除；请先保留另一个有效默认更换原因。</p>}
        {error != null && <ErrorNotice error={error}/>}
        <div className="version-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={() => setDeleting(null)}>取消</Button>
          <Button type="button" disabled={busy} onClick={() => void confirmDelete()}><CheckCheck/>{busy ? '正在删除…' : `确认删除「${deleting.name}」`}</Button>
        </div>
      </div>
    </Modal>}
  </Card>
}
