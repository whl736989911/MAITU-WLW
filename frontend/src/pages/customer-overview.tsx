import { useState } from 'react'
import { BellRing, CircleAlert, Radio, Wifi, WifiOff } from 'lucide-react'
import { AlarmReview } from '@/components/alarm-review'
import { Empty, ErrorNotice, Loading, PageHeading, RefreshButton, Status } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { alarmTimeText } from '@/lib/alarm-time'
import { api } from '@/lib/api'
import { reported } from '@/lib/format'
import { publishObjectChange, useObjectRevision } from '@/lib/object-events'
import { useSession } from '@/lib/store'
import { allowedPage, type Alarm } from '@/lib/types'
import { useResource } from '@/lib/use-resource'

export function CustomerOverviewPage() {
  const { scopeInitialized, scopeTenantIds, scopePlaceIds, permissions, navigate } = useSession()
  const events = useObjectRevision('events'), devices = useObjectRevision('devices'), organization = useObjectRevision('organization')
  const readAlarms = allowedPage('alarms', 'customer', permissions)
  const readDevices = allowedPage('devices', 'customer', permissions)
  const scope = JSON.stringify([scopeTenantIds, scopePlaceIds])
  const summary = useResource(`customer-home:summary:${scope}:${events}:${devices}:${organization}`, signal => api.summary(signal, scopeTenantIds, scopePlaceIds), scopeInitialized)
  const alarms = useResource(`customer-home:alarms:${scope}:${events}:${organization}`, signal => api.alarms(1, 6, signal, scopeTenantIds, scopePlaceIds), scopeInitialized && readAlarms)
  const [selected, setSelected] = useState<Alarm | null>(null)
  const data = summary.data
  const stats = [
    { label: '设备总数', value: data?.device_total, icon: Radio, tone: 'blue' },
    { label: '在线设备', value: data?.online, icon: Wifi, tone: 'green' },
    { label: '离线设备', value: data?.offline, icon: WifiOff, tone: 'amber' },
    { label: '待处理报警', value: data?.unhandled_alarms, icon: BellRing, tone: 'red' },
  ]
  const breakdown = [
    ['在线', data?.online], ['离线', data?.offline], ['未激活', data?.unactivated],
    ['状态未确认', data?.unknown_connectivity], ['低电量', data?.low_battery],
  ] as const

  return <section className="legacy-overview">
    <PageHeading eyebrow="首页" title="控制台" description="查看本单位授权范围内的设备与警情。">
      <RefreshButton onClick={() => { summary.refresh(); if (readAlarms) alarms.refresh() }}/>
    </PageHeading>
    {summary.error != null && <ErrorNotice error={summary.error} retry={summary.refresh}/>}
    <div className="legacy-summary-grid" aria-label="今日概况" aria-busy={summary.loading}>
      {stats.map(({ label, value, icon: Icon, tone }) => <Card key={label}><CardContent><span className={`legacy-stat-icon legacy-stat-${tone}`}><Icon size={22}/></span><div><span>{label}</span><strong>{summary.loading && !data ? '…' : value ?? '—'}</strong></div></CardContent></Card>)}
    </div>
    <div className="legacy-overview-panels">
      <Card><CardContent>
        <div className="legacy-panel-title"><h2><Radio size={17}/>设备概况</h2>{readDevices && <Button type="button" variant="ghost" onClick={() => navigate('devices')}>设备信息</Button>}</div>
        {summary.loading && !data ? <Loading/> : <dl className="legacy-overview-list">{breakdown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>}
      </CardContent></Card>
      {readAlarms && <Card><CardContent>
        <div className="legacy-panel-title"><h2><BellRing size={17}/>最新警情</h2><Button type="button" variant="ghost" onClick={() => navigate('alarms')}>查看全部警情</Button></div>
        {alarms.error != null ? <ErrorNotice error={alarms.error} retry={alarms.refresh}/> : alarms.loading && !alarms.data ? <Loading/> : alarms.data?.items.length ?
          <ul className="legacy-alert-list">{alarms.data.items.map(alarm => <li key={alarm.id}><button type="button" onClick={() => setSelected(alarm)}><CircleAlert size={17}/><span><strong>{alarm.device_name || '未命名设备'}</strong><small>{reported(alarm.address)} · {alarmTimeText(alarm)}</small></span>{alarm.history_only ? '历史补传（仅留档）' : <Status value={alarm.response_state} dimension="response"/>}</button></li>)}</ul> : <Empty title="暂无警情"/>}
      </CardContent></Card>}
    </div>
    <AlarmReview alarm={selected} onClose={() => setSelected(null)} onReviewed={() => publishObjectChange('events')}/>
  </section>
}
