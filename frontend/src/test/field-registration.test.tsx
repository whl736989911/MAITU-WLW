import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FieldRegistration } from '@/components/field-registration'
import { fieldRegistrationStorage } from '@/lib/field-registration'
import { useSession } from '@/lib/store'
import type { Device } from '@/lib/types'
import { management, response } from './fixtures'

const time = '2026-12-25T00:00:00Z'
const unit = {
  id: 'tenant-a', name: '单位A',
  places: [{ id: 'place-a', name: '205室', parent_id: null, level: 1, tenant_id: 'tenant-a', tenant_name: '单位A', device_count: 0, legacy_place_id: null, revision: 0 }],
}
const defaultModel = { id: 'model-default', model: 'HK-800235', device_type: 600002, communication_type: 900002, access_mode: null, producter_id: null, product_model_id: null, is_default: true, revision: 0 }
const otherModel = { id: 'model-other', model: 'HK-OTHER', device_type: 600003, communication_type: 900003, access_mode: null, producter_id: null, product_model_id: null, is_default: false, revision: 0 }
const options = { vendor_unit_id: 'cloud-unit', default_model: defaultModel, models: [defaultModel, otherModel], maintenance_place_id: 'maintenance-place', maintenance_place_name: '维护' }
const original: Device = {
  id: 'device-old', tenant_id: 'tenant-a', tenant_name: '单位A', place_id: 'place-a', place_name: '205室', name: '旧烟感', device_eui: 'OLD-EUI', model: '旧型号', address: '205室', connectivity: 'ONLINE', physical_state: 'NORMAL', last_message_at: time, battery_percent: 80, battery_policy: { parameter_key: 'battery_low_threshold_percent', metric_key: 'battery_percent', unit: '%', status: 'NOT_CONFIGURED', threshold: null, comparator: null, source_scope: 'NONE', source_id: null, source_revision: 0, evaluated_at: time }, revision: 7,
}
function detail(status: string, cloud: string, local: string, deviceId: string | null = null) {
  return {
    registration: { id: 'reg-1', driver_key: 'HIKVISION_FIRECLOUD', mode: 'NEW_VENDOR', status, revision: 1, tenant_id: 'tenant-a', place_id: 'place-a', product_version_id: null, device_id: deviceId, external_device_id: null, external_serial: 'NEW-EUI', device_name: 'NEW-EUI', device_model: 'HK-800235', cloud_state: cloud, local_state: local, created_at: time, updated_at: time, commissioned_at: deviceId ? time : null },
    device_type: 600002, communication_type: 900002, access_mode: null, producter_id: null, product_model_id: null, vendor_unit_id: 'cloud-unit', verification_code_stored: false, vendor_payload_stored: false, vendor_payload_fields: [], location: null, coordinates: {}, auto_add_channel: null, account_fingerprint: null, cloud_result: null, acceptance_note: null, created_by: 'u1', events: [],
  }
}
function loginField() {
  useSession.getState().login({ ...management, permissions: ['device:read', 'device:write', 'maintenance:read', 'maintenance:write'] }, 'field')
}
function stubFetch(handler: (path: string, init?: RequestInit) => Response | undefined) {
  const calls: { path: string; init?: RequestInit }[] = []
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    const path = new URL(url, 'http://local').pathname
    calls.push({ path, init })
    const handled = handler(path, init)
    if (handled) return handled
    if (path.endsWith('/field/devices/registration-options')) return response(options)
    if (path.endsWith('/field/scope-tree')) return response([unit])
    throw new Error(`Unexpected field registration request: ${url}`)
  }))
  return calls
}
beforeEach(() => { useSession.getState().clear(); localStorage.clear(); sessionStorage.clear() })
afterEach(() => vi.restoreAllMocks())

describe('现场新增设备', () => {
   it('有多个型号但没有默认值时，手选首项才能进入登记核对', async () => {
     loginField()
     const calls = stubFetch(path => path.endsWith('/field/devices/registration-options')
       ? response({ ...options, default_model: null, models: [{ ...defaultModel, is_default: false }, otherModel] })
       : undefined)
     render(<FieldRegistration close={() => {}} saved={vi.fn()}/>)
     const select = await screen.findByLabelText('海康设备型号')
     expect(select).toHaveValue('')
     await userEvent.type(screen.getByLabelText('新设备编号'), 'NEW-EUI')
     await userEvent.selectOptions(screen.getByLabelText('归属单位'), unit.id)
     await userEvent.selectOptions(screen.getByLabelText('实际安装位置'), 'place-a')
     const review = screen.getByRole('button', { name: '核对并登记' })
     expect(review).toBeDisabled()
     await userEvent.selectOptions(select, defaultModel.id)
     await userEvent.click(review)
     expect(screen.getByRole('button', { name: '确认云端新增并登记' })).toBeEnabled()
     expect(calls.some(call => call.init?.method === 'POST')).toBe(false)
   })
  it('默认型号预填、展示统一云单位、二次确认后提交且不带 X-Tenant-Id 或校验码', async () => {
    loginField()
    const calls = stubFetch((path, init) => {
      if (path.endsWith('/field/devices/registrations') && init?.method === 'POST') return response(detail('COMMISSIONED', 'SUCCEEDED', 'SUCCEEDED', 'device-new'))
    })
    const saved = vi.fn()
    render(<FieldRegistration close={() => {}} saved={saved}/>)
    await screen.findByLabelText('海康设备型号')
    await screen.findByRole('option', { name: unit.name })
    expect(screen.getByLabelText('海康设备型号')).toHaveValue(defaultModel.id)
    expect(screen.getByText(/海康云单位：cloud-unit/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/校验码/)).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('新设备编号'), 'NEW-EUI')
    await userEvent.selectOptions(screen.getByLabelText('归属单位'), unit.id)
    await userEvent.selectOptions(screen.getByLabelText('实际安装位置'), 'place-a')
    expect(calls.some(call => call.init?.method === 'POST')).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: '核对并登记' }))
    expect(screen.getByText(/确认调用海康云新增并登记：NEW-EUI/)).toBeInTheDocument()
    expect(calls.some(call => call.init?.method === 'POST')).toBe(false)
    await userEvent.click(screen.getByRole('button', { name: '确认云端新增并登记' }))
    await waitFor(() => expect(saved).toHaveBeenCalledWith('NEW-EUI'))
    const post = calls.find(call => call.path.endsWith('/field/devices/registrations') && call.init?.method === 'POST')!
    const headers = new Headers(post.init?.headers)
    expect(headers.get('X-Tenant-Id')).toBeNull()
    expect(headers.get('Idempotency-Key')).toBeTruthy()
    const body = JSON.parse(String(post.init?.body))
    expect(body).toMatchObject({ mode: 'NEW_VENDOR', driver_key: 'HIKVISION_FIRECLOUD', external_serial: 'NEW-EUI', device_model: 'HK-800235', device_type: 600002, communication_type: 900002, vendor_unit_id: 'cloud-unit', tenant_id: 'tenant-a', place_id: 'place-a' })
    expect(body).not.toHaveProperty('verification_code')
    expect(body).not.toHaveProperty('original_device_id')
  })

  it('未配置统一云单位时阻断云端新增', async () => {
    loginField()
    stubFetch((path) => {
      if (path.endsWith('/field/devices/registration-options')) return response({ ...options, vendor_unit_id: null })
    })
    render(<FieldRegistration close={() => {}} saved={() => {}}/>)
    await screen.findByText(/未配置统一海康云单位，不能发起云端新增/)
    expect(screen.getByRole('button', { name: '核对并登记' })).toBeDisabled()
  })

  it('离线草稿只存本机、不自动提交，重新打开可恢复', async () => {
    loginField()
    const calls = stubFetch(() => undefined)
    const first = render(<FieldRegistration close={() => {}} saved={() => {}}/>)
    await screen.findByLabelText('新设备编号')
    await userEvent.type(screen.getByLabelText('新设备编号'), 'DRAFT-EUI')
    const scope = fieldRegistrationStorage.scopeKey('field', 'u1')
    await waitFor(() => expect(localStorage.getItem(fieldRegistrationStorage.draftKey(scope))).toContain('DRAFT-EUI'))
    expect(calls.some(call => call.init?.method === 'POST')).toBe(false)
    first.unmount()
    render(<FieldRegistration close={() => {}} saved={() => {}}/>)
    await waitFor(() => expect(screen.getByLabelText('新设备编号')).toHaveValue('DRAFT-EUI'))
    expect(calls.some(call => call.init?.method === 'POST')).toBe(false)
  })

  it('草稿与原请求按账号、端和设备隔离，不串用其他会话', async () => {
    loginField()
    stubFetch(() => undefined)
    const first = render(<FieldRegistration close={() => {}} saved={() => {}}/>)
    await screen.findByLabelText('新设备编号')
    await userEvent.type(screen.getByLabelText('新设备编号'), 'ACCOUNT-ONLY-EUI')
    const scope = fieldRegistrationStorage.scopeKey('field', 'u1')
    await waitFor(() => expect(localStorage.getItem(fieldRegistrationStorage.draftKey(scope))).toContain('ACCOUNT-ONLY-EUI'))
    first.unmount()
    useSession.getState().login({ ...management, user: { ...management.user, id: 'u2' }, permissions: ['device:read', 'device:write', 'maintenance:read', 'maintenance:write'] }, 'field')
    render(<FieldRegistration close={() => {}} saved={() => {}}/>)
    await screen.findByLabelText('新设备编号')
    expect(screen.getByLabelText('新设备编号')).toHaveValue('')
    expect(fieldRegistrationStorage.listLocal('field', 'u1')).toHaveLength(1)
    expect(fieldRegistrationStorage.listLocal('field', 'u2')).toHaveLength(0)
  })

  it('本机无法保存原请求编号时禁止发起云端写入', async () => {
    loginField()
    const calls = stubFetch(() => undefined)
    render(<FieldRegistration close={() => {}} saved={() => {}}/>)
    await screen.findByLabelText('新设备编号')
    await screen.findByRole('option', { name: unit.name })
    await userEvent.type(screen.getByLabelText('新设备编号'), 'NO-STORAGE-EUI')
    await userEvent.selectOptions(screen.getByLabelText('归属单位'), unit.id)
    await userEvent.selectOptions(screen.getByLabelText('实际安装位置'), 'place-a')
    await userEvent.click(screen.getByRole('button', { name: '核对并登记' }))
    await screen.findByRole('button', { name: '确认云端新增并登记' })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded') })
    await userEvent.click(screen.getByRole('button', { name: '确认云端新增并登记' }))
    await screen.findByText(/本机无法保存原请求编号/)
    expect(calls.some(call => call.path.endsWith('/field/devices/registrations') && call.init?.method === 'POST')).toBe(false)
  })

  it('UNKNOWN 只核对原单，云成功后继续原单本地验收，不另开云写', async () => {
    loginField()
    let createCount = 0, reconcileCount = 0, commissionBody: Record<string, unknown> | null = null
    stubFetch((path, init) => {
      if (path.endsWith('/field/devices/registrations') && init?.method === 'POST') { createCount++; return response(detail('UNKNOWN', 'UNKNOWN', 'NOT_READY')) }
      if (path.endsWith('/field/devices/registrations/reg-1/reconcile')) { reconcileCount++; return response(detail('CLOUD_REGISTERED', 'SUCCEEDED', 'READY')) }
      if (path.endsWith('/field/devices/registrations/reg-1/commission')) { commissionBody = JSON.parse(String(init?.body)); return response(detail('COMMISSIONED', 'SUCCEEDED', 'SUCCEEDED', 'device-new')) }
    })
    const saved = vi.fn()
    render(<FieldRegistration close={() => {}} saved={saved}/>)
    await screen.findByLabelText('新设备编号')
    await screen.findByRole('option', { name: unit.name })
    await userEvent.type(screen.getByLabelText('新设备编号'), 'NEW-EUI')
    await userEvent.selectOptions(screen.getByLabelText('归属单位'), unit.id)
    await userEvent.selectOptions(screen.getByLabelText('实际安装位置'), 'place-a')
    await userEvent.click(screen.getByRole('button', { name: '核对并登记' }))
    await userEvent.click(screen.getByRole('button', { name: '确认云端新增并登记' }))
    await screen.findByText(/云端结果未知：只能核对原单/)
    expect(createCount).toBe(1)
    expect(screen.queryByRole('button', { name: '继续原单提交云端' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '核对云端结果' }))
    await screen.findByRole('button', { name: '完成本地验收建档' })
    expect(reconcileCount).toBe(1)
    expect(createCount).toBe(1)
    await userEvent.click(screen.getByRole('button', { name: '完成本地验收建档' }))
    await userEvent.click(screen.getByRole('button', { name: '确认本地验收' }))
    await waitFor(() => expect(saved).toHaveBeenCalledWith('NEW-EUI'))
    expect(commissionBody).toMatchObject({ tenant_id: 'tenant-a', place_id: 'place-a' })
    expect(createCount).toBe(1)
  })
})

describe('现场换机登记新机转入维护备机', () => {
  it('换机登记草稿不能随原机迁点而静默改投', async () => {
    loginField()
    const calls = stubFetch(() => undefined)
    const first = render(<FieldRegistration device={original} serial="NEW-EUI" close={() => {}} saved={() => {}}/>)
    await screen.findByText(/草稿已暂存于本机/)
    first.unmount()
    render(<FieldRegistration device={{ ...original, place_id: 'place-b', revision: 8 }} close={() => {}} saved={() => {}}/>)
    await screen.findByText(/原设备归属、位置或版本已变化/)
    expect(screen.getByLabelText('新设备编号')).toHaveValue('NEW-EUI')
    expect(screen.getByRole('button', { name: '核对并登记' })).toBeDisabled()
    expect(calls.some(call => call.init?.method === 'POST')).toBe(false)
  })
  it('从原机定位并带原机标识，登记后转入维护位置', async () => {
    loginField()
    let createBody: Record<string, unknown> | null = null
    stubFetch((path, init) => {
      if (path.endsWith('/field/devices/registration-options')) return response(options)
      if (path.endsWith('/field/devices/registrations') && init?.method === 'POST') { createBody = JSON.parse(String(init?.body)); return response(detail('CLOUD_REGISTERED', 'SUCCEEDED', 'READY')) }
      if (path.endsWith('/field/devices/registrations/reg-1/commission')) return response(detail('COMMISSIONED', 'SUCCEEDED', 'SUCCEEDED', 'device-new'))
    })
    const saved = vi.fn()
    render(<FieldRegistration device={original} close={() => {}} saved={saved}/>)
    await screen.findByText(/原设备：旧烟感 · OLD-EUI/)
    await screen.findByLabelText('新设备编号')
    await userEvent.type(screen.getByLabelText('新设备编号'), 'NEW-EUI')
    await userEvent.click(screen.getByRole('button', { name: '核对并登记' }))
    expect(screen.getByText(/登记后转入：维护/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '确认云端新增并登记' }))
    await screen.findByRole('button', { name: '完成本地验收并转入维护备机' })
    expect(createBody).toMatchObject({ original_device_id: 'device-old', expected_revision: 7, into_maintenance: true, tenant_id: 'tenant-a', place_id: 'place-a' })
    await userEvent.click(screen.getByRole('button', { name: '完成本地验收并转入维护备机' }))
    await userEvent.click(screen.getByRole('button', { name: '确认本地验收' }))
    await waitFor(() => expect(saved).toHaveBeenCalledWith('NEW-EUI'))
  })
})
