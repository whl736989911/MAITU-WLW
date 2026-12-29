import type { AnomalyEvent, AnomalyTimeMode } from './duty-api'

export const ANOMALY_TIME_MODES: { value: AnomalyTimeMode; label: string }[] = [
  { value: 'EXISTS', label: '时段内存在' },
  { value: 'NEW', label: '时段内新增' },
]

export function anomalyOriginLabel(origin: AnomalyEvent['origin']) {
  return origin === 'RULE' ? '规则判断' : '设备上报'
}

export function anomalyRecoveryText(anomaly: Pick<AnomalyEvent, 'recovered' | 'recovered_at'>, format: (value: string) => string = value => value) {
  if (!anomaly.recovered) return '当前异常'
  return anomaly.recovered_at ? `已恢复：${format(anomaly.recovered_at)}` : '已恢复，恢复时间未知'
}

export function anomalyTimeBasisLabel(basis: AnomalyEvent['first_time_basis']) {
  if (basis === 'SOURCE_OBSERVED') return '来源观察时间'
  if (basis === 'RECEIVED') return '平台接收时间'
  return '时间未知'
}

/**
 * Date inputs are calendar days in the platform display timezone (Asia/Shanghai, UTC+8).
 * The query end boundary is exclusive at 00:00 of the day after the selected end date.
 */
export function shanghaiDayRange(fromDate: string, toDate: string): { from: string; to: string } {
  const day = (date: string) => new Date(`${date}T00:00:00+08:00`)
  const from = fromDate ? day(fromDate) : null
  const to = toDate ? new Date(day(toDate).getTime() + 24 * 60 * 60 * 1000) : null
  if (from && !Number.isFinite(from.getTime()) || to && !Number.isFinite(to.getTime())) throw new Error('日期格式无效')
  if (from && to && from.getTime() >= to.getTime()) throw new Error('结束日期不得早于开始日期')
  return { from: from ? from.toISOString() : '', to: to ? to.toISOString() : '' }
}

