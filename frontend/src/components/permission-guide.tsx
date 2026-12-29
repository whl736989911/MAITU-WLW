import { useState } from 'react'
import { BookOpen, CircleHelp } from 'lucide-react'
import { Tooltip } from 'antd'
import { api } from '@/lib/api'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { permissionHelp } from '@/lib/permission-help'
import type { PermissionItem } from '@/lib/types'
import { Empty, ErrorNotice, Loading, PageHeading } from './common'
import { Button } from './ui/button'
import { Input } from './ui/input'

export function PermissionGuideLink() {
  const navigate = useSession(s => s.navigate)
  return <Button variant="outline" onClick={() => navigate('permission-guide')}><BookOpen/>查看权限说明</Button>
}

type Entry = Pick<PermissionItem, 'key' | 'label'> & Partial<Pick<PermissionItem, 'user_types'>>
const labels: Record<string, string> = {
  'settings:read': '查看平台设置', 'settings:write': '修改平台设置', 'tenants:read': '查看已授权单位列表',
  'notifications:read': '查看通知发送记录', 'legacy-ingest:read': '查看旧来源接入', 'legacy-ingest:write': '管理旧来源接入',
}

function groupPermissions<T extends Entry>(items: T[]) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = permissionHelp.get(item.key)?.group ?? '其他权限'
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(item)
  }
  return groups
}

export function PermissionPicker({ items, value, change, role = false }: {
  items: PermissionItem[]; value: string[]; change: (next: string[]) => void; role?: boolean
}) {
  const selected = new Set(value)
  const unlisted = role ? [] : value.filter(key => !items.some(p => p.key === key))
  return <fieldset className="field permission-field">
    <legend>{role ? '角色权限' : '直接权限（服务端目录）'}</legend>
    <p className="muted-note">{role && '分配主端角色会替换原有直接权限。'}仅可授予可委派的权限。悬停或点问号查看说明。</p>
    <div className="permission-groups">
      {[...groupPermissions(items)].map(([group, entries]) => <details open key={group}>
        <summary>{group}<span>已选 {entries.filter(item => selected.has(item.key)).length} / {entries.length}</span></summary>
        <div className="permission-grid">{entries.map(item => {
          const checked = selected.has(item.key)
          const disabled = !item.delegable && !checked
          const name = labels[item.key] ?? item.label
          const description = permissionHelp.get(item.key)?.description
          return <Tooltip key={item.key} title={description} trigger={['hover', 'focus']} placement="top" mouseEnterDelay={0.25}>
            <div className="permission-option">
              <label className={disabled ? 'permission-unavailable' : undefined}>
                <input type="checkbox" checked={checked} disabled={disabled} aria-description={description}
                  onChange={e => change(e.target.checked ? [...value, item.key] : value.filter(key => key !== item.key))}/>
                <span>{name}<small className="mono">{item.key}</small>
                  {!item.delegable && <small>{checked ? '不可委派，仅可移除' : '当前不可委派'}</small>}
                </span>
              </label>
              {description && <button type="button" aria-label={`了解${name}`} aria-description={description}
                onClick={event => event.currentTarget.focus()}><CircleHelp size={16}/></button>}
            </div>
          </Tooltip>
        })}</div>
      </details>)}
    </div>
    {unlisted.map(key => <div className="notice" key={key}>现有权限不在该账户适用目录：{key}。不可新增；保存前请核对。<Button type="button" variant="outline" size="sm" onClick={() => change(value.filter(v => v !== key))}>移除此权限</Button></div>)}
  </fieldset>
}

export function PermissionList({ items, guide = false }: { items: Entry[]; guide?: boolean }) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [account, setAccount] = useState('')
  const keyword = query.trim().toLowerCase()
  const categories = new Set<string>()
  const matches: Entry[] = []
  for (const item of items) {
    const help = permissionHelp.get(item.key)
    const group = help?.group ?? '其他权限'
    categories.add(group)
    if (category && group !== category) continue
    const customer = item.user_types?.includes('CUSTOMER')
    if ((account === 'customer' && !customer) || (account === 'only' && customer)) continue
    const label = labels[item.key] ?? item.label
    if (keyword && ![item.key, label, group, help?.description].some(text => text?.toLowerCase().includes(keyword))) continue
    matches.push({ ...item, label })
  }
  const count = matches.length
  const groups = groupPermissions(matches)
  return <div className="permission-guide">
    <div className="permission-filters">
      <Input type="search" aria-label="搜索权限" placeholder="搜索名称、用途或代码" value={query} onChange={e => setQuery(e.target.value)}/>
      {guide && <select aria-label="适用账号" value={account} onChange={e => setAccount(e.target.value)}>
        <option value="">平台用户（全部）</option><option value="customer">单位用户</option><option value="only">仅平台用户</option>
      </select>}
      <select aria-label="业务分类" value={category} onChange={e => setCategory(e.target.value)}>
        <option value="">全部业务</option>{[...categories].map(group => <option key={group}>{group}</option>)}
      </select>
      <span role="status">共 {count} 项</span>
    </div>
    {!count && <Empty title="没有匹配的权限"><Button variant="outline" onClick={() => { setQuery(''); setAccount(''); setCategory('') }}>清空筛选</Button></Empty>}
    {[...groups].map(([group, entries]) => <section key={group}><h3>{group} · {entries.length}</h3>
      <ul>{entries.map(item => <li key={item.key}>
        <div><strong>{item.label}</strong>{item.label !== item.key && <code>{item.key}</code>}</div>
        <p>{permissionHelp.get(item.key)?.description ?? '请向管理员核实该权限的具体用途。'}</p>
        {guide && <span>{item.user_types?.includes('CUSTOMER') ? '平台、单位用户' : '仅平台用户'}</span>}
      </li>)}</ul>
    </section>)}
  </div>
}

export function PermissionGuidePage() {
  const catalog = useResource('permission-catalog', signal => api.permissionCatalog(signal))
  return <>
    <PageHeading eyebrow="账号与角色" title="权限说明" description="每个登录端单独授权。分配主端角色会替换直接权限，不会自动授予单位或设备范围。"/>
    <p className="permission-intro">这里列出可配置的权限，不代表当前账号已拥有或可以授予。单位用户指登录用户端的客户账号。写入权限不自动包含查看权限。</p>
    {catalog.loading ? <Loading/> : catalog.error ? <ErrorNotice error={catalog.error} retry={catalog.refresh}/> : catalog.data && <PermissionList items={catalog.data.items} guide/>}
  </>
}
