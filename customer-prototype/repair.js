/* 维护中心 · 维修工单（原型，仅内存数据，刷新重置） */

let _rpFilter = '全部';
let _rpSeq = 1002;

let _repairs = [
  {
    id: 'WX-1001', device: 3, type: '故障', status: '待处理',
    by: '林晓', at: '12-12 09:20',
    desc: '设备状态异常：烟感与主机通信中断，现场指示灯不亮，需上门排查。',
    logs: [{ at: '12-12 09:20', text: '系统推送：设备上报故障，自动生成维修工单。' }]
  },
  {
    id: 'WX-1002', device: 5, type: '低电量', status: '处理中',
    by: '林晓', at: '12-11 16:05',
    desc: '设备电量低于阈值，需更换电池并检测信号强度。',
    logs: [
      { at: '12-11 16:05', text: '林晓 提交报修，工单进入待处理。' },
      { at: '12-11 17:40', text: '林晓 开始处理，工单进入处理中。' }
    ]
  }
];

function _rpNow() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function _rpDev(id) {
  if (typeof devices === 'undefined' || !Array.isArray(devices)) return null;
  return devices.find(d => d.id === id) || null;
}

function _rpDevName(id) {
  const d = _rpDev(id);
  return d ? d.name : '设备 #' + id;
}

function _rpDevBrief(d) {
  if (!d) return '<span class="muted">未知设备</span>';
  return esc(d.name) + ' <small class="muted">' + esc(d.place) + ' · ' + esc(d.code) + '</small>';
}

function _rpActive(o) { return o.status !== '已完成'; }

function _rpHasActive(deviceId) {
  return _repairs.some(o => o.device === deviceId && _rpActive(o));
}

function activeRepairs() {
  return _repairs.filter(_rpActive).length;
}

function _rpRank(s) {
  return { '待处理': 0, '处理中': 1, '待复核': 2, '已完成': 3 }[s] || 0;
}

function _rpSetFilter(s) {
  _rpFilter = s;
  render();
}

/* ===== 报修 ===== */

function report(id) {
  const list = (typeof devices !== 'undefined' && Array.isArray(devices)) ? devices : [];
  if (id) {
    const dup = _repairs.find(o => o.device === id && _rpActive(o));
    if (dup) {
      toast('该设备已有未完成的维修工单');
      _rpDetail(dup.id);
      return;
    }
  }
  const cur = _rpDev(id);
  const defType = cur && ['故障', '低电量', '离线'].includes(cur.status) ? cur.status : '故障';
  const opts = ['<option value="">请选择设备</option>'].concat(list.map(d =>
    '<option value="' + d.id + '"' + (String(d.id) === String(id) ? ' selected' : '') + '>' +
    esc(d.name) + ' · ' + esc(d.place) + ' · ' + esc(d.status) + '</option>'
  )).join('');

  modal('发起报修', '<div class="stack">' +
    '<div><label>报修设备</label><select id="rp-device">' + opts + '</select></div>' +
    '<div><label>故障类型</label><select id="rp-type">' +
    ['故障', '低电量', '离线', '其他'].map(t => '<option' + (t === defType ? ' selected' : '') + '>' + t + '</option>').join('') +
    '</select></div>' +
    '<div><label>问题描述</label><textarea id="rp-desc" placeholder="请描述现场情况，如：烟感指示灯熄灭，主机提示通信中断"></textarea></div>' +
    '<div class="line between"><small class="muted">报修人：林晓 · 提交后生成待处理工单</small></div>' +
    '<div class="row"><button class="btn primary" onclick="_rpSubmitReport()">提交报修</button>' +
    '<button class="btn" onclick="closeModal()">取消</button></div>' +
    '</div>');
}

function _rpSubmitReport() {
  const devId = Number(((document.getElementById('rp-device') || {}).value) || '');
  const typeEl = document.getElementById('rp-type');
  const type = typeEl ? typeEl.value : '故障';
  const desc = (((document.getElementById('rp-desc') || {}).value) || '').trim();

  if (!devId) { toast('请选择报修设备'); return; }
  if (_rpHasActive(devId)) { toast('该设备已有未完成的维修工单'); return; }
  if (!desc) { toast('请填写问题描述'); return; }

  const id = 'WX-' + (++_rpSeq);
  _repairs.unshift({
    id: id, device: devId, type: type, status: '待处理',
    by: '林晓', at: _rpNow(), desc: desc,
    logs: [{ at: _rpNow(), text: '林晓 提交报修，工单进入待处理。' }]
  });
  closeModal();
  render();
  toast('报修已提交，工单 ' + id);
}

/* ===== 工单详情 / 跟进 ===== */

function _rpStart(id) {
  const o = _repairs.find(x => x.id === id);
  if (!o || o.status !== '待处理') return;
  o.status = '处理中';
  o.logs.push({ at: _rpNow(), text: '林晓 受理并开始处理，工单进入处理中。' });
  toast('已开始处理');
  render();
  _rpDetail(id);
}

function _rpRecord(id) {
  const o = _repairs.find(x => x.id === id);
  if (!o || o.status !== '处理中') return;
  const measure = (((document.getElementById('rp-measure') || {}).value) || '').trim();
  const parts = (((document.getElementById('rp-parts') || {}).value) || '').trim();
  const result = (((document.getElementById('rp-result') || {}).value) || '已恢复正常');
  if (!measure) { toast('请填写处理措施'); return; }

  o.record = { measure: measure, parts: parts, result: result };
  o.status = '待复核';
  o.logs.push({
    at: _rpNow(),
    text: '林晓 提交维修记录：' + measure + (parts ? '；更换配件：' + parts : '') + '（' + result + '）。工单进入待复核。'
  });
  toast('维修记录已提交，等待复核');
  render();
  _rpDetail(id);
}

function _rpFinish(id) {
  const o = _repairs.find(x => x.id === id);
  if (!o || o.status !== '待复核') return;
  o.status = '已完成';
  o.doneAt = _rpNow();
  o.logs.push({ at: o.doneAt, text: '林晓 复核通过，工单完成。设备状态以平台实时数据为准。' });
  toast('工单已完成');
  render();
  _rpDetail(id);
}

function _rpDetail(id) {
  const o = _repairs.find(x => x.id === id);
  if (!o) return;
  const d = _rpDev(o.device);
  const stTag = o.status === '已完成' ? 'ok' : 'warn';
  const devStatus = d
    ? '<span class="tag ' + (d.status === '正常' ? 'ok' : 'warn') + '">' + esc(d.status) + '</span>'
    : '<span class="muted">未知</span>';
  const logs = o.logs.map(l =>
    '<div class="line"><small class="muted">' + esc(l.at) + '</small><div>' + esc(l.text) + '</div></div>'
  ).join('');

  let actions = '';
  if (o.status === '待处理') {
    actions = '<div class="between"><small class="muted">受理后进入现场处理</small>' +
      '<button class="btn primary" onclick="_rpStart(\'' + o.id + '\')">开始处理</button></div>';
  } else if (o.status === '处理中') {
    actions = '<div class="stack">' +
      '<div><label>处理措施 *</label><textarea id="rp-measure" placeholder="如：更换烟感电池，清理积尘，复位设备"></textarea></div>' +
      '<div><label>更换配件</label><input id="rp-parts" placeholder="如：CR123A 电池 ×1" /></div>' +
      '<div><label>处理结果</label><select id="rp-result"><option>已恢复正常</option><option>需二次上门</option><option>建议更换设备</option></select></div>' +
      '<div class="between"><small class="muted">提交后工单进入待复核</small>' +
      '<button class="btn primary" onclick="_rpRecord(\'' + o.id + '\')">提交维修记录</button></div>' +
      '</div>';
  } else if (o.status === '待复核') {
    actions = '<div class="between"><small class="muted">维修记录已提交，等待复核</small>' +
      '<button class="btn primary" onclick="_rpFinish(\'' + o.id + '\')">复核通过并完成</button></div>';
  } else {
    actions = '<div class="between"><small class="muted">工单已于 ' + esc(o.doneAt || '—') + ' 完成</small>' +
      '<button class="btn" onclick="closeModal()">关闭</button></div>';
  }

  const recordBlock = o.record
    ? '<div><label>维修记录</label><p>' + esc(o.record.measure) +
      (o.record.parts ? ' · 更换配件：' + esc(o.record.parts) : '') +
      '<br /><small class="muted">' + esc(o.record.result) + '</small></p></div>'
    : '';

  modal('工单 ' + o.id, '<div class="stack">' +
    '<div class="between">' +
    '<div><h3 style="margin:0">' + esc(o.type) + '报修</h3>' +
    '<small class="muted">' + esc(o.id) + ' · 报修人 ' + esc(o.by) + ' · ' + esc(o.at) + '</small></div>' +
    '<span class="tag ' + stTag + '">' + esc(o.status) + '</span>' +
    '</div>' +
    '<div>' +
    '<div class="line between"><span class="muted">设备</span><span>' + _rpDevBrief(d) + '</span></div>' +
    '<div class="line between"><span class="muted">设备状态</span>' + devStatus + '</div>' +
    '<div class="line between"><span class="muted">报修人 / 处理人</span><span>林晓</span></div>' +
    '</div>' +
    '<div><label>问题描述</label><p>' + esc(o.desc) + '</p></div>' +
    '<div><label>跟进记录</label>' + logs + '</div>' +
    recordBlock +
    '<div class="line"><small class="muted">维修工单仅记录维护过程，不改变设备状态。</small></div>' +
    actions +
    '<div class="row"><button class="btn" onclick="closeModal();device(' + o.device + ')">查看设备</button></div>' +
    '</div>');
}

/* ===== 页面 ===== */

function _rpRow(o) {
  const d = _rpDev(o.device);
  const cls = o.status === '已完成' ? 'ok' : (o.status === '待复核' ? 'warn' : '');
  return '<button class="line between clickrow" onclick="_rpDetail(\'' + o.id + '\')">' +
    '<div class="row">' +
    '<span>' + icon(o.type === '低电量' ? 'alert' : 'wrench') + '</span>' +
    '<div><strong>' + esc(d ? d.name : '设备 #' + o.device) + '</strong>' +
    '<div class="muted"><small>' + esc(o.id) + ' · ' + esc(o.type) + ' · ' + esc(o.at) + '</small></div></div>' +
    '</div>' +
    '<span class="tag ' + cls + '">' + esc(o.status) + '</span>' +
    '</button>';
}

function repairPage() {
  const counts = {};
  ['待处理', '处理中', '待复核', '已完成'].forEach(s => {
    counts[s] = _repairs.filter(o => o.status === s).length;
  });
  const list = _repairs
    .filter(o => _rpFilter === '全部' || o.status === _rpFilter)
    .slice()
    .sort((a, b) => _rpRank(a.status) - _rpRank(b.status));
  const abnormal = ((typeof devices !== 'undefined' && Array.isArray(devices)) ? devices : [])
    .filter(d => ['故障', '低电量', '离线'].includes(d.status) && !_rpHasActive(d.id));

  const tabs = ['全部', '待处理', '处理中', '待复核', '已完成'].map(s =>
    '<button class="' + (s === _rpFilter ? 'active' : '') + '" onclick="_rpSetFilter(\'' + s + '\')">' +
    s + (s === '全部' ? '' : ' ' + counts[s]) + '</button>'
  ).join('');

  const abnormalHtml = abnormal.length
    ? abnormal.map(d =>
      '<div class="line between"><div><strong>' + esc(d.name) + '</strong>' +
      '<div class="muted"><small>' + esc(d.place) + ' · ' + esc(d.status) + '</small></div></div>' +
      '<button class="btn" onclick="report(' + d.id + ')">转报修</button></div>'
    ).join('')
    : '<div class="line muted"><small>暂无待转报修的异常设备</small></div>';

  return '<div class="stack">' +
    '<div class="between">' +
    '<p class="muted">当前有 ' + activeRepairs() + ' 单维修尚未完成</p>' +
    '<button class="btn primary" onclick="report()">' + icon('plus') + ' 发起报修</button>' +
    '</div>' +
    '<div class="cols">' +
    '<div class="panel stack">' +
    '<div class="between"><h3>维修工单</h3><small class="muted">共 ' + _repairs.length + ' 单</small></div>' +
    '<div class="tabs row">' + tabs + '</div>' +
    (list.length ? list.map(_rpRow).join('') : '<div class="line muted">该状态下暂无工单</div>') +
    '</div>' +
    '<div class="stack">' +
    '<div class="panel stack">' +
    '<h3>异常设备转报修</h3>' +
    '<small class="muted">故障、低电量或离线设备可直接转维修工单</small>' +
    abnormalHtml +
    '</div>' +
    '</div>' +
    '</div>' +
    '</div>';
}
