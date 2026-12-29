const Choices=(()=>{
  const titles={swap:'更换原因',care:'维护内容'};
  const defaults={
    swap:['设备故障','设备丢失','人为破坏','其他'].map((label,i)=>({id:`reason${i}`,label})),
    care:['更换电池','补装电池','清洁设备','重新固定','重新安装','设备测试','现场检查','其他'].map((label,i)=>({
      id:['replaceBattery','addBattery','clean','fix','install','test','check','other'][i],label,required:i===7
    }))
  };
  const all=kind=>state.choices?.[kind]||defaults[kind];
  const active=kind=>all(kind).filter(item=>!item.disabled);
  function update(kind,next){
    $('popup').close();save({choices:{...state.choices,[kind]:next}});
    $('notice').textContent=`已更新${titles[kind]}，仅用于新记录。`;
  }
  function edit(kind,index){
    const rows=all(kind),old=rows[index];
    const battery={replaceBattery:'更换电池',addBattery:'补装电池'}[old?.id];
    showPanel(`${old?'编辑':'新增'}${titles[kind]}`,`<form id="choiceForm" class="operation">
      <label>选项名称<input id="choiceLabel" required maxlength="24" value="${escapeHtml(old?.label||'')}"></label>
      ${kind==='care'?`<label><input type="checkbox" id="choiceRequired" ${old?.required?'checked':''}>选择此项时备注必填</label><label>电池计时<select id="choiceBattery" ${old?'disabled':''}>${[['','不重新计时'],['replaceBattery','更换电池'],['addBattery','补装电池']].map(([v,s])=>`<option value="${v}" ${old?.id===v?'selected':''}>${s}</option>`).join('')}</select></label>${battery?`<small>改名不改变「${battery}」的计时规则。</small>`:''}`:''}
      <p id="choiceError" class="warn" role="alert"></p><button class="primary">保存选项</button></form>`);
    $('choiceForm').onsubmit=e=>{
      e.preventDefault();const label=$('choiceLabel').value.trim(),batteryId=$('choiceBattery')?.value;
      if(!label||/[<>&"']/.test(label))return $('choiceError').textContent='请填写名称，不含 HTML 符号。';
      if(rows.some((row,i)=>i!==index&&row.label===label))return $('choiceError').textContent='本组已有同名选项。';
      if(!old&&batteryId&&rows.some(row=>row.id===batteryId))return $('choiceError').textContent='已有此计时动作，请编辑原选项。';
      const item={...old,id:old?.id||batteryId||`custom-${state.clockMin||485}`,label,required:!!$('choiceRequired')?.checked};
      const next=rows.slice();next[index]=item;update(kind,next);
    };
    $('choiceLabel').focus();
  }
  function render(){
    const host=$('choiceSettings');
    host.innerHTML=`<div class="row"><h2>管理设置</h2><small>两端共用，历史保留原名</small></div><div class="choiceGrid">${Object.entries(titles).map(([kind,title])=>{
      const rows=all(kind),enabled=active(kind);
      return `<section class="panel pad" data-kind="${kind}"><div class="row"><h3>${title}配置</h3><button data-op="edit" data-index="${rows.length}">新增${title}</button></div>
        <p class="sub">${kind==='swap'?'首个启用项为默认原因，备注选填。':'多选，只填写一份公共备注。'}</p>
        ${rows.map((row,i)=>{
          const protect=!row.disabled&&enabled.length===1;
          return `<div class="choiceRow" data-index="${i}"><span>${escapeHtml(row.label)} <small>${row.disabled?'已停用':kind==='swap'&&enabled[0]===row?'默认':row.required?'必填备注':''}</small></span><div class="actions">
            <button data-op="edit">编辑</button><button data-op="up" ${i?'':'disabled'}>上移</button><button data-op="toggle" ${protect?'disabled':''}>${row.disabled?'启用':'停用'}</button><button data-op="delete" ${protect?'disabled':''}>删除</button></div></div>`;
        }).join('')}</section>`;
    }).join('')}</div>`;
    host.onclick=e=>{
      const b=e.target.closest('[data-op]');if(!b)return;
      const kind=b.closest('[data-kind]').dataset.kind,i=Number(b.closest('[data-index]').dataset.index),rows=all(kind).slice(),item=rows[i];
      switch(b.dataset.op){
        case 'edit':return edit(kind,i);
        case 'up':[rows[i-1],rows[i]]=[item,rows[i-1]];break;
        case 'toggle':rows[i]={...item,disabled:!item.disabled};break;
        case 'delete':rows.splice(i,1);return confirmAction(`删除${titles[kind]}？`,`${item.label} 将从管理端和 H5 新表单移除，历史记录不变。`,()=>update(kind,rows));
      }
      update(kind,rows);
    };
  }
  return {render,active};
})();
const careChoices=()=>Choices.active('care');
const swapReasons=()=>Choices.active('swap').map(item=>item.label);
