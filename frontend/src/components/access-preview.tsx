import { useState, type ReactNode } from 'react'
import { CheckCircle2, Eye, Layers3, ListChecks, ShieldQuestion, UserRoundCheck } from 'lucide-react'
import type { DeviceScope, UserAccess } from '@/lib/access-roles'
import type { PermissionCatalog, PermissionItem } from '@/lib/types'
import {
  deviceScopeEvidence, diffPermissions, keyActionsForPermissions, pagesForPermissions,
  presetGap, previewEffectiveAccess, previewPermissions, roleTemplateScopeEvidence, unitScopeEvidence,
  type EffectivePreview, type KeyActionPreview, type PageGrantGroup, type PreviewPermission, type PreviewRole, type ScopeEvidence,
} from '@/lib/access-preview'
import { jobRolePresetsFor, type JobRolePreset, type JobRoleUserType } from '@/lib/job-roles'
import './access-preview.css'

function PermissionItemLine({ item }: { item: PreviewPermission }) {
  return <li>
    <span>{item.label}</span>
    <code>{item.key}</code>
    {item.delegable === false && <em className="access-preview-tag access-preview-tag-warn">不可委派</em>}
    {!item.known && <em className="access-preview-tag">目录未知</em>}
  </li>
}

function PermissionBlock({ title, items, empty, tone = 'neutral' }: {
  title: string; items: PreviewPermission[]; empty: string; tone?: 'added' | 'removed' | 'neutral'
}) {
  return <div className={`access-preview-permission-block access-preview-${tone}`}>
    <strong>{title}（{items.length}）</strong>
    {items.length ? <ul aria-label={title}>{items.map(item => <PermissionItemLine key={item.key} item={item}/>)}</ul> : <p>{empty}</p>}
  </div>
}

function ScopeLine({ title, evidence }: { title: string; evidence: ScopeEvidence }) {
  return <div className="access-preview-scope-line">
    <div><strong>{title}</strong><span className={`access-preview-tag ${evidence.status === 'UNKNOWN' ? 'access-preview-tag-warn' : 'access-preview-tag-ok'}`}>{evidence.status === 'UNKNOWN' ? '未知' : '已知'}</span></div>
    <p>{evidence.text}</p>
  </div>
}

function PageBlocks({ pages, empty }: { pages: PageGrantGroup[]; empty: string }) {
  return pages.length
    ? <ul className="access-preview-pages" aria-label="可访问页面">{pages.map(group => <li key={group.id}><strong>{group.label}</strong><span>{group.pages.map(page => page.title).join('、')}</span></li>)}</ul>
    : <p>{empty}</p>
}

function ActionBlocks({ actions, newly = [] }: { actions: KeyActionPreview[]; newly?: KeyActionPreview[] }) {
  const granted = actions.filter(action => action.granted)
  return granted.length
    ? <ul className="access-preview-actions" aria-label="关键操作">{granted.map(action => <li key={action.id}><span>{action.label}</span><small>{action.category}</small>{newly.some(item => item.id === action.id) && <em className="access-preview-tag access-preview-tag-ok">新增</em>}</li>)}</ul>
    : <p>未命中预置关键操作；这不表示账号没有其他操作权限。</p>
}

function PreviewFrame({ children }: { children: ReactNode }) {
  return <details className="access-preview">
    <summary>查看授权结果、页面和范围</summary>
    <header>
      <Eye size={18}/>
      <div><h3>授权预览</h3><p>按权限显示页面与操作，实际可用范围还取决于账号状态、单位及设备授权。</p></div>
    </header>
    {children}
  </details>
}

export function RoleTemplatePreview({ userType, before, after, enabled, catalog, presetName }: {
  userType: JobRoleUserType
  before: readonly string[]
  after: readonly string[]
  enabled: boolean
  catalog?: readonly PermissionItem[]
  presetName?: string
}) {
  const diff = diffPermissions(before, after, catalog)
  const effective = enabled ? [...after] : []
  const pages = pagesForPermissions(effective, userType)
  const actions = keyActionsForPermissions(effective) ?? []
  const nonDelegable = previewPermissions(after, catalog).filter(item => item.known && item.delegable === false)
  const scopes = roleTemplateScopeEvidence()
  return <PreviewFrame>
    <div className="access-preview-meta">
      <span><Layers3 size={15}/>{presetName ? `岗位方案起点：${presetName}（可编辑）` : '当前角色草稿'}</span>
      <span className={`access-preview-tag ${enabled ? 'access-preview-tag-ok' : 'access-preview-tag-warn'}`}>{enabled ? '模板启用' : '模板停用，不贡献有效权限'}</span>
    </div>
    <div className="access-preview-grid">
      <section>
        <h4>权限增减</h4>
        <p>新增 {diff.added.length} 项，移除 {diff.removed.length} 项，保持不变 {diff.unchanged.length} 项。</p>
        <PermissionBlock title="新增权限" items={diff.added} empty="没有新增权限。" tone="added"/>
        <PermissionBlock title="移除权限" items={diff.removed} empty="没有移除权限。" tone="removed"/>
      </section>
      <section>
        <h4>模板有效权限</h4>
        <p>{enabled ? `启用时贡献 ${effective.length} 项权限。` : '模板已停用，保存后仍保留分配但不贡献有效权限。'}</p>
        <p className="access-preview-note">每端只分配一个角色，保存时替换该端原有权限。</p>
        {nonDelegable.length > 0 && <p className="access-preview-warning">不可委派权限 {nonDelegable.length} 项：只能保留现有授予，不能新增。请核对下方列表。</p>}
        <PermissionBlock title="启用时权限" items={previewPermissions(effective, catalog)} empty="启用后没有权限。"/>
      </section>
    </div>
    <div className="access-preview-grid">
      <section><h4>可访问页面</h4><PageBlocks pages={pages ?? []} empty="没有已授权页面。"/></section>
      <section><h4>关键操作</h4><ActionBlocks actions={actions}/></section>
    </div>
    <div className="access-preview-grid access-preview-scope">
      <ScopeLine title="单位范围" evidence={scopes.unit}/>
      <ScopeLine title="设备范围" evidence={scopes.device}/>
    </div>
  </PreviewFrame>
}

function RoleUnion({ preview, catalog }: { preview: EffectivePreview; catalog?: readonly PermissionItem[] }) {
  return <section>
    <h4>角色生效结果</h4>
    <p>{preview.status === 'KNOWN' ? `直接权限 ${preview.direct.length} 项，保存后有效权限 ${preview.effective.length} 项。` : `未知：${preview.reason ?? '授权证据未读取'}；不能确认最终有效权限。`}</p>
    <ul className="access-preview-role-union" aria-label="角色生效结果明细">
      <li><span>直接权限</span><small>{preview.direct.length} 项</small></li>
      {preview.roles.map(item => <li key={item.role.id}>
        <span>{item.role.name}<code>{item.role.code}</code></span>
        <small className={`access-preview-tag ${item.status === 'APPLIED' ? 'access-preview-tag-ok' : 'access-preview-tag-warn'}`}>{item.status === 'APPLIED' ? `贡献 ${item.role.permissions.length} 项` : item.status === 'DISABLED' ? '已停用，不贡献' : '已删除，不贡献'}</small>
      </li>)}
      {preview.unknownRoleIds.map(id => <li key={id}><span>未知角色<code>{id}</code></span><small className="access-preview-tag access-preview-tag-warn">尚未加载，未知</small></li>)}
    </ul>
    {preview.status === 'KNOWN' && preview.effective.length > 0 && <details className="access-preview-details">
      <summary>查看有效权限（{preview.effective.length} 项）</summary>
      <PermissionBlock title="有效权限" items={previewPermissions(preview.effective, catalog)} empty="无"/>
    </details>}
  </section>
}

function PresetComparison({ userType, current, catalog }: { userType: JobRoleUserType; current: readonly string[] | null; catalog?: readonly PermissionItem[] }) {
  const presets = jobRolePresetsFor(userType)
  const [presetId, setPresetId] = useState('')
  const preset: JobRolePreset | undefined = presets.find(item => item.id === presetId)
  const gap = preset && current ? presetGap(current, preset, catalog) : null
  return <section>
    <h4>岗位方案对照</h4>
    <div className="field access-preview-preset-select">
      <label htmlFor="access-preview-preset">对照方案（只读）</label>
      <select id="access-preview-preset" className="select-control" value={presetId} onChange={event => setPresetId(event.target.value)}>
        <option value="">不选择</option>
        {presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </div>
    {!preset ? <p className="access-preview-note">可选岗位方案用于对照权限差异，不会改变实际角色选择或发起授权。</p> : current === null ? <p className="access-preview-warning">当前角色未知，不能与 {preset.name} 比较。</p> : <>
      <p className="access-preview-note">{preset.name}：{preset.summary}</p>
      {gap && gap.missing.length === 0 && gap.extra.length === 0
        ? <p><CheckCircle2 size={15}/> 当前角色与方案权限一致。</p>
        : <div className="access-preview-grid">
          <PermissionBlock title="当前角色缺少的方案权限" items={gap?.missing ?? []} empty="无缺失。"/>
          <PermissionBlock title="当前角色多出的方案外权限" items={gap?.extra ?? []} empty="无多出。"/>
        </div>}
      <p className="access-preview-note">只读对照：实际授权仍以所选真实角色和账号当前版本为准。</p>
    </>}
  </section>
}

export function AccountGrantPreview({ target, access, catalog, roleIds, roleOptions, scope, scopeLoaded, revision }: {
  target: { user_type: JobRoleUserType; tenant_id?: string | null; tenant_name?: string | null; tenant_ids?: readonly string[] }
  access?: UserAccess
  catalog?: PermissionCatalog
  roleIds: readonly string[]
  roleOptions: readonly PreviewRole[]
  scope?: DeviceScope
  scopeLoaded: boolean
  revision?: number | null
}) {
  const preview = previewEffectiveAccess(access, roleIds, roleOptions)
  const before = access?.effective_permissions ?? null
  const after = access && preview.status === 'KNOWN' ? preview.effective : null
  const diff = before !== null && after !== null ? diffPermissions(before, after, catalog?.items) : null
  const pages = pagesForPermissions(after, target.user_type)
  const actions = keyActionsForPermissions(after)
  const previousActions = keyActionsForPermissions(before)
  const newlyGranted = actions && previousActions ? actions.filter(action => action.granted && !previousActions.find(item => item.id === action.id)?.granted) : []
  const removedActions = actions && previousActions ? actions.filter(action => !action.granted && previousActions.some(item => item.id === action.id && item.granted)) : []
  const unit = unitScopeEvidence(target)
  const device = deviceScopeEvidence(scope, scopeLoaded)
  return <PreviewFrame>
    <div className="access-preview-meta">
      <span><UserRoundCheck size={15}/>目标账号授权结果</span>
      <span className={`access-preview-tag ${revision != null ? 'access-preview-tag-warn' : ''}`}>{revision != null ? `固定账号版本 ${revision}（CAS）` : access ? `当前读取版本 ${access.revision}` : '账号版本未知'}</span>
    </div>
    <div className="access-preview-grid">
      <section>
        <h4>权限增减</h4>
        {diff ? <>
          <p>新增 {diff.added.length} 项，移除 {diff.removed.length} 项，保持不变 {diff.unchanged.length} 项。</p>
          <PermissionBlock title="新增权限" items={diff.added} empty="没有新增权限。" tone="added"/>
          <PermissionBlock title="移除权限" items={diff.removed} empty="没有移除权限。" tone="removed"/>
        </> : <p className="access-preview-warning"><ShieldQuestion size={15}/> 未知：{preview.reason ?? '目标账号当前有效权限尚未读取'}，不能判断权限增减。</p>}
      </section>
      <RoleUnion preview={preview} catalog={catalog?.items}/>
    </div>
    <div className="access-preview-grid">
      <section><h4>可访问页面</h4>{pages ? <PageBlocks pages={pages} empty="没有任何已授权页面。"/> : <p className="access-preview-warning">未知：有效权限未确认，不能判断页面访问结果。</p>}</section>
      <section><h4>关键操作</h4>{actions ? <><ActionBlocks actions={actions} newly={newlyGranted}/>{newlyGranted.length > 0 && <p className="access-preview-note">新增关键操作：{newlyGranted.map(action => action.label).join('、')}。</p>}{removedActions.length > 0 && <p className="access-preview-note">移除关键操作：{removedActions.map(action => action.label).join('、')}。</p>}</> : <p className="access-preview-warning">未知：有效权限未确认，不能判断关键操作。</p>}</section>
    </div>
    <div className="access-preview-grid access-preview-scope">
      <ScopeLine title="单位范围" evidence={unit}/>
      <ScopeLine title="设备范围" evidence={device}/>
    </div>
    <p className="access-preview-note"><ListChecks size={14}/> 角色只影响本端功能权限；单位与设备范围不随角色授予，仍以账号当前范围和服务端逐对象校验为准。</p>
    <PresetComparison userType={target.user_type} current={after ?? before} catalog={catalog?.items}/>
  </PreviewFrame>
}
