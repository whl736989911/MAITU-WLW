function escapeHtml(value) {
  return String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
}
const Ledger=(()=>{
  const base=[oldDetector,...others];
  const sites=[...new Map(base.map(({area,point,address})=>[point,{area,point,address,locked:point==='J-0102'}])).values()];
  const initial={sites,devices:[...base,{...spare,stock:'维护',point:null,address:''}],log:[]};
  const data=()=>state.registry||initial;
  const active=()=>data().devices.filter(d=>!d.stock);
  const find=id=>data().devices.find(d=>d.id===id);
  const site=id=>data().sites.find(s=>s.point===id);
  const used=id=>active().filter(d=>d.point===id);
  const log=()=>data().log;
  const label=areaName;
  const clock=()=>AlarmDesk.formatTime((state.clockMin||485)+1);
  function apply(devices,changedSites,entries,extra={}) {
    const current=data();
    const registry={devices:[...new Map([...current.devices,...devices].map(d=>[d.id,d])).values()],
      sites:[...new Map([...current.sites,...changedSites].map(s=>[s.point,s])).values()],
      log:[...entries,...current.log]};
    $('popup').close();selected.clear();
    save({registry,...extra});
    $('notice').textContent=entries.length===1?entries[0].text:`已完成 ${entries.length} 台设备变更，详见维护与变更记录。`;
  }
  function setLock(points,locked){
    const action=locked?'锁定':'解锁';
    const entries=points.map(s=>entry(`管理端 ${Accounts.operator} · ${action}安装点 ${label(s)}（${s.point}）`,[],[s]));
    apply([],points.map(s=>({...s,locked})),entries);
    $('notice').textContent=`已${action} ${points.length} 个安装点。`;
  }
  function correct(s,address){
    if(s.locked||s.retired)return;
    const updated={...s,address,full:true},devices=used(s.point);
    const item=entry(`更正安装位置：${label(s)} → ${address}`,devices.map(d=>d.id),[s]);
    apply(devices.map(d=>place(d,updated)),[updated],[item]);
  }
  function entry(text,ids,places,note='') {
    return {time:clock(),text,ids,areas:[...new Set(places.map(s=>s.area))],points:places.map(s=>s.point),note};
  }
  const place=(d,s)=>({...d,area:s.area,address:s.address,point:s.point,full:s.full,stock:null});
  const store=(d,stock)=>({...d,point:null,address:'',full:false,stock});
  const submit=(text)=>`<p id="formError" class="warn" role="alert"></p><button class="primary full">${text}</button>`;
  const error=msg=>{$('formError').textContent=msg;};
  function targetUI(){
    return `<label>目标单位与位置<select required id="targetArea"><option value="">请选择本次目标</option></select></label>
      <label>目标安装点<select required id="targetPoint"></select></label>
      <label id="newAddress" hidden>完整安装位置<input maxlength="64" id="address" placeholder="含小区名、楼幢与具体方位"></label>`;
  }
  function targets(from,allowStock){
    const area=$('targetArea'), point=$('targetPoint');
    area.innerHTML+=areas.map((a,i)=>!from||a.unit===areas[from.area].unit?`<option value="${i}">${a.unit} / ${a.name}</option>`:'').join('');
    point.onchange=()=>{$('newAddress').hidden=point.value!=='new';$('address').required=!$('newAddress').hidden;};
    area.onchange=()=>{
      point.innerHTML='<option value="">请选择安装点</option>';
      if(area.value!==''){
        point.innerHTML+=data().sites.filter(s=>!s.retired&&s.area===Number(area.value)&&s.point!==from?.point).map(s=>
          `<option value="${s.point}" ${s.locked?'disabled':''}>${label(s)} · ${s.point} · ${s.locked?'锁定':used(s.point).length+' 台在用'}</option>`).join('');
        point.innerHTML+='<option value="new">新建安装点</option>'+(allowStock?'<option value="stock">本单位维护备机（不安装）</option>':'');
      }
      point.onchange();
    };area.onchange();
  }
  function target(){
    const area=Number($('targetArea').value),key=$('targetPoint').value;
    if(key==='stock')return {stock:'维护',area};
    if(key!=='new')return site(key);
    const address=$('address').value.trim();
    const root=areas[Organization.path(area).at(-1)].title;
    if(!address.includes(root)||address.length<=root.length||/[<>"&]/.test(address))return error('请填写包含小区名称和具体方位的完整位置，不使用 HTML 符号。');
    return {area,address,point:`P-${data().sites.length+1}`,full:true};
  }
  function add(siteTarget){
    showPanel('新增设备',`<form id="registration" class="operation">
      ${siteTarget?`<div class="box"><strong>${areas[siteTarget.area].unit} · ${label(siteTarget)}</strong><p>安装点 ${siteTarget.point} · 当前 ${used(siteTarget.point).length} 台在用</p></div>`:''}
      <p class="sub">仅登记本机样例，不发起云端开户或控制。</p>
      <label>设备编号<input required id="newSerial" maxlength="32" placeholder="例如 X-1001"></label>
      <label>设备名称（不填使用编号）<input id="newName" maxlength="32"></label>
      <label>设备类型与型号<select id="newType"><option value="海康烟感">海康烟感 · HK-03</option><option value="旧烟感">旧烟感 · YW-01</option><option value="网关">网关 · GW-02</option></select></label>
      ${siteTarget?'':targetUI()}${submit(siteTarget&&used(siteTarget.point).length?'核对增装信息':'登记设备')}</form>`);
    if(!siteTarget)targets(null,true);
    $('newSerial').focus();
    $('registration').onsubmit=e=>{
      e.preventDefault();const id=$('newSerial').value.trim().toUpperCase(),name=$('newName').value.trim()||id;
      if(!/^[A-Z0-9][A-Z0-9-]{2,31}$/.test(id))return error('请输入 3 至 32 位字母、数字或短横线，以字母或数字开头。');
      if(find(id))return error('该编号已有档案，请核对原记录，不重复登记。');
      if(/[<>"&]/.test(name))return error('名称请勿包含 HTML 符号。');
      const s=siteTarget||target();if(!s)return;
      const d={...detector(id,s.area,'',$('newType').value,null,null,null,'未上报'),name};
      if(s.stock){apply([store(d,'维护')],[],[{...entry(`${id} 登记至${areas[s.area].unit}维护位置`,[id],[]),areas:[s.area]}]);return;}
      install(d,s,'登记安装');
    };
  }
  function install(d,s,action,disposition=''){
    const old=site(d.point), items=used(s.point);
    if(s.locked||old?.locked)return error('安装点已锁定，请先解锁再增减设备。');
    const text=`${d.id} ${action}：${old?label(old)+' → ':''}${label(s)}${disposition?'；'+disposition:''}`;
    const write=()=>apply([place(d,s)],disposition==='撤销原安装点'?[s,{...old,retired:true}]:[s],[entry(text,[d.id],old?[old,s]:[s])]);
    const warning=items.length?`目标已有 ${items.length} 台在用设备，增装不会替换原设备。`:'';
    if(old||items.length||d.stock)confirmAction('核对安装变更',`${text}。${warning}按目标点重新判断通知，不迁移联系人。`,write);
    else write();
  }
  function departure(s){
    return `<label>移出后 · ${label(s)}<select required data-out="${s.point}"><option value="">请选择原点去留</option><option>保留原安装点</option><option>撤销原安装点</option></select></label>`;
  }
  function move(d){
    const from=site(d.point);
    showPanel(from?'更换安装点':'安装备机',`<form id="relocate" class="operation"><p>${d.id} · ${from?label(from):areas[d.area].unit+'维护位置'}</p>
      ${targetUI()}${from&&used(from.point).length===1?departure(from):''}${submit('核对安装信息')}</form>`);
    targets(d,false);
    $('relocate').onsubmit=e=>{
      e.preventDefault();const s=target();if(s)install(d,s,from?'迁点':'备机安装',e.target.querySelector('[data-out]')?.value);
    };
  }
  function remove(items){
    const locations=[...new Set(items.map(d=>d.point))].map(site);
    const last=locations.filter(s=>used(s.point).every(d=>items.includes(d)));
    const locked=locations.find(s=>s.locked);
    showPanel('移出在用清单',`<form id="removeDevices" class="operation"><p>已选 ${items.length} 台 · ${items.map(d=>d.id).join('、')}</p>
      ${locked?`<p class="warn">${label(locked)} 已锁定，不能移出设备。此次未变更任何设备。</p>`:
      `<label>移至各自所属单位<select id="destination"><option>归档</option><option>维护</option></select></label>${last.map(departure).join('')}
      <p class="sub">原点仍有设备时自动保留。不会删除历史、解除来源绑定或注销云端设备。</p>${submit('核对移出范围')}`}</form>`);
    if(locked)return;
    $('removeDevices').onsubmit=e=>{
      e.preventDefault();const dest=$('destination').value;
      const retired=last.filter(s=>e.target.querySelector(`[data-out="${s.point}"]`).value==='撤销原安装点');
      const entries=items.map(d=>{
        const s=site(d.point);return entry(`${d.id} 从${label(s)}移入${areas[d.area].unit}${dest}，${retired.includes(s)?'撤销':'保留'}原安装点`,[d.id],[s]);
      });
      confirmAction(`确认移入${dest} · ${items.length} 台`,entries.map(v=>v.text).join('；'),()=>apply(items.map(d=>store(d,dest)),retired.map(s=>({...s,retired:true})),entries));
    };
  }
  function eligible(d,item){
    return item?.stock==='维护'&&areas[item.area].unit===areas[d.area].unit&&item.type!=='网关';
  }
  function available(d,id){
    const replacement=find(id.trim().toUpperCase());
    return eligible(d,replacement)?replacement:null;
  }
  function originalSwap({reason,note}){
    const devices=initial.devices.map(d=>d.id===oldDetector.id?store(d,'归档'):d.id===spare.id?spare:d);
    const item=entry(`${oldDetector.id} 归档，${spare.id} 接替 · ${reason}`,[oldDetector.id,spare.id],[site('west')],note);
    return {sites,devices,log:[{...item,time:'06-01 08:02',kind:'swap',reason,address:label(site('west'))}]};
  }
  function replace(d,next,reason,note){
    const s=site(d.point);
    // The field handoff is scoped to its original point, not the office query.
    const pending=view==='field'?!state.review:AlarmDesk.records().some(g=>g.deviceId===d.id&&g.pending);
    const actor=view==='field'?'H5 维护':Accounts.operator;
    confirmAction('确认原点换机？',`${areas[s.area].unit} · ${label(s)}：${d.id} 归档，${next.id}（${next.type} · ${next.model}）接替，数量不变。原因：${reason}。${note?'备注：'+note+'。':''}${pending?'原火警仍待复核。':''}新机不继承旧机屏蔽。`,()=>{
      const text=`${d.id} 归档，${next.id} 接替 · ${reason}`;
      const swap={...entry(text,[d.id,next.id],[s],note),kind:'swap',reason,address:label(s),actor};
      apply([store(d,'归档'),place(next,s)],[],[swap],
        d.id===oldDetector.id&&s.point==='west'?{swap:{reason,note,id:next.id}}:{});
    });
  }
  function swap(d){
    const pending=AlarmDesk.records().filter(g=>g.deviceId===d.id&&g.pending).length;
    const summary=`<p>${areas[d.area].unit} · ${label(d)}</p><p>原机 ${d.id} · ${d.type}</p>
      ${pending?`<p class="warn">还有 ${pending} 组火警待复核。换机不会关闭警情。</p>`:''}`;
    showPanel('更换设备',`<form class="operation" id="officeSwap">${summary}
      <label>本单位备机编号<input id="swapId" required autocomplete="off" autocapitalize="characters" placeholder="输入完整设备编号"></label>
      <small>演示编号 H-2401。没有备机？<button type="button" class="textBtn" id="addSpare">登记设备</button></small>
      <label>更换原因<select id="swapReason">${options(swapReasons())}</select></label>
      <label>备注（选填）<textarea id="swapNote" maxlength="160"></textarea></label>${submit('核对换机信息')}</form>`);
    $('addSpare').onclick=()=>add();
    $('swapId').focus();
    $('officeSwap').onsubmit=e=>{e.preventDefault();const next=available(d,$('swapId').value);
      if(!next)return error('未匹配到本单位可用备机，请核对完整编号。');
      replace(d,next,$('swapReason').value,$('swapNote').value.trim());};
  }
  function actions(d){
    const s=site(d.point);
    return `<div class="actions assetActions">${d.type!=='网关'?`<button data-swap="${d.id}">更换设备</button>`:''}${s.locked?'<small>点位锁定，仅允许等量换机</small>':`<button data-move="${d.id}">更换安装点</button><button data-store="${d.id}">归档 / 转维护</button>`}</div>`;
  }
  function stock(){
    const items=data().devices.filter(d=>d.stock&&scope.has(d.area));
    $('content').innerHTML=`<section class="panel pad"><p class="sub">内部库存管理视角 · 单独授予两库浏览权限。归档恢复到本单位维护位置，不直接回原点。</p>
      ${['维护','归档'].map(kind=>`<h2 class="section">${kind}</h2>${items.filter(d=>d.stock===kind).map(d=>`<div class="site"><span>${d.id} · ${d.type}<small>${areas[d.area].unit}</small></span><button ${kind==='维护'?'data-move':'data-restore'}="${d.id}">${kind==='维护'?'选择安装点':'恢复至维护'}</button></div>`).join('')||'<p class="sub">无记录</p>'}`).join('')}</section>`;
  }
  document.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    const {move:to,swap:replacement,store:out,restore}=b.dataset;
    if(to)move(find(to));
    if(replacement)swap(find(replacement));
    if(out)remove([find(out)]);
    if(restore){const d=find(restore);confirmAction('恢复至维护？',`确认 ${d.id} 已完成测试并可复用。仅恢复到${areas[d.area].unit}维护位置，不回原安装点。`,()=>apply([store(d,'维护')],[],[{...entry(`${d.id} 从归档恢复至维护`,[d.id],[]),areas:[d.area]}]));}
  });
  return {active,find,site,used,label,log,add,remove,replace,available,actions,stock,originalSwap,setLock,correct,
    sites:()=>data().sites,hasDevices:i=>data().devices.some(d=>d.area===i)};
})();
