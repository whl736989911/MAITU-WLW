import { customerGroups, navigation, navGroups, personalPages, sectionTitle } from './navigation'
import { allowedPage, type Audience, type PageName, type PermissionItem } from './types'
import type { AccessRole, DeviceScope, UserAccess } from './access-roles'
import type { JobRolePreset, JobRoleUserType } from './job-roles'

export type PreviewPermission = {
  key: string
  label: string
  /** null means the live catalog did not provide this permission. */
  delegable: boolean | null
  known: boolean
}

export type PermissionDiff = {
  before: PreviewPermission[]
  after: PreviewPermission[]
  added: PreviewPermission[]
  removed: PreviewPermission[]
  unchanged: PreviewPermission[]
}

export type PreviewRole = Pick<AccessRole, 'id' | 'code' | 'name' | 'enabled' | 'deleted' | 'permissions'>
export type RoleContributionStatus = 'APPLIED' | 'DISABLED' | 'DELETED' | 'UNKNOWN'
export type RoleContribution = { role: PreviewRole; status: RoleContributionStatus }
export type EffectivePreview = {
  status: 'KNOWN' | 'UNKNOWN'
  reason?: string
  direct: string[]
  roles: RoleContribution[]
  effective: string[]
  unknownRoleIds: string[]
}

export type PageGrant = { page: PageName; title: string }
export type PageGrantGroup = { id: string; label: string; pages: PageGrant[] }

export type ScopeEvidence = { status: 'KNOWN' | 'UNKNOWN'; text: string }

export type KeyAction = {
  id: string
  label: string
  category: string
  permissions: readonly string[]
  match: 'ALL' | 'ANY'
}
export type KeyActionPreview = KeyAction & { granted: boolean }

export function previewPermissions(keys: readonly string[], catalog?: readonly PermissionItem[]): PreviewPermission[] {
  const byKey = new Map((catalog ?? []).map(item => [item.key, item]))
  return [...new Set(keys)].map(key => {
    const item = byKey.get(key)
    return item
      ? { key, label: item.label || key, delegable: item.delegable, known: true }
      : { key, label: key, delegable: null, known: false }
  })
}

export function diffPermissions(before: readonly string[], after: readonly string[], catalog?: readonly PermissionItem[]): PermissionDiff {
  const previous = new Set(before), next = new Set(after)
  const ordered = [...new Set([...after, ...before])]
  const diff: PermissionDiff = {
    before: previewPermissions(before, catalog),
    after: previewPermissions(after, catalog),
    added: [], removed: [], unchanged: [],
  }
  diff.added = previewPermissions(ordered.filter(key => next.has(key) && !previous.has(key)), catalog)
  diff.removed = previewPermissions(ordered.filter(key => previous.has(key) && !next.has(key)), catalog)
  diff.unchanged = previewPermissions(ordered.filter(key => previous.has(key) && next.has(key)), catalog)
  return diff
}

export function effectiveRoleUnion(direct: readonly string[], roleIds: readonly string[], roles: readonly PreviewRole[]): EffectivePreview {
  const byId = new Map(roles.map(role => [role.id, role]))
  const contributions: RoleContribution[] = []
  const unknownRoleIds: string[] = []
  const union = new Set(direct)
  for (const id of [...new Set(roleIds)]) {
    const role = byId.get(id)
    if (!role) { unknownRoleIds.push(id); continue }
    const status: RoleContributionStatus = role.deleted ? 'DELETED' : !role.enabled ? 'DISABLED' : 'APPLIED'
    contributions.push({ role, status })
    if (status === 'APPLIED') for (const permission of role.permissions) union.add(permission)
  }
  return {
    status: unknownRoleIds.length ? 'UNKNOWN' : 'KNOWN',
    reason: unknownRoleIds.length ? `${unknownRoleIds.length} 个所选角色尚未加载，无法确认其权限` : undefined,
    direct: [...direct],
    roles: contributions,
    effective: [...union],
    unknownRoleIds,
  }
}

export function previewEffectiveAccess(access: UserAccess | undefined, roleIds: readonly string[], options: readonly PreviewRole[]): EffectivePreview {
  if (!access) return {
    status: 'UNKNOWN', reason: '尚未读取目标账号当前授权', direct: [], roles: [], effective: [], unknownRoleIds: [...roleIds],
  }
  const merged = new Map(options.map(role => [role.id, role]))
  for (const role of access.roles) merged.set(role.id, role)
  return effectiveRoleUnion([], roleIds, [...merged.values()])
}

export function pagesForPermissions(permissions: readonly string[] | null, userType: JobRoleUserType): PageGrantGroup[] | null {
  if (permissions === null) return null
  const audience: Audience = userType === 'CUSTOMER' ? 'customer' : 'management'
  const groups = audience === 'customer' ? customerGroups : [...navGroups, personalPages]
  const seen = new Set<PageName>(), permissionList = [...permissions]
  return groups.map(group => {
    const pages = group.items.flatMap(page => {
      if (seen.has(page)) return []
      seen.add(page)
      if (!allowedPage(page, audience, permissionList)) return []
      return [{ page, title: audience === 'customer' ? navigation.find(item => item.page === page)!.title : sectionTitle(page) }]
    })
    return { id: group.id, label: group.label, pages }
  }).filter(group => group.pages.length > 0)
}

export const KEY_ACTIONS: readonly KeyAction[] = [
  { id: 'overview', label: '查看运行总览', category: '工作台', permissions: ['summary:read'], match: 'ALL' },
  { id: 'device-read', label: '查看设备资产', category: '设备', permissions: ['device:read'], match: 'ALL' },
  { id: 'device-write', label: '新增或编辑设备', category: '设备', permissions: ['device:write'], match: 'ALL' },
  { id: 'device-migrate', label: '迁移设备版本', category: '设备', permissions: ['device:migrate'], match: 'ALL' },
  { id: 'device-service', label: '下发普通设备服务', category: '设备', permissions: ['device-services:execute'], match: 'ALL' },
  { id: 'device-engineering', label: '高风险设备控制', category: '设备', permissions: ['device-services:engineering'], match: 'ALL' },
  { id: 'alarm-read', label: '查看报警', category: '报警', permissions: ['alarm:read'], match: 'ALL' },
  { id: 'alarm-review', label: '人工复核报警', category: '报警', permissions: ['alarm:review'], match: 'ALL' },
  { id: 'alarm-correct', label: '更正报警复核', category: '报警', permissions: ['alarm:correct'], match: 'ALL' },
  { id: 'alarm-batch-review', label: '批量复核报警', category: '报警', permissions: ['alarm:batch-review'], match: 'ALL' },
  { id: 'alarm-history', label: '追溯报警历史', category: '报警', permissions: ['alarm:history'], match: 'ALL' },
  { id: 'maintenance-work', label: '处理维保工单', category: '故障与维保', permissions: ['maintenance:write'], match: 'ALL' },
  { id: 'maintenance-assign', label: '派发维保工单', category: '故障与维保', permissions: ['maintenance:assign'], match: 'ALL' },
  { id: 'maintenance-review', label: '复核维保工单', category: '故障与维保', permissions: ['maintenance:review'], match: 'ALL' },
  { id: 'fire-archives', label: '维护消防档案', category: '故障与维保', permissions: ['fire-archives:write'], match: 'ALL' },
  { id: 'users-admin', label: '维护单位账号', category: '组织权限', permissions: ['users:write'], match: 'ALL' },
  { id: 'platform-users-admin', label: '管理平台账号', category: '组织权限', permissions: ['platform-users:write'], match: 'ALL' },
  { id: 'roles-admin', label: '维护角色模板', category: '组织权限', permissions: ['roles:write'], match: 'ALL' },
  { id: 'assign-roles', label: '分配账号角色', category: '组织权限', permissions: ['users:assign-roles', 'platform-users:assign-roles'], match: 'ANY' },
  { id: 'assign-scope', label: '分配设备范围', category: '组织权限', permissions: ['users:assign-scope', 'platform-users:assign-scope'], match: 'ANY' },
  { id: 'notification-config', label: '维护通知联系人', category: '通知与费用', permissions: ['notification-config:write'], match: 'ALL' },
  { id: 'notification-resources', label: '调整通知资源', category: '通知与费用', permissions: ['notification-resources:write'], match: 'ALL' },
  { id: 'payments', label: '查看支付与对账', category: '通知与费用', permissions: ['payments:read'], match: 'ALL' },
  { id: 'video-play', label: '播放视频画面', category: '视频', permissions: ['video:play'], match: 'ALL' },
  { id: 'rules-publish', label: '发布业务规则', category: '规则与技术', permissions: ['rules:publish'], match: 'ALL' },
  { id: 'audit', label: '查看操作审计', category: '系统治理', permissions: ['audit:read'], match: 'ALL' },
  { id: 'unit-parameters', label: '维护本单位参数', category: '系统治理', permissions: ['unit-parameters:write'], match: 'ALL' },
  { id: 'exports', label: '创建数据导出', category: '系统治理', permissions: ['exports:write'], match: 'ALL' },
  { id: 'alarm-base', label: '维护报警基础配置', category: '系统治理', permissions: ['alarm-base:write'], match: 'ALL' },
  { id: 'inbox', label: '处理我的消息', category: '系统治理', permissions: ['inbox:handle'], match: 'ALL' },
]

export function keyActionsForPermissions(permissions: readonly string[] | null): KeyActionPreview[] | null {
  if (permissions === null) return null
  const granted = new Set(permissions)
  return KEY_ACTIONS.map(action => ({
    ...action,
    granted: action.match === 'ALL' ? action.permissions.every(key => granted.has(key)) : action.permissions.some(key => granted.has(key)),
  }))
}

export function grantedKeyActions(permissions: readonly string[] | null): KeyAction[] | null {
  const actions = keyActionsForPermissions(permissions)
  return actions && actions.filter(action => action.granted)
}

export function unitScopeEvidence(target: {
  user_type: JobRoleUserType
  tenant_id?: string | null
  tenant_name?: string | null
  tenant_ids?: readonly string[]
}): ScopeEvidence {
  if (target.user_type === 'PLATFORM') {
    if (!target.tenant_ids) return { status: 'UNKNOWN', text: '账号记录未提供单位授权列表，无法确认可访问单位。' }
    if (target.tenant_ids.length === 0) return { status: 'KNOWN', text: '无单位授权。' }
    return { status: 'KNOWN', text: `授权单位 ${target.tenant_ids.length} 个：${target.tenant_ids.join(' · ')}。` }
  }
  if (!target.tenant_id) return { status: 'UNKNOWN', text: '账号记录未提供归属单位，无法确认单位范围。' }
  return { status: 'KNOWN', text: target.tenant_name ? `${target.tenant_name}（${target.tenant_id}）` : target.tenant_id }
}

export function deviceScopeEvidence(scope: DeviceScope | undefined, loaded: boolean): ScopeEvidence {
  if (!loaded) return { status: 'UNKNOWN', text: '尚未读取目标单位的设备范围，当前可见设备未知。' }
  if (!scope) return { status: 'UNKNOWN', text: '设备范围响应缺失，当前可见设备未知。' }
  if (!scope.configured || scope.mode === null) return { status: 'KNOWN', text: '未配置设备范围：当前无设备访问权。' }
  if (scope.mode === 'ALL_TENANT') return { status: 'KNOWN', text: `本单位全部现有及未来设备（范围版本 ${scope.revision}）。` }
  if (scope.mode === 'PLACE_SUBTREE') return { status: 'KNOWN', text: `${scope.place_ids.length} 个位置根及其后代与未来新增设备（范围版本 ${scope.revision}）。` }
  return {
    status: 'KNOWN',
    text: scope.device_ids.length
      ? `明确选择的 ${scope.device_ids.length} 台设备（范围版本 ${scope.revision}）。`
      : `空 DEVICE_SET：当前无任何设备访问权（范围版本 ${scope.revision}）。`,
  }
}

export function roleTemplateScopeEvidence(): { unit: ScopeEvidence; device: ScopeEvidence } {
  return {
    unit: { status: 'UNKNOWN', text: '角色模板不授予单位范围；已分配账号的现有单位授权尚未读取，未知。' },
    device: { status: 'UNKNOWN', text: '角色模板不授予设备范围；已分配账号的现有设备范围尚未读取，未知。' },
  }
}

export function presetScopeEvidence(preset: JobRolePreset): { unit: ScopeEvidence; device: ScopeEvidence } {
  return {
    unit: { status: 'KNOWN', text: preset.scopeNote },
    device: { status: 'UNKNOWN', text: '岗位模板不含设备集合或位置子树；目标账号的实际设备范围尚未读取，未知。' },
  }
}

export function presetGap(current: readonly string[], preset: JobRolePreset, catalog?: readonly PermissionItem[]) {
  const currentSet = new Set(current), presetSet = new Set(preset.permissions)
  return {
    missing: previewPermissions(preset.permissions.filter(key => !currentSet.has(key)), catalog),
    extra: previewPermissions(current.filter(key => !presetSet.has(key)), catalog),
  }
}
