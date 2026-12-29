import { useState } from 'react'
import { api } from '@/lib/api'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { dateTime } from '@/lib/format'
import { Card, CardContent } from '@/components/ui/card'
import { DataTransferActions } from '@/components/data-transfer-actions'
import { Empty, ErrorNotice, Loading, PageHeading, Pager, RefreshButton } from '@/components/common'

export function AccountPage() {
  const { user, permissions } = useSession()
  const [page, setPage] = useState(1)
  const allowed = !!user && !user.must_change_password && permissions.includes('inbox:read')
  const messages = useResource(`me-messages:${page}`, signal => api.myMessages(page, signal), allowed)
  if (!allowed) return <Empty title="当前账户无站内消息权限"/>
  return <>
    <PageHeading eyebrow="个人中心" title="站内消息" description="仅供查阅。火警请到报警页面核对与复核。">
      <RefreshButton onClick={messages.refresh}/><DataTransferActions kind="MY_NOTIFICATIONS" label="导出我的消息"/>
    </PageHeading>
    <Card><CardContent>
      {messages.loading ? <Loading/> : messages.error != null ? <ErrorNotice error={messages.error} retry={messages.refresh}/> : messages.data && <>
        {messages.data.items.length ? messages.data.items.map(message => <article key={message.id} className="py-3 border-b">
          <h2>{message.title}</h2><time className="muted-note">{dateTime(message.created_at)}</time>
          <p className="whitespace-pre-wrap break-words">{message.body}</p>
        </article>) : <Empty title="暂无站内消息"/>}
        <Pager {...messages.data} onChange={setPage}/>
      </>}
    </CardContent></Card>
  </>
}
