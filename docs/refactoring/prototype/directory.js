const adminModules = {
  home:'工作台', devices:'设备管理', points:'安装点档案', watch:'报警管理',
  faults:'异常管理', work:'维护记录', notifications:'通知记录',
  analysis:'数据分析', organization:'单位与位置', technology:'接入与设备型号', system:'系统设置',
  activity:'操作日志', inventory:'维护与归档', preferences:'个人设置',
  accounts:'账号与权限', contacts:'联系人与通知方案', credits:'余额与充值'
};
const directory = [
  ['运营与分析',['home','analysis'],'月报与导出任务'],
  ['资产与维护',['devices','points','inventory','work'],'扫码、离线草稿与跨单位移交'],
  ['事件处置',['watch','faults'],'批量复核与复核更正、按真实报文归并异常和判断恢复'],
  ['通知与资源',['contacts','credits','notifications'],'通知屏蔽、扫码支付与支付对账'],
  ['组织与账号',['organization','accounts'],'真实登录与会话管理'],
  ['技术管理',['technology'],'原始报文追踪、报警规则与通知渠道'],
  ['系统管理',['system','activity'],'数据清理与审计查询'],
  ['个人中心',['preferences'],'本人会话与定向公告']
];
const primaryPages=['home','devices','points','watch','faults','work','analysis'];
const compactPages={home:'工作台',devices:'设备',watch:'报警',work:'维护'};
function navigation(active){
  const links=primaryPages.map(page=>{
    const short=compactPages[page];
    const title=short?`<span class="wideLabel">${adminModules[page]}</span><span class="shortLabel">${short}</span>`:adminModules[page];
    return `<a href="#${page}" ${short?'':'class="wideLink"'} ${page===active?'aria-current="page"':''}>${title}${page==='watch'?'<b id="pendingCount" aria-label="待复核组数" hidden></b>':''}</a>`;
  });
  return `<nav class="sections" aria-label="管理功能">${links.join('')}<button class="textBtn" id="directory" aria-haspopup="dialog" aria-label="更多功能" ${primaryPages.includes(active)?'':'aria-current="true"'}>更多<span class="wideLabel">功能</span><span aria-hidden="true"> ▾</span></button></nav>`;
}
function openDirectory() {
  const active=route().split('/')[0];
  showPanel('更多功能',`<input type="search" autofocus id="moduleSearch" placeholder="搜索全部功能，例如充值、权限" aria-label="搜索全部功能">
    <nav class="catalog" aria-label="业务模块"></nav>
    <details class="roadmap"><summary>原型对照与规划</summary><a href="#A">安装点三版对照 →</a>
    ${directory.filter(([, ,planned])=>planned).map(([title, ,planned])=>`<p><b>${title}</b> · 尚未演示：${planned}</p>`).join('')}</details>`);
  const search=$('moduleSearch'),catalog=$('popupBody').querySelector('.catalog');
  const update=()=>{
    const term=search.value.trim();
    catalog.innerHTML=directory.map(([title,items])=>{
      const matches=items.filter(k=>term?(title+adminModules[k]).includes(term):!document.querySelector(`.sections a[href="#${k}"]`)?.offsetWidth);
      return matches.length?`<section><h3>${title}</h3>${matches.map(k=>`<a href="#${k}" ${active===k?'aria-current="page"':''}>${adminModules[k]} <span>→</span></a>`).join('')}</section>`:'';
    }).join('')||'<p class="empty">没有匹配的功能</p>';
  };
  search.oninput=update;
  search.onkeydown=e=>{
    if(!e.isComposing&&e.key==='Enter'&&catalog.querySelectorAll('a').length===1)catalog.querySelector('a').click();
  };
  $('popupBody').onclick=e=>{if(e.target.closest('a'))$('popup').close();};
  update();
  search.focus();
}
function listFromModule({area,status='全部',model='',term=''}) {
  if(area!=null){scope.clear();scope.add(area);areaQuery='';}
  selected.clear();returnScroll=0;
  Object.assign(list,{term,status,model,group:'',page:1});go('devices');
}
function drawModule(page,rows) {
  const body=$('content');
  if(page==='organization')return Organization.render();
  if(page==='accounts')return Accounts.render();
  if(page==='contacts')return Contacts.render();
  if(page==='credits')return Credits.render();
  if(page==='notifications'){AlarmDesk.notices();return;}
  if(page==='inventory'){Ledger.stock();return;}
  if(page==='preferences'){
    body.innerHTML=`<section class="panel pad"><h2>本机显示偏好</h2><dl><div><dt>工作台岗位</dt><dd>${role}</dd></div><div><dt>展示内容</dt><dd>${blocks.join('、')||'仅核心指标'}</dd></div><div><dt>设备列表</dt><dd>${pageSize} 台 / 页</dd></div></dl><div class="actions"><a href="#home">调整首页 →</a><a href="#devices">调整每页台数 →</a></div></section>`;
    return;
  }
  if(page==='work')return Maintenance.render(rows);
  if(page==='faults')return Maintenance.faults(rows);
  if(page==='analysis')return Analysis.render(rows);
  if(page==='technology')return Technology.render(rows);
  if(page==='system'){Technology.system(rows);Choices.render();return;}
  if(page==='activity'){
    const entries=timeline();
    for(const item of state.organization?.events||[])if(item.areas.some(i=>scope.has(i)))entries.push([item.time,escapeHtml(item.text)]);
    body.innerHTML=`<section class="panel pad"><h2>设备操作与警情时间线</h2><p class="sub">仅含当前演示记录，不是生产审计。</p>${entries.length?historyList(entries.sort(newestEvent)):'<p class="empty">当前范围暂无记录</p>'}</section>`;
  }
}
