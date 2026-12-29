const Organization=(()=>{
  const initial=areas.map(({unit,name},order)=>({unit,title:name,original:name,order,parent:null}));
  const units=[...new Set(initial.map(a=>a.unit))];
  const data=()=>state.organization||{nodes:initial,profiles:{}};
  const disabled=unit=>data().profiles[unit]?.disabled===true;
  const path=(i,nodes=data().nodes)=>{
    const ids=[];
    while(i!=null){ids.push(i);i=nodes[i].parent;}
    return ids;
  };
  const label=(i,nodes)=>path(i,nodes).reverse().map(k=>nodes[k].title).join(' / ');
  const branch=i=>areas.flatMap((_,k)=>path(k).includes(i)?[k]:[]);
  // Stable indexes keep bindings intact on rename, move and deletion. Never reuse a removed index.
  let loaded;
  function sync(){
    const {nodes}=data();if(loaded===nodes)return;
    const all=areas.every((_,i)=>scope.has(i));
    areas.length=0;
    nodes.forEach((node,i)=>{if(node)areas[i]={...node,name:label(i,nodes)};});
    for(const i of scope)if(!areas[i])scope.delete(i);
    if(all)areas.forEach((_,i)=>scope.add(i));
    loaded=nodes;
  }
  function ordered(){
    const children=new Map();
    areas.forEach((a,i)=>{const key=a.parent??a.unit;if(!children.has(key))children.set(key,[]);children.get(key).push(i);});
    const rows=[];
    function walk(key,depth){
      const group=children.get(key)||[];
      group.sort((a,b)=>areas[a].order-areas[b].order);
      for(const i of group){rows.push({...areas[i],i,depth});walk(i,depth+1);}
    }
    units.forEach(unit=>walk(unit,0));return rows;
  }
  function profile(unit){
    const info=data().profiles[unit]||{};
    showPanel('单位资料',`<form id="orgProfile" class="operation"><h3>${unit}</h3><p class="sub">仅填写虚构资料。单位联系人不自动接收报警。</p>
      <label>联系人<input maxlength="32" id="orgPerson"></label><label>联系电话<input type="tel" maxlength="24" id="orgPhone"></label>
      <label>备注<textarea id="orgNote" rows="2" maxlength="120"></textarea></label>
      <label class="org-toggle"><input id="orgEnabled" type="checkbox" ${info.disabled?'':'checked'}>允许用户端访问本单位</label>
      <p class="sub">不改变其他单位的授权，也不停止设备上报或通知。</p><button class="primary full">保存单位资料</button></form>`);
    for(const key of ['Person','Phone','Note'])$('org'+key).value=info[key]||'';
    $('orgProfile').onsubmit=e=>{
      e.preventDefault();const next={disabled:!$('orgEnabled').checked};
      for(const key of ['Person','Phone','Note'])next[key]=$('org'+key).value.trim();
      const action=next.disabled?'停用':'启用',changed=disabled(unit)!==next.disabled;
      const write=()=>commit({...data(),profiles:{...data().profiles,[unit]:next}},`${unit} · ${changed?action+'用户端访问':'更新单位资料'}`,areas.flatMap((a,i)=>a.unit===unit?[i]:[]));
      if(changed)confirmAction(`确认${action}用户端访问？`,`${unit} · 影响该单位已授权的用户端账号，不改变其他单位和通知配置。`,write);else write();
    };
  }
  function commit(next,text,ids){
    $('popup').close();const event={text:`管理端 ${Accounts.operator} · ${text}`,areas:ids,time:AlarmDesk.formatTime((state.clockMin||485)+1)};
    save({organization:{...next,events:[event,...(data().events||[])]}});
    $('notice').textContent=text;
  }
  function editNode(unit,index,parent=null){
    const node=areas[index],descendants=node?branch(index):[],{nodes}=data();
    const parents=ordered().filter(a=>a.unit===unit&&!descendants.includes(a.i));
    showPanel(node?'编辑位置':'新增位置',`<form class="operation" id="orgNode"><h3>${unit}</h3>
      <label>位置名称<input required maxlength="32" id="orgName"></label>
      <label>上级位置<select id="orgParent"><option value="">单位根目录</option>${parents.map(a=>`<option value="${a.i}">${a.name}</option>`).join('')}</select></label>
      <label>同级排序<input type="number" id="orgOrder" required min="0" max="9999" value="${node?.order??nodes.length}"></label>
      <small>排序小的在前。位置树用于分类，改名不更改安装地址。</small><p class="warn" role="alert" id="orgError"></p>
      <button type="submit" class="primary full">保存位置</button>${node?'<button type="button" class="full" id="orgDelete">删除未使用的空位置</button>':''}</form>`);
    $('orgName').value=node?.title||'';$('orgParent').value=node?.parent??parent??'';
    const fail=msg=>{$('orgError').textContent=msg;};
    if(node)$('orgDelete').onclick=()=>{
      if(descendants.length>1||Ledger.sites().some(s=>s.area===index)||Ledger.hasDevices(index)||Accounts.affected([index]).length||Contacts.affected([index]).length||Credits.hasAccount(index)||state.deviceGroups?.some(g=>g.conditions?.areas.includes(index)))return fail('有关联的子位置、设备、安装点或业务配置，不能直接删除。');
      confirmAction('删除空位置？',`${unit} / ${node.name}，确认后从位置树移除。`,()=>{
        const next=nodes.slice();next[index]=null;commit({...data(),nodes:next},`删除空位置 ${unit} / ${node.name}`,areas.flatMap((a,i)=>a.unit===unit&&i!==index?[i]:[]));
      });
    };
    $('orgNode').onsubmit=e=>{
      e.preventDefault();const title=$('orgName').value.trim(),p=$('orgParent').value,upper=p===''?null:Number(p);
      if(!title||/[<>"&/]/.test(title))return fail('请输入位置名称，不使用斜杠和 HTML 符号。');
      if(nodes.some((a,i)=>a&&i!==index&&a.unit===unit&&a.parent===upper&&a.title===title))return fail('同一上级下已存在此名称。');
      const next=nodes.slice(),id=index??next.length;
      next[id]={...nodes[id],unit,title,parent:upper,order:Number($('orgOrder').value)};
      const dest=label(id,next),text=`${unit} · ${node?node.name+' → ':'新增位置 '}${dest}`;
      const write=()=>commit({...data(),nodes:next},text,[id]);
      if(!node||upper===node.parent){write();return;}
      const old=path(index).slice(1),now=path(id,next).slice(1),changed=[...old.filter(i=>!now.includes(i)),...now.filter(i=>!old.includes(i))];
      const devices=installed().filter(d=>descendants.includes(d.area));
      confirmAction('确认移动位置？',`${text}。涉及 ${devices.length} 台在用设备。上级范围变化涉及账号：${Accounts.affected(changed).join('、')||'无'}；通知联系人：${Contacts.affected(changed).join('、')||'无'}。按新路径核对可用次数，不改写安装位置。`,write);
    };
  }
  function lock(points,locked){
    const sites=points.filter(s=>Boolean(s.locked)!==locked&&!s.retired&&(!locked||Ledger.used(s.point).length));
    const action=locked?'锁定':'解锁';
    confirmAction(`${action} ${sites.length} 个安装点？`,`${sites.map(s=>`${areas[s.area].unit} / ${Ledger.label(s)}（${s.point}）`).join('；')}。${locked?'禁止更改安装位置、增减设备，允许等量原点换机。以后新增的点不自动锁定。':'这些点将允许修改安装位置和增减设备。'}`,()=>Ledger.setLock(sites,locked));
  }
  function correct(s){
    showPanel('更正安装位置',`<form class="operation" id="orgCorrect"><p>${areas[s.area].unit} / ${areas[s.area].name} · ${s.point}</p>
      <label>完整安装位置<input required id="orgAddress" maxlength="96"></label><p class="sub">仅纠正文字，${Ledger.used(s.point).length} 台在用设备同步更新。实际搬迁请在设备操作中选择「更换安装点」。</p>
      <p id="orgError" class="warn" role="alert"></p><button class="primary full">保存更正</button></form>`);
    $('orgAddress').value=Ledger.label(s);
    $('orgCorrect').onsubmit=e=>{
      e.preventDefault();const address=$('orgAddress').value.trim();
      if(address.length<4||/[<>"&]/.test(address)){$('orgError').textContent='请填写完整位置，不使用 HTML 符号。';return;}
      if(address===Ledger.label(s))return $('popup').close();
      Ledger.correct(s,address);
    };
  }
  function pointActions(s){
    if(s.retired)return '';
    return `<div class="actions org-point">${s.locked?'':'<button id="correctAddress">更正安装位置</button>'}${s.locked||Ledger.used(s.point).length?`<button id="singleLock">${s.locked?'解锁':'锁定'}安装点</button>`:''}</div>`;
  }
  function render(){
    const tree=ordered().filter(a=>scope.has(a.i));
    const active=Ledger.sites().filter(s=>!s.retired&&scope.has(s.area));
    const groups=new Map(),counts=new Map();
    for(const s of active){if(!groups.has(s.area))groups.set(s.area,[]);groups.get(s.area).push(s);}
    for(const d of installed())counts.set(d.point,(counts.get(d.point)||0)+1);
    function row(s){
      const n=counts.get(s.point)||0;
      return `<div class="org-row"><label><input type="checkbox" data-org-id="${s.point}" ${n?'':'disabled'} aria-label="选择${Ledger.label(s)}"><span>${Ledger.label(s)}<small>${s.point} · ${n} 台在用</small></span></label>
        <div class="actions">${n?`<button class="textBtn" data-toggle-point="${s.point}">${s.locked?'已锁定 · 解锁':'锁定'}</button>`:'<small>保留待安装</small>'}<a href="#point/${s.point}">档案 →</a></div></div>`;
    }
    $('content').innerHTML=`<section id="orgSites" class="panel"><div class="org-tools"><label><input type="checkbox" id="orgAll"> 全选可操作点</label><span id="orgCount" aria-live="polite"></span><div class="actions"><button id="orgLock">锁定所选</button><button id="orgUnlock">解锁所选</button></div></div>
      ${units.map((unit,u)=>{
        const local=tree.filter(a=>a.unit===unit);if(!local.length)return '';
        return `<div class="org-unit"><h2>${unit}${disabled(unit)?' · 用户端已停用':''}</h2><div class="actions"><button data-unit-profile="${u}">单位资料</button><button data-root="${u}">新增位置</button></div></div>`+
          local.map(a=>`<div class="org-head"><h3>${a.name} <small>${groups.get(a.i)?.length||0} 个安装点</small></h3><div class="actions"><button class="textBtn" data-node="${a.i}">编辑位置</button><button class="textBtn" data-child="${a.i}">新增下级</button></div></div>${(groups.get(a.i)||[]).map(row).join('')}`).join('');
      }).join('')||'<p class="empty">请先选择单位或位置</p>'}</section><p class="sub">只锁定勾选的普通安装点。保留待安装的点需装有设备后再锁定。维护与归档不参与。</p>`;
    const checks=[...$('orgSites').querySelectorAll('[data-org-id]:enabled')];
    let selectedSites;
    function update(){
      selectedSites=checks.filter(b=>b.checked).map(b=>Ledger.site(b.dataset.orgId));
      const n=selectedSites.length;
      $('orgCount').textContent=`已选 ${n} / ${checks.length}`;
      $('orgAll').disabled=!checks.length;$('orgAll').checked=n>0&&n===checks.length;$('orgAll').indeterminate=n>0&&n<checks.length;
      $('orgLock').disabled=!selectedSites.some(s=>!s.locked);$('orgUnlock').disabled=!selectedSites.some(s=>s.locked);
    }
    $('orgSites').onchange=e=>{if(e.target.id==='orgAll')checks.forEach(b=>b.checked=e.target.checked);update();};update();
    $('orgSites').onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      const {unitProfile,root,node,child,togglePoint}=b.dataset;
      if(unitProfile!=null)profile(units[unitProfile]);
      if(root!=null)editNode(units[root]);
      if(node!=null)editNode(areas[node].unit,Number(node));
      if(child!=null)editNode(areas[child].unit,undefined,Number(child));
      if(togglePoint){const s=Ledger.site(togglePoint);lock([s],!s.locked);}
      if(b.id==='orgLock'||b.id==='orgUnlock')lock(selectedSites,b.id==='orgLock');
    };
  }
  return {render,sync,disabled,path,branch,ordered,pointActions,lock,correct};
})();
