const groups = {
  '动态 · 待查通信': d=>d.status!=='在线',
  '固定 · 首批巡检': d=>['W-0427','E-0316','J-0101'].includes(d.id)
};
const showValue = (v,unit='')=>v==null?'—':`${v}${unit}`;
function matchesDevice(d,term,model){
  if(model&&d.model!==model)return false;
  return !term||[d.id,d.name,d.type,d.source,d.model,areas[d.area].unit,areas[d.area].name,areaName(d)].join(' ').toLowerCase().includes(term.trim().toLowerCase());
}
function issue(d){
  const fires=AlarmDesk.records().filter(g=>g.deviceId===d.id&&g.point===d.point);
  const fire=fires.some(g=>g.pending)?'火警待复核':fires.length?'火警已复核':'';
  return [fire,d.fault].filter(Boolean).join(' / ')||(d.status==='未上报'||d.status==='未知'?'未知':'未见异常');
}
function renderDevices(rows){
  $('addDevice').onclick=()=>Ledger.add();
  $('manageGroups').onclick=DeviceGroups.open;
  $('content').innerHTML=`<section class="panel register">
    <div class="filters"><input type="search" id="keyword" aria-label="搜索设备" placeholder="编号、名称、类型或安装位置">
      <select id="model" aria-label="来源与型号"><option value="">全部来源与型号</option>${[...new Map(installed().map(d=>[d.model,d])).values()].map(d=>`<option value="${d.model}">${d.source} · ${d.model}</option>`).join('')}</select>
      <select id="group" aria-label="选择分组"><option value="">全部分组</option>${DeviceGroups.options()}</select>
      <button id="clearList">重置条件</button></div>
    <div id="results"></div></section>`;
  const refresh=()=>{list.page=1;selected.clear();results(rows);};
  $('keyword').value=list.term;$('keyword').oninput=e=>{list.term=e.target.value;refresh();};
  for(const key of ['model','group']){$(key).value=list[key];$(key).onchange=e=>{list[key]=e.target.value;refresh();};}
  $('clearList').onclick=()=>{Object.assign(list,{term:'',status:'全部',model:'',group:'',page:1});selected.clear();renderDevices(rows);};
  results(rows);
}
function results(rows){
  const matches=rows.filter(d=>DeviceGroups.matches(list.group,d)&&matchesDevice(d,list.term,list.model));
  const filtered=matches.filter(tests[list.status]);
  if(selected.size){
    const visibleIds=new Set(filtered.map(d=>d.id));
    for(const id of selected)if(!visibleIds.has(id))selected.delete(id);
  }
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
  list.page=Math.min(list.page,pages);
  const start=(list.page-1)*pageSize, visible=filtered.slice(start,start+pageSize);
  $('results').innerHTML=`<div class="chips">${Object.entries(tests).map(([k,test])=>`<button data-status="${k}" aria-pressed="${k===list.status}">${k} ${count(matches,test)}</button>`).join('')}</div>
    <div class="row selection"><div>共 <b>${filtered.length}</b> 台　<span id="marked"></span></div><div class="actions"><button id="bulkStore">批量归档 / 转维护</button><button id="export">导出设备</button></div></div>
    ${visible.length?`<div class="scroll"><table aria-label="在用设备"><thead><tr><th><input type="checkbox" id="pageCheck" aria-label="选择本页设备"></th><th>设备 / 型号</th><th>安装位置</th><th>通信</th><th>电量</th><th>信号</th><th>最后通信</th><th>火警 / 故障</th><th>操作</th></tr></thead>
    <tbody>${visible.map(d=>`<tr><td><input type="checkbox" aria-label="选择 ${d.id}" data-check="${d.id}" ${selected.has(d.id)?'checked':''}></td>
      <td><button class="textBtn id" data-peek="${d.id}">${d.id}</button>${d.name&&d.name!==d.id?`<small>${d.name}</small>`:''}<small>${d.type} · ${d.model}</small></td>
      <td><a href="#point/${d.point}">${areas[d.area].name}</a><small>${!d.full&&areas[d.area].original===areas[d.area].name?d.address:areaName(d)}</small></td>
      <td><span class="status ${d.status==='在线'?'online':d.status==='离线'?'offline':''}">${d.status}</span></td>
      <td class="${d.fault==='低电量'?'amber':''}">${showValue(d.battery,'%')}</td><td>${showValue(d.signal,' dBm')}</td><td>${d.last||'—'}</td>
      <td class="${issue(d).includes('待复核')?'hot':d.fault?'amber':''}">${issue(d)}</td><td><div class="rowTools"><a href="#device/${d.id}">详情</a><button class="textBtn" data-peek="${d.id}" aria-label="操作设备 ${d.id}">操作</button></div></td></tr>`).join('')}</tbody></table></div>`:
    `<p class="empty">${scope.size?'没有匹配的设备，请调整筛选条件。':'请在单位与位置中选择查询范围。'}</p>`}
    <div class="row pager"><small>仅列在用设备 · — 表示无读数或不适用</small><div class="actions"><select id="size" aria-label="每页台数">${[10,20,50,100].map(n=>`<option value="${n}">${n} 台 / 页</option>`).join('')}</select><button id="prev" ${list.page===1?'disabled':''}>上一页</button>${list.page} / ${pages}<button id="next" ${list.page===pages?'disabled':''}>下一页</button></div></div>`;
  const updateCount=()=>{
    $('marked').textContent=`已选 ${selected.size} 台`;
    $('bulkStore').hidden=!selected.size;
    $('manageGroups').textContent=selected.size?'保存已选为分组':'管理分组';
    if(!visible.length)return;
    const n=count(visible,d=>selected.has(d.id));
    $('pageCheck').checked=n===visible.length;$('pageCheck').indeterminate=n>0&&n<visible.length;
  };
  updateCount();
  $('results').onchange=e=>{
    const box=e.target;
    if(box.id==='size'){pageSize=Number(box.value);list.page=1;savePreferences();results(rows);return;}
    if(box.type!=='checkbox')return;
    for(const el of $('results').querySelectorAll('[data-check]')){
      if(box.id==='pageCheck')el.checked=box.checked;
      if(el.checked)selected.add(el.dataset.check);else selected.delete(el.dataset.check);
    }
    updateCount();
  };
  $('results').onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.peek){peek(visible.find(d=>d.id===b.dataset.peek));return;}
    if(b.id==='export'){exportDevices(filtered);return;}
    if(b.id==='bulkStore'){Ledger.remove(filtered.filter(d=>selected.has(d.id)));return;}
    if(b.dataset.status){list.status=b.dataset.status;list.page=1;selected.clear();}
    else if(b.id==='next'||b.id==='prev')list.page+=b.id==='next'?1:-1;
    else return;
    results(rows);$('content').scrollIntoView({block:'start'});
  };
  $('size').value=pageSize;
}
function exportDevices(filtered){
  const sets=[installed(),filtered,filtered.filter(d=>selected.has(d.id))];
  const labels=['所有数据（演示授权范围，忽略筛选）','所有筛选设备（跨页）','当前选中设备（跨页）'];
  showPanel('导出在用设备',`<form id="download">${sets.map((rows,i)=>`<label><input type="radio" name="range" value="${i}" ${i===1&&rows.length?'checked':''} ${rows.length?'':'disabled'}>${labels[i]} · ${rows.length} 台</label>`).join('')}<p class="sub">仅含本机样例，空范围不会自动改为全部。</p><button class="primary" ${filtered.length?'':'disabled'}>下载 CSV</button></form>`);
  const form=$('download');
  form.onchange=()=>form.querySelector('button').disabled=false;
  form.onsubmit=e=>{
    e.preventDefault();const values=sets[form.elements.range.value];if(!values?.length)return;
    const lines=[['编号','类型','来源','型号','单位','位置','安装点','通信','电量 (%)','信号 (dBm)','最后通信','火警 / 故障'],
      ...values.map(d=>[d.id,d.type,d.source,d.model,areas[d.area].unit,areas[d.area].name,areaName(d),d.status,d.battery,d.signal,d.last,issue(d)])];
    const cell=value=>{
      const text=String(value??'');
      const literal=typeof value==='string'&&/^\s*[=+\-@]/.test(text)?"'"+text:text;
      return /[,"\r\n]/.test(literal)?`"${literal.replaceAll('"','""')}"`:literal;
    };
    const file=new Blob(['\uFEFF',lines.map(row=>row.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
    const a=document.createElement('a');a.href=URL.createObjectURL(file);a.download=`在用设备-样例-${values.length}台.csv`;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);$('popup').close();
  };
}
function facts(d){
  const fields=[['设备类型',d.type+' · '+d.model],['接入来源',d.source],['通信状态',d.status],['最后通信',d.last||'—'],['电量',showValue(d.battery,'%')],['信号',showValue(d.signal,' dBm')],['火警 / 故障',issue(d)]];
  return `<dl>${fields.map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}
function peek(d){
  const pending=AlarmDesk.records().find(g=>g.deviceId===d.id&&g.point===d.point&&g.pending);
  showPanel(d.id,`<p>${escapeHtml(areaName(d))}</p>${facts(d)}
    <div class="actions">${pending?'<button id="peekReview" class="hot">复核火警</button>':''}<button id="peekCare">登记维护</button>
    <a href="#technology/${d.id}">通信排查 →</a></div>
    <div class="actions section"><a href="#device/${d.id}">完整设备档案 →</a><a href="#point/${d.point}">安装点履历 →</a></div>${Ledger.actions(d)}`);
  $('peekCare').onclick=()=>Maintenance.open(d);
  if(pending)$('peekReview').onclick=()=>{$('popup').close();AlarmDesk.trace(pending.id);};
}
function renderSites(rows){
  $('content').innerHTML=`<section class="panel pad"><input type="search" id="siteSearch" placeholder="按安装位置或在用设备编号查找" aria-label="搜索安装点"><div id="siteList"></div></section>`;
  const update=()=>{
    const pending=AlarmDesk.records().filter(g=>g.pending);
    const html=Ledger.sites().filter(s=>scope.has(s.area)).map(s=>{
      const group=rows.filter(d=>d.point===s.point);
      if(![areaName(s),...group.map(d=>d.id)].join(' ').toLowerCase().includes(siteQuery.trim().toLowerCase()))return '';
      const status=s.retired?'已撤销 · 仅历史':`${group.length} 台在用${s.locked?' · 锁定':''}`;
      return `<a class="site" href="#point/${s.point}"><span>${areaName(s)}<small>${group.map(v=>v.id).join('、')}</small></span><span>${pending.some(g=>g.point===s.point)?'<b class="hot">火警待复核　</b>':''}${status} →</span></a>`;
    }).join('');
    $('siteList').innerHTML=html||'<p class="empty">没有匹配的安装点</p>';
  };
  $('siteSearch').value=siteQuery;$('siteSearch').oninput=e=>{siteQuery=e.target.value;update();};update();
}
function showFile(page,id,rows){
  const site=page==='point';
  const d=site?Ledger.site(id):Ledger.find(id);
  const back=`<a href="#${site?'points':'devices'}">← ${site?'安装点列表':'返回设备管理'}</a>`;
  if(!d||!scope.has(d.area)){$('canvas').innerHTML=back+'<p class="empty">当前范围无此记录</p>';return;}
  const here=rows.filter(item=>item.point===d.point);
  const events=site?siteEvents(id):[...timeline(null,id),...originalHistory.filter(e=>e.deviceId===id&&scope.has(0)).map(e=>[e.time,e.text])].sort(newestEvent);
  const related=AlarmDesk.records().filter(g=>scope.has(g.area)&&(site?g.point===id:g.deviceId===id));
  const previous=new Set(Ledger.log().filter(e=>e.points.includes(d.point)).flatMap(e=>e.ids).filter(key=>!here.some(item=>item.id===key)));
  const details=site?`<h2>${d.retired?'已撤销 · 仅历史':here.length+' 台在用'}${d.locked?' · 锁定':''}</h2>
    ${d.locked||d.retired?'':'<button class="primary" id="addHere">在此新增设备</button>'}
    ${Organization.pointActions(d)}
    ${here.map(item=>`<a class="site" href="#device/${item.id}"><b>${item.id}</b><span>${item.type} · ${item.status} →</span></a>`).join('')}
    ${[...previous].map(key=>scope.has(Ledger.find(key).area)?`<a href="#device/${key}">历任设备 ${key} →</a>`:`<p>历任设备 ${key}</p>`).join('')}`:
    d.stock?`<h2>本单位${d.stock}位置</h2><a href="#inventory">维护与归档 →</a>`:
    `<h2>通信与读数</h2>${facts(d)}<p class="sub">${d.type==='网关'?'无独立活跃上报依据，在线状态未知。':d.last?'显示样例最近一次有效上报的读数。':'暂无有效上报，不能推断离线。'}</p><a href="#point/${d.point}">追溯安装点 →</a>${Ledger.actions(d)}`;
  $('canvas').innerHTML=`<div class="row pageHead">${back}${site?'<a href="#devices">返回设备管理 →</a>':''}</div>
    <article class="file"><p class="mark">${areas[d.area].unit} / ${d.stock||areaName(d)}</p><h1>${site?'安装点履历':d.id+' · '+(d.name&&d.name!==d.id?d.name:d.type)}</h1>
    <div class="fileGrid"><section><h2>${site?'点位事件':'设备事件'}</h2>${events.length?historyList(events):'<p class="empty">样例暂无历史事件</p>'}
    ${related.map(g=>`<button class="textBtn" data-alarm="${g.id}">${g.deviceId} · 火警${g.pending?'待复核':'已复核'} →</button>`).join('')}</section>
    <section class="panel pad">${details}
    ${!site&&!d.stock?`<div class="actions section"><button class="primary" id="careHere">登记维护</button><a href="#technology/${d.id}">通信排查 →</a></div>`:''}
    ${d.point==='west'&&(site||id===oldDetector.id)&&(state.swap||Ledger.find(oldDetector.id).point==='west')?`<button class="primary full" id="toField">H5 换机演示 · W-0427</button>`:''}</section></div>
    ${d.point&&!d.retired&&d.type!=='网关'?`<section class="section"><div class="row"><h2>火警接收范围</h2>${site?'<button id="addResident">新增住户联系人</button>':''}</div>${Contacts.preview(d.point)}</section>`:''}</article>`;
  if($('careHere'))$('careHere').onclick=()=>Maintenance.open(d);
  if($('addResident'))$('addResident').onclick=()=>Contacts.add(d.point);
  if($('singleLock'))$('singleLock').onclick=()=>Organization.lock([d],!d.locked);
  if($('correctAddress'))$('correctAddress').onclick=()=>Organization.correct(d);
  $('canvas').querySelectorAll('[data-alarm]').forEach(b=>b.onclick=()=>AlarmDesk.trace(b.dataset.alarm));
  if($('addHere'))$('addHere').onclick=()=>Ledger.add(d);
  if($('toField'))$('toField').onclick=()=>openView('field');
}
