import { lazy, Suspense, useState } from 'react'
import { useSession } from '@/lib/store'
import { Loading } from './common'

const Analysis = lazy(() => import('@/pages/analysis'))
export function LocalAnalysis(props:{deviceId?:string;pointId?:string;tenantId?:string}) {
  const [open,setOpen]=useState(false)
  const session=useSession()
  if(session.audience!=='management'||!props.tenantId||!session.permissions.some(p=>['device:read','alarm:read','notifications:read','notification-resources:read'].includes(p)))return null
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>查看{props.deviceId?'设备':props.pointId?'安装点':'单位'}分析</summary>
    {open&&<Suspense fallback={<Loading/>}><Analysis {...props}/></Suspense>}
  </details>
}
