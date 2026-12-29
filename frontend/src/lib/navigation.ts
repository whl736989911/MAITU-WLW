import { BellRing, Coins, Building2, LayoutDashboard, Radio, Settings2, ShieldCheck, ShieldX, Unplug, UserRound, Users, ContactRound, Landmark, KeyRound, Boxes, Cable, MessagesSquare, MessageSquareText, ListTodo, ListTree, SlidersHorizontal } from 'lucide-react'
import type { PageName } from './types'

export const navigation: { page: PageName; title: string; icon: typeof LayoutDashboard }[] = [
  { page: 'summary', title: '运行总览', icon: LayoutDashboard },
  { page: 'notification-provider', title: '通知通道', icon: MessageSquareText },
  { page: 'notification-resources', title: '通知资源', icon: Coins },
  { page: 'notification-recharge-settings', title: '客户充值设置', icon: Settings2 },
  { page: 'notification-recharge', title: '通知充值', icon: Coins },
  { page: 'devices', title: '设备资产', icon: Radio },
  { page: 'device-services', title: '设备服务', icon: SlidersHorizontal },
  { page: 'device-groups', title: '设备分组', icon: Boxes },
  { page: 'profiles', title: '设备画像', icon: Radio },
  { page: 'alarms', title: '当前报警事件', icon: BellRing },
  { page: 'bulk-io', title: '导入与导出', icon: SlidersHorizontal },
  { page: 'account', title: '消息', icon: MessagesSquare },
  { page: 'accounts', title: '全部账号', icon: Users },
  { page: 'wall', title: '值守大屏', icon: SlidersHorizontal },
  { page: 'notification-deliveries', title: '通知发送记录', icon: BellRing },
  { page: 'notification-contacts', title: '通知联系人', icon: ContactRound },
  { page: 'suppressions', title: '平台屏蔽配置', icon: ShieldX },
  { page: 'users', title: '用户管理', icon: Users },
  { page: 'units', title: '单位管理', icon: Landmark },
  { page: 'places', title: '单位位置', icon: Building2 },
  { page: 'relations', title: '单位关系', icon: Users },
  { page: 'platform-users', title: '内部账号', icon: ContactRound },
  { page: 'roles', title: '角色管理', icon: KeyRound },
  { page: 'permission-guide', title: '权限说明', icon: ShieldCheck },
  { page: 'sources', title: '接入来源', icon: Cable },
  { page: 'hikvision', title: '海康云接入', icon: Cable },
  { page: 'legacy-ingest', title: '接入镜像', icon: Radio },
  { page: 'messages', title: '消息追踪', icon: MessagesSquare },
  { page: 'tasks', title: '任务处理', icon: ListTodo },
  { page: 'products', title: '产品模板', icon: Boxes },
  { page: 'parameters', title: '参数覆盖', icon: SlidersHorizontal },
  { page: 'audit-records', title: '日志管理', icon: ListTodo },
  { page: 'settings', title: '管理设置', icon: Settings2 },
  { page: 'duty-overview', title: '值守概览', icon: LayoutDashboard },
  { page: 'parameter-monitoring', title: '数据监测', icon: SlidersHorizontal },
  { page: 'device-monitoring', title: '设备监控', icon: Radio },
  { page: 'alarm-history', title: '报警历史', icon: BellRing },
  { page: 'fault-history', title: '故障历史', icon: ShieldX },
  { page: 'operations-overview', title: '运维概览', icon: LayoutDashboard },
  { page: 'analysis', title: '数据分析', icon: LayoutDashboard },
  { page: 'tool-access', title: '工具只读授权', icon: KeyRound },
  { page: 'device-faults', title: '设备故障', icon: Unplug },
  { page: 'resource-linkage', title: '资源联动配置', icon: Cable },
  { page: 'alarm-base-config', title: '报警基础配置', icon: Settings2 },
  { page: 'unit-settings', title: '本单位设置', icon: Settings2 },
  { page: 'my-profile', title: '我的', icon: UserRound },
  { page: 'maintenance-work-orders', title: '维保工单', icon: ListTodo },
  { page: 'maintenance-records', title: '维护记录', icon: ListTodo },
  { page: 'fire-archives', title: '消防档案', icon: Boxes },
  { page: 'payment-settings', title: '支付与对账', icon: Coins },
  { page: 'alarm-sessions', title: '报警归并', icon: BellRing },
  { page: 'applications', title: '应用与数据输出', icon: Cable },
  { page: 'topology', title: '网关与测点', icon: ListTree },
  { page: 'video-controllers', title: '视频与控制器', icon: Boxes },
  { page: 'releases-migrations', title: '发布与迁移证据', icon: ListTodo },
  { page: 'rule-flows', title: '业务规则', icon: Cable },
  { page: 'data-governance', title: '数据保留', icon: Boxes },
]
type Section = { id: string; label: string; icon: typeof LayoutDashboard; items: PageName[] }
type Workspace = { title: string; pages: PageName[] }
type Module = Omit<Section, 'items'> & { views: Workspace[] }

function view(title: string, ...pages: PageName[]): Workspace { return { title, pages } }

// The first authorized page represents the workspace. Child permissions never inherit from it.
const modules: Module[] = [
  { id: 'overview', label: '工作台', icon: LayoutDashboard, views: [
    view('管理工作台', 'summary', 'duty-overview', 'operations-overview', 'wall'), view('数据分析', 'analysis'),
  ] },
  { id: 'assets', label: '设备管理', icon: Radio, views: [
    view('设备列表', 'devices', 'device-groups', 'device-monitoring', 'parameter-monitoring', 'profiles', 'topology'),
  ] },
  { id: 'alarms', label: '报警管理', icon: BellRing, views: [view('报警管理', 'alarms')] },
  { id: 'faults', label: '异常管理', icon: Unplug, views: [view('异常管理', 'device-faults', 'fault-history')] },
  { id: 'maintenance', label: '维护记录', icon: ListTodo, views: [view('维护记录', 'maintenance-records')] },
  { id: 'customers', label: '客户管理', icon: Users, views: [
    view('单位管理', 'units', 'places', 'relations'), view('消防档案', 'fire-archives'),
  ] },
  { id: 'notifications', label: '通知管理', icon: MessageSquareText, views: [
    view('联系人、规则与保障', 'notification-contacts', 'suppressions'), view('通知发送记录', 'notification-deliveries'),
  ] },
  { id: 'billing', label: '费用管理', icon: Coins, views: [
    view('余额与流水', 'notification-resources'), view('客户充值设置', 'notification-recharge-settings'), view('支付与对账', 'payment-settings'),
  ] },
  { id: 'technical', label: '技术管理', icon: Cable, views: [
    view('接入管理', 'legacy-ingest', 'hikvision', 'sources', 'applications'),
    view('消息追踪', 'messages', 'tasks'), view('设备型号管理', 'products'),
    view('报警基础配置', 'alarm-base-config'), view('联动与规则核查', 'resource-linkage', 'video-controllers', 'rule-flows'),
  ] },
  { id: 'system', label: '系统设置', icon: Settings2, views: [
    view('管理设置', 'settings', 'parameters'), view('系统信息', 'releases-migrations'),
    view('账号管理', 'accounts', 'platform-users', 'users'), view('角色管理', 'roles', 'permission-guide'),
    view('通知通道', 'notification-provider'), view('工具只读授权', 'tool-access'),
    view('数据清理', 'data-governance'), view('日志管理', 'audit-records'),
  ] },
]
export const personalPages: Section = { id: 'personal', label: '顶部与个人菜单', icon: UserRound, items: ['bulk-io', 'my-profile', 'account'] }
export const navGroups: Section[] = modules.map(({ views, ...group }) => ({ ...group, items: views.flatMap(v => v.pages) }))

const sectionTitles: Partial<Record<PageName, string>> = {
  summary: '今日概况', alarms: '报警管理', 'device-faults': '当前异常', 'fault-history': '异常历史',
  devices: '设备列表', sources: '通用来源维护', users: '客户账号', 'legacy-ingest': '旧烟感',
  'notification-contacts': '联系人、规则与保障', 'notification-resources': '余额与流水',
  'my-profile': '个人中心', 'bulk-io': '导入导出记录', 'releases-migrations': '系统信息',
  'account': '站内消息', tasks: '历史处理记录', messages: '接收与应用', products: '设备型号管理',
  'data-governance': '数据清理', 'rule-flows': '既有规则', applications: '既有数据输出',
}
export function sectionTitle(page: PageName) {
  return sectionTitles[page] ?? navigation.find(item => item.page === page)!.title
}

export function managementSections(allowed: (page: PageName) => boolean) {
  return modules.map(({ views, ...group }) => {
    const available = views.map(v => ({ ...v, pages: v.pages.filter(allowed) })).filter(v => v.pages.length)
    return { ...group, views: available, items: available.map(v => v.pages[0]) }
  }).filter(group => group.items.length)
}

export const customerGroups: (Section & { core: PageName[] })[] = [
  { id: 'home', label: '首页', icon: LayoutDashboard, core: ['summary'], items: ['summary', 'duty-overview', 'operations-overview'] },
  { id: 'devices', label: '设备信息', icon: Radio, core: ['devices'], items: ['devices', 'device-services', 'device-monitoring', 'parameter-monitoring', 'device-groups', 'topology', 'video-controllers', 'legacy-ingest'] },
  { id: 'alarms', label: '警情监控', icon: BellRing, core: ['alarms'], items: ['alarms', 'alarm-sessions', 'alarm-history', 'fault-history', 'device-faults'] },
  { id: 'mine', label: '系统配置', icon: UserRound, core: ['my-profile'], items: ['my-profile', 'account', 'unit-settings', 'maintenance-work-orders', 'fire-archives', 'bulk-io', 'notification-recharge'] },
]
export const customerShortcuts: Record<string, string> = { home: '首页', devices: '设备', alarms: '报警', mine: '我的' }
