import { useState, type FormEvent } from 'react'
import { ErrorNotice, Loading, PageHeading } from '@/components/common'
import { Button } from '@/components/ui/button'
import { request } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { labels } from './analysis'

type Grant = {id:string;name:string;tenant_id:string;place_id?:string;device_id?:string;topic:string;fields:string[];expires_at:string;status:'ACTIVE'|'DISABLED'|'REVOKED';revision:number}
type Catalog = {items:Grant[];topics:string[];fields:Record<string,string[]>;units:{id:string;name:string}[];logs:{id:string;grant_id:string;occurred_at:string;from_date:string;to_date:string;outcome:string}[]}
const path='/management/tool-access'
const status={ACTIVE:'启用',DISABLED:'停用',REVOKED:'撤销'}
export default function ToolAccessPage(){
  const list=useResource(path,signal=>request<Catalog>(path,{signal}))
  const [pending,set]=useState<{url:string;body:string;key:string;description:string}>(),[busy,loading]=useState(false),[error,fail]=useState<unknown>(),[credential,show]=useState('')
  const [scope,select]=useState('unit'),[open,edit]=useState(false)
  const [topic,setTopic]=useState('')
  const catalog=list.data
  function unit(id:string){return catalog?.units.find(u=>u.id===id)?.name??id}
  function create(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const f=new FormData(e.currentTarget),name=String(f.get('name')).trim(),tenant_id=String(f.get('tenant')),topic=String(f.get('topic')),target=String(f.get('target')??'').trim(),fields=f.getAll('fields').map(String),expires_at=f.get('expiry')+'+08:00'
    if(!fields.length||!name||scope!=='unit'&&!target){fail(new Error('请填写名称、明确范围并选择至少一个字段'));return}
    fail(undefined);set({url:path,body:JSON.stringify({name,tenant_id,topic,fields,expires_at,place_id:scope==='place'?target:null,device_id:scope==='device'?target:null}),key:crypto.randomUUID(),description:`创建「${name}」：${unit(tenant_id)} · ${scope==='unit'?'全单位':scope==='place'?'位置及下级 '+target:'设备 '+target} · ${labels[topic]} · ${fields.join('、')} · 有效至 ${expires_at}`})
  }
  function change(g:Grant,next:Grant['status']){
    set({url:path+'/'+g.id,body:JSON.stringify({expected_revision:g.revision,status:next}),key:crypto.randomUUID(),description:`${status[next]}「${g.name}」 · ${unit(g.tenant_id)} · ${labels[g.topic]}。${next==='REVOKED'?'撤销后无法重新启用。':''}`})
  }
  async function confirm(){
    if(!pending||busy)return
    loading(true);fail(undefined);show('')
    try{const value=await request<{credential:string}|undefined>(pending.url,{method:pending.url===path?'POST':'PUT',headers:{'Idempotency-Key':pending.key},body:pending.body});if(value?.credential)show(value.credential);edit(false);set(undefined);list.refresh()}
    catch(e){fail(e)}finally{loading(false)}
  }
  return <section className="insight"><PageHeading eyebrow="系统设置" title="工具只读授权" description="为每个工具单独指定数据范围和字段。不能登录业务端，不允许写入，也不会向外部服务推送。"><Button onClick={()=>{edit(!open);show('');select('unit');setTopic('')}} disabled={!!pending}>{open?'取消创建':'新增授权'}</Button><Button variant="outline" onClick={list.refresh}>刷新</Button></PageHeading>
    {error!=null&&<ErrorNotice error={error}/>}
    {credential&&<section className="insight-section"><h3>凭证仅展示一次，请妥善保存</h3><input aria-label="新工具凭证" readOnly type="password" value={credential} onFocus={e=>e.target.select()}/><Button onClick={()=>show('')}>关闭并清除</Button></section>}
    {pending&&<section className="insight-section" role="alert"><p>{pending.description}</p><Button disabled={busy} onClick={confirm}>确认授权变更</Button><Button variant="outline" disabled={busy} onClick={()=>set(undefined)}>返回</Button></section>}
    {list.loading?<Loading/>:list.error!=null?<ErrorNotice error={list.error} retry={list.refresh}/>:catalog&&<>
      {open&&<form onSubmit={create}><fieldset disabled={!!pending} className="insight-section"><div className="insight-filter">
        <label>用途名称<input name="name" required maxLength={100}/></label><label>授权单位<select name="tenant" required><option value="">请选择单位</option>{catalog.units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label>范围<select value={scope} onChange={e=>select(e.target.value)}><option value="unit">全单位</option><option value="place">位置及下级</option><option value="device">指定设备</option></select></label>{scope!=='unit'&&<label>{scope==='device'?'设备 ID':'位置 ID'}<input key={scope} name="target" required maxLength={64}/></label>}
        <label>读取主题<select required name="topic" value={topic} onChange={e=>setTopic(e.target.value)}><option value="">请选择主题</option>{catalog.topics.map(t=><option key={t} value={t}>{labels[t]}</option>)}</select></label><label>有效至（北京时间）<input type="datetime-local" name="expiry" required/></label>
      </div>
      {topic&&<><h4>允许返回的字段（只返回对应表中存在的列）</h4>
        <div key={topic} className="insight-filter">{catalog.fields[topic]?.map(f=><label key={f}><input type="checkbox" name="fields" value={f}/>{f}</label>)}</div></>}
      <Button type="submit">核对授权</Button></fieldset></form>}
      <section className="insight-section"><h3>我的授权</h3><p className="muted-note">GET /api/tools/query?from=2026-01-01&amp;to=2026-01-31&amp;table=0&amp;page=1 · 请求头 Authorization: Tool 及空格和凭证。表从 0 开始，每页 50 条。</p>
        {!catalog.items.length&&<p>尚未创建授权</p>}
        {catalog.items.map(g=><article key={g.id}><header><h4>{g.name} · {g.status==='REVOKED'?'已撤销':Date.parse(g.expires_at)<=Date.now()?'已到期':status[g.status]}</h4>{g.status!=='REVOKED'&&<div>{([g.status==='ACTIVE'?'DISABLED':'ACTIVE','REVOKED'] as const).map(s=><Button variant="outline" key={s} disabled={!!pending} onClick={()=>change(g,s)}>{status[s]}</Button>)}</div>}</header>
          <p>{unit(g.tenant_id)} · {g.place_id?'位置及下级 '+g.place_id:g.device_id?'设备 '+g.device_id:'全单位'} · {labels[g.topic]} · {g.fields.join('、')} · {new Date(g.expires_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} 到期</p>
          <details><summary>查询记录（最近 100 次内）</summary>{catalog.logs.filter(log=>log.grant_id===g.id).map(log=><p key={log.id}>{log.occurred_at} · {log.from_date} 至 {log.to_date} · {log.outcome}</p>)}</details></article>)}
      </section></>}
  </section>
}
