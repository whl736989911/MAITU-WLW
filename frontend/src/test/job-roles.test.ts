import { describe, expect, it } from 'vitest'
import {
  JOB_ROLE_PRESETS, applyJobRolePreset, findJobRolePreset, jobRolePresetsFor,
} from '@/lib/job-roles'
import {
  deviceScopeEvidence, diffPermissions, effectiveRoleUnion, keyActionsForPermissions, pagesForPermissions, presetGap,
  unitScopeEvidence,
} from '@/lib/access-preview'
import type { PermissionItem } from '@/lib/types'

const catalog: PermissionItem[] = [
  { key: 'device:read', label: '查看设备', user_types: ['PLATFORM', 'CUSTOMER'], delegable: true },
  { key: 'alarm:read', label: '查看报警', user_types: ['PLATFORM', 'CUSTOMER'], delegable: true },
  { key: 'alarm:review', label: '复核报警', user_types: ['PLATFORM', 'CUSTOMER'], delegable: false },
  { key: 'roles:read', label: '查看角色', user_types: ['PLATFORM', 'CUSTOMER'], delegable: true },
  { key: 'sim-cards:read', label: '查看SIM', user_types: ['PLATFORM'], delegable: true },
]

const customerKeys: Record<string, true> = {
  'summary:read': true, 'device:read': true, 'device:write': true, 'faults:handle': true, 'units:read': true, 'units:write': true,
  'alarm:read': true, 'alarm:review': true, 'alarm:history': true, 'inbox:read': true, 'inbox:handle': true,
  'notification-recharge:read': true, 'notification-recharge:write': true, 'users:read': true, 'users:write': true,
  'users:reset-password': true, 'roles:read': true, 'users:assign-roles': true, 'users:assign-scope': true,
  'unit-parameters:read': true, 'unit-parameters:write': true, 'unit-notifications:read': true, 'unit-notifications:write': true,
  'imports:read': true, 'imports:write': true, 'exports:read': true, 'exports:write': true, 'device-services:read': true,
  'device-services:query': true, 'device-services:execute': true, 'device-registrations:write': true, 'topology:read': true,
  'video:read': true, 'video:play': true, 'controller:read': true, 'maintenance:read': true, 'maintenance:write': true,
  'maintenance:assign': true, 'maintenance:review': true, 'fire-archives:read': true, 'fire-archives:write': true,
}

describe('job role proposals', () => {
  it('keeps alarm handling on customer jobs and excludes device control by default', () => {
    for (const preset of JOB_ROLE_PRESETS) {
      expect(preset.permissions).not.toContain('device-services:execute')
      expect(preset.permissions).not.toContain('device-services:engineering')
      if (preset.userType === 'PLATFORM') expect(preset.permissions).not.toContain('alarm:review')
    }
    expect(findJobRolePreset('customer-alarm-handling')?.permissions).toContain('alarm:review')
  })

  it('keeps every customer proposal inside the customer permission catalog', () => {
    for (const preset of jobRolePresetsFor('CUSTOMER')) {
      for (const permission of preset.permissions) expect(customerKeys[permission], `${preset.id}: ${permission}`).toBe(true)
    }
  })

  it('applies only delegable permissions and never strips an existing non-delegable grant', () => {
    const preset = findJobRolePreset('customer-admin')!
    const applied = applyJobRolePreset(preset, catalog, ['alarm:review', 'legacy:key'])
    expect(applied.permissions).toEqual(expect.arrayContaining(['alarm:review', 'legacy:key', 'device:read', 'alarm:read']))
    expect(applied.permissions).not.toContain('users:write')
    expect(preset.permissions.some(key => key.startsWith('users:') || key.startsWith('roles:'))).toBe(false)
    expect(applied.skipped).toContainEqual({ key: 'alarm:review', reason: 'NOT_DELEGABLE' })
    expect(applied.kept).toEqual(['alarm:review', 'legacy:key'])
  })
})

describe('access result preview', () => {
  it('calculates permission additions and removals with catalog labels and delegability', () => {
    const diff = diffPermissions(['device:read'], ['device:read', 'alarm:read', 'alarm:review'], catalog)
    expect(diff.added.map(item => item.key)).toEqual(['alarm:read', 'alarm:review'])
    expect(diff.removed).toEqual([])
    expect(diff.unchanged.map(item => item.key)).toEqual(['device:read'])
    expect(diff.added.find(item => item.key === 'alarm:review')?.delegable).toBe(false)
    expect(diffPermissions(['device:read'], ['device:read'], undefined).after[0]).toMatchObject({ key: 'device:read', known: false, delegable: null })
  })

  it('unions only enabled, existing roles and reports unknown role evidence as unknown', () => {
    const union = effectiveRoleUnion(['device:read'], ['r1', 'r2', 'r3', 'missing'], [
      { id: 'r1', code: 'alarm', name: '报警', enabled: true, deleted: false, permissions: ['alarm:read'] },
      { id: 'r2', code: 'off', name: '停用', enabled: false, deleted: false, permissions: ['roles:read'] },
      { id: 'r3', code: 'gone', name: '删除', enabled: true, deleted: true, permissions: ['alarm:review'] },
    ])
    expect(union.effective).toEqual(['device:read', 'alarm:read'])
    expect(union.unknownRoleIds).toEqual(['missing'])
    expect(union.status).toBe('UNKNOWN')
    expect(union.roles.map(item => item.status)).toEqual(['APPLIED', 'DISABLED', 'DELETED'])
  })

  it('derives pages from the real navigation and account audience', () => {
    const pages = pagesForPermissions(['device:read', 'alarm:read', 'inbox:read'], 'CUSTOMER')
    const visible = pages?.flatMap(group => group.pages.map(page => page.page)) ?? []
    expect(visible).toContain('devices')
    expect(visible).toContain('alarms')
    expect(visible).not.toContain('summary')
    expect(pagesForPermissions(['summary:read'], 'PLATFORM')?.flatMap(group => group.pages.map(page => page.page))).toContain('summary')
    expect(pagesForPermissions(null, 'PLATFORM')).toBeNull()
  })

  it('matches key actions with ALL and OR permission requirements', () => {
    const actions = keyActionsForPermissions(['device:read', 'alarm:read', 'alarm:review', 'users:assign-roles'])!
    expect(actions.find(item => item.id === 'alarm-review')?.granted).toBe(true)
    expect(actions.find(item => item.id === 'assign-roles')?.granted).toBe(true)
    expect(actions.find(item => item.id === 'assign-scope')?.granted).toBe(false)
    expect(keyActionsForPermissions(['alarm:read'])!.find(item => item.id === 'alarm-review')?.granted).toBe(false)
  })

  it('shows unknown where unit or device scope evidence is absent', () => {
    expect(unitScopeEvidence({ user_type: 'PLATFORM' })).toMatchObject({ status: 'UNKNOWN' })
    expect(unitScopeEvidence({ user_type: 'CUSTOMER' })).toMatchObject({ status: 'UNKNOWN' })
    expect(unitScopeEvidence({ user_type: 'CUSTOMER', tenant_id: 't1', tenant_name: '单位一' })).toEqual({ status: 'KNOWN', text: '单位一（t1）' })
    expect(deviceScopeEvidence(undefined, false)).toMatchObject({ status: 'UNKNOWN' })
    expect(deviceScopeEvidence(undefined, true)).toMatchObject({ status: 'UNKNOWN' })
    expect(deviceScopeEvidence({ user_id: 'u1', tenant_id: 't1', configured: true, mode: 'DEVICE_SET', revision: 2, device_ids: [], place_ids: [] }, true)).toMatchObject({ status: 'KNOWN' })
  })

  it('compares a proposal against the current role union without changing it', () => {
    const gap = presetGap(['device:read', 'roles:read'], findJobRolePreset('customer-member')!, catalog)
    expect(gap.missing.map(item => item.key)).toEqual(expect.arrayContaining(['summary:read', 'alarm:read']))
    expect(gap.extra.map(item => item.key)).toEqual(['roles:read'])
  })
})
