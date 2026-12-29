import { useState, type FormEvent } from 'react'
import { Alert, Table, Tag, type TableColumnsType } from 'antd'
import { DataTransferActions } from '@/components/data-transfer-actions'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { ANOMALY_TIME_MODES, anomalyOriginLabel, anomalyRecoveryText, anomalyTimeBasisLabel, shanghaiDayRange } from '@/lib/anomaly'
import { getAnomalyDetail, getAnomalyHandlingHistory, queryAnomalies, type AnomalyDetail, type AnomalyEvent, type AnomalyOccurrence, type AnomalyTimeMode, type FaultHandling } from '@/lib/duty-api'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Empty, ErrorNotice, Loading, PageHeading, Pager } from '@/components/common'
import { PageHelp } from '@/components/page-tools'
import { dateTime } from '@/lib/format'
import './duty-faults.css'

function timeText(value: string | null, basis: AnomalyEvent['first_time_basis']) {
  if (!value) return '时间未知'
  return basis === 'RECEIVED' ? `${dateTime(value)}（接收时间）` : dateTime(value)
}

function originTag(origin: AnomalyEvent['origin']) {
  return <Tag color={origin === 'RULE' ? 'gold' : 'blue'}>{anomalyOriginLabel(origin)}</Tag>
}

export function FaultHistoryPage() {
  const session = useSession()
  const scope = JSON.stringify([session.generation, session.audience, session.scopeTenantIds, session.scopePlaceIds, session.scopeInitialized])
  return <FaultHistoryContent key={scope}/>
}

function FaultHistoryContent() {
  const session = useSession()
  const scopeKey = `${session.scopeTenantIds.join(',')}:${session.scopePlaceIds.join(',')}:${session.scopeInitialized}`
  const empty = session.scopeInitialized && session.scopeTenantIds.length === 0 && session.scopePlaceIds.length === 0
  const [page, setPage] = useState(1)
  const [keyword, setKeyword] = useState(''), [dateFrom, setDateFrom] = useState(''), [dateTo, setDateTo] = useState('')
  const [mode, setMode] = useState<AnomalyTimeMode>('EXISTS'), [filterError, setFilterError] = useState('')
  const initialRange = { keyword: '', from: '', to: '', mode: 'EXISTS' as AnomalyTimeMode }
  const [applied, setApplied] = useState(initialRange), [selected, setSelected] = useState<AnomalyEvent | null>(null)
  const enabled = session.scopeInitialized && !empty && session.permissions.includes('device:read')
  const result = useResource(`anomaly-history:${scopeKey}:${page}:${JSON.stringify(applied)}`, signal => queryAnomalies(page, {
    keyword: applied.keyword, from: applied.from, to: applied.to, mode: applied.mode,
  }, signal), enabled)
  const data = result.data

  function changePage(next: number) { setSelected(null); setPage(next) }
  function applyFilters(event: FormEvent) {
    event.preventDefault()
    try {
      const range = shanghaiDayRange(dateFrom, dateTo)
      setFilterError(''); setApplied({ keyword: keyword.trim(), from: range.from, to: range.to, mode }); changePage(1)
    } catch (error) { setFilterError(error instanceof Error ? error.message : '时间范围无效') }
  }
  function clear() {
    setKeyword(''); setDateFrom(''); setDateTo(''); setMode('EXISTS'); setFilterError('')
    setApplied(initialRange); changePage(1)
  }
  const customer = session.audience === 'customer'
  const title = customer ? '故障历史' : '异常历史'
  const exportFilters = { unit_ids: session.scopeTenantIds.join(','), place_ids: session.scopePlaceIds.join(','), keyword: applied.keyword, from: applied.from, to: applied.to, mode: applied.mode }

  return <section className="duty-fault-page">
    <PageHeading eyebrow={customer ? 'DUTY · FAULT HISTORY' : '运行中心 / 异常管理'} title={title}
      description="同一设备同类异常至有依据恢复只计一次；按首次异常时间或与时段重叠筛选，并保留旧处置只读历史。">
      <PageHelp title="异常历史口径"><div className="form-stack">
        <p>同一设备同类异常在恢复前只列一次，保留首次异常时间、最近上报时间及累计上报次数；不同类型分别记录。</p>
        <p>默认「时段内存在」：只要异常持续时段与查询时段重叠即纳入，查询开始时刻恰好恢复的不纳入。「时段内新增」只看首次异常时间是否落在所选时段。按日期选择时包含首尾两日，按北京时间每日零时划分。</p>
        <p>只有来源恢复或有效上报等依据才结束异常；旧处置记录只读，不再人工关闭，也不把维护记录或换机当作恢复。</p>
      </div></PageHelp>
      <Button type="button" variant="outline" onClick={() => result.refresh()}>刷新异常历史</Button>
      <DataTransferActions kind="FAULTS" label="导出异常历史" filters={exportFilters}/>
    </PageHeading>
    <details className="secondary-controls"><summary>筛选异常历史{(applied.keyword || applied.from || applied.to || applied.mode !== 'EXISTS') && ' · 已启用筛选'}</summary>
      <Card><CardContent>
        <form className="device-workbench-grid" onSubmit={applyFilters}>
          <label className="field">设备名、位置、异常类型或来源编码<Input value={keyword} onChange={e => setKeyword(e.target.value)} placeholder="匹配设备、位置及异常类型"/></label>
          <label className="field">开始日期（含）<Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}/></label>
          <label className="field">结束日期（含）<Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}/></label>
          <label className="field">时间筛选方式<select className="native-select" value={mode} onChange={e => setMode(e.target.value as AnomalyTimeMode)}>{ANOMALY_TIME_MODES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
          <Button type="submit">筛选历史</Button>
          <Button type="button" variant="outline" onClick={clear}>清除筛选</Button>
        </form>
        {filterError && <Alert type="error" title={filterError} showIcon/>}
      </CardContent></Card>
    </details>
    {empty ? <Empty title="当前范围未选择"/> : result.loading && !data ? <Loading/> : result.error != null ? <ErrorNotice error={result.error} retry={result.refresh}/> : !data ? <Empty title="异常历史尚未确认"/> : <>
      <div className="device-workbench-metrics">
        <div><span>匹配异常事件</span><strong>{data.total}</strong></div>
        <div><span>本页异常事件</span><strong>{data.items.length}</strong></div>
      </div>
      <Card><CardContent>
        {data.items.length ? data.items.map(anomaly => <button type="button" key={anomaly.id} className="duty-event-row duty-event-button" onClick={() => setSelected(anomaly)}>
          <strong>{anomaly.device_name ?? anomaly.device_id}</strong>
          <time>{anomaly.first_at ? dateTime(anomaly.first_at) : '首次时间未知'}</time>
          <span>{anomaly.type_label} · {originTag(anomaly.origin)} · {anomalyRecoveryText(anomaly, dateTime)} · 累计上报 {anomaly.occurrence_count} 次</span>
          <small>{anomaly.device_address ?? '安装地址未记录'} · 最近 {timeText(anomaly.latest_at, anomaly.latest_time_basis)} · 来源 {anomaly.source_label ?? anomaly.source_code ?? '未提供'}</small>
        </button>) : <Empty title={data.total ? '本页无异常事件' : '当前条件未检索到异常事件'}/>}
        <Pager page={data.page} size={data.size} total={data.total} onChange={changePage}/>
      </CardContent></Card>
    </>}
    {selected && <AnomalyHistoryDetail key={selected.id} anomaly={selected} onClose={() => setSelected(null)}/>}
  </section>
}

function AnomalyHistoryDetail({ anomaly, onClose }: { anomaly: AnomalyEvent; onClose: () => void }) {
  const session = useSession()
  const scopeKey = JSON.stringify([session.scopeTenantIds, session.scopePlaceIds])
  const detail = useResource(`anomaly-detail:${scopeKey}:${anomaly.tenant_id}:${anomaly.id}`, signal => getAnomalyDetail(anomaly.id, anomaly.tenant_id, signal), true)
  const handling = useResource(`anomaly-handling:${scopeKey}:${anomaly.tenant_id}:${anomaly.id}`, signal => getAnomalyHandlingHistory(anomaly.id, anomaly.tenant_id, signal), true)
  const shown = detail.data?.anomaly ?? anomaly
  const occurrences: AnomalyOccurrence[] = detail.data?.occurrences ?? []
  const occurrenceColumns: TableColumnsType<AnomalyOccurrence> = [
    { title: '来源', dataIndex: 'source_kind', width: 140 },
    { title: '原始编码', dataIndex: 'source_code', width: 130, render: value => value ?? '未提供' },
    { title: '原始名称', dataIndex: 'source_label', width: 180, render: value => value ?? '未提供' },
    { title: '观察时间', key: 'observed', width: 190, render: (_, item) => timeText(item.observed_at, item.time_basis) },
    { title: '平台接收时间', key: 'received', width: 175, render: (_, item) => item.received_at ? dateTime(item.received_at) : '接收时间未知' },
    { title: '本项恢复', key: 'recovery', width: 160, render: (_, item) => !item.recovered ? '未恢复' : item.recovered_at ? `已恢复 ${dateTime(item.recovered_at)}` : '已恢复，时间未知' },
  ]
  const handlingColumns: TableColumnsType<FaultHandling> = [
    { title: '旧处置', dataIndex: 'handled', width: 90, render: value => value ? '已处置' : '未处置' },
    { title: '操作时间', dataIndex: 'updated_at', width: 175, render: dateTime },
    { title: '说明', dataIndex: 'note', render: value => value || '未填写' },
  ]
  return <Card><CardContent>
    <h2>异常详情</h2>
    <dl>
      <dt>异常事件ID</dt><dd>{shown.id}</dd>
      <dt>异常类型</dt><dd>{shown.type_label}</dd>
      <dt>判断来源</dt><dd>{originTag(shown.origin)}</dd>
      <dt>首次异常时间</dt><dd>{timeText(shown.first_at, shown.first_time_basis)} · 依据：{anomalyTimeBasisLabel(shown.first_time_basis)}</dd>
      <dt>最近上报时间</dt><dd>{timeText(shown.latest_at, shown.latest_time_basis)} · 依据：{anomalyTimeBasisLabel(shown.latest_time_basis)}</dd>
      <dt>累计上报次数</dt><dd>{shown.occurrence_count}</dd>
      <dt>恢复状态</dt><dd>{anomalyRecoveryText(shown, dateTime)}</dd>
      <dt>设备</dt><dd>{shown.device_name ?? shown.device_id} · {shown.device_address ?? '安装地址未知'}</dd>
      <dt>来源原始编码 / 名称</dt><dd>{shown.source_code ?? '未提供'} · {shown.source_label ?? '未提供'}</dd>
    </dl>
    {detail.error != null && <ErrorNotice error={detail.error} retry={detail.refresh}/>}
    {detail.loading && !detail.data ? <Loading/> : <div role="region" aria-label="原始上报记录">
      <h3>原始上报记录</h3>
      <Table<AnomalyOccurrence> rowKey="id" size="small" columns={occurrenceColumns} dataSource={occurrences} loading={detail.loading} pagination={false} scroll={{ x: 960 }}/>
    </div>}
    <details className="incident-review-history" open={!!handling.data?.length}>
      <summary>旧处置记录（只读，不再人工关闭）</summary>
      {handling.error != null && <ErrorNotice error={handling.error} retry={handling.refresh}/>}
      <Table<FaultHandling> rowKey={row => `${row.event_id}:${row.revision}`} size="small" columns={handlingColumns} dataSource={handling.data ?? []} loading={handling.loading} pagination={false} scroll={{ x: 480 }} locale={{ emptyText: '无旧处置记录' }}/>
    </details>
    <p className="muted-note">仅来源恢复或有效上报等依据结束异常；旧人工处置记录保留只读，不再作为异常状态依据。</p>
    <Button type="button" variant="outline" onClick={onClose}>关闭详情</Button>
  </CardContent></Card>
}
