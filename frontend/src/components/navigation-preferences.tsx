import { useLayoutEffect, useRef, useState } from 'react'
import { Dropdown, Modal } from 'antd'
import { ChevronDown, Settings2 } from 'lucide-react'
import { ApiError, errorMessage, request } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import type { PageName } from '@/lib/types'
import { OrderList } from './scope-unit-order-list'
import { Button } from './ui/button'

type Layout = { visible: string[]; more: string[]; landing?: string | null }
type Preferences = { revision: number; layouts: Record<string, Layout> }
type Section = { id: string; label: string; items: PageName[] }
const path = '/management/me/navigation'

// Resolve against today's authorized catalog, never against the saved keys alone.
export function arrange<T extends string>(ids: T[], saved?: Layout, sidebar = false) {
  if (!saved) {
    const count = sidebar || ids.length <= 5 ? ids.length : 4
    return { visible: ids.slice(0, count), more: ids.slice(count), landing: ids[0] }
  }
  const remaining = new Set(ids)
  const take = (keys: string[]) => keys.filter((key): key is T => remaining.delete(key as T))
  const visible = take(saved.visible)
  const more = take(saved.more)
  const additions = sidebar ? visible : more
  additions.push(...remaining)
  if (!visible.length && more.length) visible.push(more.shift()!)
  const landing = ids.find(id => id === saved?.landing) ?? visible[0]
  return { visible, more, landing }
}

type NavigationState = {
  layouts: Preferences['layouts']; editing?: string; data?: Preferences; error?: unknown
  open: (id?: string) => void; reload: () => void; save: (input: Preferences) => Promise<void>
}
export function useNavigationPreferences(enabled: boolean): NavigationState {
  const resource = useResource('navigation', signal => request<Preferences>(path, { signal }), enabled)
  const [saved, setSaved] = useState<Preferences>()
  const [editing, open] = useState<string>()
  const data = saved ?? resource.data
  function reload() { setSaved(undefined); resource.refresh() }
  return { layouts: data?.layouts ?? {}, open, editing, data, reload, error: resource.error,
    async save(input: Preferences) {
      setSaved(await request<Preferences>(path, { method: 'PUT', body: JSON.stringify(input) }))
      open(undefined)
    } }
}

export function NavigationEditor({ preferences, sections, title }: {
  preferences: NavigationState; sections: Section[]; title: (page: PageName) => string
}) {
  const { editing, data, open, error, reload } = preferences
  const [target, setTarget] = useState(editing!)
  const [draft, setDraft] = useState<Preferences>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>()
  const current = draft ?? data
  const group = sections.find(section => section.id === target)
  const items = group ? group.items.map(id => ({ id, name: title(id) })) : sections.map(({ id, label }) => ({ id, name: label }))
  const layout = arrange(items.map(item => item.id), current?.layouts[target], !group)
  const conflict = failure instanceof ApiError && failure.status === 409
  function change(next: Partial<Layout>) {
    if (!current) return
    const value: Layout = { visible: layout.visible, more: layout.more, landing: group ? layout.landing : null, ...next }
    setDraft({ ...current, layouts: { ...current.layouts, [target]: value } })
  }
  function reset(all: boolean) {
    if (!current) return
    const layouts = all ? {} : { ...current.layouts }
    delete layouts[target]
    setDraft({ ...current, layouts })
  }
  async function submit() {
    if (!current || busy) return
    setBusy(true)
    try { await preferences.save(current) } catch (e) { setFailure(e); setBusy(false) }
  }
  function column(key: 'visible' | 'more', label: string) {
    const out = key === 'visible'
    const other = out ? 'more' : 'visible'
    const action = out ? '收起' : '显示'
    return <section><h3>{label} · {layout[key].length}</h3>
      <OrderList key={target + key} label={label} items={layout[key].map(id => items.find(item => item.id === id)!)}
        onCommit={ids => change({ [key]: ids })} action={({ id, name }) =>
          <Button variant="ghost" size="sm" aria-label={action + name} disabled={out && layout.visible.length === 1}
            onClick={() => change({ [key]: layout[key].filter(value => value !== id), [other]: [...layout[other], id] })}>{action}</Button>}/>
      {!layout[key].length && <p>所有项目均已直接显示</p>}
    </section>
  }
  return <Modal open title="界面偏好" width={720} closable={!busy} onCancel={() => !busy && open(undefined)}
    footer={<div className="pref-actions"><Button variant="ghost" disabled={!current || busy} onClick={() => reset(true)}>全部恢复默认</Button>
      <Button variant="outline" disabled={busy} onClick={() => open(undefined)}>取消</Button>
      <Button disabled={!current || busy || conflict} onClick={submit}>{busy ? '保存中…' : '保存'}</Button></div>}>
    {!!(error || failure) && <div role="alert">{errorMessage(error || failure)} <Button variant="outline" onClick={() => { setDraft(undefined); setFailure(undefined); reload() }}>重新读取</Button></div>}
    {!current && !error && '正在读取偏好…'}
    {current && <fieldset disabled={busy} className="pref-editor">
      <div className="pref-fields"><label>设置范围<select value={target} onChange={e => setTarget(e.target.value)}>
        <option value="sidebar">左侧导航</option>{sections.map(s => <option value={s.id} key={s.id}>{s.label}</option>)}
      </select></label>
      {group && <label>默认打开<select value={layout.landing} onChange={e => change({ landing: e.target.value })}>
        {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      <Button variant="ghost" onClick={() => reset(false)}>恢复本栏默认</Button></div>
      <p>拖动手柄或用 ↑ ↓ 排序。{group ? '空间不足时，靠后的标签会临时移入「更多」。' : '收起的模块仍可通过搜索或「其他功能」打开。'}</p>
      <div className="pref-columns">{column('visible', '直接显示')}{column('more', group ? '更多' : '其他功能')}</div>
    </fieldset>}
  </Modal>
}

export function WorkspaceTabs({ section, saved, page, choose, edit, title }: {
  section: Section; saved?: Layout; page: PageName; choose: (target: PageName) => void; edit: () => void; title: (page: PageName) => string
}) {
  const { visible, more } = arrange(section.items, saved)
  const nav = useRef<HTMLElement>(null)
  const measure = useRef<HTMLDivElement>(null)
  const [limit, setLimit] = useState(Infinity)
  useLayoutEffect(() => {
    const bar = nav.current!, probe = measure.current!
    function fit() {
      if (!bar.clientWidth) return
      const buttons = Array.from(probe.children)
      const gap = parseFloat(getComputedStyle(probe).columnGap) || 0
      let space = bar.clientWidth - buttons.pop()!.getBoundingClientRect().width
      let count = 0
      for (const button of buttons) {
        space -= button.getBoundingClientRect().width + gap
        if (space < 0) break
        count++
      }
      setLimit(count)
    }
    const observer = new ResizeObserver(fit)
    observer.observe(bar); observer.observe(probe); fit()
    return () => observer.disconnect()
  }, [section.id, saved])
  const overflow = visible.slice(limit).concat(more)
  return <nav ref={nav} className="workspace-views" aria-label={section.label + '视图'}>
    <div ref={measure} className="pref-measure" aria-hidden>{visible.map(id => <button key={id}>{title(id)}</button>)}<button>更多<ChevronDown size={14}/></button></div>
    {visible.slice(0, limit).map(id => <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => choose(id)}>{title(id)}</button>)}
    <Dropdown trigger={['click']} menu={{ selectedKeys: [page], items: [
      ...overflow.map(id => ({ key: id, label: title(id), onClick: () => choose(id) })),
      ...(overflow.length ? [{ type: 'divider' as const }] : []),
      { key: 'customize', label: '自定义常用功能', icon: <Settings2 size={15}/>, onClick: edit },
    ] }}><button aria-haspopup="menu" aria-current={overflow.includes(page) ? 'page' : undefined}>更多<ChevronDown size={14}/></button></Dropdown>
  </nav>
}
