import { useState, type FormEvent } from 'react'
import { Alert, Button as AntButton, Card, Col, Grid, Row, Space, Statistic, Table, Tag, Typography, type TableColumnsType } from 'antd'
import { DataTransferActions } from '@/components/data-transfer-actions'
import { Sheet, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PageHelp } from '@/components/page-tools'
import { Empty, ErrorNotice, Loading, PageHeading, Pager } from '@/components/common'
import { IncidentReviewSheet, IncidentReviewSummary } from '@/components/incident-review-layout'
import { useReviewListReturn } from '@/components/use-review-list-return'
import { anomalyOriginLabel, anomalyRecoveryText, anomalyTimeBasisLabel } from '@/lib/anomaly'
import { dateTime } from '@/lib/format'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { getAnomalyDetail, getAnomalyHandlingHistory, queryAnomalies, queryCurrentAnomalyDevices, type AnomalyDetail, type AnomalyEvent, type AnomalyOccurrence, type CurrentAnomalyDevice, type FaultHandling } from '@/lib/duty-api'
import './duty-faults.css'

export function DeviceFaultsPage() {
  const session = useSession()
  const scope = JSON.stringify([session.generation, session.audience, session.scopeTenantIds, session.scopePlaceIds, session.scopeInitialized])
  return <FaultsContent key={scope}/>
}

function timeText(value: string | null, basis?: AnomalyEvent['first_time_basis']) {
  if (!value) return '时间未知'
  return basis === 'RECEIVED' ? `${dateTime(value)}（接收时间）` : dateTime(value)
}

function originTag(origin: AnomalyEvent['origin']) {
  return <Tag color={origin === 'RULE' ? 'gold' : 'blue'}>{anomalyOriginLabel(origin)}</Tag>
}

function FaultsContent() {
  const session = useSession()
  const [page, setPage] = useState(1)
  const [keyword, setKeyword] = useState(''), [applied, setApplied] = useState('')
  const [view, setView] = useState<'device' | 'event'>('device')
  const [selectedDevice, setSelectedDevice] = useState<CurrentAnomalyDevice | null>(null)
  const [selectedEvent, setSelectedEvent] = useState<AnomalyEvent | null>(null)
  const empty = session.scopeInitialized && session.scopeTenantIds.length === 0 && session.scopePlaceIds.length === 0
  const enabled = session.scopeInitialized && !empty && session.permissions.includes('device:read')
  const scopeKey = JSON.stringify([session.scopeTenantIds, session.scopePlaceIds])
  const devices = useResource(`current-anomalies:devices:${scopeKey}:${page}:${applied}`, signal => queryCurrentAnomalyDevices(page, applied, signal), enabled && view === 'device')
  const events = useResource(`current-anomalies:events:${scopeKey}:${page}:${applied}`, signal => queryAnomalies(page, { keyword: applied, current_only: true }, signal), enabled && view === 'event')
  const result = view === 'device' ? devices : events
  const sheetOpen = !!selectedDevice || !!selectedEvent
  const listReturn = useReviewListReturn(`${view}:${scopeKey}`, !result.loading && !sheetOpen)
  const customer = session.audience === 'customer'
  const filters = { unit_ids: session.scopeTenantIds.join(','), place_ids: session.scopePlaceIds.join(','), keyword: applied, current_only: 'true' }

  function applyFilters(event: FormEvent) {
    event.preventDefault()
    setPage(1); setSelectedDevice(null); setSelectedEvent(null); setApplied(keyword.trim())
  }
  function closeSheet() { setSelectedDevice(null); setSelectedEvent(null) }
  function changeView(next: 'device' | 'event') { setView(next); setPage(1); closeSheet() }

  const deviceColumns: TableColumnsType<CurrentAnomalyDevice> = [
    { title: '设备', dataIndex: 'device_name', key: 'device', width: 220, ellipsis: true, render: (value, device) => <Typography.Text title={device.device_id}>{value ?? device.device_id}</Typography.Text> },
    { title: '安装位置', dataIndex: 'device_address', width: 220, ellipsis: true, render: value => value ?? '未记录' },
    { title: '当前异常（类型 · 首次 · 最近）', key: 'anomalies', render: (_, device) => <div className="duty-anomaly-lines">
      {device.anomalies.map(anomaly => <div key={anomaly.id} className="duty-anomaly-line">
        <strong>{anomaly.type_label}</strong> {originTag(anomaly.origin)}
        <span>首次 {timeText(anomaly.first_at, anomaly.first_time_basis)} · 最近 {timeText(anomaly.latest_at, anomaly.latest_time_basis)} · 上报 {anomaly.occurrence_count} 次</span>
      </div>)}
    </div> },
    { title: '操作', key: 'actions', width: 110, fixed: 'right', render: (_, device) => <AntButton type="link" data-review-entry={JSON.stringify([device.tenant_id, device.device_id])} onClick={() => setSelectedDevice(device)}>查看异常</AntButton> },
  ]
  const eventColumns: TableColumnsType<AnomalyEvent> = [
    { title: '设备', key: 'device', width: 200, ellipsis: true, render: (_, anomaly) => <Typography.Text title={anomaly.device_id}>{anomaly.device_name ?? anomaly.device_id}</Typography.Text> },
    { title: '安装位置', dataIndex: 'device_address', width: 200, ellipsis: true, render: value => value ?? '未记录' },
    { title: '异常类型', dataIndex: 'type_label', width: 180, ellipsis: true },
    { title: '判断来源', dataIndex: 'origin', width: 110, render: origin => originTag(origin) },
    { title: '首次异常时间', key: 'first', width: 190, render: (_, anomaly) => timeText(anomaly.first_at, anomaly.first_time_basis) },
    { title: '最近上报时间', key: 'latest', width: 190, render: (_, anomaly) => timeText(anomaly.latest_at, anomaly.latest_time_basis) },
    { title: '累计上报', dataIndex: 'occurrence_count', width: 100, align: 'right' },
    { title: '恢复状态', key: 'state', width: 190, render: (_, anomaly) => anomalyRecoveryText(anomaly, dateTime) },
    { title: '操作', key: 'actions', width: 110, fixed: 'right', render: (_, anomaly) => <AntButton type="link" data-review-entry={anomaly.id} onClick={() => setSelectedEvent(anomaly)}>查看详情</AntButton> },
  ]

  return <section className="duty-fault-page">
    <PageHeading eyebrow={customer ? '运行中心 / 故障' : '运行中心 / 异常管理'} title={customer ? '设备故障' : '当前异常'}
      description="按设备汇总当前尚未有恢复依据的异常；同一设备同类异常持续期间只计一次，不同类型和各自时间分别展示。">
      <PageHelp title="当前异常口径"><div className="form-stack">
        <p>设备明确上报的故障按来源报文记录；离线按有效上报超时的平台规则判断，并标明规则判断来源。低电量仅按设备明确上报记录，不按电量读数或阈值推断。</p>
        <p>只有对应的来源恢复或有效上报等依据才能结束异常；停止上报、换机、归档和填写维护记录都不是恢复证据。旧处置记录只读保留，不再人工关闭异常。</p>
      </div></PageHelp>
      <Button variant="outline" onClick={result.refresh}>刷新</Button>
      {enabled && <DataTransferActions kind="FAULTS" label="导出当前异常" tenantId={customer ? session.user?.tenant_id ?? undefined : undefined} filters={filters}/>}
    </PageHeading>
    <Card size="small">
      <form className="device-workbench-grid" onSubmit={applyFilters}>
        <div className="field"><Label htmlFor="anomaly-keyword">设备、位置或异常类型</Label><Input id="anomaly-keyword" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="输入设备编号、名称、地址或异常类型"/></div>
        <Space wrap>
          <Button type="submit">筛选</Button>
          <Button variant="outline" onClick={() => { setKeyword(''); setApplied(''); setPage(1); closeSheet() }}>重置</Button>
          <Button variant={view === 'device' ? 'default' : 'outline'} onClick={() => changeView('device')}>按设备汇总</Button>
          <Button variant={view === 'event' ? 'default' : 'outline'} onClick={() => changeView('event')}>按异常事件</Button>
        </Space>
      </form>
    </Card>
    {empty ? <Empty title="当前范围未选择"/> : <>
      {result.error != null && <ErrorNotice error={result.error} retry={result.refresh}/>}
      {view === 'device' && devices.data && <Row gutter={[16, 16]} style={{ margin: '16px 0' }}>
        <Col span={12}><Card size="small"><Statistic title="当前异常设备" value={devices.data.total}/></Card></Col>
        <Col span={12}><Card size="small"><Statistic title="本页当前异常事件" value={devices.data.items.reduce((total, device) => total + device.anomalies.length, 0)}/></Card></Col>
      </Row>}
      {view === 'event' && events.data && <Row gutter={[16, 16]} style={{ margin: '16px 0' }}>
        <Col span={12}><Card size="small"><Statistic title="当前异常事件" value={events.data.total}/></Card></Col>
        <Col span={12}><Card size="small"><Statistic title="本页事件" value={events.data.items.length}/></Card></Col>
      </Row>}
      <div {...listReturn.listProps} role="region" aria-label="当前异常查询结果"><Card title={view === 'device' ? '按设备查看当前异常' : '按异常事件查看'} size="small">
        {view === 'device' ? (devices.loading ? <Loading/> : devices.data?.items.length ? <Table<CurrentAnomalyDevice> rowKey={device => JSON.stringify([device.tenant_id, device.device_id])} size="small" columns={deviceColumns} dataSource={devices.data.items} loading={devices.loading} scroll={{ x: 980 }} pagination={{ current: devices.data.page, pageSize: devices.data.size, total: devices.data.total, showSizeChanger: false, onChange: setPage }}/> : <Empty title={applied ? '当前筛选没有未恢复异常' : '当前没有未恢复异常'}/>) :
          (events.loading ? <Loading/> : events.data?.items.length ? <Table<AnomalyEvent> rowKey="id" size="small" columns={eventColumns} dataSource={events.data.items} loading={events.loading} scroll={{ x: 1380 }} pagination={{ current: events.data.page, pageSize: events.data.size, total: events.data.total, showSizeChanger: false, onChange: setPage }}/> : <Empty title={applied ? '当前筛选没有未恢复异常' : '当前没有未恢复异常'}/>)}
      </Card></div>
    </>}
    <Sheet open={sheetOpen} onOpenChange={open => { if (!open) closeSheet() }}><IncidentReviewSheet wide afterClose={listReturn.restore}>
      {selectedDevice && <DeviceAnomalyReview key={JSON.stringify([selectedDevice.tenant_id, selectedDevice.device_id])} device={selectedDevice}/>}
      {selectedEvent && <AnomalyDetailView anomaly={selectedEvent}/>}
    </IncidentReviewSheet></Sheet>
  </section>
}

function DeviceAnomalyReview({ device }: { device: CurrentAnomalyDevice }) {
  const [selected, setSelected] = useState<AnomalyEvent | null>(null)
  const deviceName = device.device_name ?? device.device_id
  if (selected) return <>
    <SheetTitle>{deviceName} · 异常详情</SheetTitle>
    <Button variant="outline" onClick={() => setSelected(null)}>返回设备当前异常</Button>
    <AnomalyDetailView anomaly={selected}/>
  </>
  const columns: TableColumnsType<AnomalyEvent> = [
    { title: '异常类型', dataIndex: 'type_label', width: 180 },
    { title: '判断来源', dataIndex: 'origin', width: 110, render: origin => originTag(origin) },
    { title: '首次异常时间', key: 'first', width: 190, render: (_, anomaly) => timeText(anomaly.first_at, anomaly.first_time_basis) },
    { title: '最近上报时间', key: 'latest', width: 190, render: (_, anomaly) => timeText(anomaly.latest_at, anomaly.latest_time_basis) },
    { title: '累计上报', dataIndex: 'occurrence_count', width: 95, align: 'right' },
    { title: '操作', key: 'inspect', width: 100, fixed: 'right', render: (_, anomaly) => <AntButton type="link" onClick={() => setSelected(anomaly)}>查看详情</AntButton> },
  ]
  return <>
    <SheetTitle>{deviceName}</SheetTitle>
    <Typography.Text type="secondary">{device.device_address ?? '安装地址未记录'}</Typography.Text>
    <Table<AnomalyEvent> rowKey="id" size="small" columns={columns} dataSource={device.anomalies} pagination={false} scroll={{ x: 880 }}/>
  </>
}

function AnomalyDetailView({ anomaly }: { anomaly: AnomalyEvent }) {
  const session = useSession()
  const scopeKey = JSON.stringify([session.scopeTenantIds, session.scopePlaceIds])
  const detail = useResource(`anomaly-detail:${scopeKey}:${anomaly.tenant_id}:${anomaly.id}`, signal => getAnomalyDetail(anomaly.id, anomaly.tenant_id, signal), true)
  const handling = useResource(`anomaly-handling:${scopeKey}:${anomaly.tenant_id}:${anomaly.id}`, signal => getAnomalyHandlingHistory(anomaly.id, anomaly.tenant_id, signal), true)
  const data = detail.data
  const shown = data?.anomaly ?? anomaly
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
  return <div className="incident-review-panel">
    <IncidentReviewSummary kind="fault" device={`${shown.device_name ?? shown.device_id} · ${shown.type_label}`} states={[
      { label: '判断来源', value: originTag(shown.origin) },
      { label: '当前状态', value: anomalyRecoveryText(shown, dateTime) },
    ]} facts={[
      { label: '安装位置', value: shown.device_address ?? '安装地址未记录' },
      { label: '异常类型', value: shown.type_label },
      { label: '首次异常时间', value: `${timeText(shown.first_at, shown.first_time_basis)}（依据：${anomalyTimeBasisLabel(shown.first_time_basis)}）` },
      { label: '最近上报时间', value: `${timeText(shown.latest_at, shown.latest_time_basis)}（依据：${anomalyTimeBasisLabel(shown.latest_time_basis)}）` },
      { label: '累计上报', value: `${shown.occurrence_count} 次` },
      ...(shown.source_code ? [{ label: '来源原始编码', value: shown.source_code }] : []),
      ...(shown.source_label ? [{ label: '来源原始名称', value: shown.source_label }] : []),
    ]}/>
    {detail.error != null && <ErrorNotice error={detail.error} retry={detail.refresh}/>}
    {detail.loading && !data ? <Loading/> : <div className="incident-review-history-panel" role="region" aria-label="原始上报记录">
      <h3>原始上报记录</h3>
      <Table<AnomalyOccurrence> rowKey="id" size="small" columns={occurrenceColumns} dataSource={data?.occurrences ?? []} loading={detail.loading} pagination={false} scroll={{ x: 960 }}/>
    </div>}
    <details className="incident-review-history" open={!!handling.data?.length}>
      <summary>旧处置记录（只读，不再人工关闭）</summary>
      {handling.error != null && <ErrorNotice error={handling.error} retry={handling.refresh}/>}
      <Table<FaultHandling> rowKey={row => `${row.event_id}:${row.revision}`} size="small" columns={handlingColumns} dataSource={handling.data ?? []} loading={handling.loading} pagination={false} scroll={{ x: 480 }} locale={{ emptyText: '无旧处置记录' }}/>
    </details>
  </div>
}
