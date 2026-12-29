import type { PermissionItem } from './types'

/**
 * Editable job-role proposals. They never grant anything by themselves: the
 * role form applies the permissions to a real role draft and the account panel
 * can only use them as a read-only comparison. Unit and device scope stay on
 * the account and are never implied by a template.
 */
export type JobRoleUserType = 'PLATFORM' | 'CUSTOMER'

export type JobRolePreset = {
  id: string
  name: string
  code: string
  userType: JobRoleUserType
  summary: string
  permissions: readonly string[]
  scopeNote: string
}

const platformAdmin = [
  'summary:read', 'tenants:read', 'units:read', 'units:write', 'users:read', 'users:write',
  'platform-users:read', 'platform-users:write', 'platform-users:assign-roles', 'platform-users:assign-scope',
  'roles:read', 'roles:write', 'audit:read', 'settings:read', 'notification-config:read', 'device:read', 'alarm:read',
] as const

const customerOperations = [
  'summary:read', 'tenants:read', 'units:read', 'units:write', 'users:read', 'users:write', 'roles:read',
  'device:read', 'alarm:read', 'notification-config:read', 'notification-resources:read', 'maintenance:read',
] as const

const deviceManagement = [
  'summary:read', 'tenants:read', 'units:read', 'device:read', 'device:write', 'products:read',
  'device-services:read', 'topology:read', 'alarm:read', 'maintenance:read', 'maintenance:write',
] as const

const customerAlarmHandling = [
  'summary:read', 'device:read', 'alarm:read', 'alarm:review', 'alarm:history', 'inbox:read', 'inbox:handle',
] as const

const maintenance = [
  'summary:read', 'tenants:read', 'units:read', 'device:read', 'alarm:read', 'maintenance:read', 'maintenance:write',
] as const

const finance = [
  'summary:read', 'tenants:read', 'units:read', 'notification-resources:read', 'notification-resources:write',
  'payments:read', 'audit:read',
] as const

const engineer = [
  'summary:read', 'tenants:read', 'units:read', 'device:read', 'products:read', 'sources:read', 'integrations:read',
  'messages:read', 'parameters:read', 'device-services:read', 'topology:read', 'profiles:read', 'rules:read',
  'applications:read', 'tasks:read', 'platform-ops:read', 'maintenance:read',
] as const

const customerAdmin = [
  'summary:read', 'device:read', 'alarm:read', 'alarm:review', 'alarm:history',
  'units:read',
  'unit-parameters:read', 'unit-notifications:read', 'maintenance:read', 'inbox:read', 'inbox:handle',
] as const

const customerMember = ['summary:read', 'device:read', 'alarm:read', 'inbox:read'] as const

const scopeNote = '模板仅组合权限；单位归属与设备范围不随模板授予，须在目标账号上单独核对和设置。'

export const JOB_ROLE_PRESETS: readonly JobRolePreset[] = [
  {
    id: 'platform-admin', name: '平台管理', code: 'job_platform_admin', userType: 'PLATFORM',
    summary: '平台日常运营与授权管理，覆盖账号、角色、单位、通知和基础业务配置。',
    permissions: platformAdmin, scopeNote,
  },
  {
    id: 'customer-operations', name: '客户运营', code: 'job_customer_operations', userType: 'PLATFORM',
    summary: '面向客户单位的账号、通知、资源与少量设备读取，不包含平台账号目录维护。',
    permissions: customerOperations, scopeNote,
  },
  {
    id: 'device-management', name: '设备管理', code: 'job_device_management', userType: 'PLATFORM',
    summary: '登记设备资产和维护履历，查看设备服务与拓扑，不含远程控制。',
    permissions: deviceManagement, scopeNote,
  },
  {
    id: 'customer-alarm-handling', name: '客户报警处理', code: 'job_customer_alarm_handling', userType: 'CUSTOMER',
    summary: '客户侧报警查看、人工复核、历史追溯与故障记录，不包含账号或费用维护。',
    permissions: customerAlarmHandling, scopeNote,
  },
  {
    id: 'maintenance', name: '维修', code: 'job_maintenance', userType: 'PLATFORM',
    summary: '现场维护登记和故障跟进，不改变设备来源状态。',
    permissions: maintenance, scopeNote,
  },
  {
    id: 'finance', name: '财务', code: 'job_finance', userType: 'PLATFORM',
    summary: '通知资源、充值、支付对账和发送回执核对，不包含设备控制或账号授权。',
    permissions: finance, scopeNote,
  },
  {
    id: 'engineer', name: '工程师', code: 'job_engineer', userType: 'PLATFORM',
    summary: '排查接入、产品、消息、参数和规则。写入、发布或控制权限需另选。',
    permissions: engineer, scopeNote,
  },
  {
    id: 'customer-admin', name: '客户管理员', code: 'job_customer_admin', userType: 'CUSTOMER',
    summary: '核查报警、查看异常，查看设备、维保和单位参数。', permissions: customerAdmin, scopeNote,
  },
  {
    id: 'customer-member', name: '客户普通', code: 'job_customer_member', userType: 'CUSTOMER',
    summary: '客户侧日常查看：总览、设备、报警和消息，不含任何写入或授权能力。',
    permissions: customerMember, scopeNote,
  },
]

export function jobRolePresetsFor(userType: JobRoleUserType): JobRolePreset[] {
  return JOB_ROLE_PRESETS.filter(preset => preset.userType === userType)
}

export function findJobRolePreset(id: string): JobRolePreset | undefined {
  return JOB_ROLE_PRESETS.find(preset => preset.id === id)
}

export type PresetSkipReason = 'NOT_IN_CATALOG' | 'NOT_DELEGABLE'
export type PresetSkip = { key: string; reason: PresetSkipReason }
export type PresetApplication = {
  presetId: string
  permissions: string[]
  /** Existing permissions retained because they cannot be re-delegated or are not in the catalog. */
  kept: string[]
  skipped: PresetSkip[]
}

/**
 * Turns a proposal into an editable form value. The live catalog is authoritative:
 * permissions the current actor may not delegate are never added silently. Existing
 * non-delegable/unlisted permissions are retained so an edit cannot strip roots by accident.
 */
export function applyJobRolePreset(preset: JobRolePreset, catalog: readonly PermissionItem[], current: readonly string[] = []): PresetApplication {
  const eligible = catalog.filter(item => item.user_types.includes(preset.userType))
  const byKey = new Map(eligible.map(item => [item.key, item]))
  const currentSet = new Set(current)
  const next = new Set<string>()
  const kept: string[] = []
  const skipped: PresetSkip[] = []

  for (const key of current) {
    const item = byKey.get(key)
    if (!item || !item.delegable) { next.add(key); kept.push(key) }
  }
  for (const key of preset.permissions) {
    const item = byKey.get(key)
    if (!item) { skipped.push({ key, reason: 'NOT_IN_CATALOG' }); if (currentSet.has(key)) next.add(key); continue }
    if (!item.delegable) { skipped.push({ key, reason: 'NOT_DELEGABLE' }); if (currentSet.has(key)) next.add(key); continue }
    next.add(key)
  }
  return { presetId: preset.id, permissions: [...next], kept, skipped }
}
