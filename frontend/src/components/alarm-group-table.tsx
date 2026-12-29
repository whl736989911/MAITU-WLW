import type { ReactNode } from 'react'
import type { Alarm } from '@/lib/types'
import { alarmGroupCount, alarmGroupFirstText, alarmGroupKey, alarmGroupLastText, alarmReceivedText } from '@/lib/alarm-time'
import { conclusionLabel } from '@/lib/alarm-conclusions'
import type { AlarmReviewReasons } from '@/lib/alarm-conclusions'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
import { Button } from './ui/button'
import { Badge } from './ui/badge'
import { Status } from './common'

/** One row per alarm group (007-7, 008-2): first/last report time, cumulative count and review state. */
export function AlarmGroupTable({ items, reasons, selectable = false, selectedKeys, onToggle, onSelect, onDetailSelect, onMembersSelect, actions }: {
  items: Alarm[]
  reasons?: AlarmReviewReasons
  selectable?: boolean
  selectedKeys?: Set<string>
  onToggle?: (alarm: Alarm) => void
  onSelect?: (alarm: Alarm) => void
  onDetailSelect?: (alarm: Alarm) => void
  onMembersSelect?: (alarm: Alarm) => void
  actions?: (alarm: Alarm) => ReactNode
}) {
  return <Table className="alarm-table"><TableHeader><TableRow>
    {selectable && <TableHead>选择</TableHead>}
    <TableHead>报警设备 / 位置</TableHead><TableHead>复核状态</TableHead><TableHead>首次报警</TableHead><TableHead>最近报警</TableHead><TableHead>累计上报</TableHead><TableHead>物理 / 人工</TableHead><TableHead className="text-right">操作</TableHead>
  </TableRow></TableHeader><TableBody>{items.map(alarm => {
    const key = alarmGroupKey(alarm), pending = alarm.response_state === 'UNHANDLED'
    return <TableRow key={key} data-alarm-id={alarm.id} data-alarm-group={key}>
      {selectable && <TableCell><input type="checkbox" aria-label={`选择报警组 ${alarm.device_name?.trim() || alarm.id}`} checked={!!selectedKeys?.has(key)} disabled={!pending || alarm.history_only} onChange={() => onToggle?.(alarm)}/></TableCell>}
      <TableCell><div className="table-primary"><div><strong>{alarm.device_name?.trim() || '未登记名称'}</strong><div className="table-sub">{alarm.address?.trim() || '未登记地址'}</div><div className="table-sub mono">{alarm.group_id ? `组 ${alarm.group_id}` : `单条 ${alarm.id}`}</div></div></div></TableCell>
      <TableCell>
        {alarm.history_only ? <Badge variant="outline">历史补传</Badge> : pending ? <Badge variant="outline">待复核</Badge> : <Badge variant="outline">已复核 · {conclusionLabel(alarm.conclusion, reasons)}</Badge>}
        {alarm.continuing === true && <div className="table-sub"><Badge variant="outline">持续报警</Badge></div>}
        {alarm.remark && <div className="table-sub">备注：{alarm.remark}</div>}
      </TableCell>
      <TableCell>{alarmGroupFirstText(alarm)}</TableCell>
      <TableCell>{alarmGroupLastText(alarm)}<div className="table-sub">接收 {alarmReceivedText(alarm)}</div></TableCell>
      <TableCell>{alarmGroupCount(alarm)} 次</TableCell>
      <TableCell><Status value={alarm.physical_state} dimension="physical"/><div className="table-sub">{alarm.history_only ? '仅留档' : <Status value={alarm.response_state} dimension="response"/>}</div></TableCell>
      <TableCell className="text-right"><div className="row-actions">
        {onSelect && !alarm.history_only && <Button type="button" variant="outline" size="sm" data-review-entry={`${alarm.id}:review`} onClick={() => onSelect(alarm)}>查看</Button>}
        {onDetailSelect && <Button type="button" variant="ghost" size="sm" data-review-entry={`${alarm.id}:detail`} onClick={() => onDetailSelect(alarm)}>查看详情</Button>}
        {onMembersSelect && <Button type="button" variant="ghost" size="sm" data-members-entry={key} onClick={() => onMembersSelect(alarm)}>成员明细</Button>}
        {actions?.(alarm)}
      </div></TableCell>
    </TableRow>
  })}</TableBody></Table>
}
