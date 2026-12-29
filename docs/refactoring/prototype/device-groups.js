// 设备分组：内置分组来自 assets.js 的 groups；个人分组存于 state.deviceGroups。
// 动态分组保存条件快照（位置范围、关键词、来源与型号、状态），每次使用时在当前范围内重新匹配；
// 固定分组保存设备编号名单，不随换机迁移，使用时仍仅匹配当前范围与在用设备。
const DeviceGroups = (() => {
  const PREFIX = 'personal:';
  const DEFAULT_STATUS = '全部';
  const ID = /^[A-Z0-9-]+$/;
  const esc = value => escapeHtml(String(value));

  const norm = value => String(value).trim().replace(/\s+/g, ' ').toLowerCase();
  const keyOf = group => PREFIX + group.id;
  const kindName = kind => kind === 'fixed' ? '固定分组' : '动态分组';
  const kindShort = kind => kind === 'fixed' ? '固定' : '动态';

  function builtinPredicate(key) {
    return Object.hasOwn(groups, key) && typeof groups[key] === 'function' ? groups[key] : null;
  }

  const personal = () => state.deviceGroups || [];
  // 仅在读取本机样例时清洗一次，不在每台设备匹配时重复构建分组。
  function load(raw) {
    if(!Array.isArray(raw))return [];
    const ids = new Set(), names = new Set();
    const result = [];
    for (const item of raw) {
      const group = sanitize(item);
      if (!group || ids.has(group.id) || names.has(norm(group.name))) continue;
      ids.add(group.id);
      names.add(norm(group.name));
      result.push(group);
    }
    return result;
  }

  function sanitize(item) {
    if (!item || typeof item !== 'object') return null;
    const id = typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(item.id) ? item.id : '';
    const name = typeof item.name === 'string' ? item.name.trim().replace(/\s+/g, ' ') : '';
    if (!id || !name) return null;
    if (item.kind === 'dynamic') {
      const source = item.conditions && typeof item.conditions === 'object' ? item.conditions : {};
      const allowed = Array.isArray(source.areas)
        ? [...new Set(source.areas.filter(i => Number.isInteger(i) && areas[i]))]
        : [];
      if (!allowed.length) return null;
      return {
        id, name, kind: 'dynamic',
        conditions: {
          areas: allowed,
          term: typeof source.term === 'string' ? source.term : '',
          model: typeof source.model === 'string' ? source.model : '',
          status: Object.hasOwn(tests, source.status) ? source.status : DEFAULT_STATUS
        }
      };
    }
    if (item.kind === 'fixed') {
      const members = Array.isArray(item.members)
        ? [...new Set(item.members.filter(member => typeof member === 'string' && ID.test(member)))].sort()
        : [];
      if (!members.length) return null;
      return {id, name, kind: 'fixed', members};
    }
    return null;
  }

  function findPersonal(key) {
    if (typeof key !== 'string' || !key.startsWith(PREFIX)) return null;
    const id = key.slice(PREFIX.length);
    return personal().find(group => group.id === id) || null;
  }

  function snapshotConditions() {
    const status = Object.hasOwn(tests, list.status) ? list.status : DEFAULT_STATUS;
    return {
      areas: areas.map((_, i) => i).filter(i => scope.has(i)),
      term: typeof list.term === 'string' ? list.term.trim() : '',
      model: typeof list.model === 'string' ? list.model : '',
      status
    };
  }

  function hasCondition(conditions) {
    return Boolean(conditions.term || conditions.model || conditions.status !== DEFAULT_STATUS ||
      conditions.areas.length !== areas.filter(Boolean).length);
  }

  function matchesConditions(conditions, d) {
    if (!conditions.areas.includes(d.area)) return false;
    if (!matchesDevice(d, conditions.term, conditions.model)) return false;
    const test = Object.hasOwn(tests, conditions.status) ? tests[conditions.status] : tests[DEFAULT_STATUS];
    return Boolean(test(d));
  }

  function matchesGroup(group, d) {
    if (!scope.has(d.area)) return false;
    if (group.kind === 'dynamic') return matchesConditions(group.conditions, d);
    return group.members.includes(d.id);
  }

  function options() {
    const builtins = Object.keys(groups).filter(key => typeof groups[key] === 'function');
    const own = personal();
    const html = [`<optgroup label="内置分组">${builtins.map(key =>
      `<option value="${esc(key)}">${esc(key)}</option>`).join('')}</optgroup>`];
    if (own.length) {
      html.push(`<optgroup label="我的分组">${own.map(group =>
        `<option value="${esc(keyOf(group))}">${esc(kindName(group.kind) + ' · ' + group.name)}</option>`).join('')}</optgroup>`);
    }
    return html.join('');
  }

  function matches(key, d) {
    if (!key) return true;
    const builtin = builtinPredicate(key);
    if (builtin) return Boolean(builtin(d)) && scope.has(d.area);
    const group = findPersonal(key);
    // 分组已被删除或数据损坏时退回“全部分组”，与下拉框显示一致。
    if (!group) return true;
    return matchesGroup(group, d);
  }

  function conditionSummary(conditions) {
    const names = areas.filter((_, i) => conditions.areas.includes(i)).map(area => area.name);
    const parts = [
      `位置：${names.length ? names.join('、') : '未选择位置'}`,
      `关键词：${conditions.term ? conditions.term : '不限'}`,
      `来源与型号：${conditions.model ? conditions.model : '不限'}`,
      `状态：${conditions.status}`
    ];
    return parts.join(' · ');
  }

  function idsText(ids, limit = 5) {
    return ids.slice(0, limit).join('、') + (ids.length > limit ? ` 等 ${ids.length} 台` : '');
  }

  function membership(group) {
    const scoped = inScope();
    if (group.kind === 'dynamic') {
      const saved = group.conditions.areas;
      const matched = scoped.filter(d => matchesGroup(group, d));
      const intersects = areas.some((_, i) => scope.has(i) && saved.includes(i));
      return {matched, intersects};
    }
    const wanted = new Set(group.members);
    const stillInstalled = installed().filter(d => wanted.has(d.id));
    const matched = scoped.filter(d => wanted.has(d.id));
    return {
      matched,
      elsewhere: stillInstalled.length - matched.length,
      gone: group.members.length - stillInstalled.length
    };
  }

  function previewText(group) {
    const info = membership(group);
    let text;
    if (!scope.size) {
      text = '当前范围未选择位置，无法预览成员';
    } else if (group.kind === 'dynamic') {
      text = `当前范围内匹配 ${info.matched.length} 台`;
      if (!info.matched.length) {
        text += info.intersects
          ? '；当前范围内没有同时满足保存条件的设备'
          : '；当前选择的位置与分组保存的位置没有交集';
      }
    } else {
      text = `当前范围内匹配 ${info.matched.length} 台（名单共 ${group.members.length} 台）`;
      if (info.elsewhere) text += `；${info.elsewhere} 台在当前范围外`;
      if (info.gone) text += `；${info.gone} 台已不在用或编号已归档`;
    }
    return text;
  }

  function previewIds(group) {
    const ids = membership(group).matched.map(d => d.id);
    return ids.length ? idsText(ids) : '';
  }

  function definitionText(group) {
    if (group.kind === 'dynamic') return `保存条件：${conditionSummary(group.conditions)}`;
    return `固定名单（${group.members.length} 台）：${idsText(group.members)}`;
  }

  function groupName(key) {
    const own = findPersonal(key);
    if (own) return own.name;
    if (builtinPredicate(key)) return key;
    return key;
  }

  function selectedMembers() {
    const known = new Set(installed().map(d => d.id));
    return [...selected].filter(id => known.has(id)).sort();
  }

  function cardHtml(group) {
    const key = keyOf(group);
    const ids = previewIds(group);
    return `<article class="dg-card" data-dg-card="${esc(key)}">
      <header><h4>${esc(group.name)}</h4><span class="dg-badge dg-${group.kind}">${kindShort(group.kind)}</span></header>
      <p class="dg-def">${esc(definitionText(group))}</p>
      <p class="dg-preview">${esc(previewText(group))}</p>
      ${ids ? `<p class="dg-ids">范围内设备：${esc(ids)}</p>` : ''}
      <div class="dg-card-actions">
        <button type="button" class="primary" data-dg-use="${esc(key)}">使用分组</button>
        <button type="button" class="dg-del" data-dg-del="${esc(key)}">删除</button>
      </div>
    </article>`;
  }

  function drawerHtml(message = '', tone = 'ok') {
    const own = personal();
    const selectedIds = selectedMembers();
    const conditions = snapshotConditions();
    const activeGroup = list.group && !builtinPredicate(list.group) && !findPersonal(list.group) ? '' : list.group;
    const dynamicNote = activeGroup
      ? `<p class="dg-warn">设备列表当前还选着分组「${esc(groupName(activeGroup))}」。该分组条件不会写入此动态分组；这里只保存上方位置、关键词、型号与状态，请确认符合预期。</p>`
      : '';
    const selectedNote = selectedIds.length
      ? `<p class="dg-capture">已选 ${selectedIds.length} 台：${esc(idsText(selectedIds))}</p>
         <p class="dg-sub">跨页勾选均会保存；固定名单不随筛选变化，也不随换机迁移，原编号归档后不会自动换成接替设备。</p>`
      : `<p class="dg-warn">尚未选择设备。请先关闭抽屉，在设备列表勾选设备（可跨页）后再打开。</p>`;
    return `<section class="dg">
      <p class="dg-note">分组只用于筛出候选设备，不改变设备归属，也不会下发控制。个人分组仅保存在本机样例中。</p>
      ${message ? `<p class="dg-msg dg-${tone}" role="status">${esc(message)}</p>` : ''}
      <form id="dgCreate" class="dg-create" novalidate>
        <h3>新建分组</h3>
        <label class="dg-field" for="dgName">分组名称
          <input id="dgName" type="text" name="dgName" maxlength="24" autocomplete="off" placeholder="例如：夜间巡检楼幢">
        </label>
        <fieldset class="dg-kind">
          <legend>分组类型</legend>
          <label><input type="radio" name="dgKind" value="dynamic" ${selectedIds.length?'':'checked'}><span><b>保存筛选条件</b><small>动态分组 · 新符合条件的设备会自动加入。</small></span></label>
          <label><input type="radio" name="dgKind" value="fixed" ${selectedIds.length?'checked':''}><span><b>保存已选设备</b><small>固定分组 · 只记住勾选的编号，换机后不自动替换。</small></span></label>
        </fieldset>
        <div id="dgDynamic" class="dg-snapshot" ${selectedIds.length?'hidden':''}>
          <p class="dg-sub">将保存以下条件：</p>
          <p class="dg-capture">${esc(conditionSummary(conditions))}</p>
          ${dynamicNote}
        </div>
        <div id="dgFixed" class="dg-snapshot" ${selectedIds.length?'':'hidden'}>
          <p class="dg-sub">将保存当前选中的设备：</p>
          ${selectedNote}
        </div>
        <p class="dg-msg dg-err" id="dgError" role="alert" hidden></p>
        <div class="dg-form-actions"><button type="submit" class="primary" id="dgSave">保存${selectedIds.length?'固定':'动态'}分组</button></div>
      </form>
      <hr class="dg-sep">
      <section class="dg-list" aria-label="我的分组">
        <div class="dg-listhead"><h3>我的分组</h3><small>${own.length} 个</small></div>
        ${own.length ? own.map(cardHtml).join('') :
          '<p class="dg-empty">还没有个人分组。可以按当前条件保存动态分组，或勾选设备后保存固定分组。</p>'}
      </section>
    </section>`;
  }

  function showError(node, message) {
    const target = node.querySelector('#dgError');
    if (!target) return;
    target.textContent = message;
    target.hidden = false;
  }

  function clearError(node) {
    const target = node.querySelector('#dgError');
    if (!target) return;
    target.hidden = true;
    target.textContent = '';
  }

  function refresh(node, message, tone) {
    node.innerHTML = drawerHtml(message, tone);
    bind(node);
  }

  function validateName(node, name) {
    if (!name) { showError(node, '请填写分组名称。'); return false; }
    if (name.length > 24) { showError(node, '分组名称不能超过 24 个字符。'); return false; }
    if (/[\u0000-\u001f\u007f]/.test(name)) { showError(node, '分组名称不能包含控制字符。'); return false; }
    if (/^(动态|固定)\s*·/.test(name)) {
      showError(node, '名称无需填写「动态 ·」或「固定 ·」前缀，分组类型会自动标示。');
      return false;
    }
    const folded = norm(name);
    const ownDuplicate = personal().some(group => norm(group.name) === folded);
    const builtinDuplicate = Object.keys(groups).some(key =>
      norm(key) === folded || norm(key.replace(/^(动态|固定)\s*·\s*/, '')) === folded);
    if (ownDuplicate || builtinDuplicate) {
      showError(node, `名称「${name}」与已有分组重复，请更换名称。`);
      return false;
    }
    return true;
  }

  function newId(own) {
    let id;
    do { id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
    while (own.some(group => group.id === id));
    return id;
  }

  function saveGroup(node, group, plainText) {
    const own = personal();
    const next = [...own, group];
    confirmAction(`保存${kindName(group.kind)}「${group.name}」？`, plainText, () => {
      save({deviceGroups: next});
      if ($('popup').open) refresh($('popupBody'), `已保存${kindName(group.kind)}「${group.name}」。`, 'ok');
    });
  }

  function askDelete(key) {
    const group = findPersonal(key);
    if (!group) return;
    const inUse = list.group === key;
    const text = `将删除${kindName(group.kind)}「${group.name}」的定义，不会删除或更改任何设备与授权范围。` +
      (inUse ? '当前正在使用此分组，删除后将回到「全部分组」。' : '');
    confirmAction(`删除分组「${group.name}」？`, text, () => {
      const next = personal().filter(item => keyOf(item) !== key);
      if (inUse) {
        list.group = '';
        list.page = 1;
        selected.clear();
      }
      save({deviceGroups: next});
      if ($('popup').open) refresh($('popupBody'), `已删除分组「${group.name}」。`, 'ok');
    });
  }

  function useGroup(key) {
    const group = findPersonal(key);
    if (!group) return;
    // 使用个人分组：保留左侧位置范围，清空关键词、型号、状态与已选设备，并切到该分组。
    list.term = '';
    list.model = '';
    list.status = DEFAULT_STATUS;
    list.group = key;
    list.page = 1;
    selected.clear();
    if ($('popup').open) $('popup').close();
    if (route() === 'devices') render();
    else location.hash = 'devices';
  }

  function bind(node) {
    const form = node.querySelector('#dgCreate');
    const errorNode = node.querySelector('#dgError');
    if (form) {
      form.addEventListener('change', event => {
        if (event.target.name !== 'dgKind') return;
        const dynamic = event.target.value === 'dynamic';
        const dynamicBox = node.querySelector('#dgDynamic');
        const fixedBox = node.querySelector('#dgFixed');
        const submit = node.querySelector('#dgSave');
        if (dynamicBox) dynamicBox.hidden = !dynamic;
        if (fixedBox) fixedBox.hidden = dynamic;
        if (submit) submit.textContent = dynamic ? '保存动态分组' : '保存固定分组';
        if (errorNode) { errorNode.hidden = true; errorNode.textContent = ''; }
      });
      form.addEventListener('submit', event => {
        event.preventDefault();
        const nameInput = node.querySelector('#dgName');
        const name = nameInput.value.trim().replace(/\s+/g, ' ');
        const kind = form.elements.dgKind.value === 'fixed' ? 'fixed' : 'dynamic';
        if (errorNode) { errorNode.hidden = true; errorNode.textContent = ''; }
        if (!validateName(node, name)) { nameInput.focus(); return; }
        const own = personal();
        if (kind === 'dynamic') {
          if (!scope.size) {
            showError(node, '当前未选择位置，无法保存动态分组。请先在左侧选择位置。');
            return;
          }
          const conditions = snapshotConditions();
          if (!hasCondition(conditions)) {
            showError(node, '当前范围与条件等于「全部分组」（全部位置、状态全部、无关键词与型号），请先调整筛选条件再保存。');
            return;
          }
          const group = {id: newId(own), name, kind, conditions};
          const text = `名称：${name}。类型：动态分组。保存条件：${conditionSummary(conditions)}。` +
            (list.group ? `当前选中的分组「${groupName(list.group)}」不会写入此动态分组。` : '') +
            '以后使用时会按这些条件和当前权限重新匹配。';
          saveGroup(node, group, text);
          return;
        }
        const members = selectedMembers();
        if (!members.length) {
          showError(node, '请先在设备列表中勾选设备（可跨页），再保存固定分组。');
          return;
        }
        const group = {id: newId(own), name, kind, members};
        const text = `名称：${name}。类型：固定分组。保存名单：${idsText(members)}（共 ${members.length} 台，跨页已选）。` +
          '以后使用时会按这份名单和当前权限复核；不随筛选自动增减，也不随换机迁移。';
        saveGroup(node, group, text);
      });
    }
    node.onclick = event => {
      const use = event.target.closest('[data-dg-use]');
      if (use) { useGroup(use.dataset.dgUse); return; }
      const del = event.target.closest('[data-dg-del]');
      if (del) askDelete(del.dataset.dgDel);
    };
  }

  function open() {
    const popup = $('popup');
    if (!popup) return;
    if (popup.open) {
      refresh($('popupBody'), '', 'ok');
      return;
    }
    showPanel('管理分组', drawerHtml());
    bind($('popupBody'));
  }

  return {options, matches, open, load};
})();
