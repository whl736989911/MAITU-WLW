const Contacts = (() => {
  const VERSION = 1;
  const PHONE_RE = /^1[3-9]\d{9}$/;
  const CONTROL_RE = /[\u0000-\u001f\u007f]/;
  const CONDITIONS = {
    unreviewed: {label:'超过等待时间仍未人工复核', action:'仍未人工复核时升级'},
    voice_unanswered: {label:'当前级全部语音电话均未接听', action:'当前级全部语音电话均未接听时升级'},
    continuous: {label:'设备持续报警达到等待时间', action:'设备持续报警达到等待时间时升级'}
  };
  const MODES = {
    sequential: '逐级通知',
    parallel: '同级并发'
  };
  const DEFAULT_LEVEL_NAMES = ['一级','二级','三级','四级','五级','六级','七级','八级','九级','十级'];
  const ui = {tab:'contacts', query:'', unit:'all', status:'all'};

  const str = value => value == null ? '' : String(value);
  const esc = value => escapeHtml(str(value));
  const norm = value => str(value).trim().replace(/\s+/g, ' ').toLowerCase();
  const cleanPhone = value => str(value).replace(/[\s-]/g, '');
  const copy = value => JSON.parse(JSON.stringify(value));
  const maskPhone = value => {
    const phone = cleanPhone(value);
    return PHONE_RE.test(phone) ? phone.slice(0,3) + '****' + phone.slice(-4) : '号码无效';
  };
  function uid(prefix, taken = []) {
    let id;
    do { id = prefix + Date.now().toString(36) + Math.random().toString(36).slice(2,6); }
    while (taken.includes(id));
    return id;
  }
  function notify(message) {
    const node = $('notice');
    if (node) node.textContent = message;
  }
  function closeDrawer() {
    const popup = $('popup');
    if (popup && popup.open) popup.close();
  }
  function readInt(value, fallback) {
    if (value === '' || value == null) return fallback;
    const number = Number(value);
    return Number.isInteger(number) ? number : fallback;
  }
  function clampInt(value, min, max, fallback) {
    const number = Number(value);
    return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
  }

  // Locations are addressed by stable area indices; a deleted location leaves a sparse slot.
  function activeAreaIndices() {
    const out = [];
    areas.forEach((area, index) => { if (area) out.push(index); });
    return out;
  }
  function activeUnits() {
    const seen = new Set();
    areas.forEach(area => { if (area && !seen.has(area.unit)) seen.add(area.unit); });
    return [...seen];
  }
  function visibleUnits() {
    return [...new Set([...scope].map(i=>areas[i].unit))];
  }
  function visibleContacts(d) {
    if (areas.every((_,i)=>scope.has(i))) return d.contacts;
    const units = visibleUnits();
    return d.contacts.filter(contact=>contact.bindings.some(({scope:target})=>{
      if(target.kind==='unit')return units.includes(target.unit);
      if(target.kind==='point')return scope.has(Ledger.site(target.point)?.area);
      return [...scope].some(i=>Organization.path(i).includes(target.area));
    }));
  }
  function areaPath(areaIndex) {
    const area = areas[areaIndex];
    return area ? area.name : '';
  }

  const siteByPoint = Ledger.site;
  const siteLabel = Ledger.label;
  function sitePlainLabel(site) {
    if (!site) return '';
    const unit = areas[site.area]?.unit;
    return unit ? `${unit} / ${siteLabel(site)}` : siteLabel(site);
  }
  function siteUnit(site) {
    return site && areas[site.area] ? areas[site.area].unit : null;
  }
  const activeSites = () => Ledger.sites().filter(site=>!site.retired);
  const siteDeviceIds = point => Ledger.used(point).map(device=>device.id);
  function siteHasDevices(site) {
    return Boolean(site && siteDeviceIds(site.point).length);
  }
  function pointContext(point) {
    const site = siteByPoint(point);
    const pointKey = str(point);
    if (!site) return {site:null, active:false, unit:null, area:null, point:pointKey};
    const unit = siteUnit(site);
    const active = !site.retired && Boolean(unit);
    return {site, active, unit, area:site.area, point:pointKey};
  }

  function scopeUnitLoose(scope) {
    if (!scope) return null;
    if (scope.kind === 'unit') return str(scope.unit) || null;
    if (scope.kind === 'area') return areas[scope.area]?.unit || null;
    if (scope.kind === 'point') return siteUnit(siteByPoint(scope.point));
    return null;
  }
  function scopeValid(scope) {
    if (!scope) return false;
    if (scope.kind === 'unit') return activeUnits().includes(scope.unit);
    if (scope.kind === 'area') return Number.isInteger(scope.area) && Boolean(areas[scope.area]);
    if (scope.kind === 'point') {
      const site = siteByPoint(scope.point);
      return Boolean(site && !site.retired && areas[site.area]);
    }
    return false;
  }
  function scopeText(scope) {
    if (!scope) return '未设置接收范围';
    if (scope.kind === 'unit') return scope.unit ? `单位 · ${scope.unit}` : '单位 · 未选择';
    if (scope.kind === 'area') {
      const area = areas[scope.area];
      return area ? `位置 · ${area.unit} / ${area.name}` : `位置 · 已失效（下标 ${str(scope.area)}）`;
    }
    if (scope.kind === 'point') {
      const site = siteByPoint(scope.point);
      if (!site) return `安装点 · 已失效（${str(scope.point) || '未选择'}）`;
      const unit = siteUnit(site);
      return `安装点 · ${unit ? unit + ' / ' : ''}${siteLabel(site)}${site.retired ? '（已归档）' : ''}`;
    }
    return '未设置接收范围';
  }
  function scopeKey(scope) {
    if (!scope) return '';
    if (scope.kind === 'unit') return `unit:${str(scope.unit)}`;
    if (scope.kind === 'area') return `area:${str(scope.area)}`;
    if (scope.kind === 'point') return `point:${str(scope.point)}`;
    return '';
  }

  // ---- Persisted shape and normalization ------------------------------------------------
  function defaultSchemes() {
    return [
      {
        id:'scheme-standard', name:'标准逐级通知', mode:'sequential', condition:'unreviewed',
        levels:[
          {name:'一级', wait:0, repeat:true, interval:10},
          {name:'二级', wait:5, repeat:false, interval:10},
          {name:'三级', wait:10, repeat:false, interval:10}
        ]
      },
      {
        id:'scheme-parallel', name:'同级并发通知', mode:'parallel', condition:'unreviewed',
        levels:[
          {name:'一级', wait:0, repeat:true, interval:10},
          {name:'二级', wait:0, repeat:false, interval:10}
        ]
      }
    ];
  }
  function defaultLevelName(index) {
    return DEFAULT_LEVEL_NAMES[index] || `${index + 1}级`;
  }
  function defaultsData() {
    const schemes = defaultSchemes();
    const units = {};
    activeUnits().forEach(unit => { units[unit] = {scheme:schemes[0].id, requireResident:false}; });
    const unitList = activeUnits();
    const primary = unitList[0] || '';
    const areaIndices = activeAreaIndices();
    const communityArea = areaIndices.find(index => areas[index].unit === primary && index !== areaIndices[0]);
    const pointIndices = activeSites().map(site => site.point);
    const contacts = [];
    if (primary) {
      contacts.push({
        id:'contact-property', name:'陈师傅（物业值班）', phone:'13800138001', note:'轮岗交接专用值班手机',
        bindings:[{id:'binding-property', scope:{kind:'unit', unit:primary}, level:0, sms:true, voice:true}]
      });
    }
    if (communityArea !== undefined) {
      contacts.push({
        id:'contact-community', name:'青川社区值班', phone:'13900139001', note:'社区协同值班号码',
        bindings:[{id:'binding-community', scope:{kind:'area', area:communityArea}, level:1, sms:true, voice:true}]
      });
    }
    if (pointIndices.includes('west')) {
      contacts.push({
        id:'contact-west', name:'王阿姨', phone:'13600136001', note:'西侧楼道住户',
        bindings:[{id:'binding-west', scope:{kind:'point', point:'west'}, level:0, sms:true, voice:true}]
      });
    }
    if (pointIndices.includes('east')) {
      contacts.push({
        id:'contact-east', name:'', phone:'13500135001', note:'东侧楼道住户，仅登记号码',
        bindings:[{id:'binding-east', scope:{kind:'point', point:'east'}, level:0, sms:true, voice:true}]
      });
    }
    return {version:VERSION, schemes, units, contacts};
  }
  function normalizeScope(scope) {
    if (!scope || typeof scope !== 'object') return {kind:'unit', unit:''};
    if (scope.kind === 'unit') return {kind:'unit', unit:str(scope.unit)};
    if (scope.kind === 'area') {
      const number = Number(scope.area);
      return {kind:'area', area:Number.isInteger(number) ? number : NaN};
    }
    if (scope.kind === 'point') return {kind:'point', point:str(scope.point)};
    return {kind:'unit', unit:''};
  }
  function normalizeLevel(level, index, scheme) {
    const source = level && typeof level === 'object' ? level : {};
    const name = str(source.name).trim().slice(0,12) || defaultLevelName(index);
    const first = index === 0;
    const wait = first ? 0 : clampInt(source.wait, 0, 1440, 5);
    const repeat = source.repeat === true;
    const interval = clampInt(source.interval, 1, 1440, 10);
    return {name, wait, repeat, interval};
  }
  function normalizeScheme(scheme, index) {
    if (!scheme || typeof scheme !== 'object') return null;
    const mode = scheme.mode === 'parallel' ? 'parallel' : 'sequential';
    let levels = Array.isArray(scheme.levels)
      ? scheme.levels.map((level, levelIndex) => normalizeLevel(level, levelIndex))
      : [];
    if (!levels.length) levels = [normalizeLevel({name:'一级', wait:0, repeat:true, interval:10}, 0)];
    return {
      id:str(scheme.id) || `scheme-${index + 1}`,
      name:str(scheme.name).trim().slice(0,30) || `方案 ${index + 1}`,
      mode,
      condition:CONDITIONS[scheme.condition] ? scheme.condition : 'unreviewed',
      levels
    };
  }
  function normalizeBinding(binding, contactId, index) {
    const source = binding && typeof binding === 'object' ? binding : {};
    let level = 0;
    if (source.level === null || source.level === '') level = null;
    else {
      const number = Number(source.level);
      level = Number.isInteger(number) ? number : 0;
    }
    return {
      id:str(source.id) || `binding-${contactId}-${index + 1}`,
      scope:normalizeScope(source.scope),
      level,
      sms:source.sms !== false,
      voice:source.voice !== false
    };
  }
  function normalizeContact(contact, index) {
    if (!contact || typeof contact !== 'object') return null;
    const id = str(contact.id) || `contact-${index + 1}`;
    const seen = new Set();
    const bindings = [];
    (Array.isArray(contact.bindings) ? contact.bindings : []).forEach((binding, bindingIndex) => {
      const normalized = normalizeBinding(binding, id, bindingIndex);
      while (seen.has(normalized.id)) normalized.id = uid('binding-', [...seen]);
      seen.add(normalized.id);
      bindings.push(normalized);
    });
    return {
      id,
      name:str(contact.name).trim().slice(0,24),
      phone:cleanPhone(contact.phone),
      note:str(contact.note).trim().slice(0,80),
      bindings
    };
  }
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultsData();
    const schemes = [];
    const seenSchemes = new Set();
    (Array.isArray(raw.schemes) ? raw.schemes : []).forEach((item, index) => {
      const scheme = normalizeScheme(item, index);
      if (!scheme) return;
      while (seenSchemes.has(scheme.id)) scheme.id = uid('scheme-', [...seenSchemes]);
      seenSchemes.add(scheme.id);
      schemes.push(scheme);
    });
    if (!schemes.length) schemes.push(...defaultSchemes());
    const validSchemeIds = new Set(schemes.map(scheme => scheme.id));
    const units = {};
    activeUnits().forEach(unit => {
      const source = raw.units && typeof raw.units[unit] === 'object' ? raw.units[unit] : {};
      units[unit] = {
        scheme:validSchemeIds.has(source.scheme) ? source.scheme : schemes[0].id,
        requireResident:source.requireResident === true
      };
    });
    const contacts = [];
    const seenContacts = new Set();
    const sourceContacts = Array.isArray(raw.contacts) ? raw.contacts : [];
    sourceContacts.forEach((item, index) => {
      const contact = normalizeContact(item, index);
      if (!contact) return;
      while (seenContacts.has(contact.id)) contact.id = uid('contact-', [...seenContacts]);
      seenContacts.add(contact.id);
      contacts.push(contact);
    });
    return {version:VERSION, schemes, units, contacts};
  }
  function data() {
    return state.contacts ??= defaultsData();
  }
  function load(raw) {
    Object.assign(ui,{tab:'contacts', query:'', unit:'all', status:'all'});
    return normalize(raw);
  }

  function schemeById(id, d) {
    return d.schemes.find(scheme => scheme.id === id) || null;
  }
  function unitScheme(unit, d) {
    const id = d.units?.[unit]?.scheme;
    return d.schemes.find(scheme => scheme.id === id) || null;
  }
  function ownerUnit(scope) {
    if (!scopeValid(scope)) return null;
    return scopeUnitLoose(scope);
  }
  function levelName(level, index) {
    return str(level?.name).trim() || defaultLevelName(index);
  }
  function bindingScheme(binding, d) {
    const unit = scopeUnitLoose(binding?.scope);
    if (!unit || !d.units?.[unit]) return {unit:null, scheme:null};
    return {unit, scheme:unitScheme(unit, d)};
  }
  function bindingValid(binding, contact, d) {
    if (!binding || !contact) return false;
    if (!PHONE_RE.test(cleanPhone(contact.phone))) return false;
    if (!binding.sms && !binding.voice) return false;
    if (!scopeValid(binding.scope)) return false;
    const unit = ownerUnit(binding.scope);
    if (!unit || !d.units?.[unit]) return false;
    const scheme = unitScheme(unit, d);
    if (!scheme) return false;
    return Number.isInteger(binding.level) && binding.level >= 0 && binding.level < scheme.levels.length;
  }
  function scopeMatches(scope, ctx) {
    if (!scope || !ctx || !ctx.active) return false;
    if (scope.kind === 'unit') return scope.unit === ctx.unit;
    if (scope.kind === 'area') {
      return Number.isInteger(scope.area) && Organization.path(ctx.area).includes(scope.area);
    }
    if (scope.kind === 'point') return str(scope.point) === ctx.point;
    return false;
  }
  function matchedBindings(point, d = data()) {
    const ctx = pointContext(point);
    if (!ctx.active) return [];
    const out = [];
    d.contacts.forEach(contact => {
      contact.bindings.forEach(binding => {
        if (!bindingValid(binding, contact, d)) return;
        if (!scopeMatches(binding.scope, ctx)) return;
        const scheme = unitScheme(ctx.unit, d);
        const level = scheme && Number.isInteger(binding.level) ? scheme.levels[binding.level] : null;
        out.push({contact, binding, unit:ctx.unit, scheme, levelIndex:binding.level, level});
      });
    });
    return out;
  }
  function missingForData(point, d) {
    return matchedBindings(point, d).length === 0;
  }
  function applies(point, channel) {
    if (channel !== 'sms' && channel !== 'voice') return false;
    return matchedBindings(point, data()).some(item => item.binding[channel] === true);
  }
  function contactLabel(contact) {
    const name = str(contact?.name).trim();
    return name || maskPhone(contact?.phone);
  }
  function contactTouchesUnit(contact, unit, d) {
    return contact.bindings.some(binding => scopeUnitLoose(binding.scope) === unit);
  }
  function contactHasValidBinding(contact, d) {
    return contact.bindings.some(binding => bindingValid(binding, contact, d));
  }

  // Direct location bindings only: moving a node changes which points those bindings cover.
  function affected(indices) {
    const targets = new Set();
    if (Number.isInteger(indices)) targets.add(indices);
    else if (indices && typeof indices[Symbol.iterator] === 'function') {
      for (const value of indices) {
        const number = Number(value);
        if (Number.isInteger(number)) targets.add(number);
      }
    }
    if (!targets.size) return [];
    const names = [];
    const seen = new Set();
    data().contacts.forEach(contact => {
      const direct = contact.bindings.some(binding =>
        binding.scope?.kind === 'area' && targets.has(Number(binding.scope.area)));
      if (!direct || seen.has(contact.id)) return;
      seen.add(contact.id);
      names.push(contactLabel(contact));
    });
    return names;
  }

  function hasValidResident(point, d) {
    return d.contacts.some(contact => contact.bindings.some(binding =>
      bindingValid(binding, contact, d) && binding.scope.kind === 'point' &&
      str(binding.scope.point) === str(point)));
  }
  function unitValidBindingCount(unit, d) {
    let count = 0;
    d.contacts.forEach(contact => contact.bindings.forEach(binding => {
      if (bindingValid(binding, contact, d) && ownerUnit(binding.scope) === unit) count++;
    }));
    return count;
  }
  function coverage(d = data()) {
    const severe = [];
    const reminders = [];
    activeSites().forEach(site => {
      if (!scope.has(site.area)) return;
      const devices=Ledger.used(site.point).filter(d=>d.type!=='网关').map(d=>d.id);
      if (!devices.length) return;
      const unit = siteUnit(site);
      const entry = {site, unit, devices};
      if (missingForData(site.point, d)) {
        severe.push(entry);
      } else if (d.units?.[unit]?.requireResident && !hasValidResident(site.point, d)) {
        reminders.push(entry);
      }
    });
    return {severe, reminders};
  }
  function coverageDiff(beforeD, afterD) {
    const before = new Map();
    activeSites().forEach(site => {
      if (siteHasDevices(site) && missingForData(site.point, beforeD)) before.set(site.point, site);
    });
    const after = new Map();
    activeSites().forEach(site => {
      if (siteHasDevices(site) && missingForData(site.point, afterD)) after.set(site.point, site);
    });
    return {
      added:[...after.entries()].filter(([point]) => !before.has(point)).map(([,site]) => site),
      fixed:[...before.entries()].filter(([point]) => !after.has(point)).map(([,site]) => site)
    };
  }

  // ---- Shared labels -------------------------------------------------------------------
  function channelText(binding) {
    const channels = [binding.sms ? '短信' : '', binding.voice ? '语音' : ''].filter(Boolean);
    return channels.length ? channels.join('、') : '未开启渠道';
  }
  function triggerText(scheme, index) {
    if (scheme.mode === 'parallel') return '火警触发后与各级同时通知';
    if (index === 0) return '火警触发后立即通知';
    const level = scheme.levels[index];
    const wait = Math.max(0, readInt(level?.wait, 0));
    const ahead = wait > 0 ? `上一级通知后等待 ${wait} 分钟` : '上一级通知后立即';
    return `${ahead}，${CONDITIONS[scheme.condition]?.action || CONDITIONS.unreviewed.action}`;
  }
  function repeatText(level) {
    return level?.repeat
      ? `重复提醒开启，间隔 ${clampInt(level.interval, 1, 1440, 10)} 分钟（有新有效火警且未复核时才再次通知）`
      : '仅在到达该级时通知一次';
  }
  function repeatShort(level) {
    return level?.repeat
      ? `重复提醒每 ${clampInt(level.interval, 1, 1440, 10)} 分钟`
      : '仅到达时通知一次';
  }
  function modeDescription(mode) {
    return mode === 'parallel'
      ? '同级并发：各级在火警触发后同时通知，不等待升级；同一级内各联系人同时发起。'
      : '逐级通知：一级立即通知；后续各级按升级条件与等待时间升级。同一级内各联系人同时发起。';
  }
  function levelsSummary(scheme) {
    return scheme.levels.map((level, index) =>
      `${levelName(level, index)}（${triggerText(scheme, index)}；${repeatShort(level)}）`).join('、');
  }
  function describeBinding(binding, d) {
    const {scheme} = bindingScheme(binding, d);
    const level = scheme && Number.isInteger(binding.level) ? scheme.levels[binding.level] : null;
    const levelText = level ? levelName(level, binding.level) : (Number.isInteger(binding.level) ? '级别已失效' : '未设级别');
    return `${scopeText(binding.scope)} · ${levelText} · ${channelText(binding)}`;
  }
  function bindingLineHTML(binding, contact, d) {
    const {scheme} = bindingScheme(binding, d);
    const level = scheme && Number.isInteger(binding.level) ? scheme.levels[binding.level] : null;
    const issues = [];
    if (!PHONE_RE.test(cleanPhone(contact.phone))) issues.push('号码无效');
    if (!scopeValid(binding.scope)) issues.push('绑定范围已失效');
    else if (!scopeUnitLoose(binding.scope)) issues.push('找不到所属单位');
    if (!scheme) issues.push('单位未配置方案');
    else if (!level) issues.push(`方案「${scheme.name}」无此级别`);
    if (!binding.sms && !binding.voice) issues.push('未开启渠道');
    const valid = issues.length === 0;
    const levelText = level
      ? `${scheme.name} / ${levelName(level, binding.level)}`
      : (Number.isInteger(binding.level) ? `级别已失效（${binding.level + 1}）` : '未设级别');
    return `<li class="contacts-binding-line${valid ? '' : ' is-invalid'}">
      <span>${esc(scopeText(binding.scope))}</span>
      <span>${esc(levelText)}</span>
      <span>${esc(channelText(binding))}</span>
      ${valid ? '' : `<span class="contacts-issue">${esc(issues.join('；'))}（不计入火警通知）</span>`}
    </li>`;
  }

  // ---- Main page -----------------------------------------------------------------------
  function render() {
    const root = $('content');
    if (!root) return;
    const d = data();
    const units = visibleUnits();
    if (ui.unit !== 'all' && !units.includes(ui.unit)) ui.unit = 'all';
    if(route()==='contacts/coverage')ui.tab='coverage';
    const check = coverage(d);
    root.innerHTML = `<div id="contacts" class="contacts">
      <div class="contacts-tabs" role="tablist" aria-label="通知配置">
        <button type="button" role="tab" class="contacts-tab" data-contacts-tab="contacts" aria-selected="${ui.tab === 'contacts'}">通知联系人 <b>${visibleContacts(d).length}</b></button>
        <button type="button" role="tab" class="contacts-tab" data-contacts-tab="schemes" aria-selected="${ui.tab === 'schemes'}">通知方案 <b>${d.schemes.length}</b></button>
        <button type="button" role="tab" class="contacts-tab" data-contacts-tab="coverage" aria-selected="${ui.tab === 'coverage'}">覆盖检查 ${check.severe.length ? `<b class="contacts-severe-count">${check.severe.length}</b>` : '<b>0</b>'}</button>
      </div>
      <div id="contactsBody"></div>
    </div>`;
    paintBody();
    bindRoot();
  }
  function paintBody() {
    const body = $('contactsBody');
    if (!body) return;
    document.querySelectorAll('#contacts .contacts-tab').forEach(tab => {
      tab.setAttribute('aria-selected', String(tab.dataset.contactsTab === ui.tab));
    });
    if (ui.tab === 'schemes') body.innerHTML = schemesHTML();
    else if (ui.tab === 'coverage') body.innerHTML = coverageHTML();
    else {
      body.innerHTML = contactsTabHTML();
      paintContactList();
    }
  }
  function bindRoot() {
    const root = $('contacts');
    if (!root) return;
    root.onclick = event => {
      const tab = event.target.closest('[data-contacts-tab]');
      if (tab) {
        ui.tab = tab.dataset.contactsTab;
        if(route()==='contacts/coverage'&&ui.tab!=='coverage')history.replaceState(null,'','#contacts');
        render();return;
      }
      const addPoint = event.target.closest('[data-add-point]');
      if (addPoint) { add(addPoint.dataset.addPoint); return; }
      const action = event.target.closest('[data-action]');
      if (!action || action.disabled) return;
      const id = action.dataset.id || '';
      switch (action.dataset.action) {
        case 'new-contact': openContactEditor(); break;
        case 'edit-contact': openContactEditor(id); break;
        case 'delete-contact': removeContact(id); break;
        case 'new-scheme': openSchemeEditor(); break;
        case 'edit-scheme': openSchemeEditor(id); break;
        case 'copy-scheme': openSchemeEditor(null, {templateId:id}); break;
        case 'delete-scheme': removeScheme(id); break;
        case 'delete-level': openDeleteLevel(id, Number(action.dataset.level)); break;
      }
    };
    root.oninput = event => {
      if (event.target.id !== 'contactsQuery') return;
      ui.query = event.target.value;
      paintContactList();
    };
    root.onchange = event => {
      const target = event.target;
      if (target.id === 'contactsUnitFilter') { ui.unit = target.value; paintContactList(); return; }
      if (target.id === 'contactsStatusFilter') { ui.status = target.value; paintContactList(); return; }
      if (target.dataset.unitScheme !== undefined) { changeUnitScheme(target.dataset.unitScheme, target.value, target); return; }
      if (target.dataset.unitResident !== undefined) { changeUnitResident(target.dataset.unitResident, target.checked); }
    };
  }

  function contactsTabHTML() {
    const units = visibleUnits();
    return `<section class="contacts-toolbar" aria-label="筛选联系人">
      <input type="search" id="contactsQuery" value="${esc(ui.query)}" placeholder="搜索姓名、号码、备注或接收范围" aria-label="搜索联系人">
      <select id="contactsUnitFilter" aria-label="按单位筛选">
        <option value="all">全部单位</option>
        ${units.map(unit => `<option value="${esc(unit)}" ${ui.unit === unit ? 'selected' : ''}>${esc(unit)}</option>`).join('')}
      </select>
      <select id="contactsStatusFilter" aria-label="按有效状态筛选">
        <option value="all" ${ui.status === 'all' ? 'selected' : ''}>全部联系人</option>
        <option value="valid" ${ui.status === 'valid' ? 'selected' : ''}>有有效绑定</option>
        <option value="invalid" ${ui.status === 'invalid' ? 'selected' : ''}>无有效绑定</option>
      </select>
      <button type="button" class="primary" data-action="new-contact">新增联系人</button>
    </section>
    <div class="contacts-row-head"><p class="contacts-lead">号码默认脱敏显示；只有编辑时才在表单中核对完整号码。重复号码会在预览中按通知轮次与渠道合并。</p><span id="contactsCount" class="contacts-count"></span></div>
    <div id="contactsList" class="contacts-list"></div>`;
  }
  function paintContactList() {
    const list = $('contactsList');
    if (!list) return;
    const d = data();
    const term = norm(ui.query);
    const available=visibleContacts(d);
    const rows = available.filter(contact => {
      if (ui.unit !== 'all' && !contactTouchesUnit(contact, ui.unit, d)) return false;
      const valid = contactHasValidBinding(contact, d);
      if (ui.status === 'valid' && !valid) return false;
      if (ui.status === 'invalid' && valid) return false;
      if (!term) return true;
      const haystack = [
        contact.name, contact.phone, contact.note,
        ...contact.bindings.map(binding => scopeText(binding.scope))
      ].join(' ').toLowerCase();
      return haystack.includes(term);
    });
    const count = $('contactsCount');
    if (count) count.textContent = `显示 ${rows.length} / ${available.length} 位`;
    if (!rows.length) {
      list.innerHTML = `<p class="contacts-empty">${d.contacts.length ? '没有匹配当前条件的联系人。' : '尚未登记通知联系人。'}</p>`;
      return;
    }
    list.innerHTML = rows.map(contact => {
      const label = contactLabel(contact);
      const masked = maskPhone(contact.phone);
      const lines = contact.bindings.length
        ? contact.bindings.map(binding => bindingLineHTML(binding, contact, d)).join('')
        : '<li class="contacts-muted">尚未绑定接收范围，不参与火警通知。</li>';
      return `<article class="contacts-item">
        <div class="contacts-item-head">
          <div class="contacts-item-title">
            <h3>${esc(label)}</h3>
            <p class="contacts-phone">${esc(masked)}${contact.name ? '' : ' · 未填名称，默认显示脱敏号码'}${contact.note ? ` · 备注：${esc(contact.note)}` : ''}</p>
          </div>
          <div class="contacts-actions">
            <button type="button" class="contacts-action" data-action="edit-contact" data-id="${esc(contact.id)}">编辑</button>
            <button type="button" class="contacts-action is-danger" data-action="delete-contact" data-id="${esc(contact.id)}">删除</button>
          </div>
        </div>
        <ul class="contacts-binding-list">${lines}</ul>
      </article>`;
    }).join('');
  }

  function schemesHTML() {
    const d = data();
    const units = visibleUnits();
    return `<section class="contacts-panel contacts-unit-settings">
      <div class="contacts-item-head">
        <div><h3>单位与通知方案</h3><p class="contacts-help">每个单位选择一套方案，多个单位可以共用；联系人、号码和接收范围不随方案共享。</p></div>
      </div>
      <div class="contacts-unit-list">
        ${units.map(unit => {
          const config = d.units[unit];
          const scheme = schemeById(config.scheme, d);
          return `<div class="contacts-unit-row" data-unit-row="${esc(unit)}">
            <div class="contacts-unit-name"><strong>${esc(unit)}</strong><span class="contacts-muted">${scheme ? `${scheme.levels.length} 个级别` : '未配置方案'}</span></div>
            <label class="contacts-label-block">通知方案
              <select data-unit-scheme="${esc(unit)}" aria-label="${esc(unit)}的通知方案">
                ${d.schemes.map(item => `<option value="${esc(item.id)}" ${item.id === config.scheme ? 'selected' : ''}>${esc(item.name)}</option>`).join('')}
              </select>
            </label>
            <label class="contacts-check contacts-resident-check">
              <input type="checkbox" data-unit-resident="${esc(unit)}" ${config.requireResident ? 'checked' : ''}>
              要求安装点绑定住户联系人
            </label>
            <span class="contacts-unit-note">${config.requireResident ? '缺少住户联系人时列为配置提醒，不阻断已有接收人。' : '默认关闭；不影响无有效接收人的严重检查。'}</span>
          </div>`;
        }).join('') || '<p class="contacts-empty">当前没有可用单位。</p>'}
      </div>
    </section>
    <div class="contacts-row-head">
      <h3>通知方案</h3>
      <button type="button" class="primary" data-action="new-scheme">新增方案</button>
    </div>
    <p class="contacts-lead">修改被单位共用的方案会先列出受影响单位与规则变化，二次确认后对新触发的火警组生效；进行中的火警组继续按原方案执行。需要单独调整时请复制方案后为单位切换。</p>
    <div class="contacts-scheme-list">
      ${d.schemes.map(scheme => schemeCardHTML(scheme, d)).join('')}
    </div>`;
  }
  function schemeCardHTML(scheme, d) {
    const users = activeUnits().filter(unit => d.units[unit]?.scheme === scheme.id);
    const removable = d.schemes.length > 1 && !users.length;
    const condition = scheme.mode === 'sequential'
      ? `；升级条件：${CONDITIONS[scheme.condition]?.label || CONDITIONS.unreviewed.label}`
      : '';
    const levelRows = scheme.levels.map((level, index) => `<li class="contacts-level-row">
      <span class="contacts-level-index">${index + 1}</span>
      <div class="contacts-level-main">
        <strong>${esc(levelName(level, index))}</strong>
        <p>${esc(triggerText(scheme, index))}；${esc(repeatText(level))}</p>
      </div>
      <button type="button" class="contacts-action" data-action="delete-level" data-id="${esc(scheme.id)}" data-level="${index}" ${scheme.levels.length <= 1 ? 'disabled' : ''}>删除级别</button>
    </li>`).join('');
    return `<article class="contacts-scheme">
      <div class="contacts-item-head">
        <div class="contacts-item-title">
          <h3>${esc(scheme.name)}</h3>
          <p class="contacts-phone">${esc(MODES[scheme.mode])}${esc(condition)} · ${scheme.levels.length} 个级别 · ${users.length ? `被 ${users.length} 个单位使用：${esc(users.join('、'))}` : '未被单位使用'}</p>
        </div>
        <div class="contacts-actions">
          <button type="button" class="contacts-action" data-action="edit-scheme" data-id="${esc(scheme.id)}">编辑</button>
          <button type="button" class="contacts-action" data-action="copy-scheme" data-id="${esc(scheme.id)}">复制</button>
          <button type="button" class="contacts-action is-danger" data-action="delete-scheme" data-id="${esc(scheme.id)}" ${removable ? '' : 'disabled title="被单位使用或只剩一套方案，不能删除"'}>删除</button>
        </div>
      </div>
      <p class="contacts-help">${esc(modeDescription(scheme.mode))} 一级立即通知；后续各级的升级等待与重复提醒间隔相互独立。</p>
      <ol class="contacts-level-list">${levelRows}</ol>
    </article>`;
  }

  function coverageHTML() {
    const d = data();
    const {severe, reminders} = coverage(d);
    const rows = (items, kind) => items.length ? items.map(item => `<div class="contacts-check-item ${kind === 'severe' ? 'is-severe' : ''}">
      <div>
        <strong>${esc(sitePlainLabel(item.site))}</strong>
        <p class="contacts-phone">安装点 ${esc(item.site.point)} · 在用设备：${esc(item.devices.join('、'))}</p>
        <p class="contacts-help">${kind === 'severe' ? '没有任何有效的火警接收人，属于严重异常。' : '已有有效接收人，但单位要求安装点绑定住户联系人；仅列为配置提醒，不阻断向现有接收人发送火警通知。'}</p>
      </div>
      <button type="button" class="contacts-action" data-add-point="${esc(item.site.point)}">添加住户联系人</button>
    </div>`).join('') : `<p class="contacts-ok">${kind === 'severe' ? '当前没有无有效接收人的在用安装点。' : '当前没有缺少住户联系人的配置提醒。'}</p>`;
    return `<section class="contacts-panel">
      <div class="contacts-item-head">
        <div><h3>通知覆盖检查</h3><p class="contacts-help">无有效火警接收人的设备始终列为严重异常；单位开启“要求安装点绑定住户联系人”后，已有有效接收人但安装点缺少住户联系人的情况只列为配置提醒，不重复报严重异常，也不阻止安装登记或向已有合格接收人发送火警通知。</p></div>
        <button type="button" class="contacts-action" data-contacts-tab="schemes">单位设置 →</button>
      </div>
      <div class="contacts-check-stats">
        <div class="contacts-stat ${severe.length ? 'is-severe' : ''}"><span>严重异常 · 点位数</span><strong>${severe.length}</strong><small>无有效火警接收人</small></div>
        <div class="contacts-stat"><span>配置提醒 · 点位数</span><strong>${reminders.length}</strong><small>已有接收人但缺住户联系人</small></div>
        <div class="contacts-stat"><span>覆盖检查方式</span><strong>只读</strong><small>不发送、不扣次、不改变警情</small></div>
      </div>
    </section>
    <section class="contacts-panel contacts-check-panel">
      <div class="contacts-row-head"><h3>严重异常 · 无有效火警接收人</h3><span class="contacts-count">${severe.length} 个在用安装点</span></div>
      ${rows(severe, 'severe')}
    </section>
    <section class="contacts-panel contacts-check-panel">
      <div class="contacts-row-head"><h3>配置提醒 · 缺少住户联系人</h3><span class="contacts-count">${reminders.length} 个在用安装点</span></div>
      ${rows(reminders, 'reminder')}
    </section>
    <p class="contacts-preview-note">以上检查按当前本机样例和已启用单位设置计算；预检结果不发送任何通知，也不扣减短信或语音次数。</p>`;
  }

  // ---- Read-only preview for device and point files ------------------------------------
  function invalidMatchCount(point, ctx, d) {
    let count = 0;
    d.contacts.forEach(contact => contact.bindings.forEach(binding => {
      if (!scopeMatches(binding.scope, ctx)) return;
      if (!bindingValid(binding, contact, d)) count++;
    }));
    return count;
  }
  function channelsFromEntry(entry) {
    return [entry.sms ? '短信' : '', entry.voice ? '语音' : ''].filter(Boolean).join('、') || '未开启渠道';
  }
  function recipientHTML(entry, levelText) {
    const channels = channelsFromEntry(entry);
    return `<li class="contacts-recipient">
      <div class="contacts-recipient-top">
        <strong>${esc([...entry.names].join(' / ') || maskPhone(entry.phone))}</strong>
        <span class="contacts-recipient-phone">${esc(maskPhone(entry.phone))}</span>
      </div>
      <p class="contacts-recipient-meta">
        <span>级别：${esc(levelText)}</span>
        <span>渠道：${esc(channels)}</span>
        <span>来源：${esc([...entry.sources].join('；'))}</span>
      </p>
      ${entry.bindings > 1 ? `<span class="contacts-dedup">同轮重复命中 ${entry.bindings} 条绑定，按号码与渠道合并</span>` : ''}
    </li>`;
  }
  function preview(point) {
    const d = data();
    const ctx = pointContext(point);
    const opening = '<div class="contacts-preview" id="contactsPreview">';
    const previewNote = '<p class="contacts-preview-note">规则匹配不代表实际发送、送达或扣次。本预览只读：不发送短信、不拨打语音电话，不扣次，也不改变已有警情或进行中的通知。</p>';
    if (!ctx.active) {
      const reason = !ctx.site
        ? `未找到安装点「${esc(ctx.point)}」，无法匹配接收人。`
        : ctx.site.retired
          ? `安装点「${esc(sitePlainLabel(ctx.site))}」已归档，不再向新火警通知。原住户号码和历史关联不随归档继续发送新火警。`
          : '安装点所属位置已失效，无法匹配接收人。';
      return `${opening}
        <div class="contacts-no-recipient" role="status"><strong>当前没有有效火警接收人</strong><p>${reason}</p></div>
        ${previewNote}</div>`;
    }
    const unit = ctx.unit;
    const scheme = unitScheme(unit, d) || d.schemes[0];
    const matched = matchedBindings(point, d);
    const invalidCount = invalidMatchCount(point, ctx, d);
    const unitLabel = `${unit} / ${siteLabel(ctx.site)}`;
    const schemeLine = `${esc(scheme.name)} · ${esc(MODES[scheme.mode])}${scheme.mode === 'sequential' ? ` · 升级条件：${esc(CONDITIONS[scheme.condition]?.label || CONDITIONS.unreviewed.label)}` : ''}`;
    const header = `<p class="contacts-preview-meta"><span>单位与安装点：${esc(unitLabel)}</span><span>方案：${esc(schemeLine)}</span></p>`;
    const intro = `<p class="contacts-preview-note">按安装点匹配单位、位置及安装点绑定，不按设备编号绑定；以下为各级规则匹配结果，不是发送记录。</p>`;

    if (!matched.length) {
      return `${opening}
        ${header}
        ${intro}
        <div class="contacts-no-recipient" role="status"><strong>当前没有有效火警接收人</strong><p>请到“通知联系人”补充单位、位置或安装点联系人。在补充前，本点火警不会通知到任何接收人。</p></div>
        ${invalidCount ? `<p class="contacts-preview-warn">另有 ${invalidCount} 条匹配此点的绑定因号码、渠道、范围或级别无效，未计入接收人。</p>` : ''}
        ${previewNote}</div>`;
    }

    const sections = [];
    if (scheme.mode === 'parallel') {
      const groups = new Map();
      matched.forEach(item => {
        const phone = cleanPhone(item.contact.phone);
        let entry = groups.get(phone);
        if (!entry) {
          entry = {phone, levels:new Set(), names:new Set(), sources:new Set(), sms:false, voice:false, bindings:0};
          groups.set(phone, entry);
        }
        entry.levels.add(item.levelIndex);
        if (str(item.contact.name).trim()) entry.names.add(str(item.contact.name).trim());
        entry.sources.add(scopeText(item.binding.scope));
        entry.sms = entry.sms || item.binding.sms;
        entry.voice = entry.voice || item.binding.voice;
        entry.bindings++;
      });
      const entries = [...groups.values()];
      const sends = entries.reduce((total, entry) => ({
        sms:total.sms + (entry.sms ? 1 : 0),
        voice:total.voice + (entry.voice ? 1 : 0)
      }), {sms:0, voice:0});
      const levelSummary = scheme.levels.map((level, index) =>
        `${levelName(level, index)}：${repeatText(level)}`).join('；');
      sections.push(`<section class="contacts-preview-level">
        <h4>同级并发 · 各级在火警触发后同时通知</h4>
        <p class="contacts-preview-rule">${esc(levelSummary)}</p>
        <p class="contacts-preview-count">首轮按同轮去重后：${sends.sms} 条短信、${sends.voice} 通语音（仅为规则数量，不实际发送）</p>
        <ul class="contacts-recipient-list">${entries.map(entry => {
          const levelText = scheme.levels.map((level, index) => entry.levels.has(index) ? levelName(level, index) : '').filter(Boolean).join('、');
          return recipientHTML(entry, levelText);
        }).join('')}</ul>
      </section>`);
    } else {
      scheme.levels.forEach((level, index) => {
        const groups = new Map();
        matched.forEach(item => {
          if (item.levelIndex !== index) return;
          const phone = cleanPhone(item.contact.phone);
          let entry = groups.get(phone);
          if (!entry) {
            entry = {phone, names:new Set(), sources:new Set(), sms:false, voice:false, bindings:0};
            groups.set(phone, entry);
          }
          if (str(item.contact.name).trim()) entry.names.add(str(item.contact.name).trim());
          entry.sources.add(scopeText(item.binding.scope));
          entry.sms = entry.sms || item.binding.sms;
          entry.voice = entry.voice || item.binding.voice;
          entry.bindings++;
        });
        const entries = [...groups.values()];
        const sends = entries.reduce((total, entry) => ({
          sms:total.sms + (entry.sms ? 1 : 0),
          voice:total.voice + (entry.voice ? 1 : 0)
        }), {sms:0, voice:0});
        sections.push(`<section class="contacts-preview-level">
          <h4>${esc(levelName(level, index))} · ${esc(triggerText(scheme, index))}</h4>
          <p class="contacts-preview-rule">${esc(repeatText(level))}${entries.length ? `；本轮按同轮去重后：${sends.sms} 条短信、${sends.voice} 通语音（仅为规则数量，不实际发送）` : ''}</p>
          ${entries.length
            ? `<ul class="contacts-recipient-list">${entries.map(entry => recipientHTML(entry, levelName(level, index))).join('')}</ul>`
            : '<p class="contacts-level-empty">该级当前没有匹配的有效联系人；升级到本级时不会通知任何人。</p>'}
        </section>`);
      });
    }
    return `${opening}
      ${header}
      ${intro}
      ${sections.join('')}
      ${invalidCount ? `<p class="contacts-preview-warn">另有 ${invalidCount} 条匹配此点的绑定因号码、渠道、范围或级别无效，未计入接收人。</p>` : ''}
      <p class="contacts-preview-note">同一轮通知中，同一号码的短信与语音分别去重；后续符合条件的新轮次、升级或重复提醒可再次通知。联系方式默认脱敏展示。</p>
      ${previewNote}</div>`;
  }

  // ---- Contact editor ------------------------------------------------------------------
  function defaultScope() {
    const units = activeUnits();
    return units.length ? {kind:'unit', unit:units[0]} : {kind:'unit', unit:''};
  }
  function newBinding(scope) {
    return {id:uid('binding-'), scope:copy(scope || defaultScope()), level:0, sms:true, voice:true};
  }
  function kindOptions(selected) {
    return [['unit','单位'],['area','位置（含下级位置）'],['point','安装点']].map(([value, label]) =>
      `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`).join('');
  }
  function targetOptionsHTML(kind, current) {
    const currentText = current == null ? '' : String(current);
    if (kind === 'unit') {
      const units = activeUnits();
      let options = '<option value="">请选择单位</option>';
      if (currentText && !units.includes(currentText)) {
        options += `<option value="${esc(currentText)}" selected>已失效的单位：${esc(currentText)}</option>`;
      }
      options += units.map(unit => `<option value="${esc(unit)}" ${unit === currentText ? 'selected' : ''}>${esc(unit)}</option>`).join('');
      return options;
    }
    if (kind === 'area') {
      const indices = activeAreaIndices();
      let options = '<option value="">请选择位置</option>';
      if (currentText !== '' && !indices.some(index => String(index) === currentText)) {
        const gone = areas[currentText];
        options += `<option value="${esc(currentText)}" selected>${gone ? `${esc(gone.unit)} / ${esc(gone.name)}（不可用）` : `已失效的位置（下标 ${esc(currentText)}）`}</option>`;
      }
      options += indices.map(index => `<option value="${index}" ${String(index) === currentText ? 'selected' : ''}>${esc(areas[index].unit)} / ${esc(areaPath(index))}</option>`).join('');
      return options;
    }
    if (kind === 'point') {
      const sites = activeSites();
      let options = '<option value="">请选择安装点</option>';
      const found = sites.some(site => String(site.point) === currentText);
      if (currentText && !found) {
        const site = siteByPoint(currentText);
        options += `<option value="${esc(currentText)}" selected>${site ? `${esc(sitePlainLabel(site))}${site.retired ? '（已归档）' : '（不可用）'}` : `已失效的安装点：${esc(currentText)}`}</option>`;
      }
      options += sites.map(site => {
        const unit = siteUnit(site);
        return `<option value="${esc(site.point)}" ${String(site.point) === currentText ? 'selected' : ''}>${unit ? `${esc(unit)} / ` : ''}${esc(siteLabel(site))} · ${esc(site.point)}</option>`;
      }).join('');
      return options;
    }
    return '<option value="">请选择绑定对象</option>';
  }
  function levelOptionsHTML(scope, selected) {
    const unit = ownerUnit(scope);
    if (!unit) return '<option value="">先选择有效的绑定对象</option>';
    const scheme = unitScheme(unit, data());
    if (!scheme) return '<option value="">单位未配置通知方案</option>';
    const wanted = selected === null || selected === undefined || selected === '' ? null : Number(selected);
    const valid = Number.isInteger(wanted) && wanted >= 0 && wanted < scheme.levels.length;
    let options = '';
    if (!valid) options += '<option value="" selected>请选择通知级别</option>';
    options += scheme.levels.map((level, index) =>
      `<option value="${index}" ${valid && wanted === index ? 'selected' : ''}>${esc(levelName(level, index))} · ${esc(scheme.name)}</option>`).join('');
    return options;
  }
  function bindingRowHTML(binding, index, locked) {
    const scope = binding.scope || {kind:'unit', unit:''};
    const kind = ['unit','area','point'].includes(scope.kind) ? scope.kind : 'unit';
    const rawTarget = kind === 'unit' ? str(scope.unit)
      : kind === 'area' ? (Number.isInteger(scope.area) ? String(scope.area) : '')
      : str(scope.point);
    return `<fieldset class="contacts-binding-edit" data-binding-row data-bind-id="${esc(binding.id || '')}" data-locked="${locked ? '1' : '0'}">
      <legend>接收范围 ${index + 1}${locked ? ' · 本安装点' : ''}</legend>
      ${locked ? `<p class="contacts-help">${esc(scopeText(scope))}；绑定具体安装点，不随设备编号变化。</p>` : ''}
      <div class="contacts-grid">
        <label class="contacts-label-block">绑定层级
          <select data-kind ${locked ? 'disabled' : ''}>${kindOptions(kind)}</select>
        </label>
        <label class="contacts-label-block">绑定对象
          <select data-target ${locked ? 'disabled' : ''}>${targetOptionsHTML(kind, rawTarget)}</select>
        </label>
        <label class="contacts-label-block">通知级别
          <select data-level>${levelOptionsHTML(scope, binding.level)}</select>
        </label>
        <div class="contacts-channels">
          <span class="contacts-label">通知渠道</span>
          <label class="contacts-check"><input type="checkbox" data-sms ${binding.sms ? 'checked' : ''}> 短信</label>
          <label class="contacts-check"><input type="checkbox" data-voice ${binding.voice ? 'checked' : ''}> 语音</label>
        </div>
      </div>
      ${locked ? '' : '<button type="button" class="contacts-remove" data-remove-binding>移除该范围</button>'}
    </fieldset>`;
  }
  function readScopeFromRow(row) {
    const kind = row.querySelector('[data-kind]').value;
    const raw = row.querySelector('[data-target]').value;
    if (kind === 'unit') return {kind:'unit', unit:raw};
    if (kind === 'area') return {kind:'area', area:raw === '' ? NaN : Number(raw)};
    return {kind:'point', point:raw};
  }
  function parseBindingRows(form) {
    return [...form.querySelectorAll('[data-binding-row]')].map(row => {
      const levelRaw = row.querySelector('[data-level]').value;
      return {
        id:row.dataset.bindId || uid('binding-'),
        scope:readScopeFromRow(row),
        level:levelRaw === '' ? null : Number(levelRaw),
        sms:row.querySelector('[data-sms]').checked,
        voice:row.querySelector('[data-voice]').checked
      };
    });
  }
  function renumberBindingRows(form) {
    const rows = [...form.querySelectorAll('[data-binding-row]')];
    rows.forEach((row, index) => {
      const locked = row.dataset.locked === '1';
      const legend = row.querySelector('legend');
      if (legend) legend.textContent = `接收范围 ${index + 1}${locked ? ' · 本安装点' : ''}`;
    });
    const empty = $('contactsNoBindings');
    if (empty) empty.hidden = rows.length > 0;
  }
  function refreshLevelsForRow(row) {
    const level = row.querySelector('[data-level]');
    const current = level.value;
    level.innerHTML = levelOptionsHTML(readScopeFromRow(row), current);
  }
  function contactChanges(oldContact, newContact, d) {
    const lines = [];
    if (str(oldContact.name).trim() !== str(newContact.name).trim()) {
      lines.push(`姓名：「${oldContact.name || '（未填）'}」→「${newContact.name || '（未填）'}」`);
    }
    if (cleanPhone(oldContact.phone) !== cleanPhone(newContact.phone)) {
      lines.push(`手机号：${maskPhone(oldContact.phone)} → ${maskPhone(newContact.phone)}`);
    }
    if (str(oldContact.note).trim() !== str(newContact.note).trim()) lines.push('备注已更新');
    const oldMap = new Map(oldContact.bindings.map(binding => [binding.id, binding]));
    const newMap = new Map(newContact.bindings.map(binding => [binding.id, binding]));
    newContact.bindings.forEach(binding => {
      const before = oldMap.get(binding.id);
      if (!before) { lines.push(`新增绑定：${describeBinding(binding, d)}`); return; }
      const changed = scopeKey(before.scope) !== scopeKey(binding.scope) ||
        before.level !== binding.level || before.sms !== binding.sms || before.voice !== binding.voice;
      if (changed) lines.push(`调整绑定：${describeBinding(before, d)} → ${describeBinding(binding, d)}`);
    });
    oldContact.bindings.forEach(binding => {
      if (!newMap.has(binding.id)) lines.push(`移除绑定：${describeBinding(binding, d)}`);
    });
    return lines;
  }
  function openContactEditor(contactId, options = {}) {
    const d = data();
    const old = contactId ? d.contacts.find(contact => contact.id === contactId) : null;
    if (contactId && !old) { notify('联系人已不存在，请刷新后重试。'); return; }
    const lockedPoint = !old && options.point !== undefined ? str(options.point) : null;
    if (lockedPoint !== null) {
      const ctx = pointContext(lockedPoint);
      if (!ctx.active) {
        showPanel('添加住户联系人', `<p class="warn">未找到可用于新火警通知的安装点「${esc(lockedPoint)}」。请先核对安装点是否有效，或到通知联系人中集中添加。</p><p class="sub">本机原型不发送消息，也不修改已有警情。</p><button type="button" class="primary full" id="contactsCloseInfo">关闭</button>`);
        $('contactsCloseInfo').onclick = closeDrawer;
        return;
      }
    }
    const contact = old ? copy(old) : {id:uid('contact-'), name:'', phone:'', note:'', bindings:[]};
    let initial = contact.bindings;
    if (lockedPoint !== null) {
      initial = [newBinding({kind:'point', point:lockedPoint})];
    } else if (!old) {
      initial = [newBinding()];
    }
    const title = old ? '编辑联系人' : lockedPoint !== null ? '添加住户联系人' : '新增联系人';
    let context = '';
    if (lockedPoint !== null) {
      const ctx = pointContext(lockedPoint);
      context = `<div class="contacts-context"><strong>${esc(ctx.unit)} / ${esc(siteLabel(ctx.site))}</strong><p>绑定具体安装点 ${esc(lockedPoint)}，不按设备编号；原点换机后沿用，设备迁点不随设备迁移。</p></div>`;
    }
    const html = `<form id="contactsContactForm" class="operation contacts-form" novalidate>
      ${context}
      <p id="contactsError" class="warn" role="alert"></p>
      <label>联系人名称（选填）<input id="contactsName" maxlength="24" autocomplete="off" placeholder="不填时默认显示脱敏号码" value="${esc(contact.name)}"></label>
      <label>手机号码（必填）<input id="contactsPhone" type="tel" inputmode="numeric" maxlength="20" autocomplete="off" placeholder="11 位手机号码" value="${esc(contact.phone)}"></label>
      <label>备注（选填）<input id="contactsNote" maxlength="80" autocomplete="off" placeholder="例如：轮岗交接专用值班手机" value="${esc(contact.note)}"></label>
      <div class="contacts-bindings-head">
        <div><strong>接收范围与通知设置</strong><p class="contacts-help">一个联系人可绑定多个单位、位置或安装点；每个范围独立选择所属单位的方案级别、短信与语音渠道。平台默认短信、语音均开启，级别为一级。</p></div>
        <button type="button" class="contacts-add" data-add-binding>＋ 添加接收范围</button>
      </div>
      <div id="contactsBindingRows">${initial.map((binding, index) => bindingRowHTML(binding, index, lockedPoint !== null && index === 0)).join('')}</div>
      <p id="contactsNoBindings" class="contacts-help" ${initial.length ? 'hidden' : ''}>尚未绑定接收范围；保存后此联系人不参与火警通知，可随时编辑补充。</p>
      <p class="sub">保存只更新本机通知配置，不发送短信或语音，不改动已有警情或进行中的通知。</p>
      <button type="submit" class="primary full">${old ? '核对并保存联系人' : '核对并添加联系人'}</button>
    </form>`;
    showPanel(title, html);
    $('contactsName').focus();
    const form = $('contactsContactForm');
    const error = message => { const node = $('contactsError'); if (node) node.textContent = message; };
    form.oninput = () => { error(''); };
    form.onchange = event => {
      const row = event.target.closest('[data-binding-row]');
      if (!row || row.dataset.locked === '1') return;
      if (event.target.matches('[data-kind]')) {
        const target = row.querySelector('[data-target]');
        const kind = row.querySelector('[data-kind]').value;
        target.innerHTML = targetOptionsHTML(kind, '');
        const level = row.querySelector('[data-level]');
        level.innerHTML = levelOptionsHTML(readScopeFromRow(row), '');
      } else if (event.target.matches('[data-target]')) {
        refreshLevelsForRow(row);
      }
    };
    form.onclick = event => {
      if (event.target.closest('[data-add-binding]')) {
        const rows = form.querySelector('#contactsBindingRows');
        const binding = newBinding();
        rows.insertAdjacentHTML('beforeend', bindingRowHTML(binding, rows.querySelectorAll('[data-binding-row]').length, false));
        renumberBindingRows(form);
        const added = rows.querySelector('[data-binding-row]:last-child');
        added?.querySelector('[data-target]')?.focus();
        return;
      }
      const remove = event.target.closest('[data-remove-binding]');
      if (remove) {
        const row = remove.closest('[data-binding-row]');
        if (!row || row.dataset.locked === '1') return;
        row.remove();
        renumberBindingRows(form);
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      saveContactFromForm(form, contactId || null, lockedPoint);
    };
  }
  function userError(message) {
    const node = $('contactsError');
    if (node) {
      node.textContent = message;
      if (node.scrollIntoView) node.scrollIntoView({block:'nearest'});
    }
  }
  function saveContactFromForm(form, contactId, lockedPoint) {
    const d = data();
    const old = contactId ? d.contacts.find(contact => contact.id === contactId) : null;
    if (contactId && !old) { userError('联系人已不存在，请关闭后刷新重试。'); return; }
    const name = $('contactsName').value.trim();
    const phone = cleanPhone($('contactsPhone').value);
    const note = $('contactsNote').value.trim();
    if (CONTROL_RE.test(name) || CONTROL_RE.test(note)) { userError('姓名或备注不能包含控制字符。'); return; }
    if (name.length > 24) { userError('联系人名称不能超过 24 个字符。'); return; }
    if (!PHONE_RE.test(phone)) { userError('请输入 11 位有效手机号码，例如 13800138000。'); return; }
    if (note.length > 80) { userError('备注不能超过 80 个字符。'); return; }
    const parsed = parseBindingRows(form);
    if (!old && !parsed.length) { userError('请至少添加一个接收范围。'); return; }
    if (lockedPoint !== null && !old && !parsed.some(binding =>
      binding.scope.kind === 'point' && str(binding.scope.point) === lockedPoint)) {
      userError('从安装点添加住户时，必须保留绑定当前安装点的接收范围。'); return;
    }
    const bindings = [];
    const seen = new Set();
    const takenIds = new Set();
    for (let index = 0; index < parsed.length; index++) {
      const binding = parsed[index];
      const position = index + 1;
      if (!scopeValid(binding.scope)) {
        const retired = binding.scope.kind === 'point' && siteByPoint(binding.scope.point)?.retired;
        userError(retired
          ? `第 ${position} 个接收范围绑定的安装点已归档，不能用于新火警通知。`
          : `请为第 ${position} 个接收范围选择有效的绑定对象。`);
        return;
      }
      if (!binding.sms && !binding.voice) {
        userError(`请为第 ${position} 个接收范围至少开启短信或语音。`); return;
      }
      const unit = ownerUnit(binding.scope);
      const scheme = unit ? unitScheme(unit, d) : null;
      if (!scheme) { userError(`第 ${position} 个接收范围所属单位没有有效通知方案。`); return; }
      if (!Number.isInteger(binding.level) || binding.level < 0 || binding.level >= scheme.levels.length) {
        userError(`请为第 ${position} 个接收范围选择「${scheme.name}」中的有效通知级别。`); return;
      }
      const key = `${scopeKey(binding.scope)}|${binding.level}`;
      if (seen.has(key)) {
        userError(`第 ${position} 个接收范围与前面的范围重复（同一绑定对象与同一级别）。`); return;
      }
      seen.add(key);
      let id = binding.id;
      if (!id || takenIds.has(id)) id = uid('binding-', [...takenIds]);
      takenIds.add(id);
      bindings.push({id, scope:binding.scope, level:binding.level, sms:binding.sms, voice:binding.voice});
    }
    const nextContact = {
      id:old ? old.id : (contactId || uid('contact-')),
      name, phone, note, bindings
    };
    const label = contactLabel(nextContact);
    const nextD = copy(d);
    let text;
    let title;
    if (old) {
      const changes = contactChanges(old, nextContact, d);
      if (!changes.length) { userError('未检测到联系人变化。'); return; }
      text = `修改联系人「${label}」：${changes.join('；')}。`;
      title = `保存联系人「${label}」？`;
      nextD.contacts = nextD.contacts.map(contact => contact.id === old.id ? nextContact : contact);
    } else {
      text = `新增联系人「${label}」：手机号 ${maskPhone(phone)}；${bindings.length ? `接收范围：${bindings.map(binding => describeBinding(binding, d)).join('；')}` : '未绑定接收范围'}。`;
      title = lockedPoint !== null ? '添加住户联系人？' : `新增联系人「${label}」？`;
      nextD.contacts.push(nextContact);
    }
    const diff = coverageDiff(d, nextD);
    if (diff.added.length) {
      text += `保存后以下在用安装点将没有有效火警接收人：${diff.added.map(sitePlainLabel).join('、')}。`;
    }
    if (diff.fixed.length) {
      text += `保存后以下在用安装点将恢复有效接收人：${diff.fixed.map(sitePlainLabel).join('、')}。`;
    }
    text += '仅保存本机通知配置，不发送短信或语音，不改动已有警情和进行中的通知。';
    confirmAction(title, text, () => {
      closeDrawer();
      save({contacts:nextD});
      notify(old ? `已保存联系人「${label}」。未发送任何消息。` : `已添加联系人「${label}」。未发送任何消息。`);
    });
  }
  function removeContact(contactId) {
    const d = data();
    const contact = d.contacts.find(item => item.id === contactId);
    if (!contact) return;
    const label = contactLabel(contact);
    const nextD = copy(d);
    nextD.contacts = nextD.contacts.filter(item => item.id !== contact.id);
    const diff = coverageDiff(d, nextD);
    let text = `将删除联系人「${label}」（${maskPhone(contact.phone)}）及其 ${contact.bindings.length} 条接收范围绑定。`;
    if (diff.added.length) {
      text += `删除后以下在用安装点将没有有效火警接收人：${diff.added.map(sitePlainLabel).join('、')}。`;
    }
    text += '联系人删除不影响其他联系人、已有警情或进行中的通知；不会发送任何消息。';
    confirmAction(`删除联系人「${label}」？`, text, () => {
      save({contacts:nextD});
      notify(`已删除联系人「${label}」。未发送任何消息。`);
    });
  }
  function add(point) {
    openContactEditor(null, {point:String(point ?? '')});
  }

  // ---- Scheme editor and shared-change confirmation ------------------------------------
  function uniqueSchemeName(base, d) {
    let name = str(base).slice(0,30) || '新通知方案';
    let suffix = 2;
    while (d.schemes.some(scheme => norm(scheme.name) === norm(name))) {
      const tail = ` ${suffix++}`;
      name = str(base).slice(0, 30 - tail.length) + tail;
    }
    return name;
  }
  function schemeChanges(oldScheme, newScheme) {
    const lines = [];
    if (oldScheme.name !== newScheme.name) lines.push(`方案名称：「${oldScheme.name}」→「${newScheme.name}」`);
    if (oldScheme.mode !== newScheme.mode) lines.push(`通知方式：${MODES[oldScheme.mode]} → ${MODES[newScheme.mode]}`);
    if (oldScheme.condition !== newScheme.condition && (oldScheme.mode === 'sequential' || newScheme.mode === 'sequential')) {
      lines.push(`升级条件：${CONDITIONS[oldScheme.condition]?.label || oldScheme.condition} → ${CONDITIONS[newScheme.condition]?.label || newScheme.condition}`);
    }
    const count = Math.max(oldScheme.levels.length, newScheme.levels.length);
    for (let index = 0; index < count; index++) {
      const before = oldScheme.levels[index];
      const after = newScheme.levels[index];
      if (!before && after) {
        lines.push(`新增级别「${levelName(after, index)}」：${triggerText(newScheme, index)}；${repeatText(after)}`);
        continue;
      }
      if (before && !after) { lines.push(`删除级别「${levelName(before, index)}」`); continue; }
      if (before.name !== after.name) {
        lines.push(`第 ${index + 1} 级名称：「${levelName(before, index)}」→「${levelName(after, index)}」`);
      }
      if (newScheme.mode === 'sequential' && index > 0 && before.wait !== after.wait) {
        lines.push(`${levelName(after, index)}升级等待：${before.wait} → ${after.wait} 分钟`);
      }
      if (before.repeat !== after.repeat) {
        lines.push(`${levelName(after, index)}重复提醒：${before.repeat ? '开启' : '关闭'} → ${after.repeat ? '开启' : '关闭'}`);
      } else if (before.repeat && after.repeat && before.interval !== after.interval) {
        lines.push(`${levelName(after, index)}重复间隔：${before.interval} → ${after.interval} 分钟`);
      }
    }
    return lines;
  }
  function schemeLevelRowHTML(level, index) {
    return `<fieldset class="contacts-level-edit" data-level-row>
      <legend>级别 ${index + 1}</legend>
      <div class="contacts-grid">
        <label class="contacts-label-block">级别名称<input data-level-name maxlength="12" value="${esc(level.name)}" autocomplete="off"></label>
        <label class="contacts-label-block" data-wait-field>距上一级等待（分钟）<input data-level-wait type="number" min="0" max="1440" step="1" value="${clampInt(level.wait, 0, 1440, 0)}" inputmode="numeric"></label>
        <label class="contacts-check contacts-repeat-field"><input type="checkbox" data-level-repeat ${level.repeat ? 'checked' : ''}> 开启重复提醒</label>
        <label class="contacts-label-block" data-interval-field>重复间隔（分钟）<input data-level-interval type="number" min="1" max="1440" step="1" value="${clampInt(level.interval, 1, 1440, 10)}" inputmode="numeric"></label>
      </div>
      <p class="contacts-help">${index === 0 ? '一级在火警触发后立即通知，不设置升级等待。' : '升级等待从上一级通知起算，与本级重复提醒间隔相互独立。'}</p>
      <button type="button" class="contacts-remove" data-remove-level>移除该级</button>
    </fieldset>`;
  }
  function parseSchemeLevels(form, validate) {
    const rows = [...form.querySelectorAll('[data-level-row]')];
    const mode = form.querySelector('#contactsSchemeMode').value;
    const levels = [];
    const seenNames = new Set();
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      const number = index + 1;
      const name = row.querySelector('[data-level-name]').value.trim();
      const waitRaw = row.querySelector('[data-level-wait]').value;
      const intervalRaw = row.querySelector('[data-level-interval]').value;
      const repeat = row.querySelector('[data-level-repeat]').checked;
      if (validate) {
        if (!name) return {error:`请填写第 ${number} 级名称。`, levels:[]};
        if (name.length > 12) return {error:`第 ${number} 级名称不能超过 12 个字符。`, levels:[]};
        if (CONTROL_RE.test(name)) return {error:`第 ${number} 级名称不能包含控制字符。`, levels:[]};
        if (seenNames.has(norm(name))) return {error:`级别名称「${name}」重复，请使用不同名称。`, levels:[]};
        seenNames.add(norm(name));
      }
      let wait;
      if (index === 0) wait = 0;
      else if (mode === 'sequential' && validate) {
        const value = Number(waitRaw);
        if (waitRaw === '' || !Number.isInteger(value) || value < 0 || value > 1440) {
          return {error:`第 ${number} 级升级等待须为 0 至 1440 的整数分钟。`, levels:[]};
        }
        wait = value;
      } else {
        wait = clampInt(waitRaw, 0, 1440, index === 0 ? 0 : 5);
      }
      let interval = clampInt(intervalRaw, 1, 1440, 10);
      if (validate && repeat) {
        const value = Number(intervalRaw);
        if (intervalRaw === '' || !Number.isInteger(value) || value < 1 || value > 1440) {
          return {error:`第 ${number} 级重复间隔须为 1 至 1440 的整数分钟。`, levels:[]};
        }
        interval = value;
      }
      levels.push({name:name || defaultLevelName(index), wait, repeat, interval});
    }
    if (!levels.length) return {error:'至少保留一个通知级别。', levels:[]};
    if (validate) {
      for (const level of levels) {
        if (!level.name) return {error:'通知级别名称不能为空。', levels:[]};
      }
    }
    return {levels};
  }
  function syncSchemeForm(form) {
    const mode = form.querySelector('#contactsSchemeMode').value;
    const parallel = mode === 'parallel';
    const existing = Number(form.dataset.existingLevels || 0);
    const rows = [...form.querySelectorAll('[data-level-row]')];
    const conditionField = form.querySelector('#contactsConditionField');
    if (conditionField) conditionField.hidden = parallel;
    const modeHelp = form.querySelector('#contactsModeHelp');
    if (modeHelp) modeHelp.textContent = modeDescription(mode);
    rows.forEach((row, index) => {
      const legend = row.querySelector('legend');
      if (legend) legend.textContent = `级别 ${index + 1}`;
      const waitField = row.querySelector('[data-wait-field]');
      const wait = row.querySelector('[data-level-wait]');
      if (waitField) waitField.hidden = parallel || index === 0;
      if (wait) wait.disabled = index === 0;
      const repeat = row.querySelector('[data-level-repeat]');
      const interval = row.querySelector('[data-level-interval]');
      const intervalField = row.querySelector('[data-interval-field]');
      if (interval) interval.disabled = !repeat.checked;
      if (intervalField) intervalField.classList.toggle('is-muted', !repeat.checked);
      const remove = row.querySelector('[data-remove-level]');
      if (remove) remove.disabled = rows.length <= 1 || index < existing;
      const help = row.querySelector('.contacts-help');
      if (help) help.textContent = index === 0
        ? '一级在火警触发后立即通知，不设置升级等待。'
        : '升级等待从上一级通知起算，与本级重复提醒间隔相互独立。';
    });
  }
  function openSchemeEditor(schemeId, options = {}) {
    const d = data();
    let base;
    let existingLevels = 0;
    let template = null;
    let title;
    const copySource = options.templateId ? d.schemes.find(scheme => scheme.id === options.templateId) || null : null;
    if (schemeId) {
      const found = d.schemes.find(scheme => scheme.id === schemeId);
      if (!found) { notify('通知方案已不存在，请刷新后重试。'); return; }
      base = copy(found);
      existingLevels = base.levels.length;
      title = '编辑通知方案';
    } else if (options.templateId) {
      const found = d.schemes.find(scheme => scheme.id === options.templateId);
      if (!found) { notify('要复制的通知方案已不存在。'); return; }
      template = copy(found);
      base = {
        id:null,
        name:uniqueSchemeName(`${found.name} 副本`, d),
        mode:found.mode,
        condition:found.condition,
        levels:copy(found.levels)
      };
      title = '复制通知方案';
    } else {
      base = {
        id:null,
        name:uniqueSchemeName('新通知方案', d),
        mode:'sequential',
        condition:'unreviewed',
        levels:[{name:'一级', wait:0, repeat:true, interval:10}]
      };
      title = '新增通知方案';
    }
    const html = `<form id="contactsSchemeForm" class="operation contacts-form" data-existing-levels="${existingLevels}" data-scheme-id="${esc(schemeId || '')}" data-template-id="${esc(options.templateId || '')}" novalidate>
      <p id="contactsError" class="warn" role="alert"></p>
      ${template ? `<div class="contacts-context"><strong>复制自「${esc(template.name)}」</strong><p>副本与原方案互不影响；保存后不会自动切换任何单位的方案，需要时在“单位与通知方案”中选择。</p></div>` : ''}
      <label>方案名称<input id="contactsSchemeName" maxlength="30" value="${esc(base.name)}" autocomplete="off"></label>
      <label>通知方式
        <select id="contactsSchemeMode">
          <option value="sequential" ${base.mode === 'sequential' ? 'selected' : ''}>逐级通知（按等待与条件升级）</option>
          <option value="parallel" ${base.mode === 'parallel' ? 'selected' : ''}>同级并发（各级同时通知）</option>
        </select>
      </label>
      <p id="contactsModeHelp" class="contacts-help">${esc(modeDescription(base.mode))}</p>
      <label id="contactsConditionField">升级条件
        <select id="contactsSchemeCondition">
          ${Object.entries(CONDITIONS).map(([key, item]) => `<option value="${key}" ${base.condition === key ? 'selected' : ''}>${esc(item.label)}${key === 'unreviewed' ? '（默认）' : ''}</option>`).join('')}
        </select>
      </label>
      <p class="contacts-help">升级条件与重复提醒相互独立：电话接通、短信送达均不等于人工复核；升级等待从上一级通知起算，重复提醒间隔不重置其他级别。</p>
      <div class="contacts-bindings-head">
        <div><strong>通知级别、等待与重复提醒</strong><p class="contacts-help">一级立即通知；按需新增级别，不固定为三级。同一级内各联系人的短信与语音同时发起。重复提醒仅在未复核且收到新的有效火警时触发。</p></div>
        <button type="button" class="contacts-add" data-add-level>＋ 新增级别</button>
      </div>
      <div id="contactsLevelRows">${base.levels.map((level, index) => schemeLevelRowHTML(level, index)).join('')}</div>
      <p class="sub">以火警组首次触发为界：确认后新触发的火警组使用新方案，进行中的火警组继续按原方案执行后续升级和重复提醒。仅保存本机配置，不修改已有警情，不发送任何通知。</p>
      <button type="submit" class="primary full">核对并保存方案</button>
    </form>`;
    showPanel(title, html);
    $('contactsSchemeName').focus();
    const form = $('contactsSchemeForm');
    const error = message => { const node = $('contactsError'); if (node) node.textContent = message; };
    const rebuild = levels => {
      form.querySelector('#contactsLevelRows').innerHTML = levels.map((level, index) => schemeLevelRowHTML(level, index)).join('');
      syncSchemeForm(form);
    };
    syncSchemeForm(form);
    form.oninput = () => { error(''); };
    form.onchange = event => {
      if (event.target.id === 'contactsSchemeMode' || event.target.matches('[data-level-repeat]')) syncSchemeForm(form);
    };
    form.onclick = event => {
      if (event.target.closest('[data-add-level]')) {
        const parsed = parseSchemeLevels(form, false);
        const levels = parsed.levels;
        levels.push({name:defaultLevelName(levels.length), wait:5, repeat:false, interval:10});
        rebuild(levels);
        const rows = form.querySelectorAll('[data-level-row]');
        rows[rows.length - 1]?.querySelector('[data-level-name]')?.focus();
        return;
      }
      const remove = event.target.closest('[data-remove-level]');
      if (!remove || remove.disabled) return;
      const row = remove.closest('[data-level-row]');
      const rows = [...form.querySelectorAll('[data-level-row]')];
      const index = rows.indexOf(row);
      const existing = Number(form.dataset.existingLevels || 0);
      if (index < 0 || index < existing) {
        error('已有级别请使用方案卡片上的“删除级别”，以便核对迁移或取消绑定。'); return;
      }
      const levels = parseSchemeLevels(form, false).levels;
      if (levels.length <= 1) { error('至少保留一个通知级别。'); return; }
      levels.splice(index, 1);
      rebuild(levels);
    };
    form.onsubmit = event => {
      event.preventDefault();
      error('');
      const dNow = data();
      const name = $('contactsSchemeName').value.trim();
      const mode = $('contactsSchemeMode').value === 'parallel' ? 'parallel' : 'sequential';
      const condition = CONDITIONS[$('contactsSchemeCondition').value] ? $('contactsSchemeCondition').value : 'unreviewed';
      if (!name) { error('请填写方案名称。'); return; }
      if (name.length > 30) { error('方案名称不能超过 30 个字符。'); return; }
      if (CONTROL_RE.test(name)) { error('方案名称不能包含控制字符。'); return; }
      if (dNow.schemes.some(scheme => scheme.id !== schemeId && norm(scheme.name) === norm(name))) {
        error(`方案名称「${name}」与已有方案重复，请更换名称。`); return;
      }
      const parsed = parseSchemeLevels(form, true);
      if (parsed.error) { error(parsed.error); return; }
      const levels = parsed.levels;
      const nextScheme = {id:schemeId || uid('scheme-'), name, mode, condition, levels};
      const oldScheme = schemeId ? dNow.schemes.find(scheme => scheme.id === schemeId) : null;
      if (schemeId && !oldScheme) { error('通知方案已不存在，请关闭后刷新重试。'); return; }
      const nextD = copy(dNow);
      let title;
      let text;
      if (oldScheme) {
        const changes = schemeChanges(oldScheme, nextScheme);
        if (!changes.length) { error('未检测到方案规则变化。'); return; }
        if (levels.length < oldScheme.levels.length) {
          error('编辑中不能移除已有级别；请使用方案卡片上的“删除级别”并确认迁移或取消绑定。'); return;
        }
        const users = activeUnits().filter(unit => dNow.units[unit]?.scheme === oldScheme.id);
        title = users.length ? `保存共享通知方案「${name}」？` : `保存通知方案「${name}」？`;
        text = `受影响单位：${users.length ? users.join('、') : '无（当前没有单位引用此方案）'}。` +
          `规则变化：${changes.join('；')}。` +
          '以火警组首次触发为界：确认后新触发的火警组使用新方案，进行中的火警组继续按原方案执行后续升级和重复提醒。' +
          '仅保存本机配置，不修改已有警情，不发送任何通知。';
        nextD.schemes = nextD.schemes.map(scheme => scheme.id === oldScheme.id ? nextScheme : scheme);
      } else {
        const copyChanges = copySource ? schemeChanges(copySource, nextScheme).filter(line => !line.startsWith('方案名称：')) : [];
        title = copySource ? `复制为新方案「${name}」？` : `新增通知方案「${name}」？`;
        text = `${copySource ? `复制自「${copySource.name}」，副本与原方案互不影响，后续修改不联动。` : ''}` +
          `新方案「${name}」：${MODES[nextScheme.mode]}；` +
          `${nextScheme.mode === 'sequential' ? `升级条件：${CONDITIONS[nextScheme.condition].label}；` : ''}` +
          `级别：${levelsSummary(nextScheme)}。` +
          `${copySource && copyChanges.length ? `相对原方案调整：${copyChanges.join('；')}。` : ''}` +
          '保存后可由单位选择，不会自动替换任何单位的当前方案；不发送任何通知，不修改已有警情。';
        nextD.schemes.push(nextScheme);
      }
      confirmAction(title, text, () => {
        closeDrawer();
        save({contacts:nextD});
        notify(oldScheme ? `已保存通知方案「${name}」。未发送任何消息。` : `已${copySource ? '复制' : '新增'}通知方案「${name}」。未发送任何消息。`);
      });
    };
  }
  function removeScheme(schemeId) {
    const d = data();
    const scheme = schemeById(schemeId, d);
    if (!scheme) return;
    const users = activeUnits().filter(unit => d.units[unit]?.scheme === scheme.id);
    if (users.length) {
      notify(`方案「${scheme.name}」正被${users.join('、')}使用，请先为这些单位切换方案后再删除。`);
      return;
    }
    if (d.schemes.length <= 1) {
      notify('至少保留一套通知方案。');
      return;
    }
    const nextD = copy(d);
    nextD.schemes = nextD.schemes.filter(item => item.id !== scheme.id);
    confirmAction(`删除通知方案「${scheme.name}」？`,
      '该方案当前未被任何单位使用。删除后不影响现有联系人、已有警情或进行中的通知；本机原型不会发送任何消息。',
      () => {
        save({contacts:nextD});
        notify(`已删除通知方案「${scheme.name}」。未发送任何消息。`);
      });
  }

  // ---- Unit scheme assignment ----------------------------------------------------------
  function changeUnitScheme(unit, requestedId, select) {
    const d = data();
    if (!d.units?.[unit]) return;
    const oldId = d.units[unit].scheme;
    if (!requestedId || requestedId === oldId) return;
    const oldScheme = schemeById(oldId, d);
    const nextScheme = schemeById(requestedId, d);
    if (!nextScheme) { select.value = oldId; return; }
    const tooHigh = [];
    d.contacts.forEach(contact => contact.bindings.forEach(binding => {
      if (scopeUnitLoose(binding.scope) !== unit) return;
      if (!Number.isInteger(binding.level) || binding.level < 0 || binding.level >= nextScheme.levels.length) {
        tooHigh.push(`${contactLabel(contact)}：${scopeText(binding.scope)}（${Number.isInteger(binding.level) ? `级别 ${binding.level + 1}` : '未设级别'}）`);
      }
    }));
    select.value = oldId;
    if (tooHigh.length) {
      const unique = [...new Set(tooHigh)];
      showPanel('切换方案前需调整级别', `<div class="contacts-context"><strong>${esc(unit)} → ${esc(nextScheme.name)}</strong><p class="warn">目标方案只有 ${nextScheme.levels.length} 个级别，以下通知绑定没有对应级别。请先在联系人或级别配置中调整，本次未作变更。</p><ul class="contacts-plain-list">${unique.map(line => `<li>${esc(line)}</li>`).join('')}</ul><p class="sub">不会自动降级或取消绑定；不发送任何通知。</p><button type="button" class="primary full" id="contactsCloseInfo">知道了</button></div>`);
      $('contactsCloseInfo').onclick = closeDrawer;
      return;
    }
    const affected = [];
    d.contacts.forEach(contact => {
      if (contact.bindings.some(binding => scopeUnitLoose(binding.scope) === unit)) affected.push(contactLabel(contact));
    });
    const oldLevels = oldScheme ? oldScheme.levels.map((level, index) => levelName(level, index)).join('、') : '无';
    const newLevels = nextScheme.levels.map((level, index) => levelName(level, index)).join('、');
    const text = `「${unit}」的通知方案将从「${oldScheme ? oldScheme.name : '未配置'}」切换为「${nextScheme.name}」。` +
      `级别定义：${oldLevels} → ${newLevels}。` +
      `该单位涉及 ${affected.length} 位联系人；其绑定级别按新方案同位置级别解释，请核对级别名称与等待规则。` +
      '切换仅对确认后新触发的火警组生效，已有警情和进行中的火警组不改；不会发送任何通知。';
    confirmAction(`切换「${unit}」的通知方案？`, text, () => {
      const nextD = copy(d);
      nextD.units[unit].scheme = nextScheme.id;
      save({contacts:nextD});
      notify(`已将「${unit}」的通知方案切换为「${nextScheme.name}」。未发送任何消息。`);
    });
  }
  function changeUnitResident(unit, checked) {
    const d = data();
    if (!d.units?.[unit]) return;
    const nextD = copy(d);
    nextD.units[unit].requireResident = Boolean(checked);
    save({contacts:nextD});
    notify(`已${checked ? '开启' : '关闭'}「${unit}」的安装点住户联系人要求。该设置只用于覆盖检查，不阻止向已有有效接收人发送火警通知。`);
  }

  // ---- Level deletion with migration / cancellation ------------------------------------
  function applyLevelDeletionData(d, schemeId, index, mode, targetOld) {
    const next = copy(d);
    const scheme = next.schemes.find(item => item.id === schemeId);
    const result = {data:next, migrated:0, canceled:0, shifted:0, contacts:new Set()};
    if (!scheme || !scheme.levels[index]) return result;
    const targetNew = mode === 'migrate' ? (targetOld > index ? targetOld - 1 : targetOld) : null;
    next.contacts.forEach(contact => {
      const kept = [];
      contact.bindings.forEach(binding => {
        const unit = scopeUnitLoose(binding.scope);
        const inScheme = unit && next.units[unit] && next.units[unit].scheme === schemeId;
        if (!inScheme || !Number.isInteger(binding.level)) { kept.push(binding); return; }
        if (binding.level === index) {
          result.contacts.add(contact.id);
          if (mode === 'migrate' && Number.isInteger(targetNew)) {
            binding.level = targetNew;
            result.migrated++;
            kept.push(binding);
          } else if (mode === 'cancel') {
            result.canceled++;
          } else {
            kept.push(binding);
          }
          return;
        }
        if (binding.level > index) {
          binding.level -= 1;
          result.shifted++;
        }
        kept.push(binding);
      });
      contact.bindings = kept;
    });
    scheme.levels.splice(index, 1);
    if (scheme.levels.length) scheme.levels[0].wait = 0;
    return result;
  }
  function deleteLevelPreviewHTML(d, schemeId, index, affectedUnits, mode, targetOld) {
    if (!affectedUnits.length) {
      return '<div class="contacts-adjust"><p class="contacts-help">当前没有单位使用此方案，删除级别不会影响任何单位的通知范围。</p></div>';
    }
    const applied = applyLevelDeletionData(d, schemeId, index, mode, targetOld);
    const afterD = applied.data;
    const unitRows = affectedUnits.map(unit => {
      const count = unitValidBindingCount(unit, afterD);
      return `<li><strong>${esc(unit)}</strong>：${count ? `调整后仍有 ${count} 条有效通知绑定` : '<span class="contacts-warn-text">调整后无人接警</span>'}</li>`;
    }).join('');
    const missingSites = [];
    activeSites().forEach(site => {
      if (!siteHasDevices(site)) return;
      const unit = siteUnit(site);
      if (!unit || !affectedUnits.includes(unit)) return;
      if (missingForData(site.point, afterD)) missingSites.push(site);
    });
    return `<div class="contacts-adjust">
      <strong>调整后接警覆盖预览</strong>
      <ul class="contacts-adjust-list">${unitRows}</ul>
      <p class="${missingSites.length ? 'warn' : 'contacts-ok'}">${missingSites.length
        ? `调整后无有效火警接收人的在用安装点：${missingSites.map(sitePlainLabel).join('、')}`
        : '调整后涉及单位的在用安装点仍有有效火警接收人。'}</p>
      <p class="contacts-help">预览按当前本机配置计算，仅供确认；不发送任何通知，不扣次。</p>
    </div>`;
  }
  function openDeleteLevel(schemeId, levelIndex) {
    const d = data();
    const scheme = schemeById(schemeId, d);
    if (!scheme || !scheme.levels[levelIndex]) return;
    if (scheme.levels.length <= 1) { notify('至少保留一个通知级别。'); return; }
    const level = scheme.levels[levelIndex];
    const users = activeUnits().filter(unit => d.units[unit]?.scheme === schemeId);
    const affected = [];
    let higher = 0;
    d.contacts.forEach(contact => contact.bindings.forEach(binding => {
      const unit = scopeUnitLoose(binding.scope);
      if (!unit || d.units[unit]?.scheme !== schemeId || !Number.isInteger(binding.level)) return;
      if (binding.level === levelIndex) affected.push({contact, binding, unit});
      else if (binding.level > levelIndex) higher++;
    }));
    const affectedContacts = [...new Map(affected.map(item => [item.contact.id, item.contact])).values()];
    const targets = scheme.levels.map((item, index) => ({index, level:item})).filter(item => item.index !== levelIndex);
    const defaultTarget = levelIndex < scheme.levels.length - 1 ? levelIndex + 1 : levelIndex - 1;
    const targetOptions = targets.map(item =>
      `<option value="${item.index}" ${item.index === defaultTarget ? 'selected' : ''}>${esc(levelName(item.level, item.index))}</option>`).join('');
    const affectedSummary = `<div class="contacts-context">
      <strong>方案「${esc(scheme.name)}」 · 级别「${esc(levelName(level, levelIndex))}」</strong>
      <p>受影响单位：${users.length ? esc(users.join('、')) : '当前没有单位使用此方案'}；涉及联系人 ${affectedContacts.length} 位、通知绑定 ${affected.length} 条${higher ? `；另有 ${higher} 条较高级别绑定将自动上移一级` : ''}。</p>
      ${affectedContacts.length ? `<p class="contacts-help">涉及联系人：${esc(affectedContacts.map(contactLabel).join('、'))}（号码默认脱敏）。</p>` : ''}
    </div>`;
    const choice = affected.length ? `<fieldset class="contacts-choice">
      <legend>请选择如何处理绑定此级别的通知绑定</legend>
      <label class="contacts-radio"><input type="radio" name="contactsLevelMode" value="migrate" checked> 迁移至同一方案的其他级别
        <select id="contactsMigrateTo" aria-label="迁移目标级别">${targetOptions}</select>
      </label>
      <label class="contacts-radio"><input type="radio" name="contactsLevelMode" value="cancel"> 取消这些通知绑定（保留联系人及其他绑定）</label>
    </fieldset>` : '<input type="hidden" name="contactsLevelMode" value="none">';
    const initialMode = affected.length ? 'migrate' : 'none';
    const html = `<form id="contactsDeleteLevel" class="operation contacts-form" novalidate>
      ${affectedSummary}
      <p id="contactsError" class="warn" role="alert"></p>
      ${choice}
      <div id="contactsAdjustPreview">${deleteLevelPreviewHTML(d, schemeId, levelIndex, users, initialMode, defaultTarget)}</div>
      <p class="sub">未确认不变更。删除只保存本机配置；进行中的火警组继续按原方案执行后续升级和重复提醒，不修改已有警情，不发送任何通知。</p>
      <button type="submit" class="primary full">确认删除级别</button>
    </form>`;
    showPanel(`删除通知级别「${levelName(level, levelIndex)}」`, html);
    const form = $('contactsDeleteLevel');
    const error = message => { const node = $('contactsError'); if (node) node.textContent = message; };
    const selectedMode = () => {
      const radio = form.querySelector('input[name="contactsLevelMode"]:checked');
      return radio ? radio.value : 'none';
    };
    const selectedTarget = () => {
      const select = form.querySelector('#contactsMigrateTo');
      return select ? Number(select.value) : NaN;
    };
    const update = () => {
      const mode = selectedMode();
      const targetSelect = form.querySelector('#contactsMigrateTo');
      if (targetSelect) targetSelect.disabled = mode !== 'migrate';
      if (mode === 'migrate' && !targets.some(item => item.index === selectedTarget())) return;
      error('');
      form.querySelector('#contactsAdjustPreview').innerHTML =
        deleteLevelPreviewHTML(d, schemeId, levelIndex, users, mode, selectedTarget());
    };
    form.onchange = event => {
      if (event.target.name === 'contactsLevelMode' || event.target.id === 'contactsMigrateTo') update();
    };
    form.onsubmit = event => {
      event.preventDefault();
      error('');
      const mode = selectedMode();
      const targetOld = selectedTarget();
      if (affected.length && mode === 'migrate' && !targets.some(item => item.index === targetOld)) {
        error('请选择迁移目标级别，或改为取消相关通知绑定。'); return;
      }
      if (affected.length && mode !== 'migrate' && mode !== 'cancel') {
        error('请选择迁移级别或取消相关绑定。'); return;
      }
      const applied = applyLevelDeletionData(d, schemeId, levelIndex, affected.length ? mode : 'none', targetOld);
      const afterD = applied.data;
      const targetLevel = targets.find(item => item.index === targetOld);
      const missingSites = [];
      activeSites().forEach(site => {
        if (!siteHasDevices(site)) return;
        const unit = siteUnit(site);
        if (!unit || !users.includes(unit)) return;
        if (missingForData(site.point, afterD)) missingSites.push(site);
      });
      let text = `将删除方案「${scheme.name}」的级别「${levelName(level, levelIndex)}」。受影响单位：${users.length ? users.join('、') : '无（未使用）'}。`;
      if (affected.length) {
        text += mode === 'migrate'
          ? `将 ${applied.migrated} 条通知绑定（${affectedContacts.length} 位联系人）迁移至「${targetLevel ? levelName(targetLevel.level, targetLevel.index) : '目标级别'}」。`
          : `将取消 ${applied.canceled} 条通知绑定，保留 ${affectedContacts.length} 位联系人及其其他绑定。`;
      } else {
        text += '当前没有联系人绑定此级别。';
      }
      if (applied.shifted) text += `较高级别 ${applied.shifted} 条绑定自动上移一级。`;
      if (levelIndex === 0 && scheme.levels[1]) text += `原「${levelName(scheme.levels[1], 1)}」成为一级并立即通知。`;
      text += missingSites.length
        ? `调整后无有效火警接收人的在用安装点：${missingSites.map(sitePlainLabel).join('、')}。`
        : '调整后涉及单位的在用安装点仍有有效火警接收人。';
      text += '未确认不变更；确认后只保存本机配置，进行中的火警组按原方案沿用，不修改已有警情，不发送任何通知。';
      confirmAction(`删除通知级别「${levelName(level, levelIndex)}」？`, text, () => {
        closeDrawer();
        save({contacts:afterD});
        notify(`已删除级别「${levelName(level, levelIndex)}」。未发送任何消息。`);
      });
    };
  }

  return {render, preview, add, coverage, applies, affected, load};
})();
