import { Card, Space } from 'antd'
import { PersonalDetails } from '@/components/personal-details'
import { useSession } from '@/lib/store'
import { allowedPage } from '@/lib/types'
import { PageHeading } from '@/components/common'
import { Button } from '@/components/ui/button'
import { WechatSelfBinding } from '@/components/wechat-binding'

export function MyProfilePage({ onPasswordChange, onLogout }: { onPasswordChange: () => void; onLogout: () => void }) {
  const { user, audience, permissions, navigate } = useSession()
  if (!user) return null
  return <section className="unit-settings-grid"><PageHeading eyebrow="个人工作空间" title={audience === 'management' ? '个人中心' : '我的'} description="资料变更请联系管理员。退出仅结束当前会话。"/>
    <Card title="当前账号"><PersonalDetails/></Card>
    <Card title="常用操作"><Space wrap>
      {allowedPage('account', audience, permissions) && <Button variant="outline" onClick={() => navigate('account')}>站内消息</Button>}
      {allowedPage('unit-settings', audience, permissions) && <Button variant="outline" onClick={() => navigate('unit-settings')}>本单位设置</Button>}
      {allowedPage('notification-recharge', audience, permissions) && <Button variant="outline" onClick={() => navigate('notification-recharge')}>通知充值与余额</Button>}
      {allowedPage('bulk-io', audience, permissions) && <Button variant="outline" onClick={() => navigate('bulk-io')}>导入导出与任务</Button>}
      <Button variant="outline" onClick={onPasswordChange}>修改本人密码</Button>
      <Button variant="destructive" onClick={onLogout}>安全退出</Button>
    </Space></Card>
    {permissions.includes('inbox:read') && <WechatSelfBinding/>}
  </section>
}
