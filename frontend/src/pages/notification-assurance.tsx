import { useState } from 'react'
import { api, request, scopeQuery } from '@/lib/api'
import type { Paginated } from '@/lib/types'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Empty, ErrorNotice, Loading, Pager, RefreshButton } from '@/components/common'

type Coverage = {
  id: string; name: string; contacts: number; fire: number; missing: number | null; failures: number | null; unknown: number | null
  real_enabled: boolean; sms_ready: boolean; voice_ready: boolean; legacy_override_active: boolean; sms: number | null; voice: number | null
}
type Step = { rule: string; recipient: string; channel: 'SMS' | 'VOICE' | 'WECHAT'; level: number; delay: number; blockers: string[] }
type Preview = { applicable: boolean; blockers: string[]; checks: string[]; steps: Step[]; sms: number | null; voice: number | null }
const path = '/management/notification-assurance'
const channels = { SMS: '短信', VOICE: '语音', WECHAT: '微信公众号' }
const balanceWarning = (remaining: number) => remaining === 0 ? '（已用尽）' : remaining < 50 ? '（低余额）' : ''

export function CoverageList({ tenantId, compact = false }: { tenantId?: string; compact?: boolean }) {
  const { scopeTenantIds, scopePlaceIds, permissions, navigate } = useSession()
  const url = scopeQuery(path, tenantId ? [tenantId] : scopeTenantIds, tenantId ? [] : scopePlaceIds)
  const data = useResource(url, signal => request<Coverage[]>(url, { signal }))
  const [unit, setUnit] = useState('')
  const [page, setPage] = useState(1)
  const [issuesOnly, setIssuesOnly] = useState(compact)
  const status = data.data?.[0]
  const rows = (data.data ?? []).filter(row => !issuesOnly || !row.fire || !!row.missing || !row.real_enabled || !row.sms_ready || !row.voice_ready || row.legacy_override_active || row.failures || row.unknown || (row.sms != null && row.sms < 50) || (row.voice != null && row.voice < 50))
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / 10)))
  const selected = rows.find(row => row.id === unit)
  return <section className="service-list" aria-label="通知保障检查">
    <div className="filter-row"><strong>{compact ? '通知待排查' : '单位收件覆盖'}</strong>
      {!compact && <label><input type="checkbox" checked={issuesOnly} onChange={e => { setIssuesOnly(e.target.checked); setPage(1); setUnit('') }}/> 仅显示缺收件人、渠道异常、余额不足或发送异常</label>}
      <RefreshButton onClick={data.refresh}/>
      {compact && <Button variant="link" onClick={() => navigate('notification-contacts')}>全部检查</Button>}
    </div>
    {status && <p>平台：{status.real_enabled ? '真实通知已开启' : '真实通知未开启'}{status.legacy_override_active && ' · 旧替代配置待清理，已阻断正式发送'} · 短信{status.sms_ready ? '就绪' : '未就绪'} · 语音{status.voice_ready ? '就绪' : '未就绪'}</p>}
    <p className="muted-note">按单位统计启用联系人、规则覆盖人数和可见设备路径的最低可用次数，适用渠道少于 50 次时提醒。失败与未知仅计筛选范围内近 24 小时的发送尝试。</p>
    {data.loading ? <Loading/> : data.error != null ? <ErrorNotice error={data.error} retry={data.refresh}/> : selected ? <>
      <Button variant="link" onClick={() => setUnit('')}>返回单位列表</Button><strong>{selected.name}</strong>
      {permissions.includes('device:read') ? <DeviceChooser missing={selected.missing ?? 0} tenantId={selected.id} places={tenantId || scopeTenantIds.includes(selected.id) ? [] : scopePlaceIds} key={selected.id}/> : <p>查看设备路径需要设备读取权限。</p>}
    </> : <>
      {rows.slice((current - 1) * 10, current * 10).map(row => <button className="service-line" key={row.id} onClick={() => setUnit(row.id)}>
        <strong>{row.name}</strong><span>联系人 {row.contacts} · 火警 {row.fire} 人{row.missing != null && ` · 无接收人 ${row.missing} 台`}</span>
        {row.sms != null && <span>短信 {row.sms} 次{balanceWarning(row.sms)}</span>}
        {row.voice != null && <span>语音 {row.voice} 次{balanceWarning(row.voice)}</span>}
        <span>{row.failures == null ? '无发送记录权限' : `失败 ${row.failures} · 未知 ${row.unknown}`}</span><b>核查路径 ›</b>
      </button>)}
      {!rows.length && <Empty title={issuesOnly ? '可见范围内未发现上述异常' : '没有可查单位'}/>}
      {rows.length > 10 && <Pager page={current} size={10} total={rows.length} onChange={setPage}/>}
    </>}
  </section>
}

function DeviceChooser({ tenantId, places, missing }: { missing: number; tenantId: string; places: string[] }) {
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [device, setDevice] = useState('')
  const [uncovered, setUncovered] = useState(missing > 0)
  const url = scopeQuery(path + '/uncovered', places.length ? [] : [tenantId], places)
  const list = useResource<Paginated<{ id: string; name: string | null; device_eui: string | null }>>(JSON.stringify([tenantId, places, page, query, uncovered]), signal => uncovered
    ? request(url + '&page=' + page, { tenantScoped: true, tenantId, signal })
    : api.devices(page, query, 10, signal, undefined, undefined, tenantId, places.length ? [] : [tenantId], places))
  const target = list.data?.items.find(item => item.id === device)
  return <><label><input type="checkbox" checked={uncovered} onChange={e => { setUncovered(e.target.checked); setDevice(''); setPage(1) }}/> 仅无火警接收人的设备（{missing}）</label>
    {!uncovered && <Input type="search" aria-label="查找预览设备" placeholder="输入设备名称或编号" value={query} onChange={e => { setPage(1); setDevice(''); setQuery(e.target.value) }}/>}
    {list.loading ? <Loading/> : list.error != null ? <ErrorNotice error={list.error} retry={list.refresh}/> : list.data && <>
      <div className="filter-row">{list.data.items.map(item => <Button key={item.id} variant={item.id === device ? 'default' : 'outline'} onClick={() => setDevice(item.id)}>{item.name || '未命名设备'} · {item.device_eui || item.id}</Button>)}</div>
      {!list.data.total && <Empty title="没有匹配设备"/>}
      {list.data.total > 10 && <Pager page={page} size={10} total={list.data.total} onChange={next => { setDevice(''); setPage(next) }}/>}
      {target && <NotificationPath key={target.id} deviceId={target.id} tenantId={tenantId}/>}
    </>}
  </>
}

export function NotificationPath({ tenantId, deviceId }: { tenantId: string; deviceId: string }) {
  const url = `${path}/${encodeURIComponent(deviceId)}?kind=FIRE`
  const result = useResource(`${tenantId}:${url}`, signal => request<Preview>(url, { signal, tenantScoped: true, tenantId }))
  const data = result.data
  const planned = (channel: string) => data?.blockers.length ? 0 : data?.steps.filter(s => s.channel === channel && !s.blockers.length).length ?? 0
  return <section className="service-list"><div className="filter-row"><strong>通知路径预览</strong>
    <span>火警 · 只读，不发送、不扣次</span>
    <RefreshButton onClick={result.refresh}/></div>
    {result.loading ? <Loading/> : result.error != null ? <ErrorNotice error={result.error} retry={result.refresh}/> : data && <>
      {data.blockers.map(reason => <p className="notice" key={reason}>阻断：{reason}</p>)}
      {data.checks.map(check => <p key={check}>{check}</p>)}
      {data.applicable !== false && <div className="filter-row">{(['SMS','VOICE'] as const).map(ch => {
        const balance = ch === 'SMS' ? data.sms : data.voice
        return <span key={ch}>{channels[ch]}首次预计 {planned(ch)} 次 · 可用 {balance ?? '未知'} {balance != null && balance < planned(ch) && '（不足以覆盖全部接收人）'}</span>
      })}</div>}
      {data.steps.map((s,i) => <div key={i} className="service-line"><strong>第 {s.level} 级 · +{s.delay} 秒 · {channels[s.channel]}</strong><span>{s.rule} → {s.recipient}</span><span>{s.blockers.join('、') || (data.blockers.length ? '受上方条件阻断' : data.checks.length ? '待核实' : '配置符合')}</span></div>)}
      {data.applicable !== false && <p className="muted-note">按当前配置预估每个接收目标首次尝试，不含重试和再次提醒。实际还受运行服务、测点屏蔽、合并去重、恢复及人工处理影响。不发送、不扣量，不代表送达。</p>}
    </>}
  </section>
}
