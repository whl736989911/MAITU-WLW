import type { Alarm } from './types'
import { dateTime } from './format'

export interface AlarmTimeFacts {
  occurred_at: string | null
  time_quality?: Alarm['time_quality']
  reported_at?: string | null
  received_at?: string | null
  recorded_at?: string | null
  group_first_at?: string | null
  group_last_at?: string | null
  latest_alarm_at?: string | null
}

/** A platform registration timestamp is never presented as the device's occurrence time (065). */
export function alarmTimeText(alarm: AlarmTimeFacts): string {
  if (alarm.time_quality === 'SOURCE_REPORTED' && alarm.occurred_at) return dateTime(alarm.occurred_at)
  if (alarm.time_quality === 'LEGACY_UNVERIFIED' && alarm.occurred_at) return `${dateTime(alarm.occurred_at)}（历史时间来源未核验）`
  if (alarm.reported_at) return `来源时间不可信/缺失；原始设备时间：${dateTime(alarm.reported_at)}（不可信，不用于发生时间）`
  return '来源发生时间未知'
}
/** Display identity for a merged alarm group. Ungrouped/historical rows fall back to their own id (007-1, 065). */
export function alarmGroupKey(alarm: Pick<Alarm, 'id' | 'group_id'>): string { return alarm.group_id ?? alarm.id }
/** First report time in the group; null source time is never replaced by a guessed occurrence time. */
export function alarmGroupFirstText(alarm: AlarmTimeFacts): string {
  if (alarm.group_first_at && alarm.time_quality !== 'SOURCE_TIME_MISSING') return dateTime(alarm.group_first_at)
  if (alarm.group_first_at && !alarm.occurred_at) return dateTime(alarm.group_first_at)
  return alarmTimeText(alarm)
}
/** Latest report time for group display; received time fallback is labelled as platform receipt time. */
export function alarmGroupLastText(alarm: AlarmTimeFacts): string {
  const last = alarm.group_last_at ?? alarm.latest_alarm_at
  if (last) return dateTime(last)
  if (alarm.occurred_at) return alarmTimeText(alarm)
  return alarm.received_at ? `${dateTime(alarm.received_at)}（平台接收时间）` : '最近上报时间未知'
}
/** Platform receipt time is a separate fact from device occurrence time (065). */
export function alarmReceivedText(alarm: Pick<Alarm, 'received_at' | 'recorded_at'> & { received_at?: string | null; recorded_at?: string | null }): string {
  const value = alarm.received_at ?? alarm.recorded_at
  return value ? dateTime(value) : '平台接收时间未提供'
}
export function alarmGroupCount(alarm: Pick<Alarm, 'group_count'>): number { return alarm.group_count ?? 1 }
