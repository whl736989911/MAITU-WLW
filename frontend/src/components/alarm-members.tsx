import { useState } from 'react'
import { alarmApi } from '@/lib/alarm-api'
import { conclusionLabel } from '@/lib/alarm-conclusions'
import { useReviewReasons } from '@/lib/alarm-review-reasons'
import { useResource } from '@/lib/use-resource'
import { dateTime } from '@/lib/format'
import { Button } from './ui/button'
import { Card, CardContent } from './ui/card'
import { Empty, ErrorNotice, Loading, Pager } from './common'
import type { Alarm } from '@/lib/types'
import { alarmGroupCount } from '@/lib/alarm-time'

const memberPageSize = 20

/** Original report rows belonging to one group (008-2/008-3). Members are read-only here; review opens from each row. */
export function AlarmMembers({ group, onOpen }: { group: Alarm; onOpen: (member: Alarm, representative: Alarm) => void }) {
  const [page, setPage] = useState(1)
  const reasons = useReviewReasons()
  const members = useResource(`alarm-members:${group.tenant_id}:${group.id}:${page}:${memberPageSize}`, signal => alarmApi.members(group.id, page, memberPageSize, signal, group.tenant_id))
  const data = members.data
  const validPage = !!data && Array.isArray(data.items) && Number.isSafeInteger(data.total) && data.total >= 0 && data.page === page && data.size === memberPageSize && data.items.length === Math.min(memberPageSize, Math.max(0, data.total - (page - 1) * memberPageSize))
  return <Card className="alarm-members"><CardContent>
    <div className="section-header">
      <h3>报警组成员明细 · 累计 {alarmGroupCount(group)} 次</h3>
      <Button type="button" variant="outline" onClick={members.refresh}>刷新成员</Button>
    </div>
    <p className="muted-note">逐条原始上报仍保留各自时间、物理状态与 revision；同组复核只对当前轮次生效，不代表设备恢复。日期筛选或累计统计以原始记录与代表行分别核对。</p>
    {members.loading ? <Loading/> : members.error != null ? <ErrorNotice error={members.error} retry={members.refresh}/> : !validPage ? <div className="notice" role="alert">成员分页信息未确认，不显示错配成员。</div> : data && data.items.length ? <>
      <div className="table-wrap"><table className="alarm-members-table"><thead><tr><th>成员报警</th><th>来源发生时间</th><th>平台接收时间</th><th>物理 / 人工</th><th>复核结论 / 备注</th><th>历史补传 / 提醒</th><th>操作</th></tr></thead><tbody>
        {data.items.map(member => <tr key={member.id} data-member-id={member.id} data-member-group={member.group_id ?? ''}>
          <td><strong className="mono">{member.id}</strong><div className="table-sub">{member.device_name?.trim() || '未登记名称'} · {member.address?.trim() || '未登记地址'}</div><div className="table-sub">revision {member.revision}{member.group_head ? ' · 当前代表行' : ''}</div></td>
          <td>{member.occurred_at ? dateTime(member.occurred_at) : '来源发生时间未知'}{member.reported_at && <div className="table-sub">原始设备时间（不可信）{dateTime(member.reported_at)}</div>}</td>
          <td>{member.received_at ? dateTime(member.received_at) : member.recorded_at ? dateTime(member.recorded_at) : '未提供'}</td>
          <td>{member.physical_state === 'FIRE' ? '未恢复（FIRE）' : '已恢复（NORMAL）'}<div className="table-sub">{member.history_only ? '仅留档' : member.response_state === 'HANDLED' ? '已复核' : '待复核'}</div></td>
          <td>{member.conclusion === null ? '未复核' : conclusionLabel(member.conclusion, reasons.data)}{member.remark && <div className="table-sub">备注：{member.remark}</div>}</td>
          <td>{member.history_only === true ? '历史补传（不提醒）' : '实时上报'}<div className="table-sub">{member.reminder_due === false ? '本轮无提醒资格' : '本轮有提醒资格'} · 第 {member.reminder_round ?? 1} 轮</div></td>
          <td><Button type="button" variant="outline" size="sm" data-review-entry={member.id} onClick={() => onOpen(member, group)}>{member.history_only ? '查看原报警详情' : '打开原报警详情 / 复核'}</Button></td>
        </tr>)}
      </tbody></table></div>
      <Pager page={data.page} size={data.size} total={data.total} onChange={setPage}/>
    </> : <Empty title="该组暂无成员明细"/>}
  </CardContent></Card>
}
