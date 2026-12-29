import { useState } from 'react'
import { request, scopeQuery } from '@/lib/api'
import { useSession } from '@/lib/store'
import type { ManagedUser, Paginated } from '@/lib/types'
import { useResource } from '@/lib/use-resource'
import { Empty, ErrorNotice, Loading, PageHeading, Pager, RefreshButton } from '@/components/common'
import { IdentitySearch } from '@/components/identity-common'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

type Account = Pick<ManagedUser, 'id' | 'username' | 'name' | 'user_type' | 'tenant_name' | 'enabled'>

export default function AccountDirectory() {
  const { scopeTenantIds, scopePlaceIds, permissions } = useSession()
  const scope = JSON.stringify([scopeTenantIds, scopePlaceIds])
  const [cursor, setCursor] = useState({ scope, page: 1 })
  const page = cursor.scope === scope ? cursor.page : 1
  function setPage(page: number) { setCursor({ scope, page }) }
  const [keyword, setKeyword] = useState('')
  const path = scopeQuery(`/management/accounts?page=${page}&size=20&keyword=${encodeURIComponent(keyword)}`, scopeTenantIds, scopePlaceIds)
  const accounts = useResource(path, signal => request<Paginated<Account>>(path, { signal }))
  return <>
    <PageHeading eyebrow="系统设置" title="账号管理" description={permissions.includes('platform-users:read') ? '内部账号不按单位筛选。客户账号受单位和位置筛选限制。' : '仅列出当前范围内可管理的客户账号。'}><RefreshButton onClick={accounts.refresh}/></PageHeading>
    <Card><CardContent>
      <IdentitySearch onSearch={value => { setKeyword(value); setPage(1) }}/>
      {accounts.loading ? <Loading/> : accounts.error != null ? <ErrorNotice error={accounts.error} retry={accounts.refresh}/> : accounts.data && <>
        {accounts.data.items.length ? <Table>
          <TableHeader><TableRow>{['登录账号','显示名称','业务身份','所属单位','状态'].map(label => <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{accounts.data.items.map(account => <TableRow key={account.id}>
            <TableCell>{account.username}</TableCell><TableCell>{account.name}</TableCell>
            <TableCell>{account.user_type === 'PLATFORM' ? '内部账号' : '客户账号'}</TableCell>
            <TableCell>{account.tenant_name ?? '未填写'}</TableCell><TableCell>{account.enabled ? '启用' : '停用'}</TableCell>
          </TableRow>)}</TableBody>
        </Table> : <Empty title="没有匹配账号"/>}
        <Pager {...accounts.data} onChange={setPage}/>
      </>}
    </CardContent></Card>
  </>
}
