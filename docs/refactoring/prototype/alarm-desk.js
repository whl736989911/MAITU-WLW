/* Management alarm workbench, silent alert modal and local notification history.
   All data is fictional and local to this prototype: no audio, network, real device or notification send. */
const AlarmDesk = (() => {
  'use strict';

  const GROUP_GAP = 5;       // 007-6 default adjacent-report merge interval (minutes)
  const REMIND = 10;         // 007-6 / 031-3 default unreviewed repeat reminder interval
  const REVIEW_MIN = 30;     // 007-6 default review validity
  const BASE_MIN = 485;      // 06-01 08:05, aligned with the frozen demo snapshot
  const SEED_ID = 'seed', SEED_DEVICE = 'W-0427', SEED_AREA = 0, SEED_POINT = 'west';
  const SEED_ADDRESS = '61 幢 2 单元 · 西侧楼道';
  const CONCLUSIONS = conclusions;
  const TABS = [['pending', '待复核'], ['ongoing', '持续报警'], ['all', '全部报警']];

  let clockMin = BASE_MIN;
  const filters = { tab: 'pending', term: '', time: 'all' };
  let deskSelected = null, demoMsg = '', demoDevice = '';
  const modal = {
    open: false, list: [], selected: null, drafts: new Map(), newIds: new Set(),
    flash: '', pendingOpen: null, dialog: null
  };

  const esc = value => escapeHtml(value ?? '');
  const stateObj = () => state;
  const installedNow = installed;
  const scopeHas = area => scope.has(area);
  const scopeLabel = scopeText;
  const areaTextFor = areaName;
  const seedArea = () => areaName(oldDetector);

  function formatTime(total) {
    const m = Math.max(0, Math.round(Number(total) || 0));
    const day = Math.floor(m / 1440);
    const date = day === 0 ? '06-01' : '06-' + String(1 + day).padStart(2, '0');
    return date + ' ' + String(Math.floor((m % 1440) / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }

  /* ---------- persisted fire groups (state.fires) ---------- */
  const fires = () => state.fires || [];
  function reportLast(g) { return g.reports.at(-1).timeMin; }
  function latestForDevice(list, deviceId) {
    let best = null;
    for (const g of list) {
      if (g.deviceId !== deviceId) continue;
      if (!best || reportLast(g) >= reportLast(best)) best = g;
    }
    return best;
  }
  /* ---------- derived views ---------- */
  function withDerived(g) {
    const firstMin = g.reports[0].timeMin;
    const lastMin = reportLast(g);
    const first = g.reports[0].time;
    const last = g.reports[g.reports.length - 1].time;
    const latestReview = g.reviews.length ? g.reviews[g.reviews.length - 1] : null;
    if (g.seed) {
      const reviewed = Boolean(stateObj().review);
      return {
        ...g, firstMin, lastMin, first, last, count: g.reports.length, latestReview,
        activeReview: reviewed ? latestReview : null, reviewValid: reviewed, reviewed,
        pending: !reviewed, reviewExpired: false, reviewValidUntil: null
      };
    }
    const reviewValid = Boolean(latestReview && lastMin < latestReview.timeMin + REVIEW_MIN);
    return {
      ...g, firstMin, lastMin, first, last, count: g.reports.length, latestReview,
      activeReview: reviewValid ? latestReview : null, reviewValid, reviewed: reviewValid,
      pending: !reviewValid,
      reviewExpired: Boolean(latestReview && !reviewValid),
      reviewValidUntil: reviewValid ? formatTime(latestReview.timeMin + REVIEW_MIN) : null
    };
  }
  function seedGroupRaw() {
    const st = stateObj();
    const reviewed = Boolean(st.review);
    const reviews = reviewed ? [{
      conclusion: st.review,
      remark: typeof st.remark === 'string' ? st.remark : '',
      reviewer: st.reviewer || '物业值班',
      time: formatTime(st.reviewMin),
      timeMin: st.reviewMin,
      seed: true
    }] : [];
    return {
      id: SEED_ID, seed: true, deviceId: SEED_DEVICE, area: SEED_AREA, point: SEED_POINT,
      address: SEED_ADDRESS, areaText: seedArea(), type: '旧烟感', model: 'YW-01',
      reports: [{ time: '06-01 08:00', timeMin: 480 }], reviews, recovered: false,
      recoveredAt: null, recoveredMin: null, lastNoticeMin: null, lastNotice: null, notices: []
    };
  }
  function compareGroups(a, b) {
    return b.lastMin - a.lastMin || b.firstMin - a.firstMin ||
      (a.seed ? -1 : b.seed ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  function scopedGroups() {
    const groups = [withDerived(seedGroupRaw()), ...fires().map(withDerived)]
      .filter(g => scopeHas(g.area)).sort(compareGroups);
    // 缺少恢复消息不是持续报警证据。只看该设备最近一组复核后的有效火警。
    const seen = new Set();
    for (const g of groups) {
      g.ongoing = !seen.has(g.deviceId) && g.reviewed && !g.recovered && g.lastMin > g.activeReview.timeMin;
      seen.add(g.deviceId);
    }
    return groups;
  }

  /* ---------- simulation clock and reset detection ---------- */
  function resetLocal() {
    clockMin = BASE_MIN;
    filters.tab = 'pending'; filters.term = ''; filters.time = 'all';
    deskSelected = null; demoMsg = ''; demoDevice = '';
    modal.open = false; modal.list = []; modal.selected = null; modal.drafts.clear();
    modal.newIds.clear(); modal.flash = ''; modal.pendingOpen = null;
  }
  function ensureInit() {
    clockMin = state.clockMin || BASE_MIN;
  }

  /* ---------- data exports ---------- */
  function historyForGroup(g) {
    const base = { deviceId: g.deviceId, area: g.area, point: g.point, groupId: g.id };
    const items = [];
    if (g.seed) {
      items.push({ ...base, time: g.first, timeMin: g.firstMin, kind: 'report',
        text: esc(g.deviceId) + ' 原始火警上报（首次）· 事发点 ' + g.areaText });
      if (g.latestReview) {
        const r = g.latestReview;
        items.push({ ...base, time: r.time, timeMin: r.timeMin, kind: 'review',
          text: '复核结论：' + esc(r.conclusion) + (r.remark ? ' · 备注：' + esc(r.remark) : '') +
            ' · 复核人：' + esc(r.reviewer) });
      }
      return items.sort((a, b) => b.timeMin - a.timeMin);
    }
    g.reports.forEach((r, i) => items.push({ ...base, time: r.time, timeMin: r.timeMin,
      kind: i === 0 ? 'report' : 'repeat',
      text: esc(g.deviceId) + ' 原始火警上报' + (i === 0 ? '（首次）' : '（同组第 ' + (i + 1) + ' 次）') +
        ' · 上报点快照 ' + g.areaText }));
    if (g.recovered) items.push({ ...base, time: g.recoveredAt || formatTime(g.recoveredMin || g.lastMin),
      timeMin: g.recoveredMin == null ? g.lastMin : g.recoveredMin, kind: 'recovery',
      text: esc(g.deviceId) + ' 收到可靠恢复信号，结束本次归并；未复核仍需复核' });
    g.reviews.forEach(r => items.push({ ...base, time: r.time, timeMin: r.timeMin, kind: 'review',
      text: '复核结论：' + esc(r.conclusion) + (r.remark ? ' · 备注：' + esc(r.remark) : '') +
        ' · 复核人：' + esc(r.reviewer) }));
    return items.sort((a, b) => b.timeMin - a.timeMin);
  }
  function history() {
    ensureInit();
    const out = [];
    for (const g of scopedGroups()) out.push(...historyForGroup(g));
    return out.sort((a, b) => b.timeMin - a.timeMin || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  }
  function pending() {
    ensureInit();
    return scopedGroups().filter(g => g.pending).length;
  }

  /* ---------- review, simulation and persistence actions ---------- */
  function validateReview(conclusion, remark) {
    if (!CONCLUSIONS.includes(conclusion)) return '请选择有效的复核结论。';
    const text = String(remark == null ? '' : remark).trim();
    if (text.length > 160) return '备注不能超过 160 字。';
    if (conclusion === '其他' && !text) return '结论为「其他」时必须填写备注，说明具体原因。';
    return '';
  }
  function flashAndRemember(message) {
    demoMsg = message || '';
    if (modal.open) modal.flash = demoMsg;
  }
  function note(message) {
    flashAndRemember(message);
    const el = document.getElementById('ad-demo-msg');
    if (el) el.textContent = demoMsg;
    if (modal.open) renderModal();
  }
  function requestPopup(id, message, isNew) {
    modal.flash = message;
    if (modal.open) {
      if (!modal.list.includes(id)) modal.list.push(id);
      if (isNew) modal.newIds.add(id);
      // 031-4: never steal the current selection or overwrite a review draft.
    } else {
      modal.pendingOpen = { id, message, isNew: Boolean(isNew) };
    }
  }
  function simBlockReason(deviceId) {
    if (deviceId === SEED_DEVICE) return '种子报警组仅保留 06-01 08:00 原始 1 条上报，不模拟追加；请选择其他在线设备演示。';
    const d = installedNow().find(x => x.id === deviceId);
    if (!d) return deviceId + ' 已不在用（可能已归档或拆下），不能模拟设备上报；原记录和快照仍保留。';
    if (d.type === '网关') return deviceId + ' 为网关，无独立烟感火警上报，不能模拟。';
    if (d.status !== '在线') return deviceId + ' 当前状态为「' + d.status + '」，不能模拟实时火警上报。';
    const list = fires();
    if (list.some(g => g.deviceId === deviceId && (g.area !== d.area || g.point !== d.point))) {
      return deviceId + ' 的安装点发生过变更；按原型约定不模拟迁点后的新上报，原报警组保留上报时安装点快照。';
    }
    return '';
  }
  function eligibleDevices() {
    const list = fires();
    const latest = new Map();
    for (const g of list) {
      const cur = latest.get(g.deviceId);
      if (!cur || reportLast(g) >= reportLast(cur)) latest.set(g.deviceId, g);
    }
    return installedNow().filter(d => {
      if (d.id === SEED_DEVICE || !scopeHas(d.area)) return false;
      if (d.type === '网关' || d.status !== '在线') return false;
      const lg = latest.get(d.id);
      if (lg && !lg.recovered) return false; // other-device button creates a new group; repeats use the group actions
      if (list.some(g => g.deviceId === d.id && (g.area !== d.area || g.point !== d.point))) return false;
      return true;
    });
  }
  function nextFireId(list, deviceId, timeMin) {
    const base = 'fire-' + deviceId + '-' + timeMin;
    let id = base, n = 1;
    while (list.some(g => g.id === id)) { n += 1; id = base + '-' + n; }
    return id;
  }
  function appendReportToGroup(g, timeMin) {
    const prevLast = reportLast(g);
    const lastReview = g.reviews.length ? g.reviews[g.reviews.length - 1] : null;
    const expiry = lastReview ? lastReview.timeMin + REVIEW_MIN : null;
    const reviewedBefore = Boolean(lastReview && prevLast < expiry);
    const t = formatTime(timeMin);
    g.reports.push({ time: t, timeMin });
    let kind, decision, popup = '未弹出', triggered = false, message;
    if (reviewedBefore && timeMin < expiry) {
      kind = 'suppressed-review';
      decision = '复核有效期内（有效至 ' + formatTime(expiry) + '），同组新上报照常记录，不重复弹窗';
      message = t + ' ' + g.deviceId + ' 同组上报已记录：复核有效期内（至 ' + formatTime(expiry) + '），不重复弹窗。';
    } else if (reviewedBefore) {
      kind = 'expired'; triggered = true; popup = '本机合成弹窗已触发';
      decision = '上轮复核有效期至 ' + formatTime(expiry) + '；到期后首次同组新上报立即重新进入待复核并提醒，不受上轮提醒间隔限制';
      message = t + ' ' + g.deviceId + ' 同组上报：复核已到期，立即重新提醒并要求再次复核（静音合成弹窗）。';
    } else {
      const baseMin = g.lastNoticeMin == null ? g.reports[0].timeMin : g.lastNoticeMin;
      const elapsed = Math.max(0, timeMin - baseMin);
      if (elapsed >= REMIND) {
        kind = 'repeat'; triggered = true; popup = '本机合成弹窗已触发（同一弹窗内更新）';
        decision = '距上轮提醒 ' + Math.floor(elapsed) + ' 分钟（≥ ' + REMIND + ' 分钟），且收到同组新的有效火警，触发下一轮重复提醒';
        message = t + ' ' + g.deviceId + ' 同组上报：距上轮提醒 ' + Math.floor(elapsed) + ' 分钟，触发重复弹窗提醒（静音合成）。';
      } else {
        kind = 'suppressed-interval';
        decision = '距上轮提醒 ' + Math.floor(elapsed) + ' 分钟（< ' + REMIND + ' 分钟），同组新上报只记录，不重复弹窗';
        message = t + ' ' + g.deviceId + ' 同组上报：距上轮提醒 ' + Math.floor(elapsed) + ' 分钟（未满 ' + REMIND + ' 分钟），仅记录，不弹窗。';
      }
    }
    g.notices.push({ kind, time: t, timeMin, result: triggered ? 'triggered' : 'suppressed', decision, popup });
    if (triggered) { g.lastNoticeMin = timeMin; g.lastNotice = t; }
    return { triggered, message, kind };
  }
  function recordFire(deviceId, timeMin) {
    ensureInit();
    const block = simBlockReason(deviceId);
    if (block) return { error: block };
    const d = installedNow().find(x => x.id === deviceId);
    if (!d) return { error: '设备不在用，无法模拟上报。' };
    const list = fires();
    const latest = latestForDevice(list, deviceId);
    let when = Math.round(timeMin);
    let isNew = false, reason = '';
    if (latest) {
      const last = reportLast(latest);
      const gap = when - last;
      if (!latest.recovered && gap >= 0 && gap <= GROUP_GAP) {
        reason = '相邻间隔 ' + gap + ' 分钟（≤ ' + GROUP_GAP + ' 分钟），并入同一组';
      } else {
        isNew = true;
        if (latest.recovered) reason = '可靠恢复后再次收到有效火警，另起一组';
        else if (gap > GROUP_GAP) reason = '距上次上报 ' + gap + ' 分钟，超过 ' + GROUP_GAP + ' 分钟归并边界，另起一组';
        else reason = '与上次上报时间不连续，另起一组';
        if (when <= last) when = last + 1;
      }
    } else {
      isNew = true;
      reason = '首次收到有效火警，新建一组';
    }
    const t = formatTime(when);
    let message;
    if (isNew) {
      const id = nextFireId(list, d.id, when);
      const g = {
        id, deviceId: d.id, area: d.area, point: d.point, address: d.address,
        areaText: areaTextFor(d), type: d.type || '', model: d.model || '',
        reports: [{ time: t, timeMin: when }], reviews: [], recovered: false,
        recoveredAt: null, recoveredMin: null, lastNoticeMin: when, lastNotice: t,
        notices: [{
          kind: 'new-group', time: t, timeMin: when, result: 'triggered',
          decision: reason + '；新组独立触发首轮提醒并需重新复核，不受其他组复核状态或提醒间隔限制',
          popup: '本机合成弹窗已触发'
        }]
      };
      list.push(g);
      message = t + ' ' + d.id + ' 新报警组已上报：' + reason + '；本机弹窗已触发（静音合成）。';
      clockMin = Math.max(clockMin, when);
      flashAndRemember(message);
      requestPopup(id, message, true);
    } else {
      const g = latest;
      const result = appendReportToGroup(g, when);
      message = result.message;
      clockMin = Math.max(clockMin, when);
      flashAndRemember(message);
      if (result.triggered) requestPopup(g.id, message, false);
    }
    save({ fires: list });
    return { ok: true, message };
  }
  function recoverGroup(id) {
    ensureInit();
    const list = fires();
    const rec = list.find(g => g.id === id);
    if (!rec) return { error: '该报警组已不存在。' };
    const latest = latestForDevice(list, rec.deviceId);
    if (!latest || latest.id !== rec.id) return { error: '仅该设备最新的报警组可模拟可靠恢复。' };
    if (latest.recovered) return { error: '该组已记录可靠恢复信号。' };
    const when = Math.max(clockMin, reportLast(latest));
    const t = formatTime(when);
    latest.recovered = true;
    latest.recoveredAt = t;
    latest.recoveredMin = when;
    latest.notices.push({
      kind: 'recovery', time: t, timeMin: when, result: 'recorded',
      decision: '收到可靠恢复信号，结束本次归并；恢复信号不等于复核，未复核的警情仍待复核',
      popup: '—'
    });
    clockMin = Math.max(clockMin, when);
    const message = t + ' ' + latest.deviceId + ' 已记录可靠恢复：本组结束归并，待复核不因恢复自动清除；之后新的有效上报另起一组。';
    flashAndRemember(message);
    save({ fires: list });
    return { ok: true, message };
  }
  function submitReview(id, conclusion, remark) {
    ensureInit();
    const clean = String(remark == null ? '' : remark).trim();
    const problem = validateReview(conclusion, clean);
    if (problem) return problem;
    if (id === SEED_ID) {
      const g = scopedGroups().find(x => x.id === SEED_ID);
      if (!g) return '当前范围不含该种子报警组。';
      if (!g.pending) return '该组已复核；更正需单独的更正权限。';
      // Shared with the property duty demo. save() stamps reviewMin and clockMin.
      modal.drafts.delete(id);
      modal.flash = g.deviceId + ' 复核已保存（' + conclusion + '），与物业值班共用结果。';
      save({ review: conclusion, remark: clean, beforeSwap: !stateObj().swap, reviewer: '管理端' });
      return '';
    }
    const list = fires();
    const rec = list.find(g => g.id === id);
    if (!rec) return '该报警组已不存在。';
    const view = withDerived(rec);
    if (!view.pending) return '该组已复核；更正需单独的更正权限。';
    const when = clockMin + 1;
    const t = formatTime(when);
    rec.reviews.push({ conclusion, remark: clean, reviewer: '管理端', time: t, timeMin: when });
    rec.notices.push({
      kind: 'review', time: t, timeMin: when, result: 'recorded',
      decision: '复核已保存（' + conclusion + '）；有效期内暂停同组重复提醒，其他终端同步显示复核结果',
      popup: '—'
    });
    clockMin = when;
    modal.drafts.delete(id);
    modal.flash = rec.deviceId + ' 复核已保存（' + conclusion + '）；有效期内同组上报继续记录。';
    save({ fires: list });
    return '';
  }
  function actNewFire(deviceId) {
    ensureInit();
    const res = recordFire(deviceId, clockMin + 3);
    if (res.error) note(res.error);
  }
  function act(action, id) {
    ensureInit();
    if (action === 'open') { return open(id); }
    if (action === 'duty') {
      if (id !== SEED_ID) return;
      closeDialog();
      modal.flash = '';
      if (typeof openView === 'function') openView('duty');
      else location.hash = 'duty';
      return;
    }
    const list = fires();
    const rec = list.find(g => g.id === id);
    if (!rec) { note('该报警组已不存在或已重置。'); return; }
    const latest = latestForDevice(list, rec.deviceId);
    if (action === 'recover') {
      if (!latest || latest.id !== rec.id) { note('仅该设备最新的报警组可模拟可靠恢复。'); return; }
      const res = recoverGroup(id);
      if (res.error) note(res.error);
      return;
    }
    if (action === 'repeat' || action === 'gap' || action === 'renew') {
      if (!latest || latest.id !== rec.id) { note('该设备已有更新的报警组；请在该新组上演示。'); return; }
      if (action !== 'renew' && rec.recovered) { note('本组已记录可靠恢复；请用「恢复后再次上报」另起新组。'); return; }
      if (action === 'renew' && !rec.recovered) { note('本组尚未记录可靠恢复；可先模拟可靠恢复，或使用同组重复上报。'); return; }
      const last = reportLast(rec);
      let when;
      if (action === 'repeat') when = Math.max(clockMin, last + 3);
      else if (action === 'gap') when = Math.max(clockMin, last) + 6;
      else when = clockMin + 3;
      const res = recordFire(rec.deviceId, when);
      if (res.error) note(res.error);
    }
  }

  /* ---------- silent alarm modal (031-3/031-4/031-5, 063) ---------- */
  function closeDialog() {
    modal.open = false;
    modal.pendingOpen = null;
    const dlg = modal.dialog;
    if (dlg?.open) dlg.close();
  }
  function ensureDialog() {
    if (modal.dialog && modal.dialog.isConnected) return modal.dialog;
    const dlg = document.createElement('dialog');
    dlg.id = 'alarmDialog';
    dlg.className = 'ad-modal';
    dlg.setAttribute('aria-labelledby', 'adModalTitle');
    dlg.innerHTML = '<div id="adModalRoot" class="ad-modal-shell"></div>';
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => { modal.open = false; });
    dlg.addEventListener('click', onModalClick);
    dlg.addEventListener('submit', onModalSubmit);
    dlg.addEventListener('change', onModalChange);
    dlg.addEventListener('input', onModalInput);
    modal.dialog = dlg;
    return dlg;
  }
  function orderModalList(ids, byId) {
    const unique = [...new Set(ids)].filter(id => byId.has(id));
    unique.sort((a, b) => {
      const ga = byId.get(a), gb = byId.get(b);
      if (ga.pending !== gb.pending) return ga.pending ? -1 : 1;
      return gb.lastMin - ga.lastMin || (a < b ? -1 : a > b ? 1 : 0);
    });
    return unique;
  }
  function open(id) {
    ensureInit();
    const all = scopedGroups();
    const pendingGroups = all.filter(g => g.pending);
    if (!pendingGroups.length) {
      const notice = document.getElementById('notice');
      if (notice) notice.textContent = '当前范围内没有待复核警情。';
      return false;
    }
    const dlg = ensureDialog();
    if (modal.open) {
      for (const g of pendingGroups) if (!modal.list.includes(g.id)) modal.list.push(g.id);
      if (id && modal.list.includes(id)) modal.selected = id;
      if (!modal.selected || !modal.list.includes(modal.selected)) {
        modal.selected = (id && modal.list.includes(id)) ? id : pendingGroups[0].id;
      }
    } else {
      modal.list = pendingGroups.map(g => g.id);
      modal.selected = (id && modal.list.includes(id)) ? id : pendingGroups[0].id;
      modal.newIds.clear();
      modal.flash = '';
      modal.open = true;
    }
    renderModal();
    if (!dlg.open) dlg.showModal();
    return true;
  }
  function currentDraft() {
    const id = modal.selected;
    let draft = modal.drafts.get(id);
    if (!draft) { draft = { conclusion: '', remark: '' }; modal.drafts.set(id, draft); }
    return draft;
  }
  function syncRemarkUi(form) {
    const other = form.elements.conclusion.value === '其他';
    form.elements.remark.required = other;
    $('ad-review-remark-hint').textContent = other ? '必填，请说明原因' : '选填';
  }
  function restoreDraft(form, id) {
    const draft = modal.drafts.get(id) || { conclusion: '', remark: '' };
    form.elements.conclusion.value = draft.conclusion;
    form.elements.remark.value = draft.remark;
    syncRemarkUi(form);
  }
  function onModalChange(e) {
    const target = e.target;
    if (target.id === 'ad-modal-device') { demoDevice = target.value; return; }
    if (target.name === 'conclusion') {
      currentDraft().conclusion = target.value;
      syncRemarkUi(target.form);
      $('ad-review-error').textContent = '';
    }
  }
  function onModalInput(e) {
    const target = e.target;
    if (target.id === 'ad-review-remark') {
      const draft = currentDraft();
      draft.remark = target.value;
      const error = target.closest('form')?.querySelector('#ad-review-error');
      if (error) error.textContent = '';
    }
  }
  function onModalSubmit(e) {
    if (e.target.id !== 'ad-review-form') return;
    e.preventDefault();
    const form = e.target;
    const textarea = form.elements.remark;
    const error = $('ad-review-error');
    const conclusion = form.elements.conclusion.value;
    const remark = textarea.value;
    const problem = validateReview(conclusion, remark);
    if (problem) {
      if (error) error.textContent = problem;
      if (conclusion === '其他' && textarea && !String(remark).trim()) textarea.focus();
      else form.elements.conclusion[0].focus();
      return;
    }
    if (error) error.textContent = '';
    const res = submitReview(modal.selected, conclusion, remark);
    if (res && error) {
      error.textContent = res;
      if (res.indexOf('已复核') >= 0) renderModal();
    }
  }
  function onModalClick(e) {
    const target = e.target;
    if (target.closest('[data-ad-modal-close]')) { closeDialog(); return; }
    const groupBtn = target.closest('[data-ad-modal-group]');
    if (groupBtn) {
      const id = groupBtn.dataset.adModalGroup;
      if (modal.list.includes(id)) {
        modal.selected = id;
        modal.newIds.delete(id);
        modal.flash = '';
        renderModal();
      }
      return;
    }
    const actBtn = target.closest('[data-ad-action]');
    if (actBtn) { act(actBtn.dataset.adAction, actBtn.dataset.adGroup); return; }
    if (target.closest('[data-ad-modal-new-fire]')) {
      const select = document.getElementById('ad-modal-device');
      demoDevice = select ? select.value : demoDevice;
      if (!demoDevice) { note('当前范围内没有可模拟的其他在线设备。'); return; }
      actNewFire(demoDevice);
    }
  }
  function renderModal() {
    ensureInit();
    const dlg = ensureDialog();
    const root = dlg.querySelector('#adModalRoot');
    if (!root) return;
    const all = scopedGroups();
    const byId = new Map(all.map(g => [g.id, g]));
    modal.list = orderModalList(modal.list.filter(id => byId.has(id)), byId);
    for (const g of all) if (g.pending && !modal.list.includes(g.id)) modal.list.push(g.id);
    modal.list = orderModalList(modal.list, byId);
    if (!modal.list.length) { root.innerHTML = ''; dlg.classList.remove('two'); return; }
    if (!modal.selected || !modal.list.includes(modal.selected)) {
      modal.selected = modal.list.find(id => byId.get(id).pending) || modal.list[0];
    }
    const two = modal.list.length > 1;
    dlg.classList.toggle('two', two);
    const selected = byId.get(modal.selected);
    const pendingCount = all.filter(g => g.pending).length;
    const listHtml = modal.list.map(id => {
      const g = byId.get(id);
      const state = g.pending
        ? '<span class="ad-tag ad-tag--alarm">待复核</span>'
        : '<span class="ad-tag ad-tag--ok">已复核' + (g.activeReview ? ' · ' + esc(g.activeReview.conclusion) : '') + '</span>';
      const fresh = g.pending && modal.newIds.has(id) ? '<span class="ad-tag ad-tag--new">新加入</span>' : '';
      return `<button type="button" class="ad-group ${g.pending ? 'is-pending' : ''}" data-ad-modal-group="${esc(g.id)}" aria-current="${g.id === modal.selected}">
        <span class="ad-group-top"><b>${esc(g.deviceId)}</b><span class="ad-badges">${fresh}${state}</span></span>
        <span class="ad-group-loc">${g.areaText}</span>
        <span class="ad-group-meta">最近 ${g.last} · 累计 ${g.count} 次${g.recovered ? ' · 已恢复' : ''}</span>
      </button>`;
    }).join('');
    const demoOptions = eligibleDevices();
    const editing = dlg.open && document.activeElement?.id === 'ad-review-remark' &&
      root.querySelector('#ad-review-form')?.dataset.group === selected.id;
    const caret = editing && [document.activeElement.selectionStart,document.activeElement.selectionEnd];
    root.innerHTML = `<div class="ad-modal-head">
      <div>
        <h2 id="adModalTitle">待复核火警 <b id="adModalCount">${pendingCount}</b> 组</h2>
        <p class="ad-modal-sub">${esc(scopeLabel())} · 静音演示</p>
      </div>
      <button type="button" class="ad-btn ad-btn--small" id="adModalClose" data-ad-modal-close>关闭弹窗</button>
    </div>
    <div class="ad-modal-body">
      <aside class="ad-modal-list" aria-label="弹窗内报警组">
        <div class="ad-list-head"><span>报警组列表</span><small>待复核 ${pendingCount} 组</small></div>
        ${listHtml}
      </aside>
      <section class="ad-modal-detail" id="ad-modal-detail" aria-label="当前选中报警组">
        ${modalDetailHtml(selected)}
      </section>
    </div>
    <div class="ad-modal-foot">
      <p class="ad-flash" id="ad-modal-msg" role="status">${esc(modal.flash || '关闭弹窗不移除待办。')}</p>
      <details class="ad-sim"><summary>模拟其他设备上报</summary><div class="ad-modal-demo">
        ${demoSelectHtml('ad-modal-device')}
        <button type="button" class="ad-btn primary" id="ad-modal-new-fire" data-ad-modal-new-fire ${demoOptions.length ? '' : 'disabled'}>新火警</button>
      </div></details>
    </div>`;
    const form = root.querySelector('#ad-review-form');
    if (form) {
      restoreDraft(form, modal.selected);
      if(editing){
        form.elements.remark.focus();
        form.elements.remark.setSelectionRange(...caret);
      }
    }
  }
  function sync() {
    ensureInit();
    const dlg = ensureDialog();
    const all = scopedGroups();
    const byId = new Map(all.map(g => [g.id, g]));
    if (modal.open) {
      modal.list = modal.list.filter(id => byId.has(id));
      for (const g of all) if (g.pending && !modal.list.includes(g.id)) modal.list.push(g.id);
    }
    const req = modal.pendingOpen;
    if (req) {
      modal.pendingOpen = null;
      const target = byId.get(req.id);
      if (target && target.pending) {
        if (!modal.open) {
          modal.open = true;
          modal.list = all.filter(g => g.pending).map(g => g.id);
          if (!modal.list.includes(req.id)) modal.list.unshift(req.id);
          modal.selected = req.id;
          modal.newIds.clear();
          if (req.isNew) modal.newIds.add(req.id);
          modal.flash = req.message || '';
        } else {
          if (!modal.list.includes(req.id)) modal.list.push(req.id);
          if (req.isNew) modal.newIds.add(req.id);
          if (!modal.selected || !byId.has(modal.selected)) {
            modal.selected = modal.list.includes(req.id) ? req.id :
              (modal.list.find(id => byId.get(id).pending) || null);
          }
          if (req.message) modal.flash = req.message;
        }
      }
    }
    if (modal.open) {
      modal.list = orderModalList(modal.list, byId);
      if (!modal.list.length) {
        modal.open = false; modal.flash = '';
        if (dlg.open) dlg.close();
        return;
      }
      if (!modal.selected || !modal.list.includes(modal.selected)) {
        modal.selected = modal.list.find(id => byId.get(id).pending) || modal.list[0];
      }
      renderModal();
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }

  /* ---------- alarm list and detail markup ---------- */
  function groupBadges(g) {
    let out = '';
    if (g.pending) out += '<span class="ad-tag ad-tag--alarm">待复核</span>';
    else if (g.reviewed) out += '<span class="ad-tag ad-tag--ok">已复核 · ' + esc(g.activeReview.conclusion) + '</span>';
    if (!g.pending && !g.recovered) out += '<span class="ad-tag ad-tag--warn">未收到可靠恢复</span>';
    if (g.reviewExpired) out += '<span class="ad-tag ad-tag--warn">上轮复核已到期</span>';
    if (g.recovered) out += '<span class="ad-tag ad-tag--ok">已可靠恢复</span>';
    if (g.ongoing) out += '<span class="ad-tag ad-tag--alarm">复核后再次上报</span>';
    return out;
  }
  function detailHeadHtml(g) {
    return `<div class="ad-detail-head">
      <div>
        <p class="ad-kicker">${g.seed ? '物业交接警情' : '报警组 · ' + esc(g.id)}</p>
        <h2>${esc(g.deviceId)}<span class="ad-detail-loc">${g.areaText}</span></h2>
      </div>
      <div class="ad-badges">${groupBadges(g)}</div>
    </div>`;
  }
  function metaHtml(g) {
    const reviewText = g.pending
      ? (g.reviewExpired ? '待复核 · 上轮复核已到期' : '待复核')
      : '已复核 · ' + g.activeReview.conclusion + (g.reviewValidUntil ? '（有效至 ' + g.reviewValidUntil + '）' : '');
    const recoveryText = g.recovered
      ? '已可靠恢复' + (g.recoveredAt ? ' · ' + g.recoveredAt : '')
      : '未收到可靠恢复信号';
    return `<div class="ad-meta">
      <div><span>首次报警</span><b>${g.first}</b></div>
      <div><span>最近报警</span><b>${g.last}</b></div>
      <div><span>累计上报</span><b>${g.count} 条</b></div>
      <div><span>复核状态</span><b>${esc(reviewText)}</b></div>
      <div><span>恢复信号</span><b>${esc(recoveryText)}</b></div>
    </div>`;
  }
  function snapshotNote(g) {
    let extra;
    if (g.seed) {
      extra = '仅保留 06-01 08:00 原始 1 条上报；不追加重复上报。待复核状态只由复核结果决定，与物业值班共用复核。';
    } else {
      const cur = installedNow().find(d => d.id === g.deviceId);
      const moved = !cur || cur.area !== g.area || cur.point !== g.point;
      extra = moved
        ? '设备后续已变更安装点或不在用；本组保留上报时的安装点快照，不随设备当前位置改写。'
        : '设备后续迁点不改变本组上报时快照。';
    }
    return `<p class="ad-note"><strong>事发安装点快照：</strong>${g.areaText}<br><small class="ad-muted">${esc(extra)}</small></p>`;
  }
  function seedHandoverHtml() {
    const st = stateObj();
    if (!st.swap) return '';
    return `<p class="ad-note ad-note--warn">换机交接：W-0427 当次归档，本单位备机 ${esc(st.swap.id)} 接替` +
      (st.swap.reason ? ' · 原因：' + esc(st.swap.reason) : '') +
      (st.swap.note ? ' · 备注：' + esc(st.swap.note) : '') +
      '。换机不关闭旧警情，原始警报仍归原西侧楼道安装点。</p>';
  }
  function reviewFormHtml(g) {
    const expired = g.reviewExpired
      ? '<p class="ad-note ad-note--warn">上轮复核已因有效期届满后的新上报失效；此前结论与备注保留在复核记录中，本次须重新复核。</p>'
      : '';
    return `${expired}<form id="ad-review-form" data-group="${esc(g.id)}" class="ad-form" novalidate>
      <fieldset class="ad-choices"><legend>复核结论</legend>
        <div>${CONCLUSIONS.map(c=>`<label><input type="radio" name="conclusion" value="${esc(c)}" required>${esc(c)}</label>`).join('')}</div>
      </fieldset>
      <label for="ad-review-remark"><span>备注 <small id="ad-review-remark-hint">选填</small></span>
        <textarea id="ad-review-remark" name="remark" rows="2" maxlength="160"></textarea>
      </label>
      <p class="ad-form-error" id="ad-review-error" role="alert"></p>
      <div class="ad-form-actions">
        <button type="submit" class="ad-btn primary" id="ad-review-submit">提交复核</button>
          <small>仅复核本组，不代表设备恢复。${g.seed ? '结果与物业值班同步。' : ''}</small>
      </div>
    </form>`;
  }
  function reviewResultHtml(g) {
    const r = g.activeReview;
    if (!r) return '';
    const tag = g.seed ? '与物业共用' : '当前有效';
    const hint = g.seed
      ? '交接警情与物业值班共用复核结果。'
      : '有效期内同组新上报照常记录、不重复弹窗；到期本身不提醒，到期后首次新的有效上报才立即重新提醒并要求再次复核。';
    return `<section class="ad-section">
      <div class="ad-sec-head"><h3>复核结果</h3><span class="ad-tag ad-tag--ok">${tag}</span></div>
      <div class="ad-result">
        <p><strong>${esc(r.conclusion)}</strong> <span class="ad-muted">复核人：${esc(r.reviewer)} · 时间：${r.time}${g.reviewValidUntil ? ' · 有效至 ' + g.reviewValidUntil : ''}</span></p>
        ${r.remark ? `<p class="ad-review-remark">${esc(r.remark)}</p>` : '<p class="ad-review-remark ad-muted">未填写备注</p>'}
        <p class="ad-hint">${esc(hint)}${g.recovered ? ' 已收到可靠恢复信号。' : ''}</p>
      </div>
    </section>`;
  }
  function reportsHtml(g) {
    return `<section class="ad-section">
      <div class="ad-sec-head"><h3>原始上报记录</h3><small>${g.count} 条 · 逐条保留，按组展示</small></div>
      <ol class="ad-reports">${g.reports.map((r, i) => `<li>
        <time>${r.time}</time>
        <span>#${i + 1} · ${i === 0 ? '首次' : '同组再次'}上报 · ${esc(g.deviceId)} · 原始火警记录（演示）</span>
        <small>${g.areaText} · ${esc(g.type || '烟感')}${g.model ? ' / ' + esc(g.model) : ''}</small>
      </li>`).join('')}</ol>
    </section>`;
  }
  function reviewsHtml(g) {
    if (!g.reviews.length) {
      return `<section class="ad-section"><div class="ad-sec-head"><h3>复核记录</h3><small>尚未复核</small></div><p class="ad-muted">本组仍待复核。</p></section>`;
    }
    return `<section class="ad-section">
      <div class="ad-sec-head"><h3>复核记录</h3><small>保留历次提交 · 共 ${g.reviews.length} 条</small></div>
      <ol class="ad-reviews">${g.reviews.map((r, idx) => {
        const last = idx === g.reviews.length - 1;
        let tag = '<span class="ad-tag ad-tag--ghost">历史</span>';
        if (last) {
          if (g.seed) tag = '<span class="ad-tag ad-tag--ok">与物业共用</span>';
          else if (g.reviewValid) tag = '<span class="ad-tag ad-tag--ok">当前有效</span>';
          else tag = '<span class="ad-tag ad-tag--warn">已到期</span>';
        }
        return `<li>
          <div class="ad-review-head"><strong>${esc(r.conclusion)}</strong>${tag}<time>${r.time}</time><span class="ad-review-meta">复核人：${esc(r.reviewer)}</span></div>
          ${r.remark ? `<p class="ad-review-remark">${esc(r.remark)}</p>` : '<p class="ad-review-remark ad-muted">未填写备注</p>'}
        </li>`;
      }).join('')}</ol>
    </section>`;
  }
  function simActionsHtml(g) {
    const title = '<h3>原型演示操作</h3>';
    if (g.seed) {
      return '';
    }
    const latest = latestForDevice(fires(), g.deviceId);
    if (!latest || latest.id !== g.id) {
      return `<section class="ad-section">${title}<p class="ad-blocked">该设备已有更新的报警组；本历史组仅保留记录与复核，不再追加模拟上报。</p></section>`;
    }
    const block = simBlockReason(g.deviceId);
    if (block) return `<section class="ad-section">${title}<p class="ad-blocked">${esc(block)}</p></section>`;
    if (!g.recovered) {
      return `<section class="ad-section">${title}
        <div class="ad-actions">
          <button type="button" class="ad-btn" data-ad-action="repeat" data-ad-group="${esc(g.id)}">同组重复上报 +3 分钟</button>
          <button type="button" class="ad-btn" data-ad-action="gap" data-ad-group="${esc(g.id)}">间隔 &gt;5 分钟再报（新组）</button>
          <button type="button" class="ad-btn" data-ad-action="recover" data-ad-group="${esc(g.id)}">模拟可靠恢复</button>
        </div>
        <p class="ad-hint">演示时钟 ${formatTime(clockMin)}。相邻上报间隔 ≤ ${GROUP_GAP} 分钟并入同组，超过 ${GROUP_GAP} 分钟另起一组。未复核时只有距上轮弹窗满 ${REMIND} 分钟的新上报才重复弹窗；复核到期后首次同组新上报立即重新提醒。可靠恢复结束本组归并，之后上报另起一组。</p>
      </section>`;
    }
    return `<section class="ad-section">${title}
      <div class="ad-actions">
        <button type="button" class="ad-btn primary" data-ad-action="renew" data-ad-group="${esc(g.id)}">恢复后再次上报 +3 分钟（新组）</button>
      </div>
      <p class="ad-hint">已记录可靠恢复；下一次有效火警会另起一组并独立触发首轮提醒。未复核时本组仍待复核。</p>
    </section>`;
  }
  function linksHtml(g, inModal) {
    if (inModal) {
      return g.seed
        ? `<div class="ad-detail-links"><button type="button" class="ad-btn ad-btn--small" data-ad-action="duty" data-ad-group="seed">切换至物业值班演示 →</button></div>`
        : '';
    }
    return `<div class="ad-detail-links">
      ${g.seed ? '<button type="button" class="ad-btn ad-btn--small" id="ad-to-duty" data-ad-action="duty" data-ad-group="seed">切换至物业值班演示 →</button>' : ''}
      <a class="ad-link" href="#notifications">查看通知记录 →</a>
    </div>`;
  }
  function detailHtml(g) {
    const expired = g.pending && g.reviewExpired
      ? '<p class="ad-note ad-note--warn">上轮复核已到期；本次新的同组上报已使本组重新进入待复核，须重新复核，历次记录保留。</p>' : '';
    return `${detailHeadHtml(g)}${metaHtml(g)}${snapshotNote(g)}${g.seed ? seedHandoverHtml() : ''}
      ${g.pending
        ? `${expired}<div class="ad-actions">
            <button type="button" class="ad-btn primary" id="ad-detail-open" data-ad-action="open" data-ad-group="${esc(g.id)}">打开复核弹窗</button>
            <a class="ad-btn" href="#notifications">通知记录 →</a>
          </div>`
        : reviewResultHtml(g)}
      ${reportsHtml(g)}${reviewsHtml(g)}${simActionsHtml(g)}${linksHtml(g, false)}`;
  }
  function modalDetailHtml(g) {
    const current=Ledger.find(g.deviceId);
    const moved=current?.point!==g.point && !(g.seed&&state.swap);
    return `${detailHeadHtml(g)}
      <p class="ad-facts">首报 ${g.first}${g.count>1?' · 最近 '+g.last:''} · ${g.count} 条<br>${g.recovered?'可靠恢复 '+g.recoveredAt:'未收到可靠恢复信号'}</p>
      ${moved?'<p class="ad-note ad-note--warn">设备已移出，按事发时的安装点复核。</p>':''}
      ${g.seed?seedHandoverHtml():''}
      ${g.pending ? reviewFormHtml(g) : reviewResultHtml(g)}
      ${linksHtml(g, true)}
      <details class="ad-trail"><summary>原始上报 ${g.count} 条 · 复核记录 ${g.reviews.length} 条</summary>${reportsHtml(g)}${reviewsHtml(g)}</details>
      ${simActionsHtml(g)}`;
  }

  /* ---------- alarm workbench page ---------- */
  function listItemHtml(g) {
    const state = g.pending
      ? '<span class="ad-tag ad-tag--alarm">待复核</span>'
      : '<span class="ad-tag ad-tag--ok">已复核 · ' + esc(g.activeReview.conclusion) + '</span>';
    return `<button type="button" class="ad-group ${g.pending ? 'is-pending' : ''}" data-ad-group="${esc(g.id)}" aria-current="${g.id === deskSelected}">
      <span class="ad-group-top"><b>${esc(g.deviceId)}</b>${state}</span>
      <span class="ad-group-loc">${g.areaText}</span>
      <span class="ad-group-meta">首报 ${g.first} · 最近 ${g.last}</span>
      <span class="ad-group-meta">累计 ${g.count} 次${g.recovered ? ' · 已可靠恢复' : ''}${g.seed ? ' · 物业交接' : ''}${g.reviewExpired ? ' · 上轮复核已到期' : ''}</span>
    </button>`;
  }
  function emptyText(all) {
    if (!all.length) return '当前范围内没有火警记录。';
    if (filters.tab === 'pending') return '当前范围内没有待复核报警。';
    if (filters.tab === 'ongoing') return '当前范围内没有复核后再次上报且未恢复的设备。';
    return '没有符合搜索与时间条件的报警组，请调整筛选。';
  }
  function filteredGroups(all) {
    const tab = filters.tab;
    const base = all.filter(g => tab === 'pending' ? g.pending :
      tab === 'ongoing' ? g.ongoing : true);
    const term = filters.term.trim().toLowerCase();
    const byTerm = term ? base.filter(g => {
      const text = [g.id, g.deviceId, g.areaText, g.address, g.point,
        g.latestReview ? g.latestReview.conclusion + ' ' + g.latestReview.remark : ''].join(' ').toLowerCase();
      return text.includes(term);
    }) : base;
    return byTerm.filter(g => {
      if (filters.time === 'hour') return g.lastMin >= clockMin - 60;
      if (filters.time === 'today') return Math.floor(g.lastMin / 1440) === Math.floor(clockMin / 1440);
      return true;
    });
  }
  function demoSelectHtml(id) {
    const list = eligibleDevices();
    let chosen = '';
    if (list.some(d => d.id === demoDevice)) chosen = demoDevice;
    else if (list.length) { chosen = list[0].id; demoDevice = chosen; }
    else demoDevice = '';
    return `<select id="${id}" aria-label="选择其他在用在线设备" ${list.length ? '' : 'disabled'}>` +
      (list.length
        ? list.map(d => `<option value="${esc(d.id)}" ${d.id === chosen ? 'selected' : ''}>${esc(d.id)} · ${areaTextFor(d)}</option>`).join('')
        : '<option value="">没有可用的其他在线设备</option>') + '</select>';
  }
  function updateTabs(all) {
    const counts = {
      pending: all.filter(g => g.pending).length,
      ongoing: all.filter(g => g.ongoing).length,
      all: all.length
    };
    for (const [key] of TABS) {
      const btn = document.getElementById('ad-tab-' + key);
      if (!btn) continue;
      btn.setAttribute('aria-pressed', String(filters.tab === key));
      const badge = btn.querySelector('b');
      if (badge) badge.textContent = String(counts[key]);
    }
    const openCount = document.getElementById('ad-open-count');
    if (openCount) openCount.textContent = String(counts.pending);
  }
  function fillResults() {
    ensureInit();
    const host = document.getElementById('ad-results');
    if (!host) return;
    const all = scopedGroups();
    const visible = filteredGroups(all);
    let selected = visible.find(g => g.id === deskSelected) || visible[0] || null;
    if (selected) deskSelected = selected.id;
    const listHtml = visible.length ? visible.map(listItemHtml).join('') : `<p class="ad-empty">${emptyText(all)}</p>`;
    host.innerHTML = `<section class="ad-list panel" aria-label="报警组列表">${listHtml}</section>
      <section class="ad-detail-wrap panel" id="ad-detail" aria-label="报警组详情">
        ${selected ? detailHtml(selected) : `<p class="ad-empty">${all.length ? '没有符合筛选的报警组。' : '当前范围内没有火警记录。'}</p>`}
      </section>`;
    updateTabs(all);
  }
  function onDeskClick(e) {
    ensureInit();
    const tab = e.target.closest('[data-ad-tab]');
    if (tab) {
      const key = tab.dataset.adTab;
      if (TABS.some(([k]) => k === key)) { filters.tab = key; fillResults(); }
      return;
    }
    const actBtn = e.target.closest('[data-ad-action]');
    if (actBtn) {
      const action = actBtn.dataset.adAction, id = actBtn.dataset.adGroup;
      if (action === 'open') { open(id); return; }
      if (action === 'new-fire') {
        const select = document.getElementById('ad-new-device');
        demoDevice = select ? select.value : demoDevice;
        if (!demoDevice) { note('当前范围没有可模拟的其他在线设备。'); return; }
        actNewFire(demoDevice);
        return;
      }
      act(action, id);
      return;
    }
    const groupBtn = e.target.closest('[data-ad-group]');
    if (groupBtn) { deskSelected = groupBtn.dataset.adGroup; fillResults(); }
  }
  function onDeskInput(e) {
    if (e.target.id === 'ad-search') { filters.term = e.target.value; fillResults(); }
  }
  function onDeskChange(e) {
    if (e.target.id === 'ad-time') { filters.time = e.target.value; fillResults(); }
    else if (e.target.id === 'ad-new-device') demoDevice = e.target.value;
  }
  function paint(c) {
    ensureInit();
    const timeOptions = [['all', '全部时间'], ['hour', '近 1 小时'], ['today', '今日']];
    const demoCandidates = eligibleDevices();
    c.innerHTML = `<div class="ad-desk" id="ad-desk">
      <section class="ad-demo panel" id="ad-demo" aria-label="原型演示控制">
        <div class="ad-demo-row">
          <label for="ad-new-device">静音演示</label>
          ${demoSelectHtml('ad-new-device')}
          <button type="button" class="ad-btn" id="ad-new-fire" data-ad-action="new-fire" ${demoCandidates.length ? '' : 'disabled'}>新火警 +3 分钟</button>
          <button type="button" class="ad-btn primary" id="ad-open-modal" data-ad-action="open">打开待复核弹窗 <span class="ad-count" id="ad-open-count">0</span></button>
        </div>
        <p class="ad-flash" id="ad-demo-msg" role="status">${esc(demoMsg)}</p>
      </section>
      <div class="ad-toolbar panel" id="ad-tabs" role="group" aria-label="报警分类">
        ${TABS.map(([key, label]) => `<button type="button" class="ad-tab" id="ad-tab-${key}" data-ad-tab="${key}" aria-pressed="${filters.tab === key}">${label} <b>0</b></button>`).join('')}
      </div>
      <div class="ad-query panel">
        <label for="ad-search"><span>设备 / 安装点搜索</span><input type="search" id="ad-search" placeholder="设备编号、安装点或复核结论" autocomplete="off"></label>
        <label for="ad-time"><span>时间范围</span><select id="ad-time">${timeOptions.map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select></label>
        <small>默认规则：相邻间隔 ≤ ${GROUP_GAP} 分钟归并 · 未复核重复弹窗 ${REMIND} 分钟 · 复核有效期 ${REVIEW_MIN} 分钟 · 演示时钟 ${formatTime(clockMin)}</small>
      </div>
      <div id="ad-results" class="ad-layout"></div>
    </div>`;
    c.onclick = onDeskClick;
    c.oninput = onDeskInput;
    c.onchange = onDeskChange;
    c.onsubmit = null;
    const search = document.getElementById('ad-search');
    if (search) search.value = filters.term;
    const time = document.getElementById('ad-time');
    if (time) time.value = filters.time;
    fillResults();
  }

  /* ---------- read-only local notification history ---------- */
  function notificationRows() {
    const rows = [];
    let seq = 0;
    const push = row => rows.push({ ...row, seq: ++seq });
    const labels = {
      'new-group': ['触发 · 新组首轮', 'alarm'],
      repeat: ['触发 · 同组重复', 'warn'],
      expired: ['触发 · 到期重提醒', 'alarm'],
      'suppressed-interval': ['未触发 · 间隔未满', 'muted'],
      'suppressed-review': ['未触发 · 有效期内', 'ok'],
      review: ['已保存 · 复核', 'ok'],
      recovery: ['已记录 · 结束归并', 'ok']
    };
    if (scopeHas(SEED_AREA)) {
      const st = stateObj();
      push({
        groupId: SEED_ID, deviceId: SEED_DEVICE, area: SEED_AREA, point: SEED_POINT, areaText: seedArea(),
        time: '06-01 08:00', timeMin: 480, label: '已有报警 · 不补弹', labelClass: 'muted',
        popup: '未显示（进入页面不补弹）', popupClass: 'muted',
        decision: '已有报警在登录、刷新、重连时不补弹；本条为静态合成记录，无任何真实发送。'
      });
      if (st.review) {
        push({
          groupId: SEED_ID, deviceId: SEED_DEVICE, area: SEED_AREA, point: SEED_POINT, areaText: seedArea(),
          time: formatTime(st.reviewMin), timeMin: st.reviewMin,
          label: '已保存 · 复核结果同步', labelClass: 'ok', popup: '—', popupClass: 'none',
          decision: '复核结论：' + st.review + (st.remark ? '；备注：' + st.remark : '') +
            ' · 复核人：' + (st.reviewer || '物业值班') + '；有效期内同组不重复弹窗（合成记录）。'
        });
      }
    }
    for (const g of fires()) {
      if (!scopeHas(g.area)) continue;
      const text = g.areaText || areaTextFor(g);
      for (const n of g.notices) {
        const meta = labels[n.kind] || ['已记录', 'muted'];
        push({
          groupId: g.id, deviceId: g.deviceId, area: g.area, point: g.point, areaText: text,
          time: n.time, timeMin: n.timeMin, label: meta[0], labelClass: meta[1],
          popup: n.popup,
          popupClass: n.result === 'triggered' ? 'on' : (n.popup === '—' ? 'none' : 'muted'),
          decision: n.decision
        });
      }
    }
    return rows.sort((a, b) => b.timeMin - a.timeMin || b.seq - a.seq);
  }
  function noticeHtml(row) {
    return `<article class="ad-notice" data-ad-notice="${esc(row.groupId)}">
      <div class="ad-notice-main">
        <time>${row.time}</time>
        <div class="ad-notice-who">
          <strong>${esc(row.deviceId)}</strong>
          <span class="ad-tag ad-tag--${row.labelClass}">${esc(row.label)}</span>
          <small>${row.areaText} · 报警组 ${esc(row.groupId)}</small>
        </div>
        <p class="ad-notice-decision">${esc(row.decision)}</p>
      </div>
      <div class="ad-notice-states" aria-label="分通道结果">
        <span>站内弹窗：<b class="ad-state ad-state--${row.popupClass}">${esc(row.popup)}</b></span>
        <span>短信：<b class="ad-state ad-state--off">原型未接入 · 未发送</b></span>
        <span>语音电话：<b class="ad-state ad-state--off">原型未接入 · 未发送</b></span>
        <button type="button" class="ad-btn ad-btn--small" data-ad-trace="${esc(row.groupId)}">回溯报警组 →</button>
      </div>
    </article>`;
  }
  // Historical examples are independent of today's silent popup simulation.
  function deliveryAttempts() {
    return scopeHas(SEED_AREA) ? [
      ['05-31 18:12','首轮','短信','138****0123','已受理','已送达','18:12:04 供应商受理；18:12:10 收到送达回执。','已扣 1 次'],
      ['05-31 18:12','首轮','语音','138****0123','已受理','未接听','18:12:04 供应商受理；18:12:39 振铃超时，未接通。','已返还 1 次'],
      ['05-31 18:17','升级','语音','139****0456','已受理','已接通','18:17:02 供应商受理；18:17:14 接通，通话 23 秒。是否完整收听未知。','已扣 1 次'],
      ['05-31 18:17','升级','短信','139****0456','明确失败','未送达','18:17:03 供应商拒收：模板不可用。','已返还 1 次'],
      ['05-31 18:22','重复提醒','短信','138****0123','已受理','等待回执','18:22:01 供应商受理，尚无送达证据。','预留 1 次 · 待核对'],
      ['05-31 18:22','重复提醒','语音','138****0123','受理未知','未知','18:22:32 提交超时，不能确认供应商是否已受理。','预留 1 次 · 不自动重发']
    ] : [];
  }
  function deliveryHistory() {
    const attempts=deliveryAttempts();
    const container = document.getElementById('ad-delivery');
    if (!scopeHas(SEED_AREA)) {
      container.innerHTML = '<p class="sub">当前范围没有历史回执样例。</p>';
      return;
    }
    container.innerHTML = `<p class="sub">独立历史样例 · 火警组 F-0531 · W-0427 · ${seedArea()}。以下均为虚构回执，不计入本机账户。</p>
      <div class="actions section"><select aria-label="通知渠道" id="ad-channel"><option value="">全部渠道</option><option>短信</option><option>语音</option></select>
      <select aria-label="回执结果" id="ad-outcome"><option value="">全部结果</option>${[...new Set(attempts.map(a=>a[5]))].map(v=>`<option>${v}</option>`).join('')}</select></div>
      <div id="ad-attempts" aria-live="polite"></div>`;
    const channel = container.querySelector('#ad-channel'), outcome = container.querySelector('#ad-outcome');
    function update() {
      const list = attempts.filter(a=>(!channel.value||channel.value===a[2])&&(!outcome.value||outcome.value===a[5]));
      container.querySelector('#ad-attempts').innerHTML = list.map(([time,stage,kind,phone,accepted,result,receipt,usage])=>
        `<details class="ad-attempt"><summary>${time} · ${stage} · ${kind} ${phone}　${accepted} → <b>${result}</b></summary><p>${receipt}</p><small>${usage}</small></details>`
      ).join('') || '<p class="empty">没有符合条件的回执。</p>';
    }
    channel.onchange = outcome.onchange = update;
    update();
  }
  function noticesClick(e) {
    const btn = e.target.closest('[data-ad-trace]');
    if (btn) trace(btn.dataset.adTrace);
  }
  function notices() {
    ensureInit();
    const c = document.getElementById('content');
    if (!c) return [];
    const rows = notificationRows();
    c.innerHTML = `<div class="ad-notices" id="ad-notices">
      <details class="panel pad ad-deliveries"><summary>短信与语音发送记录 · 历史回执样例</summary><div id="ad-delivery"></div></details>
      <section class="ad-banner panel">
        <div>
          <p class="ad-sub">按时间查看弹窗触发与未触发原因。仅本机演示，未发送短信、拨打电话或扣次。</p>
        </div>
        <div class="ad-banner-actions"><a class="ad-btn" href="#watch">← 返回报警管理</a></div>
      </section>
      ${rows.length
        ? `<section class="ad-notice-list panel" aria-label="通知记录列表">${rows.map(noticeHtml).join('')}</section>`
        : '<p class="ad-empty panel">当前范围内没有通知记录。</p>'}
    </div>`;
    deliveryHistory();
    c.onclick = noticesClick;
    c.oninput = null;
    c.onchange = null;
    c.onsubmit = null;
    return rows;
  }

  /* ---------- navigation and public API ---------- */
  function trace(id) {
    ensureInit();
    const target = scopedGroups().find(g => g.id === id);
    if (!target) return false;
    filters.tab = target.pending ? 'pending' : (target.ongoing ? 'ongoing' : 'all');
    filters.term = '';
    filters.time = 'all';
    deskSelected = id;
    if (target.pending) {
      const all = scopedGroups();
      modal.open = true;
      modal.list = all.filter(g => g.pending).map(g => g.id);
      if (!modal.list.includes(id)) modal.list.unshift(id);
      modal.selected = id;
      modal.newIds.clear();
      modal.flash = '';
      renderModal();
      const dlg = ensureDialog();
      if (!dlg.open) dlg.showModal();
    } else {
      closeDialog();
    }
    const c = document.getElementById('content');
    if (location.hash !== '#watch') {
      location.hash = 'watch';
    } else if (c) {
      paint(c);
      sync();
    }
    return true;
  }
  function showPending(){
    Object.assign(filters,{tab:'pending',term:'',time:'all'});
    deskSelected=null;
    go('watch');
  }
  function render() {
    paint($('content'));
  }

  return { render, sync, pending, showPending, records:scopedGroups, history, notices, trace, resetLocal, formatTime, deliveryAttempts };
})();
