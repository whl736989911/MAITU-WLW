import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { BellRing, ChevronDown, ChevronRight, Flame, LayoutDashboard, LogOut, Menu, Radio, Settings2, ShieldCheck, ShieldX, Unplug, UserRound, KeyRound, ListTodo, RefreshCw } from 'lucide-react'
import { navigation, navGroups, managementSections, personalPages, customerGroups, customerShortcuts, sectionTitle } from '@/lib/navigation'
import { ArrowDownUp } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { api, errorMessage } from '@/lib/api'
import { brand } from '@/lib/brand'
import { useSession } from '@/lib/store'
import { useResource } from '@/lib/use-resource'
import { allowedPage, type Health, type PageName } from '@/lib/types'
import { AuthScreen, CustomerLoginScreen, FieldLoginScreen } from '@/components/auth'
import { CustomerWorkspace } from '@/components/customer-workspace'
import { portalAudience, portalPath } from '@/lib/portal-entry'
import { Empty, ErrorNotice, Loading } from '@/components/common'
import { ScopeTreePanel } from '@/components/scope-tree-panel'
import { AuthorizedReadScope, scopedPages } from '@/components/authorized-read-scope'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ConfigProvider, Dropdown } from 'antd'
import { arrange, NavigationEditor, useNavigationPreferences, WorkspaceTabs } from '@/components/navigation-preferences'
import { Input } from '@/components/ui/input'
import { RenderFailureBoundary } from '@/components/render-failure-boundary'
const FieldWorkspace = lazy(() => import('@/components/field-workspace').then(m => ({ default: m.FieldWorkspace })))
const CustomerAlarmMonitor = lazy(() => import('@/components/customer-alarm-monitor').then(m => ({ default: m.CustomerAlarmMonitor })))
const CustomerOverviewPage = lazy(() => import('@/pages/customer-overview').then(m => ({ default: m.CustomerOverviewPage })))
const DevicesPage = lazy(() => import('@/pages/devices').then(m => ({ default: m.DevicesPage })))
const DutyWorkbenchPage = lazy(() => import('@/pages/duty-workbench').then(m => ({ default: m.DutyWorkbenchPage })))
const SettingsPage = lazy(() => import('@/pages/settings').then(m => ({ default: m.SettingsPage })))
const UnitsPage = lazy(() => import('@/pages/units').then(m => ({ default: m.UnitsPage })))
const PlacesPage = lazy(() => import('@/pages/places').then(m => ({ default: m.PlacesPage })))
const RelationsPage = lazy(() => import('@/pages/relations').then(m => ({ default: m.RelationsPage })))
const UsersPage = lazy(() => import('@/pages/users').then(m => ({ default: m.UsersPage })))
const RolesPage = lazy(() => import('@/pages/roles').then(m => ({ default: m.RolesPage })))
const PermissionGuidePage = lazy(() => import('@/components/permission-guide').then(m => ({ default: m.PermissionGuidePage })))
const ProductsPage = lazy(() => import('@/pages/products').then(m => ({ default: m.ProductsPage })))
const SourcesPage = lazy(() => import('@/pages/sources').then(m => ({ default: m.SourcesPage })))
const MessagesPage = lazy(() => import('@/pages/messages').then(m => ({ default: m.MessagesPage })))
const TasksPage = lazy(() => import('@/pages/tasks').then(m => ({ default: m.TasksPage })))
const ParametersPage = lazy(() => import('@/pages/parameters').then(m => ({ default: m.ParametersPage })))
const LegacyIngestPage = lazy(() => import('@/pages/legacy/ingest').then(m => ({ default: m.LegacyIngestPage })))
const NotificationContactsPage = lazy(() => import('@/pages/notification-contacts').then(m => ({ default: m.NotificationContactsPage })))
const NotificationProviderPage = lazy(() => import('@/pages/notification-provider').then(m => ({ default: m.NotificationProviderPage })))
const NotificationResourcesPage = lazy(() => import('@/pages/notification-resources').then(m => ({ default: m.NotificationResourcesPage })))
const NotificationRechargeSettingsPage = lazy(() => import('@/pages/notification-recharge-settings').then(m => ({ default: m.NotificationRechargeSettingsPage })))
const NotificationRechargePage = lazy(() => import('@/pages/notification-recharge').then(m => ({ default: m.NotificationRechargePage })))
const NotificationDeliveriesPage = lazy(() => import('@/pages/notification-deliveries').then(m => ({ default: m.NotificationDeliveriesPage })))
const WallPage = lazy(() => import('@/pages/wall').then(m => ({ default: m.WallPage })))
const AccountDirectory = lazy(() => import('@/pages/account-directory'))
const AccountPage = lazy(() => import('@/pages/account').then(m => ({ default: m.AccountPage })))
const BulkIoPage = lazy(() => import('@/pages/bulk-io').then(m => ({ default: m.BulkIoPage })))
const ProfilesPage = lazy(() => import('@/pages/profiles').then(m => ({ default: m.ProfilesPage })))
const SuppressionsPage = lazy(() => import('@/pages/suppressions').then(m => ({ default: m.SuppressionsPage })))
const AuditRecordsPage = lazy(() => import('@/pages/audit-records').then(m => ({ default: m.AuditRecordsPage })))
const DeviceGroupsPage = lazy(() => import('@/pages/device-groups').then(m => ({ default: m.DeviceGroupsPage })))
const DutyOverviewPage = lazy(() => import('@/pages/duty-overview').then(m => ({ default: m.DutyOverviewPage })))
const ParameterMonitoringPage = lazy(() => import('@/pages/parameter-monitoring').then(m => ({ default: m.ParameterMonitoringPage })))
const DeviceMonitoringPage = lazy(() => import('@/pages/device-monitoring').then(m => ({ default: m.DeviceMonitoringPage })))
const AlarmHistoryPage = lazy(() => import('@/pages/alarm-history').then(m => ({ default: m.AlarmHistoryPage })))
const FaultHistoryPage = lazy(() => import('@/pages/fault-history').then(m => ({ default: m.FaultHistoryPage })))
const OperationsOverviewPage = lazy(() => import('@/pages/operations-overview').then(m => ({ default: m.OperationsOverviewPage })))
const DeviceFaultsPage = lazy(() => import('@/pages/device-faults').then(m => ({ default: m.DeviceFaultsPage })))
const AlarmBaseConfigurationPage = lazy(() => import('@/pages/alarm-base-config').then(m => ({ default: m.AlarmBaseConfigurationPage })))
const ResourceLinkagePage = lazy(() => import('@/pages/resource-linkage').then(m => ({ default: m.ResourceLinkagePage })))
const HikvisionPage = lazy(() => import('@/pages/hikvision').then(m => ({ default: m.HikvisionPage })))
const UnitSettingsPage = lazy(() => import('@/pages/unit-settings').then(m => ({ default: m.UnitSettingsPage })))
const MyProfilePage = lazy(() => import('@/pages/my-profile').then(m => ({ default: m.MyProfilePage })))
const CustomerNotificationSettings = lazy(() => import('@/components/customer-notification-settings').then(m => ({ default: m.CustomerNotificationSettings })))
const MaintenanceWorkOrdersPage = lazy(() => import('@/pages/maintenance-work-orders').then(m => ({ default: m.MaintenanceWorkOrdersPage })))
const MaintenanceRecords = lazy(() => import('@/pages/maintenance-records'))
const AnalysisPage = lazy(() => import('@/pages/analysis'))
const ToolAccessPage = lazy(() => import('@/pages/tool-access'))
const FireArchivesPage = lazy(() => import('@/pages/fire-archives').then(m => ({ default: m.FireArchivesPage })))
const PaymentSettingsPage = lazy(() => import('@/pages/payment-settings').then(m => ({ default: m.PaymentSettingsPage })))
const AlarmSessionsPage = lazy(() => import('@/pages/alarm-sessions').then(m => ({ default: m.AlarmSessionsPage })))
const DeviceServicesPage = lazy(() => import('@/pages/device-services').then(m => ({ default: m.DeviceServicesPage })))
const ApplicationsPage = lazy(() => import('@/pages/applications').then(m => ({ default: m.ApplicationsPage })))
const TopologyPage = lazy(() => import('@/pages/topology').then(m => ({ default: m.TopologyPage })))
const VideoControllersPage = lazy(() => import('@/pages/video-controllers').then(m => ({ default: m.VideoControllersPage })))
const PlatformOperationsPage = lazy(() => import('@/pages/platform-operations').then(m => ({ default: m.PlatformOperationsPage })))
const RuleFlowsPage = lazy(() => import('@/pages/rule-flows').then(m => ({ default: m.RuleFlowsPage })))
const RetentionPage = lazy(() => import('@/pages/retention').then(m => ({ default: m.RetentionPage })))
const fieldPages = [
  ['summary', '总览', LayoutDashboard], ['devices', '查设备', Radio],
  ['device-faults', '故障', Unplug], ['maintenance-records', '维护记录', ListTodo], ['alarms', '报警', BellRing],
] as const

export default function App() {
  const [portal, setPortal] = useState(() => portalAudience(location.pathname))
  const user = useSession(s => s.audience === portal ? s.user : null)
  const sessionAudience = useSession(s => s.audience)
  const hasSession = useSession(s => s.user !== null)
  const generation = useSession(s => s.generation)
  const health = useResource('public-health', signal => api.health(signal))
  const [changingPassword, setChangingPassword] = useState(false)
  const showAuth = !user || user.must_change_password || changingPassword

  useEffect(() => {
    const update = () => setPortal(portalAudience(location.pathname))
    window.addEventListener('popstate', update)
    return () => window.removeEventListener('popstate', update)
  }, [])
  useEffect(() => {
    if (hasSession && sessionAudience !== portal) useSession.getState().clear()
    if (!user) setChangingPassword(false)
    const nextPath = portalPath(portal, showAuth)
    if (location.pathname !== nextPath) history.replaceState(history.state, '', nextPath)
    document.title = `${portal === 'customer' ? '智慧消防平台 · 用户端' : portal === 'field' ? '智慧消防平台 · 现场维护' : `${brand.fullName} · 管理端`}${showAuth ? '登录' : ''}`
  }, [hasSession, portal, sessionAudience, showAuth, user])

  if (showAuth) {
    const Screen = portal === 'customer' ? CustomerLoginScreen : portal === 'field' ? FieldLoginScreen : AuthScreen
    return <Screen key={`${portal}:${user?.id ?? 'anonymous'}`} health={health.data} healthError={health.error} selfChange={!!user && changingPassword} onCancel={() => setChangingPassword(false)}/>
  }
  return <Workspace key={generation} health={health.data} healthError={health.error} onSelfPasswordChange={() => setChangingPassword(true)}/>
}
function Workspace({ health, healthError, onSelfPasswordChange }: { health?: Health; healthError?: unknown; onSelfPasswordChange: () => void }) {
  const { user, audience, permissions, page, navigate, generation } = useSession()
  const [mobileOpen, setMobileOpen] = useState(false)
  const preferences = useNavigationPreferences(audience === 'management')
  const [expanded, setExpanded] = useState(false)
  const groups = audience === 'customer' ? customerGroups : navGroups
  const [pageSearch, setPageSearch] = useState('')
  const [sessionCheck, setSessionCheck] = useState('')
  const revalidate = useCallback(async (manual = false) => {
    const before = useSession.getState(), token = before.token, authGeneration = before.authGeneration
    if (!token) return
    try {
      const current = await api.me()
      const now = useSession.getState()
      if (now.token !== token || now.authGeneration !== authGeneration) return
      const changed = now.revalidate(token, authGeneration, current.user, current.permissions)
      if (changed || manual) setSessionCheck(changed ? '服务端确认授权已变化；旧页面数据与草稿已清除，请重新核验。' : '当前会话与服务端授权已重新核验。')
      else setSessionCheck(previous => previous.startsWith('会话核验未完成') ? '' : previous)
    } catch (error) {
      const now = useSession.getState()
      if (now.token === token && now.authGeneration === authGeneration) setSessionCheck(`会话核验未完成：${errorMessage(error)}`)
    }
  }, [])
  const pageAllowed = useCallback((item: PageName) => allowedPage(item, audience, permissions) && !(item === 'roles' && user?.user_type !== 'PLATFORM'), [audience, permissions, user?.user_type])
  useEffect(() => {
    if (pageAllowed(page)) return
    const fallback = groups.flatMap(group => group.items).find(pageAllowed) ?? personalPages.items.find(pageAllowed)
    if (fallback) navigate(fallback)
  }, [pageAllowed, page, groups, navigate])
  const canPage = pageAllowed(page)
  // Load the module alongside the scope tree without a second Suspense fallback after authorization.
  const dashboard = useResource('management-dashboard-module', () => import('@/pages/dashboard'),
    canPage && audience === 'management' && page === 'summary')
  const homeTarget = pageAllowed('summary') ? 'summary' : groups.flatMap(group => group.items).find(pageAllowed) ?? 'my-profile'
  const sections = audience === 'management' ? managementSections(pageAllowed) : []
  const active = sections.find(group => group.views.some(view => view.pages.includes(page)))
  const current = active?.views.find(view => view.pages.includes(page))
  const viewTitle = (id: PageName) => sections.find(group => group.items.includes(id))?.views.find(view => view.pages[0] === id)?.title ?? sectionTitle(id)
  const query = pageSearch.trim().toLowerCase()
  const searchResults = query ? [...navGroups, personalPages].flatMap(group => group.items.filter(target =>
    pageAllowed(target) && [group.label, sectionTitle(target), viewTitle(target), navigation.find(item => item.page === target)?.title].some(label => label?.toLowerCase().includes(query))
  ).map(target => ({ target, group: group.label }))) : []
  function choosePage(target: PageName) {
    navigate(target)
    window.scrollTo(0, 0)
    setPageSearch('')
    setMobileOpen(false)
  }
  const homeLink = (className: string, compact = false) => <a className={className} href="/" aria-label={`${brand.fullName}首页`} onClick={event => { event.preventDefault(); if (homeTarget) choosePage(homeTarget) }}><span className="brand-icon"><Flame size={compact ? 20 : 24}/></span>{compact ? <span><strong>{brand.name}</strong><small>{audience === 'management' ? '管理平台' : '用户平台'}</small></span> : <span>{brand.name}<small>{brand.description}</small></span>}</a>
  async function logout() {
    const started = useSession.getState()
    let notice = '您已安全退出。'
    try { await api.logout() } catch (error) { notice = `本地凭证已清除，服务端退出未确认：${errorMessage(error)}` }
    if (useSession.getState().authGeneration === started.authGeneration) useSession.getState().clear(notice)
  }
  const sessionNotice = sessionCheck && <div className="session-revalidation"><span role="status">{sessionCheck}</span><Button type="button" variant="ghost" size="sm" onClick={() => setSessionCheck('')} aria-label="关闭会话核验提示">知道了</Button></div>
  if (audience === 'field' || (audience === 'customer' && user?.user_type === 'PLATFORM')) {
    return <Suspense fallback={<Loading/>}><FieldWorkspace onLogout={() => void logout()} onChangePassword={onSelfPasswordChange}/></Suspense>
  }
  const content = <main id="main-content" className="content" tabIndex={-1}>{healthError != null && <ErrorNotice error={healthError}/>}
      {!canPage ? <div className="access-denied"><ShieldX size={35}/><h1>此页面暂不可访问</h1><p>当前账户未获服务端权限。</p></div> : <AnimatePresence mode="wait"><motion.div key={generation} initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}}><RenderFailureBoundary key={`${generation}:${page}`} onExit={page !== 'summary' && pageAllowed('summary') ? () => navigate('summary') : undefined}><AuthorizedReadScope><Suspense fallback={<Loading/>}>{(() => {
        switch (page) {
          case 'maintenance-work-orders': return <MaintenanceWorkOrdersPage/>
          case 'maintenance-records': return <MaintenanceRecords/>
          case 'analysis': return <AnalysisPage/>
          case 'tool-access': return <ToolAccessPage/>
          case 'fire-archives': return <FireArchivesPage/>
          case 'payment-settings': return <PaymentSettingsPage/>
          case 'alarm-sessions': return <AlarmSessionsPage/>
          case 'device-services': return <DeviceServicesPage/>
          case 'applications': return <ApplicationsPage/>
          case 'topology': return <TopologyPage/>
          case 'video-controllers': return <VideoControllersPage/>
          case 'releases-migrations': return <PlatformOperationsPage/>
          case 'rule-flows': return <RuleFlowsPage/>
          case 'data-governance': return <RetentionPage/>
          case 'duty-overview': return <DutyOverviewPage/>
          case 'parameter-monitoring': return <ParameterMonitoringPage/>
          case 'device-monitoring': return <DeviceMonitoringPage/>
          case 'alarm-history': return <AlarmHistoryPage/>
          case 'fault-history': return <FaultHistoryPage/>
          case 'operations-overview': return <OperationsOverviewPage/>
          case 'device-faults': return <DeviceFaultsPage/>
          case 'alarm-base-config': return <AlarmBaseConfigurationPage/>
          case 'resource-linkage': return <ResourceLinkagePage/>
          case 'summary':
            if (audience === 'customer') return <CustomerOverviewPage/>
            if (dashboard.error) return <ErrorNotice error={dashboard.error} retry={dashboard.refresh}/>
            return dashboard.data ? <dashboard.data.Dashboard/> : <Loading/>
          case 'devices': return <DevicesPage/>
          case 'alarms': return <DutyWorkbenchPage/>
          case 'settings': return <SettingsPage/>
          case 'units': return <UnitsPage/>
          case 'places': return <PlacesPage/>
          case 'relations': return <RelationsPage/>
          case 'accounts': return <AccountDirectory/>
          case 'users': return <UsersPage platform={false}/>
          case 'platform-users': return <UsersPage platform/>
          case 'roles': return <RolesPage/>
          case 'permission-guide': return <PermissionGuidePage/>
          case 'products': return <ProductsPage/>
          case 'sources': return <SourcesPage health={health}/>
          case 'hikvision': return <HikvisionPage/>
          case 'unit-settings': return <UnitSettingsPage notifications={<CustomerNotificationSettings/>}/>
          case 'my-profile': return <MyProfilePage onPasswordChange={onSelfPasswordChange} onLogout={() => void logout()}/>
          case 'messages': return <MessagesPage health={health}/>
          case 'tasks': return <TasksPage/>
          case 'parameters': return <ParametersPage/>
          case 'suppressions': return <SuppressionsPage/>
          case 'profiles': return <ProfilesPage/>
          case 'bulk-io': return <BulkIoPage/>
          case 'account': return <AccountPage/>
          case 'wall': return <WallPage/>
          case 'notification-contacts': return <NotificationContactsPage/>
          case 'notification-provider': return <NotificationProviderPage/>
          case 'notification-resources': return <NotificationResourcesPage/>
          case 'notification-recharge-settings': return <NotificationRechargeSettingsPage/>
          case 'notification-recharge': return <NotificationRechargePage/>
          case 'notification-deliveries': return <NotificationDeliveriesPage/>
          case 'audit-records': return <AuditRecordsPage/>
          case 'device-groups': return <DeviceGroupsPage/>
          case 'legacy-ingest': return <LegacyIngestPage/>
          default: return <Empty title="页面未启用"/>
        }
      })()}</Suspense></AuthorizedReadScope></RenderFailureBoundary></motion.div></AnimatePresence>}
  </main>
  if (audience === 'customer') {
    const sections = customerGroups.map(group => ({
      id: group.id, label: group.label, icon: group.icon, shortcut: customerShortcuts[group.id],
      items: group.items.filter(pageAllowed).map(page => ({ page, title: page === 'summary' ? '控制台' : navigation.find(item => item.page === page)?.title ?? group.label })),
    }))
    const pageTitle = navigation.find(item => item.page === page)?.title
    return <CustomerWorkspace sections={sections} page={page} title={page === 'summary' ? '控制台' : pageTitle} onPage={navigate}
      onRevalidate={() => void revalidate(true)} onPasswordChange={onSelfPasswordChange} onLogout={() => void logout()}>
      {sessionNotice}
      <Suspense fallback={null}><CustomerAlarmMonitor/></Suspense>
      {content}
    </CustomerWorkspace>
  }
  const sidebar = arrange(sections.map(s => s.id), preferences.layouts.sidebar, true)
  const domains = [
    { name: '日常业务', ids: ['overview', 'assets', 'alarms', 'faults', 'maintenance', 'customers'] },
    { name: '运营管理', ids: ['notifications', 'billing', 'system'] },
    { name: '技术管理', ids: ['technical'] },
  ]
  function moduleButton(id: string) {
    const { label, items, icon: Icon } = sections.find(s => s.id === id)!
    const selected = active?.id === id
    return <button key={id} className={selected ? 'nav-item active' : 'nav-item'} aria-current={selected ? 'page' : undefined}
      onClick={() => choosePage(arrange(items, preferences.layouts[id]).landing)}><Icon size={18} aria-hidden/>{label}</button>
  }
  const nav = <>{homeLink('brand')}
    <div className="nav-page-search"><Input type="search" aria-label="搜索页面名称" value={pageSearch} onChange={event => setPageSearch(event.target.value)} placeholder="搜索功能" autoComplete="off"/></div>
    <nav aria-label="业务导航">
      {query ? <div className="nav-search-results">{searchResults.map(({ target, group }) =>
        <button key={target} className="nav-item" onClick={() => choosePage(target)}>{sectionTitle(target)}<small>{group}</small></button>
      )}{!searchResults.length && <p className="nav-search-empty">无匹配功能</p>}<button className="nav-search-clear" onClick={() => setPageSearch('')}>返回全部功能</button></div> :
        <>{preferences.layouts.sidebar ? sidebar.visible.map(moduleButton) : domains.map(domain => {
          const ids = domain.ids.filter(id => sidebar.visible.includes(id))
          return ids.length > 0 && <div key={domain.name} className="nav-domain">
            {domain.name !== '技术管理' && <span>{domain.name}</span>}
            {ids.map(moduleButton)}
          </div>
        })}
          {!!sidebar.more.length && <><button className="nav-item" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? <ChevronDown size={18}/> : <ChevronRight size={18}/>}其他功能</button>
            {expanded && sidebar.more.map(moduleButton)}</>}
        </>}
    </nav>
    <div className="sidebar-bottom"><span className="sidebar-version"><ShieldCheck size={14}/> 管理工作空间</span></div>
  </>
  const views = active?.items ?? []
  const shortcuts = fieldPages.filter(([target]) => pageAllowed(target))
  return <ConfigProvider theme={{ token: { colorPrimary: '#006e6c', colorText: '#162f3b', colorError: '#ad3028', colorWarning: '#905500', borderRadius: 6 } }}><div className="app-shell">
    <aside className="sidebar desktop-sidebar">{nav}</aside>
    {shortcuts.length > 0 && <nav className="field-nav" aria-label="管理快捷入口">
      {shortcuts.map(([target, title, Icon]) => <button key={target} type="button" aria-current={page === target ? 'page' : undefined}
        onClick={() => {
          if (page !== target) choosePage(target)
          window.scrollTo(0, 0)
        }}><Icon size={21} aria-hidden/>{title}</button>)}
    </nav>}
    <div className="main-shell"><header className="topbar">
      <div className="topbar-left">
        {homeLink('topbar-brand', true)}
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}><SheetTrigger asChild><Button variant="ghost" size="icon" className="mobile-nav-trigger" aria-label="打开导航"><Menu/></Button></SheetTrigger><SheetContent side="left" className="mobile-sidebar"><SheetHeader className="sr-only"><SheetTitle>平台导航</SheetTitle><SheetDescription>选择工作空间页面</SheetDescription></SheetHeader>{nav}</SheetContent></Sheet>
        <div className="breadcrumb">{active?.label ?? sectionTitle(page)}{active && views.length > 1 && <><ChevronRight size={14}/><span>{current?.title}</span></>}</div>
      </div>
      <div className="topbar-right"><Button type="button" variant="ghost" size="icon-sm" onClick={() => void revalidate(true)} aria-label="重新核验当前会话" title="重新核验当前会话。服务端逐请求校验；离线已显示内容无法由浏览器撤回。"><RefreshCw size={16}/></Button><span className="header-divider"/>
        {pageAllowed('bulk-io') && <Button variant="ghost" size="sm" aria-label="导入导出记录" title="导入导出记录" onClick={() => choosePage('bulk-io')}><ArrowDownUp size={16}/><span className="transfer-caption">导入导出记录</span></Button>}
        <Dropdown trigger={['click']} menu={{ items: [
          { key: 'my-profile', label: '个人中心', onClick: () => choosePage('my-profile') },
          ...(pageAllowed('account') ? [{ key: 'account', label: sectionTitle('account'), onClick: () => choosePage('account') }] : []),
          ...(sections.length ? [{ key: 'preferences', label: '界面偏好', icon: <Settings2 size={16}/>, onClick: () => preferences.open('sidebar') }] : []),
        ] }}>
          <button className="pref-profile" aria-label="个人菜单" aria-haspopup="menu">
            <span className="user-avatar"><UserRound size={18}/></span><span className="user-info"><strong>{user?.name || user?.username}</strong><small>平台账户</small></span><ChevronDown size={14}/>
          </button>
        </Dropdown>
        <Button variant="ghost" size="icon-sm" onClick={onSelfPasswordChange} aria-label="修改自己的密码" title="修改自己的密码"><KeyRound size={17}/></Button><Button variant="ghost" size="icon-sm" onClick={() => void logout()} aria-label="退出登录" title="退出登录"><LogOut size={17}/></Button></div>
    </header>
    {sessionNotice}
    <div className="workspace-tools" hidden={!scopedPages[page] && views.length < 2}>
      {active && current && views.length > 1 && <WorkspaceTabs section={active} page={current.pages[0]} saved={preferences.layouts[active.id]}
        choose={choosePage} title={viewTitle} edit={() => preferences.open(active.id)}/>}
      <div className="workspace-filter" hidden={!scopedPages[page]}><ScopeTreePanel compact/></div>
    </div>
    {current && current.pages.length > 1 && <nav aria-label={current.title + '功能'} className="workspace-actions">
      {current.pages.map(id => <button key={id} type="button" aria-current={id === page ? 'page' : undefined} onClick={() => choosePage(id)}>{sectionTitle(id)}</button>)}
    </nav>}
    {preferences.editing && <NavigationEditor preferences={preferences} sections={sections} title={viewTitle}/>}
    {content}
    <footer className="workspace-footer"><span>{brand.fullName}</span><span><Unplug size={12}/>事件记录不替代现场核查与应急处置</span></footer></div>
  </div></ConfigProvider>
}
