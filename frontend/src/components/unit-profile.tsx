import { lazy, Suspense, useState } from 'react'
import { statusLabel } from '@/lib/format'
import { api } from '@/lib/api'
import { unitDirectoryApi } from '@/lib/unit-directory'
import { notificationApi } from '@/lib/notifications'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import { Button } from './ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
import { AssetAttention, MaintenanceHistory } from './asset-service'
import { UnitAccountAccess } from './unit-account-access'
import { LocalAnalysis } from './local-analysis'
import { CoverageList } from '@/pages/notification-assurance'
import { NotificationDebitPolicy } from './notification-debit-policy'

const DeviceDetail = lazy(() => import('./device-detail').then(m => ({ default: m.DeviceDetail })))
type TabKey = 'base' | 'places' | 'attention' | 'maintenance' | 'devices' | 'accounts' | 'contacts' | 'resources' | 'coverage'
const tabs: { key: TabKey; label: string; requires: string[] }[] = [
  { key: 'base', label: '基本信息与服务', requires: ['units:read'] },
  { key: 'places', label: '位置', requires: ['units:read'] },
  { key: 'attention', label: '设备健康', requires: ['device:read'] },
  { key: 'maintenance', label: '变更与维护', requires: ['maintenance:read', 'device:read'] },
  { key: 'devices', label: '设备', requires: ['device:read'] },
  { key: 'accounts', label: '账号', requires: ['users:read'] },
  { key: 'contacts', label: '通知联系人', requires: ['notification-config:read'] },
  { key: 'resources', label: '资源余额', requires: ['notification-resources:read'] },
  { key: 'coverage', label: '通知完整性', requires: ['notification-config:read'] },
]
type Props = { id: string; name: string; close: () => void }
export function UnitProfile({ id, name, close }: Props) {
  const { audience, permissions } = useSession()
  const [tab, setTab] = useState<TabKey>('base')
  const [page, setPage] = useState(1)
  const [deviceId, setDeviceId] = useState<string | null>(null)
  if (audience !== 'management' || !permissions.includes('units:read')) return null
  const visible = tabs.filter(item => item.requires.every(permission => permissions.includes(permission)))
  const active = visible.some(item => item.key === tab) ? tab : 'base'
  return <Sheet open onOpenChange={open => { if (!open) close() }}>
    <SheetContent className="review-sheet unit-profile" drawerWidth="min(960px, 100vw)">
      <SheetHeader><SheetTitle>{name} · 单位详情</SheetTitle></SheetHeader>
    <LocalAnalysis tenantId={id}/>
      <div className="review-body">
        {deviceId ? <Suspense fallback={<Loading/>}><DeviceDetail deviceId={deviceId} tenantId={id} close={() => setDeviceId(null)}/></Suspense> : <>
          <div className="filter-row">{visible.map(item =>
            <Button key={item.key} aria-pressed={active === item.key} variant={active === item.key ? 'default' : 'outline'} onClick={() => { setTab(item.key); setPage(1) }}>{item.label}</Button>)}</div>
          {active === 'base' && permissions.includes('summary:read') && <UnitSummary id={id}/>}
          <UnitView key={`${id}:${active}`} id={id} name={name} tab={active} page={page} change={setPage} inspect={setDeviceId}/>
        </>}
      </div>
    </SheetContent>
  </Sheet>
}

function UnitSummary({ id }: { id: string }) {
  const summary = useResource(`unit-summary:${id}`, signal => api.summary(signal, [id], []))
  if (summary.loading) return <Loading/>
  if (summary.error != null) return <ErrorNotice error={summary.error} retry={summary.refresh}/>
  const data = summary.data
  return data && <div className="service-line" aria-label="单位运行概况">
    <strong>设备 {data.device_total ?? '—'} 台</strong>
    <span>在线 {data.online ?? '—'}</span><span>未激活 {data.unactivated ?? '—'}</span>
    <span>低电量 {data.low_battery ?? '—'}</span><span>待用户核查报警 {data.unhandled_alarms ?? '—'}</span>
  </div>
}

function UnitView({ id, name, tab, page, change, inspect }: {
  id: string; name: string; tab: TabKey; page: number; change: (page: number) => void; inspect: (id: string) => void
}) {
  const [accountId, setAccountId] = useState<string | null>(null)
  const detail = useResource('unit:' + id, signal => unitDirectoryApi.detail(id, signal), tab === 'base')
  const places = useResource('unit-places:' + id, signal => api.places(signal, [id], [], true), tab === 'places')
  const devices = useResource(`unit-devices:${id}:${page}`, signal => api.devices(page, '', 20, signal, undefined, undefined, id, [id], []), tab === 'devices')
  const accounts = useResource(`unit-accounts:${id}:${page}`, signal => api.users(false, page, '', signal, [id], [], true), tab === 'accounts')
  const contacts = useResource(`unit-contacts:${id}:${page}`, signal => notificationApi.contacts(page, '', signal, id), tab === 'contacts')
  const resources = useResource('unit-resources:' + id, signal => api.notificationResources(signal, [id], []), tab === 'resources')
  if (tab === 'attention') return <>
    <p className="muted-note">设备健康与未结问题只列需跟进的设备：未激活、未登记安装、待验收、维护到期或临近、维修中等，不代表全部设备健康。</p>
    <AssetAttention tenantId={id} inspect={deviceId => inspect(deviceId)}/>
  </>
  if (tab === 'maintenance') return <MaintenanceHistory tenantId={id}/>
  if (tab === 'coverage') return <CoverageList tenantId={id}/>
  const result = tab === 'base' ? detail : tab === 'places' ? places : tab === 'devices' ? devices : tab === 'accounts' ? accounts : tab === 'contacts' ? contacts : resources
  if (result.loading) return <Loading/>
  if (result.error != null) return <ErrorNotice error={result.error} retry={result.refresh}/>
  const current = detail.data
  if (tab === 'base' && current) return <Table><TableBody>{[['统一社会信用代码',current.credit_code],
    ['行政区划',current.region_id],
    ['单位类别',current.unit_type],
    ['所属行业',current.industry],
    ['地址',[current.map_address,current.detail_address].filter(Boolean).join(' ')],
    ['联系人',[current.contact_name,current.contact_phone].filter(Boolean).join(' · ')],
    ['单位服务有效期',[current.service_start,current.service_end].filter(Boolean).join(' 至 ')],
    ['工程服务有效期',[current.engineering_service_start,current.engineering_service_end].filter(Boolean).join(' 至 ')],
    ['经纬度',current.latitude == null ? null : `${current.latitude}, ${current.longitude}`],
    ['备注',current.remark]].map(([label,value]) => <TableRow key={String(label)}><TableHead>{label}</TableHead><TableCell>{value || '—'}</TableCell></TableRow>)}</TableBody></Table>
  const rows = tab === 'devices' ? devices.data : tab === 'accounts' ? accounts.data : tab === 'contacts' ? contacts.data : undefined
  return <>
    {tab === 'places' && (places.data?.length ? <Table><TableBody>{places.data.map(p => <TableRow key={p.id}>
      <TableCell>{p.name}</TableCell><TableCell>{p.device_count} 台设备</TableCell>
    </TableRow>)}</TableBody></Table> : <Empty title="该单位暂无登记位置"/>)}
    {tab === 'resources' && <NotificationDebitPolicy tenantId={id} name={name}/> }
    {tab === 'resources' && (resources.data?.length ? <Table><TableHeader><TableRow><TableHead>资源账户</TableHead><TableHead>短信剩余（条）</TableHead><TableHead>语音剩余（次）</TableHead></TableRow></TableHeader>
      <TableBody>{resources.data.map(item => <TableRow key={item.id}><TableCell>{item.owner_name}{!item.enabled && '（停用）'}</TableCell><TableCell>{item.sms_remaining}</TableCell><TableCell>{item.voice_remaining}</TableCell></TableRow>)}</TableBody></Table> : <Empty title="暂无资源账户"/>)}
    {tab === 'devices' && <Table><TableHeader><TableRow><TableHead>设备名称</TableHead><TableHead>设备编号</TableHead><TableHead>位置</TableHead><TableHead>连接状态</TableHead></TableRow></TableHeader>
      <TableBody>{devices.data?.items.map(d => <TableRow key={d.id}><TableCell><Button variant="link" onClick={() => inspect(d.id)}>{d.name || '设备详情'}</Button></TableCell><TableCell>{d.device_eui || '—'}</TableCell><TableCell>{d.place_name || '—'}</TableCell><TableCell>{statusLabel(d.status_display?.online_status ?? d.connectivity ?? 'UNKNOWN')}</TableCell></TableRow>)}</TableBody></Table>}
    {tab === 'accounts' && <><Table><TableHeader><TableRow><TableHead>用户名</TableHead><TableHead>姓名</TableHead><TableHead>状态</TableHead><TableHead>首次登录改密</TableHead><TableHead>实际授权</TableHead></TableRow></TableHeader>
      <TableBody>{accounts.data?.items.map(a => <TableRow key={a.id}><TableCell>{a.username}</TableCell><TableCell>{a.name}</TableCell><TableCell>{a.enabled ? '启用' : '停用'}</TableCell><TableCell>{a.must_change_password ? '是' : '否'}</TableCell>
        <TableCell><Button variant="link" aria-expanded={accountId === a.id} onClick={() => setAccountId(accountId === a.id ? null : a.id)}>{accountId === a.id ? '收起授权' : '查看授权'}</Button></TableCell></TableRow>)}</TableBody></Table>
      {accountId && <UnitAccountAccess key={accountId} tenantId={id} userId={accountId} label={accounts.data?.items.find(a => a.id === accountId)?.username}/>}</>}
    {tab === 'contacts' && <Table><TableHeader><TableRow><TableHead>联系人</TableHead><TableHead>电话</TableHead><TableHead>状态</TableHead></TableRow></TableHeader>
      <TableBody>{contacts.data?.items.map(c => <TableRow key={c.id}><TableCell>{c.name}</TableCell><TableCell>{c.phone_masked}</TableCell><TableCell>{c.enabled ? '启用' : '停用'}</TableCell></TableRow>)}</TableBody></Table>}
    {rows && (!rows.total ? <Empty title="暂无记录"/> : <Pager page={rows.page} size={rows.size} total={rows.total} onChange={next => { setAccountId(null); change(next) }}/>)}
  </>
}
