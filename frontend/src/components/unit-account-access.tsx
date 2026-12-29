import { accessApi, type DeviceScope } from '@/lib/access-roles'
import { useResource } from '@/lib/use-resource'
import { permissionHelp } from '@/lib/permission-help'
import { ErrorNotice, Loading } from './common'

function Permissions({ label, keys }: { label: string; keys: string[] }) {
  if (!keys.length) return <p>{label}：无</p>
  return <details><summary>{label}（{keys.length} 项）</summary>
    {keys.map(key => {
      const info = permissionHelp.get(key)
      return <p key={key} className="service-line">
        {info && <strong>{info.group} · {info.description}</strong>}<span>{key}</span>
      </p>
    })}
  </details>
}

function scopeLabel(scope: DeviceScope) {
  if (!scope.configured) return '未配置（当前无设备访问权）'
  if (scope.mode === 'ALL_TENANT') return '本单位全部设备（含未来新增）'
  if (scope.mode === 'PLACE_SUBTREE') return `${scope.place_ids.length} 个位置子树（含后代及未来新增设备）`
  return scope.device_ids.length ? `指定的 ${scope.device_ids.length} 台设备` : '指定设备集合为空（无设备访问权）'
}

export function UnitAccountAccess({ tenantId, userId, label }: { tenantId: string; userId: string; label?: string }) {
  const access = useResource(`unit-account-access:${tenantId}:${userId}`, signal => accessApi.userAccess(false, userId, signal, tenantId))
  const scope = useResource(`unit-account-scope:${tenantId}:${userId}`, signal => accessApi.userScope(false, userId, signal, tenantId))
  return <section className="service-list" aria-label="账号实际权限与角色范围">
    <strong>{label ? `${label} · ` : ''}实际权限与角色范围</strong>
    {access.loading ? <Loading/> : access.error != null ? <ErrorNotice error={access.error} retry={access.refresh}/> : access.data && <>
      <p><strong>已分配角色：</strong>{access.data.roles.length
        ? access.data.roles.map(role => `${role.name}（${role.code}）${role.enabled && !role.deleted ? '' : ' · 停用或删除，不贡献权限'}`).join('；')
        : '无'}</p>
      <Permissions label="直接权限" keys={access.data.direct_permissions}/>
      <Permissions label="有效权限" keys={access.data.effective_permissions}/>
      <p className="muted-note">分配角色会替换直接权限；账号授权版本 {access.data.revision}。</p>
    </>}
    {scope.loading ? <Loading/> : scope.error != null ? <ErrorNotice error={scope.error} retry={scope.refresh}/> : scope.data &&
      <p><strong>设备访问范围：</strong>{scopeLabel(scope.data)}<span className="muted-note"> · 范围版本 {scope.data.revision}</span></p>}
  </section>
}
