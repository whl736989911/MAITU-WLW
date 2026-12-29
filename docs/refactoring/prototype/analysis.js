const Analysis=(()=>{
  const topics={overview:'运行概况',alarms:'报警趋势',battery:'电池健康',service:'维护工作',usage:'通知消耗',renewal:'旧机换新'};
  const esc=escapeHtml;
  const percent=(n,total)=>total?`${Math.round(1000*n/total)/10}%`:'—';
  const sum=(items,value)=>items.reduce((n,item)=>n+value(item),0);
  const day=t=>eventStamp(t).slice(0,10);
  const dateNow=()=>day(AlarmDesk.formatTime(state.clockMin||485));
  let from='',to='',testsIncluded=false;
  const within=t=>(!from||day(t)>=from)&&(!to||day(t)<=to);
  function group(items,key){
    const map=new Map();
    for(const item of items){const k=key(item);if(!map.has(k))map.set(k,[]);map.get(k).push(item);}
    return [...map];
  }
  const empty=label=>`<p class="empty">${label||'所选时段没有记录'}</p>`;
  const panel=(title,body,info='')=>`<section class="panel pad"><h2>${title}</h2>${info?`<p class="sub">${info}</p>`:''}${body}</section>`;
  const pair=(left,right)=>`<div class="anPair">${left}${right}</div>`;
  const numbers=items=>`<dl class="panel anNumbers">${items.map(([name,n,unit])=>`<div><dt>${name}</dt><dd><b>${n}</b> ${unit||''}</dd></div>`).join('')}</dl>`;
  const line=(label,description,extra='')=>`<div class="anLine"><span><b>${esc(label)}</b><small>${esc(description)}</small></span>${extra}</div>`;
  const deviceLink=id=>scope.has(Ledger.find(id)?.area)?`<a href="#device/${id}">${id} →</a>`:esc(id);
  const info=d=>[d.status,d.fault].filter(Boolean).join(' · ');
  const devices=items=>items.map(d=>line(d.id+' · '+info(d),areaName(d),`<a href="#device/${d.id}">档案 →</a>`)).join('')||empty('没有符合条件的在用设备');
  // Every active bar opens the same collection that produced its value, not a new global search.
  function chartTools(){
    const actions=[];
    function action(title,details){
      const i=actions.push(()=>showPanel(title,`<div class="anDetail">${details()}</div>`))-1;
      return `data-chart="${i}"`;
    }
    function bar(label,n,total,value,details,tone=''){
      const content=`<span>${esc(label)}</span><span class="anTrack"><i style="width:${total?n/total*100:0}%"></i></span><b>${esc(value)}</b>`;
      return details&&n?`<button class="anBar ${tone}" ${action(label+' · '+value,details)}>${content}</button>`:`<div class="anBar ${tone}">${content}</div>`;
    }
    function distribution(items,key,details,unit='台',tone='',labelOf=key){
      return group(items,key).sort((a,b)=>b[1].length-a[1].length).map(([,set])=>bar(labelOf(set[0]),set.length,items.length,`${set.length} ${unit}`,()=>details(set),tone)).join('')||empty();
    }
    function hours(items,details){
      if(!items.length)return empty();
      const bins=Array.from({length:24},()=>[]);
      for(const item of items)bins[Number(item.first.slice(6,8))].push(item);
      return `<div class="hourPlot">${bins.map((set,h)=>{
        const title=`${String(h).padStart(2,'0')} 时`;
        const label=`<small>${title}</small><b>${set.length}</b>`;
        return set.length?`<button aria-label="${title}，${set.length} 组" ${action(title+' · 首报',()=>details(set))}>${label}</button>`:`<span>${label}</span>`;
      }).join('')}</div>`;
    }
    function trend(items,stamp,details,value=()=>1){
      if(!items.length)return empty();
      const dates=group(items,item=>day(stamp(item))).sort(([a],[b])=>a.localeCompare(b));
      const peak=Math.max(...dates.map(([,set])=>sum(set,value)));
      return `<div class="anTrend">${dates.map(([date,set])=>{
        const n=sum(set,value);
        return `<button ${action(date,()=>details(set))}><b>${n}</b><span><i style="height:${100*n/peak}%"></i></span><small>${date.slice(0,4)==='2026'?date.slice(5):date}</small></button>`;
      }).join('')}</div><small>按发生日汇总 · 仅列有记录的日期</small>`;
    }
    return {bar,distribution,trend,hours,bind:host=>host.onclick=e=>{
      const b=e.target.closest('[data-chart]');if(b)actions[b.dataset.chart]();
    }};
  }
  function overview(rows,{bar,distribution}){
    const abnormal=rows.filter(isAbnormal);
    const sites=Ledger.sites().filter(s=>scope.has(s.area)&&!s.retired);
    const regions=group(rows,d=>d.area).map(([area,set])=>{
      const bad=set.filter(isAbnormal);
      return bar(areas[area].name,bad.length,set.length,`${bad.length} / ${set.length}`,()=>devices(bad),'warnBar');
    }).join('');
    return numbers([['在用设备',rows.length,'台'],['安装点',sites.length,'个'],['当前异常',abnormal.length,'台'],['未上报',count(rows,tests.未上报),'台']])+
      pair(panel('位置对比',regions||empty('暂无在用设备'),'异常台数 / 在用台数 · 点条形查看设备'),panel('通信状态',distribution(rows,d=>d.status,devices),'未上报与未知不计作离线'))+
      panel('异常设备',devices(abnormal)+`<div class="actions"><a href="#faults">查异常与维护 →</a><a href="#technology">排查通信 →</a></div>`,'按设备去重。登记维护不代表设备恢复。');
  }
  function alarms(rows,{trend,distribution,hours}){
    const all=AlarmDesk.records().filter(g=>within(g.first));
    const isTest=g=>g.activeReview?.conclusion==='测试';
    const items=testsIncluded?all:all.filter(g=>!isTest(g));
    const reason=g=>g.activeReview?.conclusion||'未复核';
    const reviewed=count(items,g=>g.reviewed);
    const details=set=>set.map(g=>line(`${g.deviceId} · ${reason(g)}`,`${g.first} · ${g.areaText} · ${g.count} 条上报`,`<button data-group-trace="${g.id}">查警情</button>`)).join('');
    return `<label class="anToggle"><input id="includeTests" type="checkbox" ${testsIncluded?'checked':''}>包含测试（${count(all,isTest)} 组）</label>`+
      numbers([['报警组',items.length,'组'],['组内原始上报',sum(items,g=>g.count),'条'],['待复核',items.length-reviewed,'组'],['复核率',percent(reviewed,items.length)]])+
      pair(panel('报警组趋势',trend(items,g=>g.first,details),'按首报归属日期，组内重复上报不另计组'),panel('有效复核结论',distribution(items,reason,details,'组')))+
      panel('24 小时首报分布',hours(items,details),'按首报所在小时统计组数，点击有记录的时段查看警情')+
      pair(panel('设备报警排行',distribution(items,g=>g.deviceId,details,'组')),panel('安装点报警排行',distribution(items,g=>g.point,details,'组','',g=>g.areaText)))+
      panel('对应报警组',details(items)||empty());
  }
  // Relate explicit low reports to the preceding documented battery action only.
  function cycles(){
    const changes=Maintenance.entries().filter(e=>e.batteryReset&&scope.has(e.area));
    const result=[];
    for(const [id,entries] of group(changes,e=>e.deviceId)){
      entries.sort((a,b)=>a.date.localeCompare(b.date));
      for(let i=0;i<entries.length;i++){
        const start=entries[i].date,end=entries[i+1]?.date;
        const low=originalHistory.find(e=>e.deviceId===id&&e.low&&scope.has(e.area));
        const reported=low&&eventStamp(low.time).replace(' ','T');
        const firstLow=reported>=start&&(!end||reported<end)?reported:null;
        for(const [kind,stop] of [['首报低电量',firstLow],['实际换电',end]]){
          if(!stop||!within(stop))continue;
          const days=(Date.parse(stop+'Z')-Date.parse(start+'Z'))/86400000;
          result.push(line(`${id} · ${kind} · ${days.toFixed(1)} 天`,`${start.replace('T',' ')} → ${stop.replace('T',' ')}`,deviceLink(id)));
        }
      }
    }
    return result.join('')||empty('没有起止时间齐全的周期');
  }
  function battery(rows,{distribution}){
    const detectors=rows.filter(d=>d.type!=='网关'),readings=detectors.filter(d=>d.battery!=null).sort((a,b)=>a.battery-b.battery);
    const low=detectors.filter(tests.低电量);
    const changes=Maintenance.entries().filter(e=>e.batteryReset&&scope.has(e.area)&&within(e.date));
    const band=d=>d.battery==null?'无读数':d.battery<20?'低于 20%':d.battery<50?'20–49%':'50% 及以上';
    return numbers([['实报低电量',low.length,'台'],['有电量读数',readings.length,'台'],['缺少读数',detectors.length-readings.length,'台'],['时段内换电 / 补装',changes.length,'笔']])+
      pair(panel('烟感电量分布',distribution(detectors,band,devices),'最近读数 · 分段仅用于比较，不认定故障'),panel('设备实报低电量',devices(low)+`<a href="#faults">查看当前异常 →</a>`))+
      panel('已完成的电池周期',cycles(),'按结束日筛选。更换或补装重新计时；无可靠起点或终点时不估算。')+
      panel('最近读数 · 从低到高',readings.map(d=>line(`${d.id} · ${d.battery}%`,`${areaName(d)} · ${d.last}`,deviceLink(d.id))).join('')||empty('没有电量读数'));
  }
  function service(rows,{trend,distribution}){
    const entries=Maintenance.entries().filter(e=>scope.has(e.area)&&within(e.date));
    const swaps=swapsInRange();
    const details=set=>set.map(e=>line(`${e.deviceId} · ${e.items.join('、')}`,`${e.date.replace('T',' ')} · ${e.address}`,deviceLink(e.deviceId))).join('');
    const byAction=entries.flatMap(e=>e.items.map(name=>({name,e})));
    return numbers([['普通维护',entries.length,'笔'],['涉及设备',new Set(entries.map(e=>e.deviceId)).size,'台'],['涉及安装点',new Set(entries.map(e=>e.point)).size,'个'],['另计换机',swaps.length,'笔']])+
      pair(panel('维护工作量',trend(entries,e=>e.date,details),'按实际维护时间，每笔只计一次'),panel('维护内容',distribution(byAction,a=>a.name,set=>details(set.map(a=>a.e)),'次'),'多选的各项分别统计'))+
      pair(panel('按位置看工作量',distribution(entries,e=>areas[e.area].name,details,'笔')),panel('换机原因',distribution(swaps,e=>e.reason,swapDetails,'笔')))+
      `<div class="actions"><a href="#work">查长期履历与变更 →</a><a href="#analysis/battery">查电池周期 →</a></div>`;
  }
  function usage(rows,{trend,distribution}){
    const {flows,remaining}=Credits.statistics(),records=flows.filter(f=>within(f.time));
    const receipts=AlarmDesk.deliveryAttempts().filter(a=>within(a[0]));
    const flowDetails=set=>set.map(f=>line(`${f.time} · ${f.delta>0?'+':''}${f.delta} 次`,`${Credits.accountText(f.account)} · ${f.id} · ${f.source||'通知扣次'}`)).join('');
    return `<div class="anPair">${[['sms','短信'],['voice','语音']].map(([key,title])=>{
      const channel=records.filter(f=>f.channel===key),debits=channel.filter(f=>f.type==='consume');
      const attempts=receipts.filter(a=>a[2]===title);
      return panel(title,`<div class="anTotals"><span>已消耗 <b>${sum(debits,f=>-f.delta)}</b> 次</span><span>充值到账 <b>${sum(channel.filter(f=>f.type==='recharge'),f=>f.delta)}</b> 次</span><span>账户现余 <b>${remaining[key]}</b> 次</span></div><h3>实际消耗趋势</h3>${trend(debits,f=>f.time,flowDetails,f=>-f.delta)}
        <h3>回执样例 · ${attempts.length} 条</h3>${distribution(attempts,a=>a[5],set=>set.map(a=>line(`${a[0]} · ${a[3]}`,`${a[4]} · ${a[5]} · ${a[6]}`)).join(''),'条')}`);
    }).join('')}</div><p class="sub">消耗按发生位置，充值与现余按账户；共享账户只计一次，不代表每个点都能使用。回执为独立样例，不计入扣次。</p>
      <div class="actions"><a href="#credits/records">核对次数流水 →</a><a href="#credits/rules">查点位可用次数 →</a><a href="#notifications">查通知记录 →</a></div>`;
  }
  function swapsInRange(){return Ledger.log().filter(e=>e.kind==='swap'&&e.areas.some(i=>scope.has(i))&&within(e.time));}
  function swapDetails(set){return set.map(e=>line(`${e.ids.join(' → ')} · ${e.reason}`,`${e.time} · ${e.address}`,`<a href="#point/${e.points[0]}">点位履历 →</a>`)).join('');}
  function renewal(rows,{bar,trend}){
    const detectors=rows.filter(d=>d.type!=='网关'),old=detectors.filter(d=>d.type==='旧烟感');
    const done=swapsInRange().filter(e=>Ledger.find(e.ids[0]).type==='旧烟感'&&Ledger.find(e.ids[1]).type==='海康烟感');
    const areasChart=group(detectors,d=>d.area).map(([area,set])=>{
      const left=set.filter(d=>d.type==='旧烟感');
      return bar(areas[area].name,left.length,set.length,`${left.length} / ${set.length}`,()=>devices(left));
    }).join('');
    return numbers([['在用旧烟感',old.length,'台'],['在用海康烟感',detectors.length-old.length,'台'],['海康占烟感',percent(detectors.length-old.length,detectors.length)],['时段内旧换新',done.length,'台次']])+
      pair(panel('当前旧机存量',areasChart||empty('没有在用烟感'),'旧烟感 / 全部烟感 · 不含网关'),panel('旧机换新趋势',trend(done,e=>e.time,swapDetails),'只计旧烟感换为海康的完成记录，不含新增、移机或归档'))+
      panel('在用旧烟感清单',devices(old),'按项目安排现场核对。当前构成不等于计划完成率。');
  }
  const views={overview,alarms,battery,service,usage,renewal};
  function render(rows){
    const key=route().split('/')[1],tab=Object.hasOwn(views,key)?key:'overview',host=$('content'),tools=chartTools();
    const end=dateNow();
    host.innerHTML=`<div class="analysis"><nav class="module-links" aria-label="分析主题">${Object.entries(topics).map(([id,title])=>`<a href="#analysis/${id}" ${id===tab?'aria-current="page"':''}>${title}</a>`).join('')}</nav>
      ${tab==='overview'?`<small>样例快照 · ${end}　仅统计当前查看范围</small>`:`<form id="anRange" class="actions"><label>记录从 <input id="anFrom" type="date" max="${end}" value="${from}"></label><label>至 <input id="anTo" type="date" max="${end}" value="${to}"></label><button>应用</button><button type="button" id="anAll">全部时间</button><small>不改变当前存量与状态</small></form>`}
      ${scope.size?views[tab](rows,tools):empty('请先选择单位或位置')}</div>`;
    tools.bind(host);
    if($('anRange')){
      const start=$('anFrom'),finish=$('anTo');
      start.oninput=finish.oninput=()=>finish.setCustomValidity('');
      $('anRange').onsubmit=e=>{
        e.preventDefault();
        if(start.value&&finish.value&&finish.value<start.value){finish.setCustomValidity('结束日期不能早于开始日期');finish.reportValidity();return;}
        from=start.value;to=finish.value;render(rows);
      };
      $('anAll').onclick=()=>{from=to='';render(rows);};
    }
    if($('includeTests'))$('includeTests').onchange=e=>{testsIncluded=e.target.checked;render(rows);};
  }
  document.addEventListener('click',e=>{
    const b=e.target.closest('[data-group-trace]');if(!b)return;
    $('popup').close();AlarmDesk.trace(b.dataset.groupTrace);
  });
  return {render,reset(){from=to='';testsIncluded=false;}};
})();
