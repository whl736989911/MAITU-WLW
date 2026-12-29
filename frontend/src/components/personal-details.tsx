import { api } from '@/lib/api'
import { dateTime } from '@/lib/format'
import { useResource } from '@/lib/use-resource'
import { ErrorNotice, Loading, RefreshButton } from './common'

const portals = { management: '管理端', customer: '用户端', field: '现场维护' }
const labels: Record<string, string> = { FIELD_OPERATOR: '现场操作', FIELD_READER: '现场查看', CUSTOMER_READER: '用户端查看', ALL_TENANT: '全部设备', PLACE_SUBTREE: '位置子树', DEVICE_SET: '指定设备', TENANT: '全部设备', PLACE: '指定位置', DEVICE: '指定设备' }

export function PersonalDetails() {
  const profile = useResource('my-profile', api.myProfile)
  const sessions = useResource('my-sessions', api.mySessions)
  const me = profile.data
  return <div className="form-stack">
    {profile.loading ? <Loading/> : profile.error != null ? <ErrorNotice error={profile.error} retry={profile.refresh}/> : me && <dl className="detail-list">
      <div><dt>登录账号</dt><dd>{me.username}</dd></div><div><dt>显示名称</dt><dd>{me.name}</dd></div>
      <div><dt>手机号</dt><dd>{me.phone || '未填写'}</dd></div>
      <div><dt>当前端角色</dt><dd>{me.roles.map(role => labels[role] ?? role).join('、') || '未分配角色'}</dd></div>
      <div><dt>数据范围</dt><dd>{me.scopes.map(({unit, mode}) => `${unit} · ${mode ? labels[mode] ?? mode : '未配置设备范围'}`).join('；') || '无已授权单位'}</dd></div>
    </dl>}
    <div className="list-card-toolbar"><h3>有效会话</h3><RefreshButton onClick={() => { profile.refresh(); sessions.refresh() }}/></div>
    <p className="muted-note">设备系统由浏览器声明，仅供辨认。退出不会影响其他终端。</p>
    {sessions.loading ? <Loading/> : sessions.error != null ? <ErrorNotice error={sessions.error} retry={sessions.refresh}/> : sessions.data?.map((item,i) => <div key={i}>
      <strong>{portals[item.audience]} · {item.client_kind ?? '设备未知'}{item.current && ' · 当前会话'}</strong>
      <p>登录 {item.created_at ? dateTime(item.created_at) : '未知'}　到期 {dateTime(item.expires_at)}</p>
    </div>)}
  </div>
}
