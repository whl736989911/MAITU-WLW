import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import ToolAccessPage from '@/pages/tool-access'
import userEvent from '@testing-library/user-event'
import AnalysisPage from '@/pages/analysis'
import { useSession } from '@/lib/store'
import { management } from './fixtures'

const session = useSession.getState()
afterEach(() => {vi.unstubAllGlobals();session.clear()})
it('drills into only the selected snapshot and clears rows on an empty selection',async()=>{
  session.login({...management,permissions:['alarm:read']},'management');session.setScope(['tenant-a'],[])
  const calls:URLSearchParams[]=[]
  vi.stubGlobal('fetch',async(url:string)=>{
    const p=new URL(url,'http://localhost').searchParams;calls.push(p)
    const result=p.has('table')?{items:[[p.has('bar')?'A-101':'全部报警']],total:1}:{topic:'ALARMS',as_of:'2026-06-01T00:00:00Z',snapshot:'approved',tables:[{title:'时段发生报警',metrics:[],total:1,columns:['编号'],charts:[{title:'复核原因',unit:'组',bars:[{label:'未复核',value:1}]}]}]}
    return new Response(JSON.stringify(result))
  })
  render(<AnalysisPage/>);expect(await screen.findByText('全部报警')).toBeVisible()
  expect(screen.queryByText('次数与充值')).toBeNull()
  await userEvent.click(screen.getByRole('button',{name:/未复核/}))
  expect(await screen.findByText('A-101')).toBeVisible()
  expect(Object.fromEntries(calls.at(-1)!)).toMatchObject({scope_tenant_ids:'tenant-a',topic:'ALARMS',table:'0',chart:'0',bar:'0',snapshot:'approved'})
  act(()=>session.setScope([],[],true));expect(screen.queryByText('A-101')).toBeNull()
})

it('clears fields on topic change and requires confirmation before issuing a tool grant',async()=>{
  session.login({...management,permissions:['tool-access:write','alarm:read','device:read']},'management')
  const writes:unknown[]=[]
  vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
    if(init.method==='POST'){
      writes.push(JSON.parse(String(init.body)))
      return Response.json({credential:'issued-for-test'})
    }
    return Response.json({items:[],logs:[],units:[{id:'tenant-a',name:'甲单位'}],topics:['DEVICES','ALARMS'],fields:{DEVICES:['设备编号'],ALARMS:['汇总','报警组']}})
  })
  const user=userEvent.setup()
  render(<ToolAccessPage/>)
  await user.click(await screen.findByRole('button',{name:'新增授权'}))
  await user.type(await screen.findByLabelText('用途名称'),'核对月报')
  await user.selectOptions(screen.getByLabelText(/授权单位/),'tenant-a')
  await user.selectOptions(screen.getByLabelText(/读取主题/),'DEVICES')
  await user.click(screen.getByLabelText('设备编号'))
  await user.selectOptions(screen.getByLabelText(/读取主题/),'ALARMS')
  expect(screen.queryByLabelText('设备编号')).toBeNull()
  await user.click(screen.getByLabelText('汇总'))
  fireEvent.change(screen.getByLabelText(/有效至/),{target:{value:'2035-01-01T10:00'}})
  await user.click(screen.getByRole('button',{name:'核对授权'}))
  expect(writes).toEqual([])
  await user.click(await screen.findByRole('button',{name:'确认授权变更'}))
  expect(writes).toEqual([expect.objectContaining({tenant_id:'tenant-a',topic:'ALARMS',fields:['汇总']})])
  expect(await screen.findByLabelText('新工具凭证')).toHaveValue('issued-for-test')
})
