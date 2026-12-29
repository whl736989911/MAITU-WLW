import { useState, type FormEvent } from 'react'
import { Table, Tag, type TableColumnsType } from 'antd'
import { queryAnomalies, type AnomalyEvent, type AnomalyTimeMode } from '@/lib/duty-api'
import { ANOMALY_TIME_MODES, anomalyOriginLabel, anomalyRecoveryText, anomalyTimeBasisLabel } from '@/lib/anomaly'
import { dateTime } from '@/lib/format'
import { useResource } from '@/lib/use-resource'
import { beijingInput, canonicalAlarmInstant } from '@/lib/alarm-workbench'
import { DataTransferActions } from './data-transfer-actions'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'

const emptyAnomalyFilters = { from: '', to: '', mode: 'EXISTS' as AnomalyTimeMode }

function AnomalyTime({ value, basis }: { value: string | null; basis?: AnomalyEvent['first_time_basis'] }) {
  if (!value) return <span>时间未知</span>
  return <time dateTime={value} title={value}>{dateTime(value)}{basis === 'RECEIVED' ? '（接收时间）' : ''}</time>
}

export function DeviceFaultRecords({ deviceId, tenantId }: { deviceId: string; tenantId: string }) {
  const [page, setPage] = useState(1)
  const [draft, setDraft] = useState({ ...emptyAnomalyFilters }), [appliedDraft, setAppliedDraft] = useState({ ...emptyAnomalyFilters }), [applied, setApplied] = useState({ ...emptyAnomalyFilters })
  const [error, setError] = useState<unknown>()
  const data = useResource(`device-detail-anomalies:${tenantId}:${deviceId}:${page}:${JSON.stringify(applied)}`, signal =>
    queryAnomalies(page, { device_id: deviceId, from: applied.from, to: applied.to, mode: applied.mode }, signal, tenantId))
  function apply(event: FormEvent) {
    event.preventDefault()
    try {
      const from = beijingInput(draft.from) ?? '', to = beijingInput(draft.to) ?? ''
      if (from && to && canonicalAlarmInstant(from) >= canonicalAlarmInstant(to)) throw new Error('结束时间必须晚于开始时间')
      setError(undefined); setApplied({ from, to, mode: draft.mode }); setAppliedDraft({ ...draft }); setPage(1); data.refresh()
    } catch (error) { setError(error) }
  }
  function clear() { setDraft({ ...emptyAnomalyFilters }); setAppliedDraft({ ...emptyAnomalyFilters }); setApplied({ ...emptyAnomalyFilters }); setPage(1); setError(undefined); data.refresh() }
  const columns: TableColumnsType<AnomalyEvent> = [
    { title: '异常类型', dataIndex: 'type_label', key: 'type', width: 200 },
    { title: '判断来源', dataIndex: 'origin', key: 'origin', width: 110, render: origin => <Tag color={origin === 'RULE' ? 'gold' : 'blue'}>{anomalyOriginLabel(origin)}</Tag> },
    { title: '首次异常时间', key: 'first', width: 200, render: (_, anomaly) => <AnomalyTime value={anomaly.first_at} basis={anomaly.first_time_basis}/> },
    { title: '最近上报时间', key: 'latest', width: 200, render: (_, anomaly) => <AnomalyTime value={anomaly.latest_at} basis={anomaly.latest_time_basis}/> },
    { title: '累计上报', dataIndex: 'occurrence_count', width: 95, align: 'right' },
    { title: '恢复状态', key: 'recovery', width: 190, render: (_, anomaly) => anomalyRecoveryText(anomaly, dateTime) },
    { title: '详情', key: 'detail', width: 260, render: (_, anomaly) => <details><summary>查看依据</summary><dl className="detail-list">
      <div><dt>异常事件标识</dt><dd className="mono">{anomaly.id}</dd></div>
      <div><dt>来源原始编码</dt><dd>{anomaly.source_code ?? '来源未提供'}</dd></div>
      <div><dt>来源原始名称</dt><dd>{anomaly.source_label ?? '来源未提供'}</dd></div>
      <div><dt>首次时间依据</dt><dd>{anomalyTimeBasisLabel(anomaly.first_time_basis)}</dd></div>
      <div><dt>最近时间依据</dt><dd>{anomalyTimeBasisLabel(anomaly.latest_time_basis)}</dd></div>
    </dl></details> },
  ]
  return <section aria-label="本设备故障记录">
    <div className="device-detail-toolbar"><Button type="button" variant="outline" size="sm" onClick={data.refresh}>刷新本设备故障</Button>{!data.loading && data.error == null && data.data && <DataTransferActions kind="FAULTS" label="导出本设备故障记录" filters={{ unit_ids: tenantId, device_id: deviceId, from: applied.from, to: applied.to, mode: applied.mode }}/>}</div>
    <details className="device-detail-filter"><summary>筛选异常记录</summary>
      <form onSubmit={apply}>
        <div className="device-detail-grid">
          <div className="field"><Label htmlFor="device-anomaly-mode">时间筛选方式</Label><select id="device-anomaly-mode" className="native-select" value={draft.mode} onChange={event => setDraft(old => ({ ...old, mode: event.target.value as AnomalyTimeMode }))}>{ANOMALY_TIME_MODES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></div>
          <div className="field"><Label htmlFor="device-fault-from">故障开始时间（北京时间，含）</Label><Input id="device-fault-from" type="datetime-local" step="1" value={draft.from} onChange={event => setDraft(old => ({ ...old, from: event.target.value }))}/></div>
          <div className="field"><Label htmlFor="device-fault-to">故障结束时间（北京时间，不含）</Label><Input id="device-fault-to" type="datetime-local" step="1" value={draft.to} onChange={event => setDraft(old => ({ ...old, to: event.target.value }))}/></div>
        </div>
        <div className="version-actions"><Button type="submit">查询故障记录</Button><Button type="button" variant="outline" onClick={clear}>清空故障条件</Button></div>
      </form>
    </details>
    {error != null && <ErrorNotice error={error}/>}
    {(draft.from !== appliedDraft.from || draft.to !== appliedDraft.to || draft.mode !== appliedDraft.mode) && <p className="muted-note">筛选条件尚未应用，翻页和导出仍沿用上次查询条件。</p>}
    <p className="muted-note">同一设备同类异常至有依据恢复只计一次；默认按时段内存在筛选，可切换时段内新增。离线为规则判断，低电量仅按设备实报，不使用电量读数推断；旧处置只读保留。</p>
    {data.loading ? <Loading/> : data.error != null ? <ErrorNotice error={data.error} retry={data.refresh}/> : !data.data ? <Empty title="本设备异常记录尚未确认"/> : <>
      {data.data.items.length === 0 ? <Empty title={data.data.total ? '当前页没有异常记录' : applied.from || applied.to || applied.mode !== 'EXISTS' ? '本设备暂无符合条件的异常记录' : '本设备暂无异常记录'}/> : <Table<AnomalyEvent> rowKey="id" size="small" columns={columns} dataSource={data.data.items} pagination={false} scroll={{ x: 1260 }}/>}
      <Pager page={data.data.page} size={data.data.size} total={data.data.total} onChange={setPage}/>
    </>}
  </section>
}
