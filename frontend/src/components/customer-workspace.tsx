import { useState, type ReactNode } from 'react'
import { ConfigProvider } from 'antd'
import { ChevronLeft, ChevronRight, Flame, KeyRound, LogOut, Menu, RefreshCw, UserRound, type LucideIcon } from 'lucide-react'
import { portalPath } from '@/lib/portal-entry'
import { useSession } from '@/lib/store'
import type { PageName } from '@/lib/types'

export interface CustomerSection {
  id: string
  label: string
  shortcut: string
  icon: LucideIcon
  items: { page: PageName; title: string }[]
}

type Props = {
  sections: CustomerSection[]
  page: PageName
  title?: string
  onPage: (page: PageName) => void
  onRevalidate: () => void
  onPasswordChange: () => void
  onLogout: () => void
  children: ReactNode
}

const theme = {
  token: { colorPrimary: '#0781b6', colorLink: '#0875a6', colorBorder: '#dcdee2', colorText: '#515a6e', borderRadius: 4, fontSize: 13, controlHeight: 34 },
  components: { Table: { headerBg: '#f8f8f9', headerColor: '#515a6e', rowHoverBg: '#ebf7ff', borderColor: '#e8eaec', cellPaddingBlock: 10, cellPaddingInline: 12 } },
}

export function CustomerWorkspace({ sections, page, title, onPage, onRevalidate, onPasswordChange, onLogout, children }: Props) {
  const user = useSession(state => state.user)
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const active = sections.find(section => section.items.some(item => item.page === page)) ?? sections.find(section => section.items.length > 0)
  const home = sections[0].items[0]?.page ?? active?.items[0]?.page

  function choose(target: PageName) {
    onPage(target)
    setMobileOpen(false)
  }

  return <ConfigProvider theme={theme}>
    <div className={`legacy-customer${collapsed ? ' legacy-customer-collapsed' : ''}${mobileOpen ? ' legacy-customer-menu-open' : ''}`}>
      <a className="legacy-skip" href="#main-content">跳到内容</a>
      <header className="legacy-header">
        <button className="legacy-mobile-toggle" type="button" aria-controls="legacy-side-menu" aria-expanded={mobileOpen} aria-label={mobileOpen ? '关闭栏目' : '打开栏目'} onClick={() => setMobileOpen(open => !open)}><Menu size={21}/></button>
        <a className="legacy-brand" href={portalPath('customer', false)} onClick={event => { event.preventDefault(); if (home) choose(home) }}><span className="legacy-brand-mark"><Flame size={22}/></span><span>智慧消防平台</span></a>
        <nav className="legacy-top-nav" aria-label="用户端主导航">{sections.filter(section => section.items.length > 0).map(({ id, label, icon: Icon, items }) =>
          <button type="button" key={id} aria-current={id === active?.id ? 'true' : undefined} onClick={() => choose(items[0].page)}><Icon size={16}/>{label}</button>)}
        </nav>
        <div className="legacy-user-tools">
          <span className="legacy-user" title={user?.name || user?.username}><UserRound size={17}/><span>{user?.name || user?.username}</span></span>
          <button type="button" aria-label="重新核验当前会话" title="重新核验当前会话" onClick={onRevalidate}><RefreshCw size={17}/></button>
          <button type="button" aria-label="修改自己的密码" title="修改自己的密码" onClick={onPasswordChange}><KeyRound size={17}/></button>
          <button type="button" aria-label="退出登录" title="退出登录" onClick={onLogout}><LogOut size={17}/></button>
        </div>
      </header>
      <div className="legacy-body">
        <aside className="legacy-sidebar" id="legacy-side-menu" aria-label="用户端栏目">
          <nav aria-label="栏目菜单">
            {active && <div className="legacy-side-title">{active.label}</div>}
            {active?.items.map(item => <button type="button" key={item.page} aria-current={item.page === page ? 'page' : undefined} onClick={() => choose(item.page)}><ChevronRight size={14}/>{item.title}</button>)}
          </nav>
        </aside>
        <button className="legacy-side-toggle" type="button" aria-controls="legacy-side-menu" aria-expanded={!collapsed} aria-label={collapsed ? '展开栏目' : '收起栏目'} onClick={() => setCollapsed(value => !value)}>{collapsed ? <ChevronRight size={14}/> : <ChevronLeft size={14}/>}</button>
        <div className="legacy-page">
          <div className="legacy-breadcrumb" aria-label="当前位置"><span>用户端</span><ChevronRight size={13}/>{active && <><span>{active.label}</span><ChevronRight size={13}/></>}<strong>{title ?? '工作区'}</strong></div>
          {children}
          <footer className="legacy-footer">智慧消防平台<span>事件记录不替代现场核查与应急处置</span></footer>
        </div>
      </div>
      <nav className="legacy-quick-nav" aria-label="用户端快捷导航">{sections.map(({ id, shortcut, icon: Icon, items }) =>
        <button key={id} type="button" disabled={!items.length} aria-current={id === active?.id ? 'page' : undefined} onClick={() => { if (items.length) choose(items[0].page) }}><Icon size={18}/>{shortcut}</button>)}
      </nav>
    </div>
  </ConfigProvider>
}
