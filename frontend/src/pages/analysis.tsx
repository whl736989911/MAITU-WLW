import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Expand, X } from 'lucide-react'
import { useSession } from '@/lib/store'
import { request, scopeQuery } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { dataTransferApi, type DataTransferExport } from '@/lib/data-transfer'
import { DataTransferDownload } from '@/components/data-transfer-download'
import { ErrorNotice, Loading, PageHeading } from '@/components/common'
import { Button } from '@/components/ui/button'
import './analysis.css'

export const labels: Record<string,string> = { DEVICES:'设备与换新', POINTS:'安装点', ALARMS:'报警', FAULTS:'异常', MAINTENANCE:'维护与换机', BATTERY:'电池周期', NOTIFICATIONS:'通知接收', CREDITS:'次数与充值' }
const required: Record<string,string[]> = { ALARMS:['alarm:read'], MAINTENANCE:['device:read','maintenance:read'], BATTERY:['device:read','maintenance:read'], NOTIFICATIONS:['notifications:read'], CREDITS:['notification-resources:read'] }
type ObjectScope = {deviceId?:string;pointId?:string;tenantId?:string}
type Chart = {title:string;unit:string;bars:{label:string;value:number}[]}
type Table = {title:string;note:string;metrics:{label:string;value:string;unit:string}[];charts:Chart[];columns:string[];total:number}
type Summary = {as_of:string;topic:string;tables:Table[];options:{id:string;name:string}[];snapshot:string}
type Filters = {topic:string;from:string;to:string;model:string;include_tests:boolean;options:string[];compare:string}
type Detail = {table:number;chart?:number;bar?:number}
const date = (d:Date) => d.toISOString().slice(0,10)
const today = () => date(new Date(Date.now() + 8*3600000))
function shift(d:string, days:number){return date(new Date(Date.parse(d)+days*86400000))}
function lastYear(d:string){const value=String(+d.slice(0,4)-1).padStart(4,'0')+d.slice(4);return date(new Date(value))===value?value:value.slice(0,8)+'28'}
function previous(f:Filters){
  if(f.compare==='year')return {...f,from:lastYear(f.from),to:lastYear(f.to)}
  const days=(Date.parse(f.to)-Date.parse(f.from))/86400000+1
  return {...f,from:shift(f.from,-days),to:shift(f.from,-1)}
}
function sources(permissions:string[]){return Object.keys(labels).filter(t=>(required[t]??['device:read']).every(p=>permissions.includes(p)))}
export default function AnalysisPage(props:ObjectScope){
  const s=useSession(), topics=sources(s.permissions)
  if(s.audience!=='management'||!topics.length)return null
  const units=props.tenantId?[props.tenantId]:s.scopeTenantIds, places=props.tenantId?[]:s.scopePlaceIds
  if(!props.tenantId&&(!s.scopeInitialized||!units.length&&!places.length))return <p>请选择单位或位置后查看分析。</p>
  const path=scopeQuery('/management/analysis',units,places)
  return <Workspace key={JSON.stringify([path,props.deviceId,props.pointId,topics])} {...props} path={path} topics={topics}/>
}
function Workspace({path,topics,deviceId,pointId,tenantId}:ObjectScope & {path:string;topics:string[]}){
  const [f,set]=useState<Filters>(()=>({topic:topics.includes(pointId?'POINTS':'DEVICES')?(pointId?'POINTS':'DEVICES'):topics[0],from:today().slice(0,8)+'01',to:today(),model:'',include_tests:false,options:[],compare:''}))
  const [draft,edit]=useState(f),[error,warn]=useState('')
  function url(input:Filters){
    const p=new URLSearchParams({topic:input.topic,from:input.from,to:input.to,include_tests:String(input.include_tests)})
    if(input.model)p.set('model',input.model);if(deviceId)p.set('device_id',deviceId);if(pointId)p.set('point_id',pointId)
    if(input.options.length)p.set('options',input.options.join(','))
    return path+'&'+p
  }
  const endpoint=url(f), compare=f.compare?url(previous(f)):''
  const main=useResource(endpoint,signal=>request<Summary>(endpoint,{signal}))
  const peer=useResource(compare,signal=>request<Summary>(compare,{signal}),!!compare)
  function quick(type:string){
    const end=today(),start=end.slice(0,8)+'01',last=shift(start,-1)
    edit({...draft,from:type==='month'?start:type==='last'?last.slice(0,8)+'01':end.slice(0,5)+'01-01',to:type==='last'?last:end})
  }
  return <section className="insight">
    {!tenantId&&<PageHeading eyebrow="工作台" title="数据分析" description="按发生地和授权范围核对明细，日期含首尾两天（北京时间）。"/>}
    <div className="insight-topics">{topics.map(k=><button key={k} type="button" aria-pressed={k===f.topic} onClick={()=>{const next={...f,topic:k,options:[]};edit(next);set(next);warn('')}}>{labels[k]}</button>)}</div>
    <form className="insight-filter" onSubmit={e=>{e.preventDefault();if(draft.from>draft.to||draft.from<'0002-01-01'){warn('请核对起止日期');return}warn('');set(draft);main.refresh();peer.refresh()}}>
      <label>开始日期<input type="date" required value={draft.from} onChange={e=>edit({...draft,from:e.target.value})}/></label>
      <label>结束日期<input type="date" required value={draft.to} onChange={e=>edit({...draft,to:e.target.value})}/></label>
      <div>{[['month','本月'],['last','上月'],['year','今年']].map(([id,label])=><Button type="button" size="sm" variant="ghost" key={id} onClick={()=>quick(id)}>{label}</Button>)}</div>
      <label>型号<input value={draft.model} placeholder="全部型号" onChange={e=>edit({...draft,model:e.target.value})}/></label>
      <label>对比时段<select value={draft.compare} onChange={e=>edit({...draft,compare:e.target.value})}><option value="">不对比</option><option value="year">去年同期</option><option value="previous">上一等长时段</option></select></label>
      <label><input type="checkbox" checked={draft.include_tests} onChange={e=>edit({...draft,include_tests:e.target.checked})}/> 包含测试报警</label>
      {f.topic==='MAINTENANCE'&&main.data&&<details><summary>内容及原因 · {draft.options.length||'全部'}</summary>{main.data.options.map(o=><label key={o.id}><input type="checkbox" checked={draft.options.includes(o.id)} onChange={e=>edit({...draft,options:e.target.checked?[...draft.options,o.id]:draft.options.filter(id=>id!==o.id)})}/>{o.name}</label>)}</details>}
      <Button type="submit">应用筛选</Button>
    </form>
    {error&&<p role="alert">{error}</p>}
    {main.loading?<Loading/>:main.error!=null?<ErrorNotice error={main.error} retry={main.refresh}/>:main.data&&<>
      <p className="muted-note">已应用 {f.from} 至 {f.to} · {f.include_tests?'含':'不含'}测试报警 · 截止 {new Date(main.data.as_of).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})} {compare&&` · 对照 ${previous(f).from} 至 ${previous(f).to}`}</p>
      {peer.error!=null&&<ErrorNotice error={peer.error} retry={peer.refresh}/>}
      <Results key={endpoint+main.data.snapshot} data={main.data} compare={peer.data} endpoint={endpoint} path={path} filters={f} deviceId={deviceId} pointId={pointId}/>
    </>}
  </section>
}
type ResultProps = ObjectScope & {data:Summary;compare?:Summary;endpoint:string;path:string;filters:Filters}
function Results(props:ResultProps){
  const {data,compare,endpoint}=props, [detail,choose]=useState<Detail>({table:0}),[page,move]=useState(1)
  const permissions=useSession(s=>s.permissions), table=data.tables[detail.table]
  const query=endpoint+`&snapshot=${data.snapshot}&table=${detail.table}&page=${page}`+(detail.chart==null?'':`&chart=${detail.chart}&bar=${detail.bar}`)
  const list=useResource(query,signal=>request<{items:string[][];total:number}>(query,{signal}))
  const target=useRef<HTMLElement>(null)
  function drill(d:Detail){choose(d);move(1);target.current?.scrollIntoView?.({block:'start'})}
  return <>
    {permissions.includes('exports:write')&&<Reports {...props} detail={detail}/>}
    {data.tables.map((t,i)=><section key={t.title} className="insight-section">
      <header><h3>{t.title}</h3><Button variant="outline" size="sm" onClick={()=>drill({table:i})}>查看明细 · {t.total}</Button></header>
      <p className="muted-note">{t.note}</p>
      <div className="insight-stats">{t.metrics.map(m=>{const other=compare?.tables[i]?.metrics.find(x=>x.label===m.label);return <div key={m.label}>{m.label}<strong>{m.value}<small>{m.value==='未知'?'':m.unit}</small></strong>{other&&<small>对照 {other.value}{other.value==='未知'?'':other.unit}</small>}</div>})}</div>
      <Charts key={t.title} table={t} onSelect={(chart,bar)=>drill({table:i,chart,bar})}/>
    </section>)}
    <section ref={target} className="insight-section"><header><h3>{table.title} · {detail.chart===undefined?'全部明细':table.charts[detail.chart].bars[detail.bar!].label}</h3>
      {detail.chart!==undefined&&<Button size="sm" variant="outline" onClick={()=>drill({table:detail.table})}>清除下钻</Button>}</header>
      {list.loading?<Loading/>:list.error!=null?<ErrorNotice error={list.error} retry={list.refresh}/>:list.data&&<>
        <div className="insight-scroll"><table><thead><tr>{table.columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{list.data.items.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j}>{v||'—'}</td>)}</tr>)}</tbody></table></div>
        <footer>共 {list.data.total} 条 · 第 {page} 页 <Button variant="outline" disabled={page===1} onClick={()=>move(page-1)}>上一页</Button><Button variant="outline" disabled={page*20>=list.data.total} onClick={()=>move(page+1)}>下一页</Button></footer>
      </>}
    </section>
  </>
}
type Layout={id:number;hidden:boolean;wide:boolean}[]
function Charts({table,onSelect}:{table:Table;onSelect:(chart:number,bar:number)=>void}){
  const user=useSession(s=>s.user?.id),key=`analysis:${user}:${table.title}:${table.charts.map(c=>c.title).join(',')}`
  const initial=table.charts.map((_,id)=>({id,hidden:false,wide:false}))
  const [layout,set]=useState<Layout>(()=>{try{const v=JSON.parse(localStorage.getItem(key)??'null');if(Array.isArray(v)&&v.length===initial.length&&v.every(x=>Number.isInteger(x?.id)&&table.charts[x.id])&&new Set(v.map(x=>x.id)).size===v.length)return v}catch{/* Storage may be disabled. */}return initial})
  const [warn,message]=useState(''),[full,expand]=useState<number>(),dialog=useRef<HTMLDialogElement>(null)
  function update(next:Layout){set(next);try{localStorage.setItem(key,JSON.stringify(next))}catch{message('布局仅本次生效')}}
  function swap(i:number,j:number){const next=layout.slice();[next[i],next[j]]=[next[j],next[i]];update(next)}
  function bars(id:number){
    const chart=table.charts[id],max=chart.bars.reduce((n,b)=>Math.max(n,b.value),0)
    return <div className="insight-bars">{chart.bars.length===0?<p className="muted-note">暂无对应记录</p>:chart.bars.map((b,i)=>
      <button type="button" key={i} onClick={()=>{if(dialog.current?.open)dialog.current.close();onSelect(id,i)}}>
        <span>{b.label}</span><i style={{width:`${max>0?100*b.value/max:0}%`}}/><b>{Number(b.value.toFixed(2))} {chart.unit}</b>
      </button>)}</div>
  }
  if(!layout.length)return null
  return <><details><summary>图表布局</summary>{layout.map(({id,hidden,wide},i)=><div className="insight-arrange" key={id}><label><input type="checkbox" checked={!hidden} onChange={()=>update(layout.map(x=>x.id===id?{...x,hidden:!hidden}:x))}/>{table.charts[id].title}</label><label><input type="checkbox" checked={wide} onChange={()=>update(layout.map(x=>x.id===id?{...x,wide:!wide}:x))}/>整行</label><Button variant="ghost" size="sm" aria-label="上移" disabled={i===0} onClick={()=>swap(i,i-1)}><ArrowUp/></Button><Button variant="ghost" size="sm" aria-label="下移" disabled={i===layout.length-1} onClick={()=>swap(i,i+1)}><ArrowDown/></Button></div>)}<Button variant="outline" onClick={()=>update(initial)}>恢复默认布局</Button>{warn}</details>
    <div className="insight-grid">{layout.filter(x=>!x.hidden).map(({id,wide})=><article key={id} style={{gridColumn:wide?'1/-1':undefined}}><header><h4>{table.charts[id].title}</h4><Button variant="ghost" size="sm" aria-label={'全屏查看'+table.charts[id].title} onClick={()=>{expand(id);dialog.current?.showModal()}}><Expand/></Button></header>{bars(id)}</article>)}</div>
    <dialog ref={dialog}>{full!==undefined&&<><header><h3>{table.charts[full].title}</h3><Button variant="outline" onClick={()=>dialog.current?.close()}><X/>关闭</Button></header>{bars(full)}</>}</dialog></>
}
function Reports({path,filters,deviceId,pointId,detail,data}:ResultProps & {detail:Detail}){
  const permissions=useSession(s=>s.permissions),[kind,setKind]=useState('topic'),[files,save]=useState<DataTransferExport[]>([]),[busy,loading]=useState(false),[error,fail]=useState<unknown>()
  const pending=useRef<{body:string;key:string} | null>(null)
  const comprehensive=kind==='all',part=kind==='detail'
  async function generate(form:HTMLFormElement){
    const fields=new FormData(form),{topic,from,to,model,options,include_tests}=filters
    const body=JSON.stringify({topic,from,to,model,options,include_tests,point_id:pointId,device_id:deviceId,format:fields.get('format'),comprehensive,notifications:fields.has('notifications'),photos:fields.has('photos'),...(part?{...detail,snapshot:data.snapshot}:{})})
    if(pending.current?.body!==body)pending.current={body,key:crypto.randomUUID()}
    loading(true);fail(undefined);save([])
    try{const result=await request<{items:DataTransferExport[]}>(path.replace('/analysis?','/analysis/reports?'),{method:'POST',headers:{'Idempotency-Key':pending.current.key},body});save(result.items);pending.current=null}catch(e){fail(e)}finally{loading(false)}
  }
  return <details className="insight-report"><summary>生成工作报告与导出</summary><form className="insight-filter" onSubmit={e=>{e.preventDefault();void generate(e.currentTarget)}}>
    <label>内容<select value={kind} onChange={e=>setKind(e.target.value)}><option value="topic">当前主题</option><option value="all">综合报告（有权主题）</option><option value="detail">当前明细及下钻</option></select></label>
    <label>格式<select name="format"><option value="BOTH">PDF 和 Excel</option><option value="PDF">PDF</option><option value="XLSX">Excel</option></select></label>
    {comprehensive&&<label><input type="checkbox" name="notifications"/> 包含通知接收与次数</label>}
    {(comprehensive||filters.topic==='MAINTENANCE')&&permissions.includes('maintenance:read')&&permissions.includes('device:read')&&<label><input type="checkbox" name="photos"/> PDF 附维护照片</label>}
    <Button disabled={busy} type="submit">{busy?'正在生成':'确认生成'}</Button>
    {error!=null&&<ErrorNotice error={error}/>}
    {files.map(f=><div key={f.id}>{f.format} · {f.row_count} 条 {permissions.includes('exports:read')&&<DataTransferDownload expectedDigest={f.content_sha256} load={signal=>dataTransferApi.downloadExport(f.id,signal)}>下载 {f.format}</DataTransferDownload>}</div>)}
  </form></details>
}
