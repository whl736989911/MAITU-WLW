import { useState } from 'react'
import { Tabs } from 'antd'
import { useSession } from '@/lib/store'
import { NotificationGate } from '@/components/notification-common'
import { NotificationChannelPolicyView } from '@/components/notification-channel-policy'
import { NotificationConfiguration } from '@/components/notification-settings'
import { NotificationRules } from '@/components/notification-rules'
import { DataTransferActions } from '@/components/data-transfer-actions'
import { CoverageList } from '@/pages/notification-assurance'
export function NotificationContactsPage() {
  const session = useSession()
  const [tab, setTab] = useState('contacts')
  const filters = { unit_ids: session.scopeTenantIds.join(','), place_ids: session.scopePlaceIds.join(',') }
  const canRead = session.permissions.includes('notification-config:read')
  const canWrite = session.permissions.includes('notification-config:write')
  const canAssurance = session.audience === 'management' && canRead
  return <NotificationGate page="notification-contacts">
    <Tabs className="page-tabs" destroyOnHidden={false} activeKey={tab} onChange={setTab} tabBarExtraContent={<div className="data-transfer-actions"><DataTransferActions kind="CONTACTS" label="联系人" filters={filters}/><DataTransferActions kind="RULE_DRAFTS" label="规则草稿" filters={filters}/></div>} items={[
      { key: 'contacts', label: '通知联系人', children: <NotificationConfiguration/> },
      { key: 'rules', label: '火警通知规则', children: <NotificationRules canRead={canRead} canWrite={canWrite}/> },
      { key: 'channel-policy', label: '短信/语音通道策略', children: <NotificationChannelPolicyView canRead={canRead} canWrite={canWrite}/> },
      ...(canAssurance ? [{ key: 'assurance', label: '通知保障', children: tab === 'assurance' ? <CoverageList/> : null }] : []),
    ]}/>
  </NotificationGate>
}
