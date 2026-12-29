import { request } from '@/lib/api'
import { dateTime } from '@/lib/format'
import { useResource } from '@/lib/use-resource'
import { Empty, ErrorNotice, Loading, RefreshButton } from './common'
import { Card, CardContent } from './ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'

type Disk = { total: number; used: number; available: number }
type Sample = { sampled_at: string; cpu_percent: number | null; memory_percent: number | null }
type Reading = Sample & {
  cores: number; memory_total: number | null; memory_available: number | null; system_seconds: number | null
  database_bytes: number | null; data: Disk | null; backup: Disk | null; shared_volume: boolean
}
type Daily = { day: string; database_bytes: number | null; data_used_bytes: number | null; backup_used_bytes: number | null }
type Capacity = { current: Reading; samples: Sample[]; daily: Daily[] }

function bytes(value: number | null) {
  if (value == null) return '未知'
  const power = value > 0 ? Math.min(4, Math.floor(Math.log2(value) / 10)) : 0
  return `${(value / 1024 ** power).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} ${['B','KiB','MiB','GiB','TiB'][power]}`
}
const percent = (value: number | null) => value == null ? '未知' : `${value.toFixed(1)}%`
function disk(volume: Disk | null) {
  return volume ? `已用 ${bytes(volume.used)}（${percent(100 * volume.used / volume.total)}） · 可用 ${bytes(volume.available)} · 总计 ${bytes(volume.total)}` : '未知'
}

function Trend({ samples, end, metric, label }: { samples: Sample[]; end: string; metric: 'cpu_percent' | 'memory_percent'; label: string }) {
  const week = 7 * 86400000, start = Date.parse(end) - week
  let previous = -Infinity, path = '', count = 0, peak = 0
  for (const item of samples) {
    const value = item[metric], time = Date.parse(item.sampled_at)
    if (value == null) { previous = -Infinity; continue }
    const x = ((time - start) / week * 800).toFixed(2), y = (100 - value).toFixed(2)
    // A move with a round-capped dot preserves isolated readings without bridging missed polls.
    path += time - previous > 450000 ? `M${x} ${y}h0` : `L${x} ${y}`
    previous = time; peak = Math.max(peak, value); count++
  }
  return <figure><figcaption>{label} · {count ? `${count} 次采样，峰值 ${percent(peak)}` : '暂无有效采样'}</figcaption>
    {count > 0 && <svg viewBox="0 -2 800 104" width="100%" role="img" aria-label={`${label}使用率，纵轴 0 至 100%`}>
      <path d="M0 0H800M0 50H800M0 100H800" stroke="currentColor" opacity="0.15"/>
      <path d={path} stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" fill="none"/>
    </svg>}
  </figure>
}

export function SystemCapacityPanel() {
  const report = useResource('system-capacity', signal => request<Capacity>('/management/platform-operations/capacity', { signal }))
  const data = report.data, c = data?.current
  return <Card><CardContent className="form-stack">
    <div className="list-card-toolbar"><h2>运行环境资源</h2><RefreshButton onClick={report.refresh}/></div>
    {report.loading ? <Loading/> : report.error != null ? <ErrorNotice error={report.error} retry={report.refresh}/> : c && data && <>
      <p className="muted-note">采集于 {dateTime(c.sampled_at)} · CPU 和内存为当前 JVM 可见的系统资源，可能受容器限制，不是应用进程占用。磁盘为本机存储卷。</p>
      <section className="dashboard-stat-strip" aria-label="当前资源占用">
        <div><span>CPU · {c.cores} 核</span><strong>{percent(c.cpu_percent)}</strong></div>
        <div><span>内存使用率</span><strong>{percent(c.memory_percent)}</strong></div>
        <div><span>数据库大小 · 不叠加到磁盘</span><strong>{bytes(c.database_bytes)}</strong></div>
        <div><span>系统已运行</span><strong>{c.system_seconds == null ? '未知' : `${Math.floor(c.system_seconds / 86400)} 天 ${Math.floor(c.system_seconds / 3600) % 24} 小时 ${Math.floor(c.system_seconds / 60) % 60} 分`}</strong></div>
      </section>
      <dl className="detail-list">
        <div><dt>内存</dt><dd>已用 {bytes(c.memory_total == null || c.memory_available == null ? null : c.memory_total - c.memory_available)} · 可用 {bytes(c.memory_available)} · 总计 {bytes(c.memory_total)}</dd></div>
        <div><dt>数据盘</dt><dd>{disk(c.data)}</dd></div>
        <div><dt>备份盘</dt><dd>{c.shared_volume ? '与数据同卷，不重复计算' : disk(c.backup)}</dd></div>
      </dl>
      <h3>最近七天 · 每五分钟采样，缺测留空</h3>
      <div className="duty-ops-grid"><Trend samples={data.samples} end={c.sampled_at} metric="cpu_percent" label="CPU"/><Trend samples={data.samples} end={c.sampled_at} metric="memory_percent" label="内存"/></div>
      <details><summary>每日占用 · 北京时间，每天最后一次采样（最近 366 个有记录日）</summary>
        {!data.daily.length ? <Empty title="暂无占用记录"/> : <div style={{ maxHeight: 360, overflow: 'auto' }}>
          <Table><TableHeader><TableRow>{['日期','数据库','数据盘已用','独立备份盘已用'].map(title => <TableHead key={title}>{title}</TableHead>)}</TableRow></TableHeader>
            <TableBody>{data.daily.map(day => <TableRow key={day.day}><TableCell>{day.day}</TableCell><TableCell>{bytes(day.database_bytes)}</TableCell><TableCell>{bytes(day.data_used_bytes)}</TableCell><TableCell>{bytes(day.backup_used_bytes)}</TableCell></TableRow>)}</TableBody></Table>
        </div>}
      </details>
    </>}
  </CardContent></Card>
}
