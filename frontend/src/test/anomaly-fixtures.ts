import type { AnomalyDetail, AnomalyEvent, AnomalyOccurrence, CurrentAnomalyDevice, FaultHandling } from '@/lib/duty-api'

export const anomaly: AnomalyEvent = {
  id: 'anomaly-1', tenant_id: 'tenant-a', device_id: 'device-a', device_name: '测试设备', device_address: 'A区一层',
  place_id: 'place-a', point_id: null, location_kind: null, location_address: null,
  type_key: 'FAULT:1002003', type_label: '防拆报警', origin: 'REPORTED', source_kind: 'LEGACY_FAULT',
  source_code: '1002003', source_label: '防拆报警',
  first_at: '2026-11-12T01:00:00Z', latest_at: '2026-11-12T01:03:00Z',
  first_time_basis: 'SOURCE_OBSERVED', latest_time_basis: 'SOURCE_OBSERVED',
  occurrence_count: 2, recovered: false, recovered_at: null, recovery_basis: null,
}

export const occurrence: AnomalyOccurrence = {
  id: 'occ-1', anomaly_id: anomaly.id, source_event_id: anomaly.id, source_kind: 'LEGACY_FAULT',
  source_code: '1002003', source_label: '防拆报警', method: 'thing.event.faults',
  observed_at: '2026-11-12T01:00:00Z', received_at: '2026-11-12T01:00:01Z', recorded_at: '2026-11-12T01:00:01Z',
  time_basis: 'SOURCE_OBSERVED', history_only: false, device_address: 'A区一层', place_id: 'place-a',
  point_id: null, location_kind: null, location_address: null, source_fault_id: null,
  recovered: false, recovered_at: null, recovery_basis: null,
}

export const anomalyDetail: AnomalyDetail = { anomaly, occurrences: [occurrence] }

export const currentDevice: CurrentAnomalyDevice = {
  tenant_id: 'tenant-a', device_id: 'device-a', device_name: '测试设备', device_address: 'A区一层', place_id: 'place-a',
  anomalies: [anomaly],
}

export const legacyHandling: FaultHandling = {
  tenant_id: 'tenant-a', event_id: anomaly.id, handled: true, note: '历史备注', revision: 1,
  updated_by: 'actor-1', updated_at: '2026-11-12T02:00:00Z',
}

export const page = <T>(items: T[], current = 1, total = items.length) => ({ items, total, page: current, size: 20 })
