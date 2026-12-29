const scope = new Set(areas.map((_,i)=>i));
const selected = new Set();
const list = {term:'', status:'全部', model:'',group:'',page:1};
let areaQuery = '', siteQuery = '', homeTerm = '', returnScroll = 0;
const profileKey = 'iot-office-preview';
const presets = {管理:['待办','通信','记录'],技术:['通信','待办','记录'],现场维护:['待办','记录','通信']};
let role = '管理', blocks = presets[role], pageSize = 20;
try {
  const pref = JSON.parse(localStorage.getItem(profileKey));
  if (pref && Object.hasOwn(presets,pref.role)) {
    role = pref.role;
    blocks = presets[role].filter(b=>pref.blocks.includes(b));
    if([10,20,50,100].includes(pref.size)) pageSize = pref.size;
  }
} catch { /* Keep the usable in-memory defaults in a storage-restricted browser. */ }
function savePreferences() {
  try { localStorage.setItem(profileKey,JSON.stringify({role,blocks,size:pageSize})); }
  catch { $('notice').textContent='布局仅在本次打开期间保留。'; }
}
function route() { return location.hash.slice(1) || 'home'; }
function comparing() { return ['A','B','C'].includes(route()); }
function go(target) {
  if(route()===target) { render();window.scrollTo(0,0); }
  else location.hash=target;
}
function resetWorkspace() {
  scope.clear();areas.forEach((_,i)=>scope.add(i));selected.clear();areaQuery=siteQuery=homeTerm='';returnScroll=0;
  Object.assign(list,{term:'',status:'全部',model:'',group:'',page:1});
  history.replaceState(null,'','#home');
}
const inScope = () => installed().filter(d=>scope.has(d.area));
// The seed addresses predate the editable classification tree.
const areaName = d => d.full?d.address:areas[d.area].original+' · '+d.address;
const count = (rows,predicate) => rows.filter(predicate).length;
const isAbnormal = d=>Boolean(d.fault)||d.status==='离线';
const tests = {
  全部:()=>true,异常:isAbnormal,在线:d=>d.status==='在线',离线:d=>d.status==='离线',
  未上报:d=>d.status==='未上报',未知:d=>d.status==='未知',低电量:d=>d.fault==='低电量',
  设备故障:d=>Boolean(d.fault&&d.fault!=='低电量'),火警记录:d=>AlarmDesk.records().some(g=>g.deviceId===d.id&&scope.has(g.area))
};
function scopeText() {
  return areas.every((_,i)=>scope.has(i))?'全部授权范围':areas.filter((_,i)=>scope.has(i)).map(a=>a.name).join('、')||'未选择位置';
}
function renderScope() {
  const q=areaQuery.trim();
  const matches=Organization.ordered().filter(a=>(a.unit+a.name).includes(q));
  $('branches').innerHTML=[...new Set(matches.map(a=>a.unit))].map(unit=>{
    const all=areas.flatMap((a,i)=>a.unit===unit?[i]:[]);
    const children=matches.filter(a=>a.unit===unit);
    return `<details open><summary>${unit}</summary>${children.map(a=>`<div class="areaChoice" style="--indent:${Math.min(3,a.depth)*12}px"><label><input type="checkbox" data-area="${a.i}" ${scope.has(a.i)?'checked':''}>${q?a.name:a.title}</label><button data-exclusive="${a.i}" aria-label="只看${a.name}及下级">只看</button></div>`).join('')}
      ${all.length===children.length&&all.length>1?`<button data-unit="${unit}">${all.every(i=>scope.has(i))?'取消全选':'全选本单位'}</button>`:''}</details>`;
  }).join('')||'<p class="sub">没有匹配的位置</p>';
  for(const checkbox of $('branches').querySelectorAll('[data-area]')){
    const ids=Organization.branch(Number(checkbox.dataset.area));
    const checked=ids.filter(i=>scope.has(i)).length;
    checkbox.indeterminate=checked>0&&checked<ids.length;
    if(checkbox.indeterminate)checkbox.checked=false;
  }
}
function changeScope() {
  list.page=1;returnScroll=0;selected.clear();renderScope();drawWorkspace();
}
function workspace() {
  const [page] = route().split('/');
  const active = page==='device'?'devices':page==='point'?'points':page;
  const detail = page==='device'||page==='point'||page==='accounts';
  screenBox.innerHTML=`<div class="work">
    ${navigation(active)}
    <div class="workgrid ${detail?'single':''}">
    ${detail?'':`<details class="scope panel" ${matchMedia('(min-width:851px)').matches?'open':''}><summary>单位与位置<small id="scopeCount"></small></summary>
    <input type="search" id="areaSearch" placeholder="搜索单位或位置" aria-label="搜索单位或位置">
    <div class="row"><button id="allAreas">全选位置</button><button id="clearAreas">清空</button></div>
    <div id="branches"></div><p class="sub">仅筛选当前视图，不改变操作对象。</p></details>`}
    <div class="canvas" id="canvas"></div></div></div>`;
  $('directory').onclick=openDirectory;
  if(!detail){
    $('areaSearch').value=areaQuery;
    $('areaSearch').oninput=e=>{areaQuery=e.target.value;renderScope();};
    $('branches').onchange=e=>{
      const i=Number(e.target.dataset.area);
      Organization.branch(i).forEach(k=>e.target.checked?scope.add(k):scope.delete(k));
      changeScope();$('branches').querySelector(`[data-area="${i}"]`).focus();
    };
    $('branches').onclick=e=>{
      const only=e.target.dataset.exclusive;
      if(only!==undefined){
        scope.clear();Organization.branch(Number(only)).forEach(i=>scope.add(i));changeScope();
        $('branches').querySelector(`[data-exclusive="${only}"]`).focus();
        return;
      }
      const unit=e.target.dataset.unit;if(!unit)return;
      const ids=areas.flatMap((a,i)=>a.unit===unit?[i]:[]),full=ids.every(i=>scope.has(i));
      ids.forEach(i=>full?scope.delete(i):scope.add(i));changeScope();
    };
    $('allAreas').onclick=()=>{areas.forEach((_,i)=>scope.add(i));areaQuery=$('areaSearch').value='';changeScope();};
    $('clearAreas').onclick=()=>{scope.clear();changeScope();};
    renderScope();
  }
  drawWorkspace();
}
function drawWorkspace(){
  const [page,id]=route().split('/');
  const rows=inScope();
  const pending=AlarmDesk.pending();
  const badge=$('pendingCount');
  badge.hidden=!pending;
  badge.textContent=pending;
  badge.setAttribute('aria-label',`${pending} 组待复核`);
  if($('scopeCount'))$('scopeCount').textContent=scope.size+' / '+areas.filter(Boolean).length;
  if(page==='device'||page==='point'){showFile(page,id,rows);return;}
  const tools={
    home:`<select aria-label="岗位布局" id="role">${options(Object.keys(presets))}</select><button id="custom">调整首页</button>`,
    watch:'<a href="#notifications">通知记录</a><button id="expand">全屏查看</button>',
    analysis:'<button id="expand">全屏查看</button>',
    devices:'<button id="manageGroups">管理分组</button><a href="#inventory">维护与归档</a><button class="primary" id="addDevice">新增设备</button>'
  };
  const related=directory.find(([,keys])=>keys.includes(page)&&['organization','contacts'].includes(keys[0]));
  const range=page==='accounts'?'全部演示账号':escapeHtml(scopeText());
  const search=page==='home'?`<form id="quickFind" role="search"><input type="search" id="homeTerm" aria-label="在当前范围查找在用设备" placeholder="设备编号、名称或安装位置" enterkeyhint="search"><button class="primary">查找设备</button></form>`:'';
  $('canvas').innerHTML=`<div class="row pageHead"><div><h1>${adminModules[page]||'工作台'}</h1><small>${range}${page==='home'?' · '+AlarmDesk.formatTime(state.clockMin||485):''}</small></div>${search}<div class="actions">${tools[page]||''}</div></div>
    ${related?`<nav class="module-links" aria-label="${related[0]}">${related[1].map(k=>`<a href="#${k}" ${k===page?'aria-current="page"':''}>${adminModules[k]}</a>`).join('')}</nav>`:''}<div id="content"></div>`;
  if($('expand'))bindFullscreen();
  if(page==='devices')renderDevices(rows);
  else if(page==='points')renderSites(rows);
  else if(page==='watch')AlarmDesk.render();
  else if(page==='home')home(rows,pending);
  else if(Object.hasOwn(adminModules,page))drawModule(page,rows);
  else $('content').innerHTML='<p class="empty">未找到此功能。<a href="#home">返回工作台</a></p>';
}
function today(){
  const group=AlarmDesk.records().find(g=>g.pending);
  if(!group)return `<p class="empty">${scope.size?'当前范围没有待复核火警':'请先选择位置'}</p>`;
  return `<button class="incident" data-trace="${group.id}"><span><strong>火警待复核</strong>　${group.deviceId} · ${group.last}<br>${escapeHtml(group.areaText)}</span><b>复核 →</b></button>`;
}
function home(rows,pending){
  $('role').value=role;
  $('role').onchange=e=>{role=e.target.value;blocks=presets[role];savePreferences();home(rows,pending);};
  $('custom').onclick=()=>{
    showPanel('调整首页',`<p>${role}岗位布局 · 核心指标始终保留</p><form id="settings">${presets[role].map(b=>`<label><input type="checkbox" value="${b}" ${blocks.includes(b)?'checked':''}>${b}</label>`).join('')}<button class="primary">保存布局</button></form>`);
    $('settings').onsubmit=e=>{e.preventDefault();blocks=Array.from(e.target.querySelectorAll(':checked'),el=>el.value);savePreferences();$('popup').close();home(rows,pending);};
  };
  const metrics=[['待复核火警',pending,''],['异常设备',count(rows,isAbnormal),'异常'],['未上报',count(rows,tests.未上报),'未上报'],['在用设备',rows.length,'全部']];
  const summary=`<div class="metrics panel">${metrics.map(([title,n,key])=>`<button ${key?`data-filter="${key}"`:'data-watch'}><span>${title}</span><strong class="${!key&&n?'urgent':''}">${n}</strong> ${key?'台':'组'}</button>`).join('')}</div>`;
  const panels={
    待办:()=>{
      const low=Credits.low(),missing=Contacts.coverage().severe.length;
      return `<div class="row"><h2>值班与待办</h2><a href="#faults">查看异常 →</a></div>${today()}${['离线','低电量','设备故障'].map(key=>`<button class="task" data-filter="${key}">${key}<span>${count(rows,tests[key])} 台　→</span></button>`).join('')}
        ${missing?`<a class="org-check" href="#contacts/coverage"><span>无火警接收人</span><b>${missing} 个安装点 →</b></a>`:''}
        ${low.length?`<a class="org-check" href="#credits"><span>短信或语音可用次数不足</span><b>${low.length} 项 →</b></a>`:''}
        <small>离线和故障可能重叠，异常设备按编号去重。</small>`;
    },
    通信:()=>`<div class="row"><h2>区域通信情况</h2><a href="#analysis">数据分析 →</a></div><small>在线台数 / 在用台数</small>${areas.map((area,i)=>{
      if(!scope.has(i))return '';
      const local=rows.filter(d=>d.area===i), n=count(local,tests.在线);
      return `<button class="bar" data-only="${i}"><span>${area.name}<b>${n} / ${local.length}</b></span>${local.length?`<meter min="0" max="${local.length}" value="${n}"></meter>`:''}<small>离线 ${count(local,tests.离线)}　未上报 ${count(local,tests.未上报)}　未知 ${count(local,tests.未知)}</small></button>`;
    }).join('')||'<p class="empty">请先选择位置</p>'}`,
    记录:()=>{
      const today=AlarmDesk.formatTime(state.clockMin||485).slice(0,5);
      const recent=timeline().filter(([time])=>eventStamp(time).slice(5,10)===today).slice(0,5);
      return `<div class="row"><h2>今日动态</h2><a href="#activity">查看全部 →</a></div>${recent.length?historyList(recent):'<p class="empty">本日暂无工作或警情记录</p>'}`;
    }
  };
  $('content').innerHTML=summary+`<div class="boards">${blocks.map(b=>`<section class="panel pad">${panels[b]()}</section>`).join('')}</div>`;
  $('homeTerm').value=homeTerm;
  $('homeTerm').oninput=e=>{homeTerm=e.target.value;};
  $('quickFind').onsubmit=e=>{
    e.preventDefault();
    const term=homeTerm.trim(),id=term.toUpperCase();
    const exact=rows.find(d=>d.id===id);
    if(exact)peek(exact);
    else listFromModule({term});
  };
  $('content').onclick=e=>{
    const b=e.target.closest('button');if(!b||b.form)return;
    if(b.dataset.trace){AlarmDesk.trace(b.dataset.trace);return;}
    if(b.hasAttribute('data-watch')){AlarmDesk.showPending();return;}
    listFromModule({area:b.hasAttribute('data-only')?Number(b.dataset.only):null,status:b.dataset.filter});
  };
}
function bindFullscreen(){
  $('expand').onclick=async()=>{
    try {if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}
    catch { $('notice').textContent='此窗口不允许全屏，请在独立浏览器窗口打开。'; }
  };
  fullscreenLabel();
}
function fullscreenLabel(){if($('expand'))$('expand').textContent=document.fullscreenElement?'退出全屏':'全屏查看';}
document.addEventListener('fullscreenchange',fullscreenLabel);
function historyList(events){
  return `<ol class="history">${events.map(([t,s])=>`<li><time>${t}</time><span>${s}</span></li>`).join('')}</ol>`;
}
function showPanel(title,body){
  $('popupBody').onclick=null;
  $('popupTitle').textContent=title;$('popupBody').innerHTML=body;$('popup').showModal();
}
