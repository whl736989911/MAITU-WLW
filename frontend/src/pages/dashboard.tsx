import { DeviceLookup } from '@/components/device-lookup'
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, BatteryLow, BellRing, Cable, ChevronRight, Clock3, Coins, Radio, Volume2, WifiOff, Wrench } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import { alarmChangeTenant, getAlarmChanges } from '@/lib/alarm-changes'
import { useResource } from '@/lib/use-resource'
import { useSession } from '@/lib/store'
import { dateTime, reported, statusLabel } from '@/lib/format'
import { alarmTimeText } from '@/lib/alarm-time'
import { allowedPage, type Alarm, type PageName } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { PageHelp } from '@/components/page-tools'
import { AlarmReview } from '@/components/alarm-review'
import { AssetAttention } from '@/components/asset-service'
import { CoverageList } from '@/pages/notification-assurance'
import { publishObjectChange, useObjectRevision } from '@/lib/object-events'
import { Empty, ErrorNotice, Loading, PageHeading, RefreshButton } from '@/components/common'
import './dashboard.css'

const DeviceDetail = lazy(() => import('@/components/device-detail').then(module => ({ default: module.DeviceDetail })))

function BaselineCheck() {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  async function check() {
    setBusy(true)
    setNote('')
    try {
      const snapshot = await getAlarmChanges({})
      setNote(`单位变更基线 ${dateTime(snapshot.as_of)} · 待处理 ${snapshot.pending_count}。仅检查基线，不代表已补齐历史报警。`)
    } catch (error) { setNote(`检查失败：${errorMessage(error)}`) }
    finally { setBusy(false) }
  }
  return <><Button variant="outline" disabled={busy} onClick={check}>{busy ? '检查中…' : '检查报警基线'}</Button>{note && <p role="status">{note}</p>}</>
}

function SoundTest() {
  const [note, setNote] = useState('')
  const [playing, setPlaying] = useState(false)
  const active = useRef<AudioContext | null>(null)
  useEffect(() => () => { void active.current?.close(); active.current = null }, [])
  async function play() {
    setPlaying(true)
    setNote('')
    try {
      const ctx = new AudioContext()
      active.current = ctx
      await ctx.resume()
      if (active.current !== ctx) return
      const tone = ctx.createOscillator(), gain = ctx.createGain()
      tone.connect(gain).connect(ctx.destination)
      const now = ctx.currentTime
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(0.08, now + 0.04)
      gain.gain.linearRampToValueAtTime(0, now + 0.65)
      tone.onended = () => {
        if (active.current !== ctx) return
        void ctx.close()
        active.current = null
        setPlaying(false)
        setNote('测试音已结束。若未听到，请检查手机静音、音量和输出设备。')
      }
      tone.start(now)
      tone.stop(now + 0.65)
    } catch {
      void active.current?.close()
      active.current = null
      setPlaying(false)
      setNote('无法播放测试音，请检查浏览器声音权限。')
    }
  }
  return <><Button variant="outline" disabled={playing} onClick={play}><Volume2/>{playing ? '播放中…' : '测试声音'}</Button>{note && <p role="status">{note}</p>}</>
}

function WorkPanel({ title, icon, action, children }: { title: string; icon: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section className="ops-panel ops-focus-panel" aria-label={title}>
    <header><h2>{icon}{title}</h2>{action}</header>
    {children}
  </section>
}

function NotificationBalances({ tenantIds, placeIds, scopeKey, open }: { tenantIds: string[]; placeIds: string[]; scopeKey: string; open: () => void }) {
  const accounts = useResource(`workbench-notification-balances:${scopeKey}`, signal => api.notificationResources(signal, tenantIds, placeIds))
  const rows = accounts.data ?? []
  return <>
    <p className="muted-note">各账户独立列示。安装点实际可用次数取决于扣费顺序和补扣设置，请在通知保障中核对。</p>
    {accounts.loading ? <Loading/> : accounts.error != null ? <ErrorNotice error={accounts.error} retry={accounts.refresh}/> : !rows.length ? <Empty title="当前范围无通知资源账户"/> : <div className="ops-balance-list">
      {rows.map(account => {
        return <button key={account.id} type="button" className="service-line ops-balance-line" onClick={open} aria-label={`查看 ${account.owner_name} 的通知余额与流水`}>
          <strong>{account.owner_name}{!account.enabled && '（停用）'}</strong>
          <span>{account.tenant_name ? `${account.tenant_name} · ` : ''}短信剩余 {account.sms_remaining} 条 · 语音剩余 {account.voice_remaining} 次</span>
          <b>余额与流水 ›</b>
        </button>
      })}
    </div>}
  </>
}

export function Dashboard() {
  const { audience, permissions, navigate, scopeTenantIds, scopePlaceIds, scopeInitialized } = useSession()
  const management = audience === 'management'
  const empty = management && !scopeTenantIds.length && !scopePlaceIds.length
  const enabled = scopeInitialized && !empty && permissions.includes('summary:read')
  const scopeKey = JSON.stringify([scopeTenantIds, scopePlaceIds])
  const can = (page: PageName) => allowedPage(page, audience, permissions)
  const canAssets = management && can('devices')
  const canCoverage = management && can('notification-contacts')
  const canBalances = management && can('notification-resources')
  const summary = useResource(`summary:${scopeKey}`, signal => api.summary(signal, scopeTenantIds, scopePlaceIds), enabled)
  const ops = useResource('ops-overview', api.opsOverview, enabled && management)
  const alarms = useResource(`summary-alarms:${scopeKey}`, signal => api.alarms(1, 6, signal, scopeTenantIds, scopePlaceIds), enabled && !management && can('alarms'))
  const [selected, setSelected] = useState<Alarm | null>(null)
  const [deviceFile, setDeviceFile] = useState<{ id: string; tenantId: string } | null>(null)
  const [workbenchRevision, setWorkbenchRevision] = useState(0)
  const events = useObjectRevision('events'), devices = useObjectRevision('devices'), organization = useObjectRevision('organization')
  const previous = useRef({ events, devices, organization })
  useEffect(() => {
    const last = previous.current
    if (last.events !== events || last.devices !== devices || last.organization !== organization) {
      alarms.refresh(); summary.refresh(); ops.refresh(); setWorkbenchRevision(value => value + 1)
      previous.current = { events, devices, organization }
    }
  }, [events, devices, organization, alarms.refresh, summary.refresh, ops.refresh])
  const refresh = () => { summary.refresh(); ops.refresh(); alarms.refresh(); setWorkbenchRevision(value => value + 1) }
  const data = summary.loading ? undefined : summary.data
  const live = ops.data
  const link = (target: PageName, label: string) => can(target) && <Button variant="link" onClick={() => navigate(target)}>{label}<ArrowRight size={15}/></Button>
  const metrics = [
    ['离线策略命中', data?.offline, WifiOff], ['低电量设备', data?.low_battery, BatteryLow],
    ['未处理报警', data?.unhandled_alarms, BellRing], ['今日报警', data?.today_alarms, Clock3],
  ] as const
  if (deviceFile) return <Suspense fallback={<Loading/>}><DeviceDetail deviceId={deviceFile.id} tenantId={deviceFile.tenantId} close={() => setDeviceFile(null)}/></Suspense>
  return <div className="ops-home">
    <PageHeading eyebrow="运行监测" title="管理工作台" description={data && summary.loadedAt ? `当前筛选 · 设备摘要读取于 ${summary.loadedAt.toLocaleTimeString('zh-CN', { hour12: false })}` : undefined}>
      <PageHelp title="数据与处置边界" label="数据说明"><p>当前筛选范围与全部授权范围分开展示，空范围不读取。设备待接入、到期和维护到期进入设备档案核对；通知缺失按单位规则和设备路径核对；余额按短信、语音分别计量。</p><p>平台观察报警并按权限保留复核入口，客户现场的报警处置由用户端用户主责。人工处置、通知受理和余额变化都不代表设备恢复或已送达。</p></PageHelp>
      {enabled && <RefreshButton onClick={refresh}/>}
    </PageHeading>
    {!scopeInitialized ? <Loading/> : empty ? <Empty title="当前范围未选择">请打开单位/位置筛选，选择现场范围；空范围不读取设备、报警、通知或余额数据。</Empty> : !enabled ? <Empty title="无概览读取权限"/> : <>
      {canAssets && <DeviceLookup key={scopeKey} open={device => setDeviceFile({ id: device.id, tenantId: device.tenant_id! })}/>}
      {summary.error != null && <ErrorNotice error={summary.error} retry={summary.refresh}/>}
      <div className="ops-section-heading">
        <div><h2>当前筛选范围</h2><p>设备、报警和通知均按左侧单位/位置筛选读取；点击条目进入对应对象。</p></div>
      </div>
      <section className="dashboard-stat-strip" aria-label="当前风险摘要">
        {metrics.map(([label, value, Icon]) => <div key={label}><span><Icon size={16}/>{label}</span><strong>{summary.loading ? '…' : value ?? '未知'}</strong></div>)}
      </section>
      {(canAssets || canCoverage || canBalances) && <div className="ops-focus-grid" key={`${scopeKey}:${workbenchRevision}`}>
        {canAssets && <WorkPanel title="设备待接入、到期" icon={<Wrench size={18}/>} action={link('devices', '设备资产')}>
          <AssetAttention inspect={(deviceId, tenantId) => setDeviceFile({ id: deviceId, tenantId })}/>
        </WorkPanel>}
        {canCoverage && <WorkPanel title="通知保障" icon={<BellRing size={18}/>}>
          <CoverageList compact/>
        </WorkPanel>}
        {canBalances && <WorkPanel title="通知余额" icon={<Coins size={18}/>} action={link('notification-resources', '资源与流水')}>
          <NotificationBalances tenantIds={scopeTenantIds} placeIds={scopePlaceIds} scopeKey={`${scopeKey}:${workbenchRevision}`} open={() => navigate('notification-resources')}/>
        </WorkPanel>}
      </div>}
      <div className="ops-grid">
        {management ? <section className="ops-panel">
          <header><h2>报警跟踪</h2>{link('alarms', '查看报警')}</header>
          <p className="muted-note">现场报警由用户端用户核查处置。需要排查漏报时，请核对设备上报和通知发送记录。</p>
          {link('notification-deliveries', '通知发送记录')}
        </section> : <section className="ops-panel">
          <header><h2>最新报警</h2>{link('alarms', '全部报警')}</header>
          {!can('alarms') ? <Empty title="无报警查看权限"/> : alarms.loading ? <Loading/> : alarms.error != null ? <ErrorNotice error={alarms.error} retry={alarms.refresh}/> : alarms.data?.items.length ? alarms.data.items.map(alarm =>
            <button key={alarm.id} type="button" className="ops-event" onClick={() => setSelected(alarm)}>
              <span><b data-type={alarm.event_type}>{statusLabel(alarm.event_type)}</b> · {statusLabel(alarm.response_state)}</span>
              <strong>{reported(alarm.device_name)} · {reported(alarm.address)}</strong>
              <small>{alarmTimeText(alarm)}</small><ChevronRight size={18}/>
            </button>) : <Empty title="暂无报警记录"/>}
        </section>}
        <aside className="ops-stack">
          <section className="ops-panel">
            <header><h2><Radio size={18}/>设备概况</h2>{link('devices', '设备资产')}</header>
            <dl><dt>设备总数</dt><dd>{data?.device_total ?? '未知'}</dd><dt>在线</dt><dd>{data?.online ?? '未知'}</dd><dt>未激活</dt><dd>{data?.unactivated ?? '未知'}</dd><dt>上报超时，离线未确认</dt><dd>{data?.unknown_connectivity ?? '未知'}</dd></dl>
          </section>
        </aside>
      </div>
      {management && <section className="ops-section ops-all-scope" aria-label="全部授权范围概览">
        <div className="ops-section-heading">
          <div><h2><Cable size={18}/>全部授权范围 · 运营异常</h2><p>不随单位和位置筛选变化；平台观察接入、任务和报警积压，不替代用户端处置。</p></div>
          <div className="ops-link-row">{can('messages') ? link('messages', '消息追踪') : link('tasks', '历史处理记录')}</div>
        </div>
        <section className="ops-panel" aria-label="全部授权范围">
          {ops.loading ? <Loading/> : ops.error != null ? <ErrorNotice error={ops.error} retry={ops.refresh}/> : !live ? <Empty title="运营摘要尚未确认"/> : <dl>
            <dt>未处理报警</dt><dd>{live.alarms.unhandled}</dd><dt>其中仍为火警</dt><dd data-fire={live.alarms.fire > 0}>{live.alarms.fire}</dd>
            {live.alarms.unhandled > 0 && <><dt>最早发生（含未核验历史时间）</dt><dd>{live.alarms.oldest_unhandled_at ? dateTime(live.alarms.oldest_unhandled_at) : '未知'}</dd></>}
            <dt>待处理报文</dt><dd>{live.tasks.raw_message_pending}</dd><dt>待重解析</dt><dd>{live.tasks.reparse_pending}</dd><dt>未发布变更</dt><dd>{live.channel.pending}</dd>
            <dt>启用来源</dt><dd>{live.sources.enabled}</dd><dt>最近接收</dt><dd>{dateTime(live.sources.last_received_at)}</dd>
          </dl>}
          {!ops.loading && ops.error == null && live && <p className="muted-note">{live.semantics}</p>}
        </section>
      </section>}
      <div className="ops-tools">
        <SoundTest/>{management && can('alarms') && (alarmChangeTenant() ? <BaselineCheck key={scopeKey}/> : <p>检查报警基线需仅选择一个单位，不选具体位置。</p>)}
      </div>
    </>}
    {!management && <AlarmReview alarm={selected} onClose={() => setSelected(null)} onReviewed={() => publishObjectChange('events')}/>}
  </div>
}
