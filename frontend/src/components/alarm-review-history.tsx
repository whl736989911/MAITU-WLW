import { alarmApi } from '@/lib/alarm-api'
import { conclusionLabel } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import { useResource } from '@/lib/use-resource'
import { dateTime, reported } from '@/lib/format'
import { Button } from './ui/button'
import { Empty, ErrorNotice, Loading } from './common'

/** Immutable review/correction history (008-5): every prior conclusion, remark, actor and time is retained. */
export function AlarmReviewHistory({ alarmId, tenantId }: { alarmId: string; tenantId?: string }) {
  const reasons = useReviewReasons()
  const history = useResource(`alarm-review-history:${tenantId ?? 'customer'}:${alarmId}`, signal => alarmApi.reviewHistory(alarmId, signal, tenantId))
  const data = history.data
  return <section className="alarm-review-history" aria-label="复核与更正记录">
    <div className="section-header"><h3>复核与更正记录</h3><Button type="button" variant="outline" onClick={history.refresh}>刷新复核记录</Button></div>
    <p className="muted-note">保留原始复核与逐次更正前后的结论、备注、操作者和时间；更正不重算复核有效期，也不覆盖历史记录。</p>
    {history.loading ? <Loading/> : history.error != null ? <ErrorNotice error={history.error} retry={history.refresh}/> : data && data.items.length ? <ol className="alarm-review-history-list">{data.items.map(entry => <li key={entry.id} data-review-history={entry.id}>
      <header><strong>{entry.action === 'REVIEW' ? '人工复核' : '复核更正'}</strong> · 第 {entry.review_round} 轮 · <time dateTime={entry.recorded_at}>{dateTime(entry.recorded_at)}</time></header>
      <div>结论：{entry.before_conclusion === null ? '未复核' : conclusionLabel(entry.before_conclusion, reasons.data)} → {conclusionLabel(entry.after_conclusion, reasons.data)}{entry.before_remark ? `；原备注：${entry.before_remark}` : ''}{entry.after_remark ? `；新备注：${entry.after_remark}` : ''}</div>
      <div className="table-sub">操作者：{reported(entry.actor_name ?? entry.actor_label)}{entry.actor_name ? `（${entry.actor_label}）` : ''} · revision {entry.revision_before} → {entry.revision_after}</div>
    </li>)}</ol> : <Empty title="尚无复核记录"/>}
  </section>
}
