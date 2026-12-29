/* Maintenance archive and abnormal-device handling for the local interactive prototype.
   Only sample data stored in this browser; no network, notifications or real device operations. */
const Maintenance = (() => {
  'use strict';

  const esc=value=>escapeHtml(value??'');
  const asArray = value => Array.isArray(value) ? value : [];

  /* Fixed historical samples. They stay independent of later option renaming. */
  const CLEAN_SEED = {
    id: 'seed-clean',
    deviceId: 'E-0316',
    area: 0,
    point: 'east',
    time: '05-15 09:30',
    date: '2026-05-15T09:30',
    items: ['清洁设备'],
    note: '',
    address: '淞泽七区 · 61 幢 2 单元 · 东侧楼道',
    batteryReset: false
  };
  const BATTERY_SEED = {
    id: 'seed-battery',
    deviceId: 'W-0427',
    area: 0,
    point: 'west',
    time: '05-06 10:00',
    date: '2025-05-06T10:00',
    items: ['更换电池'],
    note: '',
    address: '淞泽七区 · 61 幢 2 单元 · 西侧楼道',
    batteryReset: true
  };

  function clockText() {
    return AlarmDesk.formatTime((state.clockMin || 485) + 1);
  }
  function demoNow() {
    const text = clockText(); // MM-DD HH:mm, demo year is 2026
    return '2026-' + text.slice(0, 5) + 'T' + text.slice(6, 11);
  }
  function timeFromDate(date) {
    return date.slice(5, 10) + ' ' + date.slice(11, 16);
  }
  function normalizeDate(raw) {
    const value = String(raw || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return '';
    const minute = value.slice(0, 16);
    return Number.isNaN(Date.parse(minute)) ? '' : minute;
  }
  function readDateTime(inputId, label) {
    const date = normalizeDate($(inputId).value);
    if (!date) return {date: '', error: `请填写${label}。`};
    const now = demoNow();
    if (date > now) return {date, error: `${label}不能晚于当前演示时钟（${now.replace('T', ' ')}）。`};
    return {date, error: ''};
  }
  const actorName=()=>view==='field'?'H5 维护':Accounts.operator;
  function panel(title, body) {
    if ($('popup').open) $('popup').close();
    showPanel(title, body);
  }
  const placeOf=areaName;
  const areaVisible=area=>scope.has(area);
  const initial={entries:[],handled:[],next:1};
  const rawCare=()=>state.care||initial;
  const entries=()=>[CLEAN_SEED,BATTERY_SEED,...rawCare().entries];
  const history=()=>rawCare().handled.filter(item=>areaVisible(item.area));
  const resolveDevice=device=>Ledger.find(device.id);
  function open(device) {
    const d = resolveDevice(device);
    if (!d || d.stock || !d.point) {
      panel('登记维护', '<p class="mntMuted">只能为当前在用设备登记维护。请从设备列表或 H5 日常维护入口选择在用设备。</p>');
      return;
    }
    const choices = careChoices();
    const operator = actorName();
    const current = demoNow();
    const address = placeOf(d);
    const body = `<form id="careForm" class="operation mntForm" novalidate>
      <div class="mntBox">
        <p class="mark">在用设备 · ${esc(d.type || '烟感')}</p>
        <h3>${esc(d.id)}${d.name && d.name !== d.id ? ' · ' + esc(d.name) : ''}</h3>
        <p class="mntSnapshot">${esc(address)}</p>
        <p class="mntMuted">登记人：${esc(operator)} · ${esc([d.status,d.fault].filter(Boolean).join(' · '))}</p>
      </div>
      <fieldset class="mntChoices" id="careChoices">
        <legend>维护内容（多选）</legend>
        <p class="mntMuted">只选本次实际完成的内容；一份记录共用一个备注。</p>
        ${choices.length ? `<div class="careItems">${choices.map(item => `<label class="mntChoice" for="care-${esc(item.id)}">
          <input type="checkbox" id="care-${esc(item.id)}" name="careItem" value="${esc(item.id)}" data-care-choice="${esc(item.id)}">
          <span>${esc(item.label)}${item.required ? '<small class="mntReq">需填写备注</small>' : ''}</span>
        </label>`).join('')}</div>` : '<p class="warn">当前没有可用的维护内容选项，请先在管理设置中启用至少一项。</p>'}
      </fieldset>
      <label for="careDate">实际维护时间
        <input id="careDate" name="careDate" type="datetime-local" required step="60" value="${esc(current)}" max="${esc(current)}">
      </label>
      <small class="mntHint">默认填入当前演示时钟；提交前可调整，不能晚于 ${esc(current.replace('T', ' '))}。</small>
      <label for="careNote"><span id="careNoteLabel">备注（选填）</span>
        <textarea id="careNote" name="careNote" rows="3" maxlength="160" placeholder="多选共用一份备注；选中的项目要求备注时必填"></textarea>
      </label>
      <p class="warn" id="careError" role="alert"></p>
      <button class="primary full" id="careSubmit" type="submit">保存维护记录</button>
    </form>`;
    panel('登记维护', body);
    const form = $('careForm');
    const selectedChoices=()=>choices.filter(item=>$('care-'+item.id).checked);
    const syncNote = () => {
      const need = selectedChoices().some(item => item.required);
      $('careNoteLabel').textContent = need ? '备注（必填）' : '备注（选填）';
      $('careNote').required = need;
      $('careNote').placeholder = need ? '所选内容要求填写备注，请填写公共备注' : '多选共用一份备注，选填';
    };
    form.onchange = event => {
      if (event.target.matches && event.target.matches('input[data-care-choice]')) syncNote();
    };
    syncNote();
    form.onsubmit = event => {
      event.preventDefault();
      const error = $('careError');
      error.textContent = '';
      const selected = selectedChoices();
      if (!selected.length) {
        error.textContent = '请至少选择一项实际完成的维护内容。';
        form.querySelector('input[data-care-choice]')?.focus();
        return;
      }
      const note = $('careNote').value.trim();
      if (selected.some(item => item.required) && !note) {
        error.textContent = '所选维护内容要求填写备注，请填写公共备注。';
        $('careNote').focus();
        return;
      }
      if (note.length > 160) {
        error.textContent = '备注不能超过 160 字。';
        $('careNote').focus();
        return;
      }
      const read = readDateTime('careDate', '实际维护时间');
      if (read.error) {
        error.textContent = read.error;
        $('careDate').focus();
        return;
      }
      const currentDevice = resolveDevice(d);
      if (!currentDevice || currentDevice.stock || !currentDevice.point) {
        error.textContent = '该设备已不在用，不能登记本次维护；请重新选择设备。';
        return;
      }
      const labels = selected.map(item => item.label);
      const batteryReset = selected.some(item => item.id === 'replaceBattery' || item.id === 'addBattery');
      const store = rawCare();
      const sequence = store.next;
      const entry = {
        id: `care-${sequence}`,
        deviceId: currentDevice.id,
        area: currentDevice.area,
        point: currentDevice.point,
        time: timeFromDate(read.date),
        date: read.date,
        submitted: demoNow(),
        items: labels,
        note,
        address: placeOf(currentDevice),
        batteryReset,
        actor: actorName()
      };
      const next = {entries: [...store.entries, entry], handled: store.handled, next: sequence + 1};
      $('popup').close();
      save({care: next});
      $('notice').textContent = `已登记 ${currentDevice.id} 的维护记录：${labels.join('、')}${batteryReset ? '（按实际维护时间记录电池周期重置）' : ''}。`;
    };
    form.querySelector('input[data-care-choice]')?.focus();
  }

  /* ---------- #work: long-term maintenance and change archive ---------- */
  const work = {term: '', kind: 'all', device: '', point: '', from: '', to: ''};
  const WORK_KINDS = [['all', '全部类型'], ['care', '普通维护'], ['swap', '更换设备'], ['change', '设备变更']];

  function logDateTime(value) {
    const raw = String(value || '').trim();
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw)) return raw.slice(0, 16).replace(' ', 'T');
    if (/^\d{2}-\d{2} \d{2}:\d{2}$/.test(raw)) return '2026-' + raw.replace(' ', 'T');
    return '';
  }
  function archiveRows(visible=areaVisible) {
    const rows = [];
    for (const item of entries()) {
      if (!visible(item.area)) continue;
      rows.push({
        key: `care-${item.id}`,
        kind: 'care',
        kindLabel: '普通维护',
        date: item.date,
        submitted:item.submitted,
        time: item.time,
        deviceIds: [item.deviceId],
        deviceText: item.deviceId,
        points: item.point ? [item.point] : [],
        areas: [Number(item.area)],
        items: item.items,
        text: '',
        note: item.note || '',
        address: item.address || '',
        actor: item.actor || '',
        reason: '',
        batteryReset: Boolean(item.batteryReset),
        search: [item.deviceId, item.items.join(' '), item.note, item.address, item.point, item.time, '普通维护', item.actor || '']
          .join(' ').toLowerCase()
      });
    }
    Ledger.log().forEach((item, index) => {
      if (!item || typeof item !== 'object') return;
      const areasList = asArray(item.areas).map(Number);
      if (!areasList.some(visible)) return;
      const ids = asArray(item.ids).map(String).filter(Boolean);
      const points = asArray(item.points).map(String).filter(Boolean);
      const date = logDateTime(item.time);
      const swap = item.kind === 'swap';
      const kindLabel = swap ? '更换设备' : '设备变更';
      const address = typeof item.address === 'string' && item.address
        ? item.address
        : (points.length ? `安装点 ${points.join('、')}` : '');
      const text = typeof item.text === 'string' ? item.text : '';
      const note = typeof item.note === 'string' ? item.note : '';
      const reason = typeof item.reason === 'string' ? item.reason : '';
      const actor = typeof item.actor === 'string' ? item.actor : '';
      rows.push({
        key: `log-${index}-${item.time || ''}`,
        kind: swap ? 'swap' : 'change',
        kindLabel,
        date,
        time: typeof item.time === 'string' ? item.time : '',
        deviceIds: ids,
        deviceText: ids.length ? ids.join('、') : '未记录设备',
        points,
        areas: areasList,
        items: [],
        text,
        note,
        address,
        actor,
        reason,
        batteryReset: false,
        search: [ids.join(' '), text, note, reason, actor, address, points.join(' '), kindLabel, date]
          .join(' ').toLowerCase()
      });
    });
    return rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.time || '').localeCompare(a.time || '') || b.key.localeCompare(a.key));
  }
  function filteredWork(rows) {
    const term = String(work.term || '').trim().toLowerCase();
    return rows.filter(row => {
      if (work.kind !== 'all' && row.kind !== work.kind) return false;
      if (work.device && !row.deviceIds.includes(work.device)) return false;
      if (work.point && !row.points.includes(work.point)) return false;
      const day = (row.date || '').slice(0, 10);
      if (work.from && (!day || day < work.from)) return false;
      if (work.to && (!day || day > work.to)) return false;
      if (term && !row.search.includes(term)) return false;
      return true;
    });
  }
  function workRowHtml(row, checked) {
    const kindClass = row.kind === 'care' ? 'mntTag--care' : row.kind === 'swap' ? 'mntTag--swap' : 'mntTag--change';
    let body = '';
    if (row.kind === 'care') {
      body = `<div class="mntChips">${row.items.map(name => `<span class="mntChip">${esc(name)}</span>`).join('')}</div>`;
    } else {
      const extras = [];
      if (row.reason) extras.push(`原因：${esc(row.reason)}`);
      if (row.actor) extras.push(`操作账号：${esc(row.actor)}`);
      body = `<p class="mntText">${esc(row.text || '设备处理记录')}</p>${extras.length ? `<p class="mntSub">${extras.join('　·　')}</p>` : ''}`;
    }
    const facts = [];
    if (row.address) facts.push(`安装点快照：${esc(row.address)}`);
    if (row.kind === 'care' && row.actor) facts.push(`登记人：${esc(row.actor)}`);
    if (row.submitted) facts.push(`提交于 ${esc(row.submitted.replace('T',' '))}`);
    if (row.kind === 'care' && row.batteryReset) facts.push('电池周期按实际维护时间重置');
    if (row.note) facts.push(`备注：${esc(row.note)}`);
    return `<article class="mntRow" data-work-id="${esc(row.key)}" data-kind="${row.kind}">
      <label class="mntSelect" aria-label="选择 ${esc(row.deviceText)} ${esc(row.date ? row.date.replace('T', ' ') : row.time || '')}">
        <input type="checkbox" data-work-select value="${esc(row.key)}" ${checked ? 'checked' : ''}>
      </label>
      <div class="mntWhen">
        <time datetime="${esc(row.date)}">${row.date ? esc(row.date.replace('T', ' ')) : '未记录时间'}</time>
        <span class="mntTag ${kindClass}">${esc(row.kindLabel)}</span>
      </div>
      <div class="mntWho">
        <b>${row.deviceIds.length?row.deviceIds.map(id=>scope.has(Ledger.find(id)?.area)?`<a href="#device/${esc(id)}">${esc(id)}</a>`:esc(id)).join('、'):esc(row.deviceText)}</b>
        <small>${row.points.length ? '安装点 ' + esc(row.points.join('、')) : '安装点未记录'}</small>
      </div>
      <div class="mntBody">
        ${body}
        ${facts.length ? `<p class="mntSub">${facts.join('<br>')}</p>` : ''}
      </div>
    </article>`;
  }
  function selectHtml(pairs, selected) {
    return pairs.map(([value, label]) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`).join('');
  }
  function csvCell(value) {
    const text=String(value??'');
    return '"' + (/^\s*[=+\-@]/.test(text)?"'":"") + text.replaceAll('"', '""') + '"';
  }
  function downloadCsv(rows) {
    const header = ['类型', '实际时间', '设备编号', '安装点快照', '维护内容', '变更原因', '记录内容', '备注', '操作账号', '来源'];
    const lines = rows.map(row => [
      row.kindLabel,
      row.date ? row.date.replace('T', ' ') : (row.time || ''),
      row.deviceText,
      row.address,
      row.kind === 'care' ? row.items.join('、') : '',
      row.reason || '',
      row.kind === 'care' ? '' : (row.text || ''),
      row.note || '',
      row.actor || '',
      row.kind === 'care' ? '人工维护登记' : '设备处理记录'
    ]);
    return exportRows('维护与变更记录',header,lines);
  }
  function exportRows(name,header,lines) {
    const text = '\uFEFF' + [header, ...lines].map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
    try {
      const blob = new Blob([text], {type: 'text/csv;charset=utf-8'});
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${name}-${demoNow().slice(0, 10)}.csv`;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch {
      return false;
    }
  }
  function chooseDeviceForCare(rows) {
    if (!rows.length) {
      $('notice').textContent = '当前范围没有在用设备，无法登记维护。';
      return;
    }
    const body = `<form id="workPickForm" class="operation mntForm">
      <p class="mntMuted">从当前授权范围的在用设备中选择本次实际维护的设备。</p>
      <label for="workPickDevice">在用设备
        <select id="workPickDevice" required><option value="">请选择维护对象</option>${rows.map(d => `<option value="${esc(d.id)}">${esc(d.id)} · ${esc(d.type || '烟感')} · ${esc(placeOf(d))}</option>`).join('')}</select>
      </label>
      <p class="warn" id="workPickError" role="alert"></p>
      <button class="primary full" id="workPickSubmit" type="submit">继续登记维护</button>
    </form>`;
    panel('选择维护设备', body);
    $('workPickForm').onsubmit = event => {
      event.preventDefault();
      const id = $('workPickDevice').value;
      const selected = rows.find(d => d.id === id);
      const current = selected ? resolveDevice(selected) : null;
      if (!current || current.stock || !current.point) {
        $('workPickError').textContent = '请选择当前在用的设备。';
        return;
      }
      $('popup').close();
      open(current);
    };
  }

  function render(rowsInput) {
    const host = $('content');
    if (!host) return;
    const rows = rowsInput;
    const allRows = archiveRows();
    const deviceIds = [...new Set(allRows.flatMap(row => row.deviceIds).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const pointMap = new Map();
    for (const row of allRows) {
      row.points.forEach(point => {
        if (!point || pointMap.has(point)) return;
        const site = Ledger.site(point);
        pointMap.set(point, site ? Ledger.label(site) : (row.address || `安装点 ${point}`));
      });
    }
    const pointPairs = [...pointMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    if (!WORK_KINDS.some(([value]) => value === work.kind)) work.kind = 'all';
    if (!deviceIds.includes(work.device)) work.device = '';
    if (!pointPairs.some(([value]) => value === work.point)) work.point = '';
    const selectedKeys = new Set();
    const today = demoNow().slice(0, 10);
    const stats = {
      care: allRows.filter(row => row.kind === 'care').length,
      swap: allRows.filter(row => row.kind === 'swap').length,
      change: allRows.filter(row => row.kind === 'change').length
    };
    const deviceOptions = [['', '全部设备'], ...deviceIds.map(id => [id, id])];
    const pointOptions = [['', '全部安装点'], ...pointPairs];
    host.innerHTML = `<div id="work" class="maintenance">
      <section class="panel pad">
        <div class="mntHead">
          <div>
            <h2>维护与变更档案</h2>
            <p class="sub">普通维护来自现场登记的实际完成内容；换机、安装点与设备变更来自设备处理记录。记录不表示异常已经恢复。</p>
          </div>
          <div class="actions"><button class="primary" id="workAdd" type="button">登记维护</button></div>
        </div>
        <div class="mntStats" id="workStats">
          <span><b>${allRows.length}</b>笔档案</span>
          <span><b>${stats.care}</b>笔普通维护</span>
          <span><b>${stats.swap}</b>笔换机</span>
          <span><b>${stats.change}</b>笔其他设备变更</span>
        </div>
      </section>
      <section class="panel pad">
        <div class="row mntSectionHead"><h2>档案记录</h2><small id="workCount" role="status"></small></div>
        <div class="mntFilters" role="search" aria-label="筛选维护与变更记录">
          <label class="mntField mntField--search" for="workSearch"><span>关键字</span><input id="workSearch" type="search" placeholder="设备编号、维护内容、备注或安装点" value="${esc(work.term)}"></label>
          <label class="mntField" for="workType"><span>记录类型</span><select id="workType">${selectHtml(WORK_KINDS, work.kind)}</select></label>
          <label class="mntField" for="workDevice"><span>设备</span><select id="workDevice">${selectHtml(deviceOptions, work.device)}</select></label>
          <label class="mntField" for="workPoint"><span>安装点</span><select id="workPoint">${selectHtml(pointOptions, work.point)}</select></label>
          <label class="mntField" for="workFrom"><span>起始日期</span><input id="workFrom" type="date" value="${esc(work.from)}" max="${esc(today)}"></label>
          <label class="mntField" for="workTo"><span>结束日期</span><input id="workTo" type="date" value="${esc(work.to)}" max="${esc(today)}"></label>
          <div class="mntFilterActions"><button type="button" id="workReset">清空筛选</button></div>
        </div>
        <div class="mntExport">
          <label class="mntField" for="workExportScope"><span>导出范围</span><select id="workExportScope">
            <option value="all">全部授权范围</option>
            <option value="filtered" selected>当前筛选结果</option>
            <option value="selected">仅本次勾选对象</option>
          </select></label>
          <button class="primary" id="workExport" type="button">导出 CSV</button>
          <small id="workExportHint">将导出 0 笔</small>
        </div>
        <div id="workList" class="mntList"></div>
      </section>
    </div>`;
    const filteredRows = () => filteredWork(allRows);
    const exportTargets = () => {
      const scopeValue = $('workExportScope').value;
      if (scopeValue === 'all') return archiveRows(i=>Boolean(areas[i]));
      if (scopeValue === 'selected') return allRows.filter(row => selectedKeys.has(row.key));
      return filteredRows();
    };
    const syncExport = () => {
      const count = exportTargets().length;
      $('workExportHint').textContent = `将导出 ${count} 笔`;
      $('workExport').disabled = count === 0;
    };
    const paint = () => {
      selectedKeys.clear();
      const visible = filteredRows();
      const list = $('workList');
      list.innerHTML = visible.length
        ? visible.map(row => workRowHtml(row, selectedKeys.has(row.key))).join('')
        : `<p class="empty">${allRows.length ? '没有符合筛选条件的记录，请调整筛选。' : '当前范围暂无维护与变更记录。'}</p>`;
      $('workCount').textContent = `显示 ${visible.length} / 共 ${allRows.length} 笔`;
      syncExport();
    };
    $('workSearch').oninput = event => { work.term = event.target.value; paint(); };
    $('workType').onchange = event => { work.kind = event.target.value; paint(); };
    $('workDevice').onchange = event => { work.device = event.target.value; paint(); };
    $('workPoint').onchange = event => { work.point = event.target.value; paint(); };
    const dateHandler = key => event => { work[key] = event.target.value; paint(); };
    $('workFrom').oninput = dateHandler('from');
    $('workFrom').onchange = dateHandler('from');
    $('workTo').oninput = dateHandler('to');
    $('workTo').onchange = dateHandler('to');
    $('workReset').onclick = () => {
      Object.assign(work, {term: '', kind: 'all', device: '', point: '', from: '', to: ''});
      $('workSearch').value = '';
      $('workType').value = 'all';
      $('workDevice').value = '';
      $('workPoint').value = '';
      $('workFrom').value = '';
      $('workTo').value = '';
      paint();
      $('workSearch').focus();
    };
    $('workAdd').onclick = () => chooseDeviceForCare(rows);
    $('workList').onchange = event => {
      const checkbox = event.target.closest('[data-work-select]');
      if (!checkbox) return;
      if (checkbox.checked) selectedKeys.add(checkbox.value);
      else selectedKeys.delete(checkbox.value);
      syncExport();
    };
    $('workExportScope').onchange = syncExport;
    $('workExport').onclick = () => {
      const targets = exportTargets();
      if (!targets.length) {
        $('notice').textContent = '没有可导出的维护与变更记录。';
        return;
      }
      const ok = downloadCsv(targets);
      $('notice').textContent = ok
        ? `已导出 ${targets.length} 笔维护与变更记录（本机演示，未发送到服务器）。`
        : '当前浏览器未能生成下载，请更换浏览器或检查下载设置。';
    };
    paint();
  }

  // Only explicit reports have event times. A device's last contact is not a fault report.
  function faults(rows) {
    const past=route()==='faults/history',byEvent=route()==='faults/events';
    $('content').innerHTML=`<div id="faults" class="maintenance">
      <nav class="module-links" aria-label="异常视图"><a href="#faults" ${past?'':'aria-current="page"'}>当前异常</a><a href="#faults/history" ${past?'aria-current="page"':''}>异常历史</a></nav>
      <section class="panel pad" id="faultBody"></section></div>`;
    if(!scope.size){$('faultBody').innerHTML='<p class="empty">请先选择单位或位置</p>';return;}
    const reports=originalHistory.filter(e=>e.low&&areaVisible(e.area));
    if(past){faultHistory(reports);return;}
    const abnormal=rows.filter(isAbnormal);
    const groups=abnormal.map(device=>{
      const facts=[];
      if(device.fault){
        const first=device.fault==='低电量'&&reports.find(e=>e.deviceId===device.id&&e.point===device.point);
        facts.push({type:device.fault,source:'设备实报',first:first?.time||'未知'});
      }
      if(device.status==='离线')facts.push({type:'离线',source:'平台判断',first:'未知'});
      return {device,facts};
    });
    const total=groups.reduce((n,g)=>n+g.facts.length,0);
    const visible=byEvent?groups.flatMap(({device,facts})=>facts.map(fact=>({device,facts:[fact]}))):groups;
    const cards=visible.map(({device:d,facts})=>`<article class="mntFault" data-fault-id="${esc(d.id)}">
        <div class="mntFaultTop"><div><a href="#device/${esc(d.id)}"><b>${esc(d.id)}</b></a><small>${esc(d.type+' · '+d.model)}</small></div>
          <a href="#point/${esc(d.point)}">${esc(placeOf(d))}</a></div>
        ${facts.map(f=>`<div class="faultFact"><b>${esc(f.type)}</b> · ${f.source}<small>首次：${f.first}　最近异常上报：未知</small></div>`).join('')}
        <div class="row"><small>设备最后通信：${esc(d.last||'未知')}</small><div class="actions"><a href="#technology/${esc(d.id)}">通信排查</a><button data-fault-care="${esc(d.id)}">登记维护</button></div></div>
      </article>`).join('');
    const mode=byEvent?'按事件':'按设备';
    $('faultBody').innerHTML=`<div class="row"><h2 id="faultStats">${abnormal.length} 台设备 · ${total} 项异常</h2>
      <div class="actions"><a href="${byEvent?'#faults':'#faults/events'}">切换为${byEvent?'按设备':'按事件'}查看</a>
      <button id="exportFaults" ${visible.length?'':'disabled'}>${mode}导出 CSV</button><button id="allFaults">在设备清单查看</button></div></div>
      <p class="sub">${mode}展示 · 同一设备的故障和离线分别统计。登记维护不等于恢复。</p>
      <div class="mntList" id="faultList">${cards||'<p class="empty">当前范围没有异常设备</p>'}</div>`;
    $('exportFaults').onclick=()=>{
      const lines=visible.map(({device:d,facts})=>[d.id,areas[d.area].unit,placeOf(d),facts.map(f=>`${f.type}（${f.source}）`).join('；'),
        facts.map(f=>`${f.type}：${f.first}`).join('；'),'未知',d.last||'未知']);
      const ok=exportRows('当前异常-'+mode,['编号','单位','安装位置','异常与来源','首次异常','最近异常上报','设备最后通信'],lines);
      $('notice').textContent=ok?`已生成当前范围的异常清单（${mode}，${lines.length} 行）。`:'未能生成异常清单，请检查浏览器下载设置。';
    };
    $('allFaults').onclick=()=>listFromModule({status:'异常'});
    $('faultList').onclick=e=>{
      const button=e.target.closest('[data-fault-care]');
      if(button)open(Ledger.find(button.dataset.faultCare));
    };
  }

  function faultHistory(reports){
    const past=history().sort((a,b)=>b.date.localeCompare(a.date));
    const historyHtml = past.length ? `<ol class="mntHistory">${past.map(item => `<li class="mntHist" data-handle-id="${esc(item.id)}" data-fault-device="${esc(item.deviceId)}">
      <time datetime="${esc(item.date)}">${esc(item.date ? item.date.replace('T', ' ') : item.time || '未记录时间')}</time>
      <div>
        <b>${esc(item.deviceId)}</b> · 人工处置（不恢复）
        <small>${item.address ? '安装点快照：' + esc(item.address) : '安装点未记录'}${item.types.length ? '　·　异常：' + esc(item.types.join('、')) : ''}</small>
        ${item.note ? `<p>${esc(item.note)}</p>` : ''}
        <small>操作账号：${esc(item.actor || '未记录')}</small>
      </div>
    </li>`).join('')}</ol>` : '<p class="empty">当前范围没有历史处置记录。</p>';
    $('faultBody').innerHTML=`<div id="faultHistory"><h2>设备异常上报</h2><p class="sub">仅列有明确时间的异常记录，不从设备最后通信推算。</p>
      ${reports.length?historyList(reports.map(e=>[e.time,`${esc(e.text)} · <a href="#point/${e.point}">查看原安装点 →</a>`])):'<p class="empty">当前范围暂无可追溯上报</p>'}
      <div class="row section"><h2>历史人工处置</h2><a href="#work">查维护记录 →</a></div>${historyHtml}</div>`;
  }

  return {render, faults, open, entries, history,
    reset(){Object.assign(work,{term:'',kind:'all',device:'',point:'',from:'',to:''});}};
})();
