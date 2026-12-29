// 固定的业务快照，不从浏览器时钟推断离线、恢复或故障。
const areas = [
  {unit:'青川街道', name:'淞泽七区'},
  {unit:'青川街道', name:'锦河花园'},
  {unit:'云浦街道', name:'临江里'}
];
const westAddress = '61 幢 2 单元 · 西侧楼道';
const eastAddress = '61 幢 2 单元 · 东侧楼道';
const units = ['西侧楼道','东侧楼道','电梯前室','一层门厅','北侧楼梯','南侧楼梯','自行车库','连廊','配电间','地下门厅','门卫室'];
function detector(id, area, address, type, battery, signal, last, status, fault='') {
  const gateway = type==='网关';
  return {id, area, address, type, model:gateway?'GW-02':type==='海康烟感'?'HK-03':'YW-01',
    source: type==='海康烟感'?'海康':'旧平台', battery, signal, last, status, fault,
    point:address===westAddress?'west':address===eastAddress?'east':id};
}
const oldDetector = detector('W-0427',0,westAddress,'旧烟感',12,-88,'06-01 08:00','在线','低电量');
const spare = detector('H-2401',0,westAddress,'海康烟感',null,null,null,'未上报');
const others = [
  detector('W-0528',0,westAddress,'海康烟感',86,-79,'06-01 07:41','在线'),
  detector('E-0316',0,eastAddress,'旧烟感',73,-92,'06-01 06:15','在线'),
  detector('J-0101',1,'1 幢 1 单元 · 西侧楼道','旧烟感',19,-102,'05-27 11:58','离线','低电量'),
  detector('J-0102',1,'1 幢 1 单元 · 东侧楼道','海康烟感',null,null,null,'未上报'),
  detector('L-0201',2,'2 幢 1 单元 · 西侧楼道','海康烟感',68,-82,'06-01 07:23','在线','传感器故障'),
  detector('L-0202',2,'2 幢 1 单元 · 东侧楼道','旧烟感',41,-96,'05-28 09:22','离线'),
  detector('G-0301',2,'3 幢 · 弱电间','网关',null,null,'06-01 06:51','未知'),
  ...Array.from({length:16},(_,i)=>{
    const area = i%2+1, n = Math.floor(i/2);
    return detector(`${area===1?'J':'L'}-0${area}${String(n+3).padStart(2,'0')}`,area,
      `${area} 幢 1 单元 · ${units[n+2]}`,n%3?'海康烟感':'旧烟感',92-i*3,-72-i,`06-01 0${i%7}:${String(i*7%60).padStart(2,'0')}`,'在线');
  })
];
function installed() { return Ledger.active(); }
function alarmEvents(){
  return AlarmDesk.history().filter(e=>scope.has(e.area));
}
function timeline(point,deviceId){
  const items=Ledger.log().filter(e=>e.areas.some(a=>scope.has(a))&&(!point||e.points.includes(point))&&(!deviceId||e.ids.includes(deviceId))).map(e=>[e.time,e.text+(e.note?' · '+escapeHtml(e.note):'')]);
  for(const e of alarmEvents()){
    if((!point||point===e.point)&&(!deviceId||deviceId===e.deviceId))items.push([e.time,e.text]);
  }
  for(const e of Maintenance.entries()){
    if(!scope.has(e.area)||(point&&point!==e.point)||(deviceId&&deviceId!==e.deviceId))continue;
    items.push([e.date.replace('T',' '),escapeHtml(`${e.deviceId} · ${e.items.join('、')} · ${e.address}${e.note?' · '+e.note:''}`)]);
  }
  for(const e of Maintenance.history()){
    if((!point||point===e.point)&&(!deviceId||deviceId===e.deviceId)){
      items.push([e.date.replace('T',' '),escapeHtml(`${e.deviceId} · 人工处置 · ${e.types.join('、')}${e.note?' · '+e.note:''}`)]);
    }
  }
  return items.sort(newestEvent);
}
const eventStamp=t=>t.length===11?'2026-'+t:t;
const newestEvent=(a,b)=>eventStamp(b[0]).localeCompare(eventStamp(a[0]));
const originalHistory=[
  {time:'05-31 23:50',point:'west',area:0,low:true,deviceId:'W-0427',text:'W-0427 首报低电量'},
  {time:'05-09 14:20',point:'west',deviceId:'W-0528',text:'增装 W-0528，原设备继续在用'},
  {time:'04-02 15:00',point:'east',deviceId:'E-0316',text:'安装 E-0316'}
];
function siteEvents(side){
  return [...timeline(side),...originalHistory.filter(e=>e.point===side).map(e=>[e.time,e.text])].sort(newestEvent);
}
