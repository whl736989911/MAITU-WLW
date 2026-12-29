/* 技术管理 · 接入与设备型号 / 通信诊断 / 本机系统设置（只读样例，不连接真实平台或设备）。
   配置保存在 state.tech.settings；保留 state.tech 下其他模块的键。 */
const Technology = (() => {
  'use strict';

  const DEFAULT_SETTINGS = { offlineHours: 72, weakSignal: -95 };
  const OFFLINE_OPTIONS = [6, 12, 24, 48, 72];
  const SIGNAL_OPTIONS = [-100, -95, -90];
  const STATUS_ORDER = ['在线', '离线', '未上报', '未知'];
  const STATUS_CLASS = { 在线: 'is-online', 离线: 'is-offline', 未上报: 'is-unreported', 未知: 'is-unknown' };
  const ui = { source: '全部', model: '全部', term: '' };

  const esc = value => escapeHtml(value ?? '');
  const tally = (items, predicate) => items.reduce((n, d) => n + (predicate(d) ? 1 : 0), 0);
  const uniqueValues = (items, pick) => [...new Set(items.map(pick).filter(v => v != null && v !== ''))];

  /* ---------- 配置与演示时间 ---------- */
  function readSettings() {
    const raw = state.tech && typeof state.tech === 'object' && state.tech.settings;
    const offlineHours = Number(raw && raw.offlineHours);
    const weakSignal = Number(raw && raw.weakSignal);
    return {
      offlineHours: OFFLINE_OPTIONS.includes(offlineHours) ? offlineHours : DEFAULT_SETTINGS.offlineHours,
      weakSignal: SIGNAL_OPTIONS.includes(weakSignal) ? weakSignal : DEFAULT_SETTINGS.weakSignal
    };
  }
  function demoMinute() { return state.clockMin || 485; }
  function demoLabel() { return '2026-' + AlarmDesk.formatTime(demoMinute()); }

  // 样例 last 为 2026 年的 MM-DD HH:mm；以 2026-06-01 00:00 为零点换算分钟，避免时区影响。
  function lastMinute(last) {
    const match = /^(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(String(last || ''));
    if (!match) return null;
    const t = Date.UTC(2026, Number(match[1]) - 1, Number(match[2]), Number(match[3]), Number(match[4]));
    if (!Number.isFinite(t)) return null;
    return Math.round((t - Date.UTC(2026, 5, 1, 0, 0)) / 60000);
  }
  function elapsedMinutes(d) {
    const start = lastMinute(d.last);
    if (start == null) return null;
    const diff = demoMinute() - start;
    return diff >= 0 ? diff : null;
  }
  function ageLabel(minutes) {
    const hours = Math.floor(minutes / 60), mins = minutes % 60;
    return hours ? `${hours} 小时 ${mins} 分钟` : `${mins} 分钟`;
  }

  /* ---------- 样例读数与诊断口径 ---------- */
  const isWeak = (d, cfg) => typeof d.signal === 'number' && d.signal < cfg.weakSignal;
  const batteryLabel = d => typeof d.battery === 'number' ? `${d.battery}%` : '—';
  const signalLabel = d => typeof d.signal === 'number' ? `${d.signal} dBm` : '—';

  function statusSummary(items) {
    const parts = STATUS_ORDER.map(status => `${status} ${tally(items, d => d.status === status)}`);
    const other = tally(items, d => !STATUS_ORDER.includes(d.status));
    if (other) parts.push(`其他 ${other}`);
    return parts.join(' · ');
  }
  function statusBadge(status) {
    const cls = STATUS_CLASS[status] || 'is-other';
    return `<span class="tech-badge ${cls}">${esc(status || '未标注')}</span>`;
  }
  function sampleFields(items) {
    const fields = [];
    if (items.some(d => typeof d.battery === 'number')) fields.push('电量读数');
    if (items.some(d => typeof d.signal === 'number')) fields.push('信号读数');
    if (items.some(d => d.last)) fields.push('最后通信时间');
    if (items.some(d => d.fault)) fields.push('故障标注');
    return fields.length ? fields.join('、') : '样例暂无读数或标注';
  }
  function faultSummary(items) {
    const faults = uniqueValues(items, d => d.fault);
    return faults.length ? faults.join('、') : '样例未标注';
  }
  function statusDescription(d) {
    if (d.status === '在线') return '样例状态为在线；未执行实时连通性检查，在线不等于所有读数正常。';
    if (d.status === '离线') return '样例状态为离线；离线不等同于已确认设备故障，仍可能同时有故障标注。';
    if (d.status === '未上报') return '样例状态为未上报；尚无有效上报，不当作离线，也不按离线时限推断。';
    if (d.status === '未知') return '样例状态为未知；未知不能当作离线，不根据缺失读数或最后通信时间改写状态。';
    return `样例状态为「${d.status || '未标注'}」；保留样例原值，不作在线或离线推断。`;
  }
  function batteryNote(d) {
    if (typeof d.battery !== 'number') return '无有效电量读数；不显示为 0，也不据此推断故障。';
    return d.fault === '低电量'
      ? '仅展示读数；样例已明确标注「低电量」故障，二者分开展示，不按百分比推算。'
      : '仅展示读数；不按电量百分比或电压推算低电量故障或预警。';
  }
  function signalNote(d, cfg) {
    if (typeof d.signal !== 'number') return '样例无信号读数；不据此推断离线或故障。';
    return isWeak(d, cfg)
      ? `低于当前信号偏弱提示阈值 ${cfg.weakSignal} dBm；仅技术排查提示，不是故障或报警。`
      : `不低于当前信号偏弱提示阈值 ${cfg.weakSignal} dBm；仅技术排查提示。`;
  }
  function faultNote(d) {
    return d.fault
      ? '按样例中的故障标注展示；不由电量或信号读数推断。'
      : '样例未标注故障；缺失读数不自动视为故障。';
  }
  function timeCompare(d, cfg) {
    const minutes = elapsedMinutes(d);
    if(d.type==='网关')return {text:'无独立活跃上报依据，不参与离线时限对照。'};
    if (minutes == null) {
      return {
        minutes: null,
        over: null,
        text: d.status === '未上报'
          ? '无最后通信时间；未上报不按离线时限处理。'
          : '无可用最后通信时间，不能用离线时限推断在线或离线。'
      };
    }
    const over = minutes >= cfg.offlineHours * 60;
    return {text:`距演示时钟 ${ageLabel(minutes)}，${over?'已达到':'未达到'} ${cfg.offlineHours} 小时。仅供排查，不改变样例状态。`};
  }

  /* ---------- 概览筛选 ---------- */
  function normalizeUi(rows) {
    const sources = new Set(rows.map(d => d.source));
    const models = new Set(rows.map(d => d.model));
    if (ui.source !== '全部' && !sources.has(ui.source)) ui.source = '全部';
    if (ui.model !== '全部' && !models.has(ui.model)) ui.model = '全部';
  }
  function filterRows(rows) {
    const term = ui.term.trim().toLowerCase();
    return rows.filter(d =>
      (ui.source === '全部' || d.source === ui.source) &&
      (ui.model === '全部' || d.model === ui.model) &&
      (!term || [d.id, d.name, d.type, d.model, d.source, d.fault, d.status, d.last, areaName(d)].join(' ').toLowerCase().includes(term))
    );
  }
  function sourceCard(source, items) {
    return `<button type="button" class="tech-source-card" data-tech-source="${esc(source)}" aria-pressed="${ui.source === source}">
      <span class="tech-source-name">${esc(source)}</span>
      <strong>${items.length}<small> 台在用</small></strong>
      <span class="tech-status-line">${statusSummary(items)}</span>
    </button>`;
  }
  function modelCard(model, items, cfg) {
    const sources = uniqueValues(items, d => d.source).join(' / ') || '—';
    const types = uniqueValues(items, d => d.type).join(' / ') || '类型未标注';
    return `<article class="tech-model-card" data-model-card="${esc(model)}">
      <div class="tech-model-head"><h3>${esc(model)}</h3><span class="tech-badge">${esc(types)}</span></div>
      <p class="tech-muted">来源：${esc(sources)} · 在用 ${items.length} 台</p>
      <p class="tech-status-line">${statusSummary(items)}</p>
      <dl class="tech-params">
        <div><dt>样例数据项</dt><dd>${esc(sampleFields(items))}</dd></div>
        <div><dt>样例故障标注</dt><dd>${esc(faultSummary(items))}</dd></div>
        <div><dt>信号偏弱提示</dt><dd>${tally(items, d => isWeak(d, cfg))} 台（阈值 ${cfg.weakSignal} dBm）</dd></div>
      </dl>
      <button type="button" class="tech-chip" data-tech-model="${esc(model)}" aria-pressed="${ui.model === model}">${ui.model === model ? '取消型号筛选' : '只看该型号'}</button>
    </article>`;
  }
  function deviceRow(d, cfg) {
    const id = encodeURIComponent(d.id);
    const weak = isWeak(d, cfg);
    return `<article class="tech-device" data-device-id="${esc(d.id)}">
      <div class="tech-device-head">
        <a class="tech-device-id" href="#technology/${id}">${esc(d.id)}</a>
        ${statusBadge(d.status)}
        ${d.fault ? `<span class="tech-badge is-fault">${esc(d.fault)}</span>` : ''}
        ${weak ? '<span class="tech-badge is-weak">信号偏弱</span>' : ''}
      </div>
      <p class="tech-device-meta">${esc(d.source)} · ${esc(d.model)} · ${esc(d.type)}　|　${esc(areaName(d))}</p>
      <dl class="tech-readings">
        <div><dt>电量</dt><dd>${batteryLabel(d)}</dd></div>
        <div><dt>信号</dt><dd>${signalLabel(d)}</dd></div>
        <div><dt>最后通信</dt><dd>${d.last ? esc(d.last) : '—'}</dd></div>
      </dl>
      <div class="tech-device-links">
        <a href="#technology/${id}">通信诊断 →</a>
        <a href="#device/${id}">设备档案 →</a>
      </div>
    </article>`;
  }
  function resultsHtml(rows, cfg) {
    const filtered = filterRows(rows);
    const hasFilter = ui.source !== '全部' || ui.model !== '全部' || ui.term.trim() !== '';
    const head = `<div class="tech-results-head">
      <h3 id="techListTitle">在用设备清单 <small>${hasFilter ? `显示 ${filtered.length} / ${rows.length} 台` : `共 ${rows.length} 台`}</small></h3>
      ${hasFilter ? '<button type="button" class="tech-link-btn" data-tech-clear>清除筛选</button>' : ''}
    </div>`;
    if (!filtered.length) {
      return `${head}
        <div class="tech-empty">
          <p>${rows.length ? '没有符合当前筛选的在用设备。' : '当前范围没有在用设备。'}</p>
          ${hasFilter ? '<button type="button" class="tech-link-btn" data-tech-clear>清除筛选</button>' : ''}
        </div>
        <p class="tech-note">仅列当前授权范围的在用设备；不会查询范围外设备。</p>`;
    }
    return `${head}
      <div class="tech-device-list">${filtered.map(d => deviceRow(d, cfg)).join('')}</div>
      <p class="tech-note">当前筛选：来源 ${esc(ui.source)} · 型号 ${esc(ui.model)}${ui.term.trim() ? ` · 关键词「${esc(ui.term.trim())}」` : ''}。仅列当前范围在用设备；状态与读数取自固定样例。</p>`;
  }

  /* ---------- 技术概览 / 型号参数 ---------- */
  function renderOverview(rows) {
    normalizeUi(rows);
    const cfg = readSettings();
    const root = $('content');
    const sources = uniqueValues(rows, d => d.source).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const models = uniqueValues(rows, d => d.model).sort((a, b) => a.localeCompare(b));
    root.innerHTML = `<div id="technology" class="tech" data-view="overview">
      <section class="tech-card tech-hero" aria-labelledby="techTitle">
        <div>
          <h2 id="techTitle">在用设备 ${rows.length} 台</h2>
          <p class="tech-muted">最近通信与读数来自样例，不代表接入服务实时状态。</p>
        </div>
        <div class="tech-actions">
          <a class="tech-link-btn" href="#system">系统配置（离线时限 ${cfg.offlineHours} 小时）→</a>
        </div>
      </section>

      <section class="tech-section" aria-labelledby="techSourceTitle">
        <div class="tech-section-head">
          <div><h2 id="techSourceTitle">按接入来源</h2><small>汇总当前范围全部在用设备；点击来源卡片筛选，未知单列</small></div>
        </div>
        ${sources.length
          ? `<div class="tech-source-grid" id="techSourceCards">${sources.map(source => sourceCard(source, rows.filter(d => d.source === source))).join('')}</div>`
          : '<p class="tech-note">当前范围没有在用设备。</p>'}
      </section>

      <section class="tech-section" aria-labelledby="techModelTitle">
        <div class="tech-section-head">
          <div><h2 id="techModelTitle">型号参数</h2><small>仅列当前范围已有的读数和故障，不推断型号能力。</small></div>
        </div>
        ${models.length
          ? `<div class="tech-model-grid" id="techModelCards">${models.map(model => modelCard(model, rows.filter(d => d.model === model), cfg)).join('')}</div>`
          : '<p class="tech-note">当前范围没有可汇总的型号。</p>'}
      </section>

      <section class="tech-card" aria-labelledby="techListTitle">
        <div class="tech-toolbar" role="search">
          <input type="search" id="techSearch" value="${esc(ui.term)}" placeholder="搜索编号、类型、位置或故障" aria-label="搜索在用设备">
          <select id="techSourceFilter" aria-label="按接入来源筛选">
            <option value="全部">全部来源</option>${sources.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
          </select>
          <select id="techModelFilter" aria-label="按设备型号筛选">
            <option value="全部">全部型号</option>${models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
          </select>
          <button type="button" class="tech-link-btn" id="techClearFilter" data-tech-clear>清除筛选</button>
        </div>
        <div id="techResults"></div>
      </section>
    </div>`;

    const el = $('technology');
    const paint = () => {
      const box = $('techResults');
      if (box) box.innerHTML = resultsHtml(rows, cfg);
    };
    const sync = () => {
      const sourceSelect = $('techSourceFilter');
      const modelSelect = $('techModelFilter');
      const search = $('techSearch');
      if (sourceSelect) sourceSelect.value = ui.source;
      if (modelSelect) modelSelect.value = ui.model;
      if (search && document.activeElement !== search) search.value = ui.term;
      if (!el) return;
      for (const button of el.querySelectorAll('[data-tech-source]')) {
        button.setAttribute('aria-pressed', String(button.dataset.techSource === ui.source));
      }
      for (const button of el.querySelectorAll('[data-tech-model]')) {
        const active = button.dataset.techModel === ui.model;
        button.setAttribute('aria-pressed', String(active));
        button.textContent = active ? '取消型号筛选' : '只看该型号';
      }
    };

    $('techSourceFilter').onchange = event => { ui.source = event.target.value; sync(); paint(); };
    $('techModelFilter').onchange = event => { ui.model = event.target.value; sync(); paint(); };
    $('techSearch').oninput = event => { ui.term = event.target.value; paint(); };
    el.onclick = event => {
      if (!event.target.closest) return;
      if (event.target.closest('[data-tech-clear]')) {
        ui.source = '全部'; ui.model = '全部'; ui.term = '';
        sync(); paint();
        const search = $('techSearch'); if (search) search.focus();
        return;
      }
      const sourceButton = event.target.closest('[data-tech-source]');
      if (sourceButton) {
        ui.source = ui.source === sourceButton.dataset.techSource ? '全部' : sourceButton.dataset.techSource;
        sync(); paint();
        return;
      }
      const modelButton = event.target.closest('[data-tech-model]');
      if (modelButton) {
        ui.model = ui.model === modelButton.dataset.techModel ? '全部' : modelButton.dataset.techModel;
        sync(); paint();
      }
    };
    sync();
    paint();
  }

  /* ---------- 单设备通信诊断（按当前范围 rows 直接定位） ---------- */
  function renderDetail(rows, id) {
    const root = $('content');
    const d = rows.find(item => item.id === id);
    if (!d) {
      root.innerHTML = `<div id="technology" class="tech" data-view="missing">
        <section class="tech-card tech-missing" id="techMissing" role="status">
          <p class="tech-eyebrow">直接定位</p>
          <h2>当前范围没有编号为「${esc(id)}」的在用设备</h2>
          <p class="tech-muted">该编号可能不在当前授权范围、不在用或输入有误。为避免越界，本页不展示范围外或已归档设备的通信与档案信息。</p>
          <div class="tech-actions">
            <a class="tech-link-btn" href="#technology">← 返回技术概览</a>
            <a class="tech-link-btn" href="#devices">到设备列表核对</a>
          </div>
        </section>
      </div>`;
      return;
    }

    const cfg = readSettings();
    const weak = isWeak(d, cfg);
    const compare = timeCompare(d, cfg);
    const idPath = encodeURIComponent(d.id);
    root.innerHTML = `<div id="technology" class="tech" data-view="detail">
      <a class="tech-back" id="techBack" href="#technology">← 返回技术概览</a>
      <section class="tech-card tech-detail" id="techDetail" data-device-id="${esc(d.id)}" aria-labelledby="techDetailTitle">
        <div class="tech-detail-head">
          <div>
            <p class="tech-eyebrow">通信诊断 · ${esc(d.source)} / ${esc(d.model)}</p>
            <h2 id="techDetailTitle">${esc(d.id)}</h2>
            <p class="tech-muted">${esc(d.type)} · ${esc(areaName(d))}</p>
          </div>
          <div class="tech-badges">
            ${statusBadge(d.status)}
            ${d.fault ? `<span class="tech-badge is-fault">${esc(d.fault)}</span>` : ''}
            ${weak ? '<span class="tech-badge is-weak">信号偏弱</span>' : ''}
          </div>
        </div>
        <div class="tech-actions">
          <a class="tech-link-btn" href="#device/${idPath}">完整设备档案 →</a>
          ${d.point ? `<a class="tech-link-btn" href="#point/${encodeURIComponent(d.point)}">安装点档案 →</a>` : ''}
          <a class="tech-link-btn" href="#system">系统配置（${cfg.offlineHours} 小时 / ${cfg.weakSignal} dBm）→</a>
        </div>
        <p class="tech-callout">只读技术诊断：不连接真实设备、不探测实时连通性。以下状态与读数全部来自固定样例，演示时钟 ${esc(demoLabel())}；未知与未上报均不并入离线。</p>
        <dl class="tech-fact-grid">
          <div class="tech-fact"><dt>样例状态</dt><dd>${statusBadge(d.status)}<small>${esc(statusDescription(d))}</small></dd></div>
          <div class="tech-fact"><dt>电量读数</dt><dd>${batteryLabel(d)}<small>${esc(batteryNote(d))}</small></dd></div>
          <div class="tech-fact"><dt>信号读数</dt><dd>${signalLabel(d)} ${weak ? '<span class="tech-badge is-weak">信号偏弱</span>' : ''}<small>${esc(signalNote(d, cfg))}</small></dd></div>
          <div class="tech-fact"><dt>故障标注</dt><dd>${d.fault ? esc(d.fault) : '样例未标注故障'}<small>${esc(faultNote(d))}</small></dd></div>
          <div class="tech-fact"><dt>来源与型号</dt><dd>${esc(d.source)} · ${esc(d.model)}<small>设备类型：${esc(d.type)}；取自样例登记值，不代表真实接入或控制能力。</small></dd></div>
          <div class="tech-fact is-wide"><dt>最后通信时间与离线时限对照</dt><dd>${d.last ? esc(d.last) : '—（无最后通信记录）'}<small>${esc(compare.text)}</small></dd></div>
        </dl>
      </section>
      <details class="tech-card">
        <summary>查看诊断依据</summary>
        <ul class="tech-diagnosis-list">
          <li><b>离线时限：</b>平台统一 ${cfg.offlineHours} 小时（默认 72 小时），不按单位、型号或单台设备覆盖；以最后一次有效主动上报为计时起点。本页仅作对照，不重算样例状态。</li>
          <li><b>低电量判断：</b>只有样例明确标注低电量故障时才展示；不按电量百分比或电压推算阈值。</li>
          <li><b>信号偏弱提示：</b>当前阈值 ${cfg.weakSignal} dBm，仅用于本页排查提示，不改变在线/离线、故障、报警或通知。</li>
          <li><b>未知与未上报：</b>与离线分开展示；缺失读数显示「—」，不显示为 0，不编造结论。</li>
          <li><b>变更入口：</b>离线时限与偏弱阈值可在<a href="#system">系统配置</a>中修改，保存前二次确认。</li>
        </ul>
      </details>
    </div>`;
  }

  function render(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const parts = route().split('/');
    if (parts[0] === 'technology' && parts.length > 1) {
      const raw = parts.slice(1).join('/');
      let id = raw;
      try { id = decodeURIComponent(raw); } catch { /* 保留原始段用于缺失提示 */ }
      if (id) { renderDetail(list, id); return; }
    }
    renderOverview(list);
  }

  /* ---------- 本机系统状态与配置 ---------- */
  function selectOptions(values, selected, label) {
    return values.map(value => `<option value="${value}"${value === selected ? ' selected' : ''}>${esc(label(value))}</option>`).join('');
  }
  function renderSystem(rows) {
    const cfg = readSettings();
    const counts = STATUS_ORDER.map(status => `${status} ${tally(rows, d => d.status === status)}`);
    const other = tally(rows, d => !STATUS_ORDER.includes(d.status));
    if (other) counts.push(`其他 ${other}`);
    const pending = AlarmDesk.pending();
    const clockText = demoLabel();
    const root = $('content');
    root.innerHTML = `<div id="system" class="tech system" data-view="system">
      <section class="tech-card tech-runtime" aria-labelledby="systemRuntimeTitle">
        <div class="tech-section-head">
          <h2 id="systemRuntimeTitle">运行状态</h2>
          <span class="tech-badge">只读状态</span>
        </div>
        <p class="tech-callout">仅本机演示。未接入服务器监控，资源占用、数据库及备份状态未知。</p>
        <div class="tech-runtime-grid" id="systemStatus">
          <article class="tech-runtime-card" data-runtime="clock"><span>演示时钟</span><strong id="systemClock">${esc(clockText)}</strong><small>演示年 2026 · 固定样例快照，随换机、复核等演示动作推进。</small></article>
          <article class="tech-runtime-card" data-runtime="scope"><span>当前范围在用设备</span><strong id="systemScope">${rows.length} 台</strong><small>${esc(scopeText())} · ${counts.join(' / ')}；未知不并入离线。</small></article>
          <article class="tech-runtime-card" data-runtime="mode"><span>运行方式</span><strong id="systemMode">静态原型 · 本机演示</strong><small>演示进度保存在当前浏览器；不连接业务服务器。本机存储不可用时刷新会丢失进度。</small></article>
          <article class="tech-runtime-card" data-runtime="external"><span>外部连接与控制</span><strong id="systemExternal">未连接</strong><small>不发送短信、语音或业务请求；不写入真实平台；不控制真实设备。</small></article>
          <article class="tech-runtime-card" data-runtime="alarm"><span>本机报警演示</span><strong id="systemAlarm">${pending} 组待复核</strong><small>来自当前范围报警样例；复核只记入本机演示，不触发真实通知。</small></article>
        </div>
      </section>

      <section class="tech-card" aria-labelledby="systemConfigTitle">
        <div class="tech-section-head">
          <div><h2 id="systemConfigTitle">通信排查设置</h2><p class="tech-muted">用于接入概览和单台诊断，适用于所有演示单位。</p></div>
          <a class="tech-link-btn" href="#technology">查看技术概览 →</a>
        </div>
        <form id="systemConfig" class="tech-form" novalidate>
          <div class="tech-field">
            <label for="systemOfflineHours">离线时限对照</label>
            <select id="systemOfflineHours" name="offlineHours">${selectOptions(OFFLINE_OPTIONS, cfg.offlineHours, v => `${v} 小时${v === 72 ? '（默认）' : ''}`)}</select>
            <p class="tech-help">对照最后有效主动上报时间，不重算样例中的在线状态。</p>
          </div>
          <div class="tech-field">
            <label for="systemWeakSignal">信号偏弱提示阈值</label>
            <select id="systemWeakSignal" name="weakSignal">${selectOptions(SIGNAL_OPTIONS, cfg.weakSignal, v => `${v} dBm${v === -95 ? '（默认）' : ''}`)}</select>
            <p class="tech-help">低于该值的信号读数会在技术概览与通信诊断中标记为「信号偏弱」。仅技术排查提示，不改变在线/离线、故障、报警或通知规则。</p>
          </div>
          <p class="tech-warn" id="systemConfigError" role="alert"></p>
          <div class="tech-form-actions">
            <button type="submit" class="primary" id="systemSave">保存配置</button>
            <span class="tech-muted" id="systemEffective">当前生效：离线时限 ${cfg.offlineHours} 小时 · 信号偏弱阈值 ${cfg.weakSignal} dBm</span>
          </div>
        </form>
      </section>
      <div id="choiceSettings"></div>
    </div>`;

    $('systemConfig').onsubmit = event => {
      event.preventDefault();
      const error = $('systemConfigError');
      error.textContent = '';
      const next = {
        offlineHours: Number($('systemOfflineHours').value),
        weakSignal: Number($('systemWeakSignal').value)
      };
      if (!OFFLINE_OPTIONS.includes(next.offlineHours) || !SIGNAL_OPTIONS.includes(next.weakSignal)) {
        error.textContent = '请选择有效的离线时限与信号阈值。';
        return;
      }
      if (next.offlineHours === cfg.offlineHours && next.weakSignal === cfg.weakSignal) {
        error.textContent = '配置没有变化，无需保存。';
        return;
      }
      const summary = [
        `平台统一离线时限：${cfg.offlineHours} 小时 → ${next.offlineHours} 小时`,
        `信号偏弱提示阈值：${cfg.weakSignal} dBm → ${next.weakSignal} dBm`,
        '',
        '仅保存到本机演示进度，并立即用于技术概览与通信诊断的时限/阈值对照。',
        '不连接真实平台或设备，不改写固定样例状态，不影响报警复核或通知演示。'
      ].join('\n');
      confirmAction('保存系统配置？', summary, () => {
        const current = state.tech && typeof state.tech === 'object' ? state.tech : {};
        save({ tech: { ...current, settings: next } });
      });
    };
  }

  return { render, system: renderSystem, reset(){Object.assign(ui,{source:'全部',model:'全部',term:''});} };
})();
