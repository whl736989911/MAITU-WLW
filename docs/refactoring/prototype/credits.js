/* 管理端资源余额：短信/语音分账户展示、低余额判断、模拟充值与次数流水。
   仅本机演示：不发起微信支付、不请求外部接口、不生成支付回执。 */
const Credits = (() => {
  'use strict';

  const CH = { sms: '短信', voice: '语音' };
  const CHANNELS = ['sms', 'voice'];
  const LOW_LIMIT = 50;
  const DEFAULT_PRICES = { sms: 5, voice: 12 }; // 平台默认单价，单位：分/次
  const SOURCE_PLATFORM = '平台充值';
  const SOURCE_USER = '用户充值';
  const STATUS_PAID = '已到账';
  const CURRENT_OPERATOR = { id: Accounts.operator, name: Accounts.operatorName };
  let requestSeq = 0;

  const esc = value => escapeHtml(value??'');
  function money(cents) { return '¥' + ((Number(cents) || 0) / 100).toFixed(2); }

  /* 首次无 state.credits 时的虚构样例。账户只作为数据存在，不随新增位置自动创建。 */
  function seed() {
    const opAdmin = { id: 'platform-admin', name: '平台管理员' };
    const opOps = { id: 'ops-zhang', name: '平台运营张工' };
    const opProp = { id: 'qch-wuye', name: '青川物业值班' };
    const tUnit = { kind: 'unit', key: '青川街道', type: '单位', name: '青川街道', path: '青川街道', unit: '青川街道' };
    const tEast = { kind: 'point', key: 'east', type: '安装点', name: '淞泽七区 · 61 幢 2 单元 · 东侧楼道', path: '青川街道 / 淞泽七区', unit: '青川街道', area: 0 };
    const tWest = { kind: 'point', key: 'west', type: '安装点', name: '淞泽七区 · 61 幢 2 单元 · 西侧楼道', path: '青川街道 / 淞泽七区', unit: '青川街道', area: 0 };
    const tArea1 = { kind: 'area', key: 1, type: '位置', name: '锦河花园', path: '青川街道 / 锦河花园', unit: '青川街道' };
    const tArea2 = { kind: 'area', key: 2, type: '位置', name: '临江里', path: '云浦街道 / 临江里', unit: '云浦街道' };
    return {
      accounts: {
        unit: {
          '青川街道': { sms: { used: 186, remaining: 25 }, voice: { used: 74, remaining: 10 } },
          '云浦街道': { sms: { used: 120, remaining: 60 }, voice: { used: 45, remaining: 95 } }
        },
        area: {
          '0': { sms: { used: 95, remaining: 10 }, voice: { used: 35, remaining: 12 } },
          '1': { sms: { used: 60, remaining: 80 }, voice: { used: 28, remaining: 70 } },
          '2': { sms: { used: 42, remaining: 70 }, voice: { used: 19, remaining: 65 } }
        },
        point: {
          'west': { sms: { used: 37, remaining: 6 }, voice: { used: 12, remaining: 8 } },
          'east': { sms: { used: 21, remaining: 5 }, voice: { used: 10, remaining: 6 } }
        }
      },
      /* 青川街道采用默认规则（从下到上并允许补扣），因此西/东侧实际可用低于 50；
         云浦街道示例为反向且不补扣，仅用首选已建账户。 */
      rules: {
        '青川街道': { direction: 'up', topUp: true },
        '云浦街道': { direction: 'down', topUp: false }
      },
      prices: {
        default: { sms: 5, voice: 12 },
        units: { '青川街道': { sms: 6 }, '云浦街道': { voice: 15 } }
      },
      recharges: [
        { id: 'r-101', requestId: 'seed-r-101', seq: 101, time: '05-27 10:20', channel: 'sms', target: tUnit, quantity: 100, unitPriceCents: 5, amountCents: 500, source: SOURCE_PLATFORM, status: STATUS_PAID, operator: opAdmin, note: '', flowId: 'f-102' },
        { id: 'r-103', requestId: 'seed-r-103', seq: 103, time: '05-28 15:10', channel: 'voice', target: tEast, quantity: 60, unitPriceCents: 12, amountCents: 720, source: SOURCE_USER, status: STATUS_PAID, operator: opProp, note: '', flowId: 'f-104' },
        { id: 'r-105', requestId: 'seed-r-105', seq: 105, time: '05-29 09:35', channel: 'sms', target: tArea1, quantity: 80, unitPriceCents: 5, amountCents: 400, source: SOURCE_PLATFORM, status: STATUS_PAID, operator: opAdmin, note: '锦河花园基础次数', flowId: 'f-106' },
        { id: 'r-107', requestId: 'seed-r-107', seq: 107, time: '05-30 14:05', channel: 'voice', target: tArea2, quantity: 50, unitPriceCents: 15, amountCents: 750, source: SOURCE_PLATFORM, status: STATUS_PAID, operator: opAdmin, note: '社区值班语音补次', flowId: 'f-108' },
        { id: 'r-109', requestId: 'seed-r-109', seq: 109, time: '05-31 11:20', channel: 'sms', target: tWest, quantity: 20, unitPriceCents: 6, amountCents: 120, source: SOURCE_PLATFORM, status: STATUS_PAID, operator: opOps, note: '旧平台余额迁入', flowId: 'f-110' }
      ],
      flows: [
        { id: 'f-201', seq: 51, time: '05-27 08:12', account: { kind: 'point', key: 'west' }, channel: 'sms', type: 'consume', delta: -1, note: '火警短信扣次（示例）' },
        { id: 'f-202', seq: 52, time: '05-27 08:13', account: { kind: 'point', key: 'west' }, channel: 'voice', type: 'consume', delta: -1, note: '火警语音扣次（示例）' },
        { id: 'f-102', seq: 102, time: '05-27 10:20', account: { kind: 'unit', key: '青川街道' }, channel: 'sms', type: 'recharge', delta: 100, rechargeId: 'r-101', source: SOURCE_PLATFORM, note: '平台充值入账' },
        { id: 'f-104', seq: 104, time: '05-28 15:10', account: { kind: 'point', key: 'east' }, channel: 'voice', type: 'recharge', delta: 60, rechargeId: 'r-103', source: SOURCE_USER, note: '用户充值入账' },
        { id: 'f-203', seq: 53, time: '05-28 21:04', account: { kind: 'area', key: 0 }, channel: 'sms', type: 'consume', delta: -2, note: '火警短信补扣（示例）' },
        { id: 'f-106', seq: 106, time: '05-29 09:35', account: { kind: 'area', key: 1 }, channel: 'sms', type: 'recharge', delta: 80, rechargeId: 'r-105', source: SOURCE_PLATFORM, note: '平台充值入账' },
        { id: 'f-204', seq: 54, time: '05-29 19:30', area:0, account: { kind: 'unit', key: '青川街道' }, channel: 'voice', type: 'consume', delta: -1, note: '火警语音补扣（示例）' },
        { id: 'f-108', seq: 108, time: '05-30 14:05', account: { kind: 'area', key: 2 }, channel: 'voice', type: 'recharge', delta: 50, rechargeId: 'r-107', source: SOURCE_PLATFORM, note: '平台充值入账' },
        { id: 'f-205', seq: 55, time: '05-30 20:15', account: { kind: 'area', key: 1 }, channel: 'sms', type: 'consume', delta: -3, note: '火警短信扣次（示例）' },
        { id: 'f-110', seq: 110, time: '05-31 11:20', account: { kind: 'point', key: 'west' }, channel: 'sms', type: 'recharge', delta: 20, rechargeId: 'r-109', source: SOURCE_PLATFORM, note: '平台充值入账 · 旧平台余额迁入' },
        { id: 'f-206', seq: 56, time: '05-31 22:10', account: { kind: 'area', key: 2 }, channel: 'voice', type: 'consume', delta: -2, note: '火警语音扣次（示例）' }
      ],
      seq: 110
    };
  }

  function data() {
    return state.credits ??= seed();
  }
  const siteList = () => Ledger.sites().filter(s=>!s.retired);
  const siteByPoint = Ledger.site;
  const siteName = Ledger.label;
  function areasInUnit(unit, inScopeOnly) {
    const out = [];
    areas.forEach((area, i) => {
      if (!area || area.unit !== unit) return;
      if (inScopeOnly && !scope.has(i)) return;
      out.push(i);
    });
    return out;
  }
  function unitsInScope() {
    const set = new Set();
    areas.forEach((area, i) => { if (area && scope.has(i)) set.add(area.unit); });
    return [...set];
  }
  function allUnits() {
    const out = [];
    areas.forEach(area => { if (area && !out.includes(area.unit)) out.push(area.unit); });
    return out;
  }
  const locationPath = Organization.path;
  function locationPathText(i) {
    const area=areas[i];
    return area ? `${area.unit} / ${area.name}` : '';
  }
  function sitesInScope() {
    return siteList().filter(site => {
      const idx = Number(site.area);
      return Number.isInteger(idx) && Boolean(areas[idx]) && scope.has(idx);
    });
  }
  function accountFor(st, kind, key) {
    const bucket = st.accounts && st.accounts[kind];
    if (!bucket) return null;
    const k = String(key);
    return Object.prototype.hasOwnProperty.call(bucket, k) ? bucket[k] : null;
  }
  function ensureAccount(st, kind, key) {
    if (!st.accounts) st.accounts = { unit: {}, area: {}, point: {} };
    if (!st.accounts[kind]) st.accounts[kind] = {};
    const bucket = st.accounts[kind];
    const k = String(key);
    if (!bucket[k]) bucket[k] = { sms: { used: 0, remaining: 0 }, voice: { used: 0, remaining: 0 } };
    CHANNELS.forEach(channel => {
      if (!bucket[k][channel]) bucket[k][channel] = { used: 0, remaining: 0 };
    });
    return bucket[k];
  }

  /* ---------- 扣次规则、单价与低余额判断 ---------- */
  function normalizeRule(rule) {
    return {
      direction: rule && rule.direction === 'down' ? 'down' : 'up',
      topUp: !rule || rule.topUp !== false
    };
  }
  function ruleFor(st, unit) {
    return normalizeRule(st.rules && st.rules[unit]);
  }
  function priceFor(st, unit, channel) {
    const prices = st.prices || {};
    const override = prices.units && prices.units[unit] ? prices.units[unit][channel] : undefined;
    if (Number.isFinite(override)) return { cents: Math.round(override), source: 'unit' };
    const base = prices.default && prices.default[channel];
    return { cents: Math.round(Number.isFinite(base) ? base : DEFAULT_PRICES[channel]), source: 'default' };
  }
  function priceTextFor(st, unit, channel) {
    const price = priceFor(st, unit, channel);
    if (price.source === 'unit') {
      const base = st.prices && st.prices.default && st.prices.default[channel];
      const baseCents = Math.round(Number.isFinite(base) ? base : DEFAULT_PRICES[channel]);
      return `${money(price.cents)} / 次（单位覆盖，平台默认 ${money(baseCents)}）`;
    }
    return `${money(price.cents)} / 次（平台默认）`;
  }
  const channelApplies = Contacts.applies;
  const nowText = () => AlarmDesk.formatTime((state.clockMin||485)+1);

  /* 按 021-6 方向排好该点该渠道的候选账户链；只沿所属路径，跳过未建账户层级。 */
  function pathNodes(st, site, channel) {
    const areaIdx = Number(site.area);
    const area = areas[areaIdx];
    if (!area) return { rule: normalizeRule(null), nodes: [] };
    const rule = ruleFor(st, area.unit);
    const up = [{ kind: 'point', key: site.point, label: '点位账户' }];
    locationPath(areaIdx).forEach(idx => {
      up.push({
        kind: 'area', key: idx,
        label: idx === areaIdx ? '本位置账户' : `上级位置账户（${areas[idx].name}）`
      });
    });
    up.push({ kind: 'unit', key: area.unit, label: `单位账户（${area.unit}）` });
    const ordered = rule.direction === 'down' ? up.slice().reverse() : up;
    const nodes = ordered.map(node => {
      const account = accountFor(st, node.kind, node.key);
      const raw = account && account[channel];
      const exists = Boolean(raw);
      return {
        ...node, exists,
        remaining: exists ? Math.max(0, Number(raw.remaining) || 0) : 0
      };
    });
    return { rule, nodes };
  }
  function availability(st, site, channel) {
    const chain = pathNodes(st, site, channel);
    const built = chain.nodes.filter(node => node.exists);
    const usable = chain.rule.topUp ? built : built.slice(0, 1);
    return {
      rule: chain.rule, nodes: chain.nodes, built, usable,
      total: usable.reduce((sum, node) => sum + node.remaining, 0)
    };
  }
  function lowLine(site, channel, total) {
    const area = areas[Number(site.area)];
    const where = [area ? area.unit : '', siteName(site)].filter(Boolean).join(' / ');
    const label = CH[channel];
    return total === 0
      ? `${where}：${label}已用尽（可用 0 次）`
      : `${where}：${label}可用 ${total} 次，低于 ${LOW_LIMIT} 次`;
  }
  /* 021-8：按安装点该渠道实际可用次数判断；不单独按路径上的单个账户提醒。 */
  function lowTexts(st, sites) {
    const out = [];
    sites.forEach(site => {
      CHANNELS.forEach(channel => {
        if (!channelApplies(site.point, channel)) return;
        const calc = availability(st, site, channel);
        if (calc.total < LOW_LIMIT) out.push(lowLine(site, channel, calc.total));
      });
    });
    return out;
  }
  function low() {
    return lowTexts(data(), sitesInScope());
  }

  /* 供单位/位置删除保护：位置下标 i 有直接位置账户或历史记录才为 true。 */
  function hasAccount(i) {
    const idx = Number(i);
    if (!Number.isInteger(idx)) return false;
    const st = data();
    if (accountFor(st, 'area', idx)) return true;
    const inRecharge = (st.recharges || []).some(r => r && r.target && r.target.kind === 'area' && Number(r.target.key) === idx);
    if (inRecharge) return true;
    return (st.flows || []).some(f => f && f.account && f.account.kind === 'area' && Number(f.account.key) === idx);
  }

  /* ---------- 充值目标与快照 ---------- */
  function targetValue(kind, key) { return `${kind}|${key}`; }
  function targetUnit(kind, key) {
    if (kind === 'unit') return key;
    if (kind === 'area') {
      const area = areas[Number(key)];
      return area ? area.unit : '';
    }
    if (kind === 'point') {
      const site = siteByPoint(key);
      const area = site ? areas[Number(site.area)] : null;
      return area ? area.unit : '';
    }
    return '';
  }
  function snapshotTarget(kind, key) {
    if (kind === 'unit') {
      const unit = String(key);
      if (!allUnits().includes(unit)) return null;
      return { kind: 'unit', key: unit, type: '单位', name: unit, path: unit, unit };
    }
    if (kind === 'area') {
      const idx = Number(key);
      const area = areas[idx];
      if (!Number.isInteger(idx) || !area) return null;
      return { kind: 'area', key: idx, type: '位置', name: area.name, path: locationPathText(idx), unit: area.unit };
    }
    if (kind === 'point') {
      const site = siteByPoint(key);
      if (!site) return null;
      const idx = Number(site.area);
      if (!areas[idx]) return null;
      return {
        kind: 'point', key: site.point, type: '安装点', name: siteName(site),
        path: locationPathText(idx), unit: areas[idx].unit, area: idx
      };
    }
    return null;
  }
  function targetInScope(target, unitSet) {
    if (!target) return false;
    if (target.kind === 'unit') return unitSet.has(target.key);
    if (target.kind === 'area') {
      const idx = Number(target.key);
      return Number.isInteger(idx) && Boolean(areas[idx]) && scope.has(idx);
    }
    if (target.kind === 'point') {
      const site = siteByPoint(target.key);
      const idx = site ? Number(site.area) : Number(target.area);
      return Number.isInteger(idx) && Boolean(areas[idx]) && scope.has(idx);
    }
    return false;
  }
  function accountInScope(account, unitSet) {
    if (!account) return false;
    if (account.kind === 'unit') return unitSet.has(account.key);
    if (account.kind === 'area') {
      const idx = Number(account.key);
      return Number.isInteger(idx) && Boolean(areas[idx]) && scope.has(idx);
    }
    if (account.kind === 'point') {
      const site = siteByPoint(account.key);
      const idx = site ? Number(site.area) : NaN;
      return Number.isInteger(idx) && Boolean(areas[idx]) && scope.has(idx);
    }
    return false;
  }
  function byNewest(a, b) {
    const at = String(a && a.time || ''), bt = String(b && b.time || '');
    return bt.localeCompare(at) || (Number(b && b.seq) || 0) - (Number(a && a.seq) || 0);
  }
  function flowTypeLabel(type) {
    return type === 'recharge' ? '充值入账' : type === 'consume' ? '通知扣次' : (type || '次数变动');
  }
  function accountText(account) {
    if (!account) return '未知账户';
    if (account.kind === 'unit') return `单位账户（${account.key}）`;
    if (account.kind === 'area') {
      const area = areas[Number(account.key)];
      return `位置账户（${area ? area.name : '位置下标 ' + account.key}）`;
    }
    if (account.kind === 'point') {
      const site = siteByPoint(account.key);
      return `点位账户（${site ? siteName(site) : '点位 ' + account.key}）`;
    }
    return '账户';
  }

  /* ---------- 页面渲染：账户、规则与路径预览 ---------- */
  function channelCellHtml(account, channel) {
    const raw = account && account[channel];
    let content;
    if (!raw) {
      content = '<span class="credits-missing">未建账户</span>';
    } else {
      const used = Math.max(0, Number(raw.used) || 0);
      const remaining = Math.max(0, Number(raw.remaining) || 0);
      content = `<span class="credits-cell"><span>已用 ${used}</span><span>剩余 ${remaining}</span></span>`;
    }
    return `<div class="credits-channel" data-label="${esc(CH[channel])}">${content}</div>`;
  }
  function accountRowHtml(kind, key, title, detail, account) {
    return `<div class="credits-row">
      <div class="credits-name"><b>${esc(title)}</b><small>${esc(detail)}</small></div>
      ${channelCellHtml(account, 'sms')}
      ${channelCellHtml(account, 'voice')}
      <div class="credits-action"><button type="button" class="credits-btn" data-recharge-kind="${esc(kind)}" data-recharge-key="${esc(key)}" aria-label="为${esc(title)}模拟充值">充值</button></div>
    </div>`;
  }
  function unitBlockHtml(st, unit, sites) {
    let rows = `<div class="credits-row credits-row--head" aria-hidden="true"><span>账户</span><span>短信（已用 / 剩余）</span><span>语音（已用 / 剩余）</span><span>操作</span></div>`;
    rows += accountRowHtml('unit', unit, unit, '单位账户', accountFor(st, 'unit', unit));
    areasInUnit(unit, true).forEach(idx => {
      const area = areas[idx];
      const localSites = sites.filter(site => Number(site.area) === idx);
      rows += `<div class="credits-group"><b>${esc(area.name)}</b><small>位置路径：${esc(locationPathText(idx))}</small></div>`;
      rows += accountRowHtml('area', idx, area.name, '位置账户', accountFor(st, 'area', idx));
      localSites.forEach(site => {
        rows += accountRowHtml('point', site.point, siteName(site), `点位账户 · 点位 ${site.point}`, accountFor(st, 'point', site.point));
      });
      if (!localSites.length) rows += '<p class="credits-empty credits-empty--left">该位置暂无安装点。</p>';
    });
    return `<section class="panel pad credits-unit" aria-label="${esc(unit)}资源账户">
      <div class="row credits-unit-head">
        <div><h2>${esc(unit)}</h2><p class="sub">单位、位置、点位账户分别记录短信与语音的已用/剩余次数；未建账户的层级扣次时跳过，余额为零的已建账户仍参与路径判断。</p></div>
      </div>
      <div class="credits-rows" role="table" aria-label="${esc(unit)}分账户余额">${rows}</div>
    </section>`;
  }
  function headHtml(lowList) {
    return `<section class="panel pad credits-head" aria-label="资源余额概览">
      <div class="row credits-head-row">
        <div><h2>资源账户</h2><p class="sub">模拟充值只增加样例次数，不产生支付或实收。</p></div>
        <div class="actions"><button type="button" class="primary" id="creditsRecharge">模拟充值</button></div>
      </div>
      ${lowList.length
        ? `<div class="credits-low-banner" role="status"><strong>低余额提醒 · ${lowList.length} 项</strong><ul>${lowList.map(line => `<li>${esc(line)}</li>`).join('')}</ul><small>按安装点实际可用次数判断：短信、语音分开，严格少于 ${LOW_LIMIT} 次开始提醒，0 次明确提示已用尽；渠道不适用时不提醒，恢复至 ${LOW_LIMIT} 次及以上自动解除。</small></div>`
        : '<p class="credits-okline">当前查看范围没有低余额提醒。</p>'}
    </section>`;
  }
  function ruleFormHtml(st, unit) {
    const rule = ruleFor(st, unit);
    return `<form class="credits-rule" data-rule-unit="${esc(unit)}">
      <div class="credits-rule-head"><h3>${esc(unit)}</h3><span class="credits-tag">当前：${rule.direction === 'down' ? '从上到下' : '从下到上'} · ${rule.topUp ? '允许补扣' : '不补扣'}</span></div>
      <div class="credits-rule-fields">
        <label>扣次方向
          <select data-rule-direction>
            <option value="up" ${rule.direction === 'up' ? 'selected' : ''}>从下到上（点位 → 位置 → 逐级上溯 → 单位）</option>
            <option value="down" ${rule.direction === 'down' ? 'selected' : ''}>从上到下（单位 → 逐级位置 → 点位）</option>
          </select>
        </label>
        <label class="credits-check"><input type="checkbox" data-rule-topup ${rule.topUp ? 'checked' : ''}>余额不足时逐级补扣</label>
        <button type="submit" class="primary credits-btn">保存扣费设置</button>
      </div>
      <p class="credits-price-line">有效单价：短信 ${esc(priceTextFor(st, unit, 'sms'))}；语音 ${esc(priceTextFor(st, unit, 'voice'))}。单价仅用于计算对应充值金额，历史记录保留当时单价。</p>
    </form>`;
  }
  function pathChannelHtml(st, site, channel) {
    const label = CH[channel];
    if (!channelApplies(site.point, channel)) {
      return `<div class="credits-path-row"><span class="credits-tag">${label}</span><span class="credits-chain credits-chain--off">渠道不适用，不参与低余额提醒</span><span class="credits-status credits-status--off">不适用</span></div>`;
    }
    const calc = availability(st, site, channel);
    let chain;
    if (!calc.nodes.length) {
      chain = '<span class="credits-chain credits-chain--off">未找到归属路径</span>';
    } else {
      chain = calc.nodes.map((node, i) => {
        const arrow = i ? '<span class="credits-arrow" aria-hidden="true">→</span>' : '';
        let cls = 'credits-node';
        let text = node.label;
        if (!node.exists) {
          cls += ' credits-node--off';
          text += '（未建，跳过）';
        } else {
          const included = calc.usable.some(item => item.kind === node.kind && item.key === node.key);
          if (!included) cls += ' credits-node--skip';
          text += ` ${node.remaining} 次`;
          if (!included) text += '（不补扣）';
        }
        return `${arrow}<span class="${cls}">${esc(text)}</span>`;
      }).join('');
    }
    const low = calc.total === 0 ? '已用尽' : calc.total < LOW_LIMIT ? `低余额（不足 ${LOW_LIMIT} 次）` : '正常';
    const statusCls = calc.total < LOW_LIMIT ? 'credits-status--low' : 'credits-status--ok';
    return `<div class="credits-path-row">
      <span class="credits-tag">${label}</span>
      <span class="credits-chain">${chain}</span>
      <span class="credits-total">${calc.rule.topUp ? '路径合计可用' : '仅首选已建账户可用'} <b>${calc.total}</b> 次 <span class="credits-status ${statusCls}">${low}</span></span>
    </div>`;
  }
  function rulesSectionHtml(st, units, sites) {
    const previews = sites.map(site => {
      const area = areas[Number(site.area)];
      return `<li class="credits-path-item">
        <div class="credits-path-head"><b>${esc(siteName(site))}</b><small>${esc(area ? area.unit : '')} · 点位 ${esc(site.point)}</small></div>
        ${CHANNELS.map(channel => pathChannelHtml(st, site, channel)).join('')}
      </li>`;
    }).join('');
    return `<section class="panel pad credits-rules" id="credits-rules" aria-label="单位扣次规则和可用路径预览">
      <h2>单位扣次规则与可用路径预览</h2>
      <p class="sub">默认从下到上（安装点 → 所属位置 → 逐级上溯 → 单位），允许余额不足时逐级补扣；可按单位改为反向或关闭补扣。只沿本次报警安装点的归属路径选账，跳过未建账户层级，不跨单位、不借用其他分支余额。预览只读，不发送、不扣次。</p>
      ${units.length ? units.map(unit => ruleFormHtml(st, unit)).join('') : '<p class="credits-empty">当前范围没有可配置的单位。</p>'}
      <h3 class="credits-subhead">可用路径预览</h3>
      ${previews ? `<ul class="credits-paths">${previews}</ul>` : '<p class="credits-empty">当前范围没有安装点可预览。</p>'}
    </section>`;
  }

  /* ---------- 充值记录与次数流水 ---------- */
  function targetHtml(target) {
    if (!target) return '<div class="credits-target"><b>目标快照缺失</b></div>';
    const pathText = target.path && target.path !== target.name ? `${target.path} · ` : '';
    const idText = target.kind === 'area' ? `位置下标 ${target.key}` : target.kind === 'point' ? `点位 ${target.key}` : `单位标识 ${target.key}`;
    return `<div class="credits-target"><b>${esc(target.type)} · ${esc(target.name)}</b><small>${esc(pathText + idText)}</small></div>`;
  }
  function recordHtml(record) {
    const sourceUser = record.source === SOURCE_USER;
    const operator = record.operator ? `${record.operator.name}（${record.operator.id}）` : '未知';
    return `<li class="credits-record">
      <div class="credits-record-top">
        <span class="credits-tags"><span class="credits-tag ${sourceUser ? 'credits-tag--user' : 'credits-tag--platform'}">来源：${esc(record.source)}</span><span class="credits-tag credits-tag--ok">${esc(record.status)}</span></span>
        <time>${esc(record.time)}</time>
      </div>
      ${targetHtml(record.target)}
      <p class="credits-record-nums">${esc(CH[record.channel] || record.channel)} <b>+${esc(record.quantity)}</b> 次　单价 ${esc(money(record.unitPriceCents))} / 次　对应金额 ${esc(money(record.amountCents))}</p>
      <small class="credits-record-meta">发起账号：${esc(operator)} · 充值单 ${esc(record.id)} · 关联流水 ${esc(record.flowId || '—')}</small>
      ${record.note ? `<p class="credits-note-inline">备注：${esc(record.note)}</p>` : ''}
    </li>`;
  }
  function flowHtml(flow) {
    const delta = Number(flow.delta) || 0;
    const sign = delta > 0 ? `+${delta}` : String(delta);
    const meta = [`流水 ${flow.id}`];
    if (flow.rechargeId) meta.push(`关联充值 ${flow.rechargeId}`);
    if (flow.source) meta.push(`来源 ${flow.source}`);
    return `<li class="credits-flow">
      <div class="credits-record-top">
        <span><span class="credits-delta ${delta >= 0 ? 'credits-delta--plus' : 'credits-delta--minus'}">${esc(sign)}</span> 次 · ${esc(CH[flow.channel] || flow.channel || '')}</span>
        <time>${esc(flow.time)}</time>
      </div>
      <p class="credits-flow-main">${esc(flowTypeLabel(flow.type))} · ${esc(accountText(flow.account))}</p>
      <small class="credits-record-meta">${esc(meta.join(' · '))}</small>
      ${flow.note ? `<p class="credits-note-inline">${esc(flow.note)}</p>` : ''}
    </li>`;
  }
  function recordsSectionHtml(records, flows) {
    return `<section class="panel pad credits-records" aria-labelledby="credits-records-title">
      <h2 id="credits-records-title">充值记录与次数流水</h2>
      <p class="sub">仅展示当前查看范围，按时间从新到旧。充值记录只显示来源「平台充值 / 用户充值」，不列充值方式或支付方式；金额按当时单价保留，不追改历史，也不代表已收实款。</p>
      <h3>充值记录 <small>${records.length} 笔</small></h3>
      ${records.length ? `<ol class="credits-list">${records.map(recordHtml).join('')}</ol>` : '<p class="credits-empty">当前范围暂无充值记录。</p>'}
      <h3>次数流水 <small>${flows.length} 条</small></h3>
      ${flows.length ? `<ol class="credits-list">${flows.map(flowHtml).join('')}</ol>` : '<p class="credits-empty">当前范围暂无次数变动。</p>'}
    </section>`;
  }

  function render() {
    const host = $('content');
    if (!host) return;
    const st = data();
    const units = unitsInScope();
    const unitSet = new Set(units);
    const sites = sitesInScope();
    const tab = route().split('/')[1] || 'balance';
    let section;
    if(tab==='records'){
      const records = st.recharges.filter(record=>targetInScope(record.target,unitSet)).sort(byNewest);
      const flows = st.flows.filter(flow=>accountInScope(flow.account,unitSet)).sort(byNewest);
      section=recordsSectionHtml(records,flows);
    }else if(tab==='rules'){
      section=rulesSectionHtml(st,units,sites);
    }else{
      section=headHtml(lowTexts(st,sites))+(units.length?units.map(unit=>unitBlockHtml(st, unit, sites)).join(''):'<section class="panel pad"><p class="credits-empty">请选择单位或位置。</p></section>');
    }
    host.innerHTML = `<div id="credits" class="credits">
      <div class="actions">${[['balance','账户余额'],['records','充值记录与次数流水'],['rules','扣次规则与可用路径']].map(([id,name])=>
        id===tab?`<strong>${name}</strong>`:`<a href="#credits${id==='balance'?'':'/'+id}">${name} →</a>`).join('')}</div>${section}
    </div>`;
    const root = $('credits');
    root.onclick = e => {
      if (e.target.closest('#creditsRecharge')) { openRecharge('', ''); return; }
      const button = e.target.closest('[data-recharge-kind]');
      if (!button || !root.contains(button)) return;
      openRecharge(button.dataset.rechargeKind, button.dataset.rechargeKey);
    };
    root.querySelectorAll('form.credits-rule').forEach(form => { form.onsubmit = onRuleSubmit; });
  }

  /* ---------- 扣费设置确认 ---------- */
  function onRuleSubmit(e) {
    e.preventDefault();
    if ($('confirm').open) return;
    const form = e.currentTarget;
    const unit = form.dataset.ruleUnit;
    const direction = form.querySelector('[data-rule-direction]').value;
    const topUp = form.querySelector('[data-rule-topup]').checked;
    if (!unit || !['up', 'down'].includes(direction)) {
      $('notice').textContent = '扣费设置无效，请重新选择。';
      return;
    }
    const current = ruleFor(data(), unit);
    if (current.direction === direction && current.topUp === topUp) {
      $('notice').textContent = '扣费设置没有变化。';
      return;
    }
    const directionText = direction === 'down'
      ? '从上到下（单位 → 逐级位置 → 安装点）'
      : '从下到上（安装点 → 所属位置 → 逐级上溯 → 单位）';
    const topUpText = topUp
      ? '余额不足时逐级补扣，实际可用次数按路径上所有已建账户合计。'
      : '关闭补扣，只使用扣次方向上的首个已建账户。';
    confirmAction(`确认调整「${unit}」扣次规则？`, `扣次方向：${directionText}。${topUpText}变更后立即影响该单位可用次数、低余额提醒与后续扣次，不改变已入账次数和历史流水。`, () => {
      const current=data();
      save({credits:{...current,rules:{...current.rules,[unit]:{direction,topUp}}}});
      $('notice').textContent = `已更新「${unit}」扣次规则：${directionText}；${topUpText}`;
    });
  }

  /* ---------- 模拟充值抽屉 ---------- */
  function readTarget() {
    const value = $('rechargeTarget').value;
    if (!value) return null;
    const sep = value.indexOf('|');
    if (sep < 0) return null;
    return { kind: value.slice(0, sep), key: value.slice(sep + 1) };
  }
  function openRecharge(kind, key) {
    const areaOptions = [];
    areas.forEach((area, i) => { if (area) areaOptions.push({ key: i, label: locationPathText(i) }); });
    const pointOptions = siteList().map(site => {
      const area = areas[Number(site.area)];
      return { key: site.point, label: `${area ? area.unit + ' / ' : ''}${siteName(site)}（点位 ${site.point}）` };
    });
    const prefill = kind && key != null ? targetValue(kind, key) : '';
    const option = (targetKind, targetKey, label) => `<option value="${esc(targetValue(targetKind, targetKey))}" ${targetValue(targetKind, targetKey) === prefill ? 'selected' : ''}>${esc(label)}</option>`;
    const unitOptions = allUnits().map(unit => option('unit', unit, `单位 · ${unit}`)).join('');
    const locationOptions = areaOptions.map(item => option('area', item.key, `位置 · ${item.label}`)).join('');
    const sitesOptions = pointOptions.map(item => option('point', item.key, `安装点 · ${item.label}`)).join('');
    const body = `<form id="rechargeForm" class="credits-form" novalidate>
      <label for="rechargeTarget">充值目标<select id="rechargeTarget" required>
        <option value="">请选择充值目标（单位 / 位置 / 安装点）</option>
        ${unitOptions ? `<optgroup label="单位">${unitOptions}</optgroup>` : ''}
        ${locationOptions ? `<optgroup label="位置">${locationOptions}</optgroup>` : ''}
        ${sitesOptions ? `<optgroup label="安装点">${sitesOptions}</optgroup>` : ''}
      </select></label>
      <p class="credits-form-hint" id="rechargeTargetInfo">明确选择目标后，记录当时的类型、名称、路径或完整安装位置快照；不从当前筛选推断目标。</p>
      <label for="rechargeChannel">资源账户<select id="rechargeChannel" required>
        <option value="">请选择短信或语音</option>
        <option value="sms">短信</option>
        <option value="voice">语音</option>
      </select></label>
      <label for="rechargeQty">充值次数<input id="rechargeQty" type="number" min="1" step="1" inputmode="numeric" required autocomplete="off" placeholder="手动输入正整数"></label>
      <p class="credits-preview" id="rechargePreview" aria-live="polite">选择目标与资源账户后展示有效单价和对应金额。</p>
      <label for="rechargeNote">备注（选填）<input id="rechargeNote" type="text" maxlength="60" autocomplete="off" placeholder="例如：旧平台余额迁入"></label>
      <p class="credits-form-hint">仅增加本机次数，不发起支付。发起账号：${esc(CURRENT_OPERATOR.id)}。</p>
      <p class="warn" id="rechargeError" role="alert"></p>
      <button type="submit" class="primary full">核对并模拟充值</button>
    </form>`;
    showPanel('模拟充值', body);
    const form = $('rechargeForm');
    const targetSelect = $('rechargeTarget');
    const channelSelect = $('rechargeChannel');
    const qtyInput = $('rechargeQty');
    const noteInput = $('rechargeNote');
    const errorEl = $('rechargeError');
    const update = () => {
      errorEl.textContent = '';
      const target = readTarget();
      const snapshot = target ? snapshotTarget(target.kind, target.key) : null;
      if (snapshot) {
        const suffix = snapshot.kind === 'area' ? `；位置下标 ${snapshot.key}` : snapshot.kind === 'point' ? `；点位 ${snapshot.key}` : '';
        $('rechargeTargetInfo').textContent = `目标快照：${snapshot.type} · ${snapshot.name}；路径：${snapshot.path}${suffix}。`;
      } else {
        $('rechargeTargetInfo').textContent = target ? '所选目标已不存在，请重新选择。' : '明确选择目标后，记录当时的类型、名称、路径或完整安装位置快照；不从当前筛选推断目标。';
      }
      const channel = channelSelect.value;
      const preview = $('rechargePreview');
      if (!snapshot || !CH[channel]) {
        preview.textContent = '选择目标与资源账户后展示有效单价和对应金额。';
        return;
      }
      const price = priceFor(data(), snapshot.unit, channel);
      let text = `有效单价 ${money(price.cents)} / 次（${price.source === 'unit' ? snapshot.unit + '覆盖' : '平台默认'}）`;
      const raw = qtyInput.value.trim();
      if (/^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw))) {
        const amount = price.cents * Number(raw);
        text += Number.isSafeInteger(amount) ? `　次数 ${Number(raw)} 次　对应金额 ${money(amount)}` : '　数量过大，无法计算金额';
      } else if (raw) {
        text += '　请输入正整数次数';
      }
      preview.textContent = text + '（不计入实收）';
    };
    form.oninput = update;
    form.onchange = update;
    update();
    form.onsubmit = e => {
      e.preventDefault();
      if ($('confirm').open) return;
      const selected = readTarget();
      const channel = channelSelect.value;
      const rawQty = qtyInput.value.trim();
      const note = noteInput.value.trim();
      let error = '';
      let focusEl = null;
      let snapshot = null;
      if (!selected) { error = '请选择明确的充值目标（单位、位置或安装点）。'; focusEl = targetSelect; }
      else if (!(snapshot = snapshotTarget(selected.kind, selected.key))) { error = '所选充值目标已不存在，请重新选择。'; focusEl = targetSelect; }
      else if (!CH[channel]) { error = '请选择短信或语音资源账户。'; focusEl = channelSelect; }
      else if (!/^[1-9]\d*$/.test(rawQty)) { error = '充值次数须为正整数（如 1、20），不能为 0、负数、小数或其他字符。'; focusEl = qtyInput; }
      else if (!Number.isSafeInteger(Number(rawQty))) { error = '充值次数过大，请填写较小的正整数。'; focusEl = qtyInput; }
      else if (note.length > 60) { error = '备注不能超过 60 字。'; focusEl = noteInput; }
      if (!error) {
        const current = data();
        const quantity = Number(rawQty);
        const price = priceFor(current, snapshot.unit, channel);
        const amountCents = price.cents * quantity;
        const account = accountFor(current, snapshot.kind, snapshot.key);
        const before = account && account[channel] ? Math.max(0, Number(account[channel].remaining) || 0) : 0;
        if (!Number.isSafeInteger(amountCents)) { error = '对应金额超出可记录范围，请减小充值次数。'; focusEl = qtyInput; }
        else if (!Number.isSafeInteger(before + quantity)) { error = '剩余次数将超出可记录范围，请减小充值次数。'; focusEl = qtyInput; }
        else {
          errorEl.textContent = '';
          const time = nowText();
          const requestId = `req-${Date.now().toString(36)}-${++requestSeq}`;
          const priceSource = price.source === 'unit' ? `${snapshot.unit}覆盖` : '平台默认';
          const idSuffix = snapshot.kind === 'area' ? `；位置下标 ${snapshot.key}` : snapshot.kind === 'point' ? `；点位 ${snapshot.key}` : '';
          const summary = `目标：${snapshot.type} · ${snapshot.name}（路径：${snapshot.path}${idSuffix}）；资源账户：${CH[channel]}；充值次数：${quantity} 次；单价：${money(price.cents)} / 次（${priceSource}）；对应金额：${money(amountCents)}（不计入实收）；来源：${SOURCE_PLATFORM}；发起账号：${CURRENT_OPERATOR.name}（${CURRENT_OPERATOR.id}）；记录时间：${time}；备注：${note || '无'}。确认后立即增加可用次数并生成充值记录与次数流水，不发起微信支付、不生成支付回执。`;
          confirmAction('确认模拟充值', summary, () => applyRecharge({
            requestId, time, target: snapshot, channel, quantity,
            unitPriceCents: price.cents, amountCents, note, operator: CURRENT_OPERATOR
          }));
          return;
        }
      }
      errorEl.textContent = error;
      if (focusEl) focusEl.focus();
    };
  }

  /* ---------- 确认后的原子入账：同一 requestId 只入账一次 ---------- */
  function applyRecharge(draft) {
    const current = data();
    if ((current.recharges || []).some(record => record && record.requestId === draft.requestId)) {
      $('notice').textContent = '该次模拟充值已入账，未重复增加次数。';
      return;
    }
    if (!snapshotTarget(draft.target.kind, draft.target.key)) {
      $('notice').textContent = '充值目标已不存在，未入账。';
      return;
    }
    const {kind,key}=draft.target;
    const accounts={...current.accounts,[kind]:{...current.accounts[kind]}};
    const previous=accounts[kind][key];
    if(previous)accounts[kind][key]={...previous,[draft.channel]:{...previous[draft.channel]}};
    const next={...current,accounts,recharges:[...current.recharges],flows:[...current.flows]};
    const account = ensureAccount(next, draft.target.kind, draft.target.key);
    const before = Math.max(0, Number(account[draft.channel].remaining) || 0);
    account[draft.channel].remaining = before + draft.quantity;
    const seq = Number.isFinite(Number(next.seq)) ? Number(next.seq) : 0;
    const recordSeq = seq + 1;
    const flowSeq = recordSeq + 1;
    next.seq = flowSeq;
    const record = {
      id: `r-${recordSeq}`, requestId: draft.requestId, seq: recordSeq, time: draft.time,
      channel: draft.channel, target: draft.target, quantity: draft.quantity,
      unitPriceCents: draft.unitPriceCents, amountCents: draft.amountCents,
      source: SOURCE_PLATFORM, status: STATUS_PAID, operator: draft.operator,
      note: draft.note, flowId: `f-${flowSeq}`, simulated: true
    };
    next.recharges.push(record);
    next.flows.push({
      id: `f-${flowSeq}`, seq: flowSeq, time: draft.time,
      account: { kind: draft.target.kind, key: draft.target.key }, channel: draft.channel,
      type: 'recharge', delta: draft.quantity, rechargeId: record.id,
      source: SOURCE_PLATFORM, note: draft.note ? `平台充值入账 · ${draft.note}` : '平台充值入账'
    });
    save({ credits: next });
    $('popup').close();
    $('notice').textContent = `模拟充值已入账：${draft.target.type} · ${draft.target.name}，${CH[draft.channel]} +${draft.quantity} 次，来源「${SOURCE_PLATFORM}」；未发起微信支付，不计入实收。`;
  }

  function statistics(){
    const st=data(),units=new Set(unitsInScope());
    const flows=st.flows.filter(f=>{
      if(f.type==='recharge')return accountInScope(f.account,units);
      if(f.type!=='consume')return false;
      const area=f.area??(f.account.kind==='point'?siteByPoint(f.account.key)?.area:f.account.kind==='area'?Number(f.account.key):null);
      return scope.has(area);
    });
    const remaining={sms:0,voice:0};
    for(const [kind,accounts] of Object.entries(st.accounts)){
      for(const [key,account] of Object.entries(accounts)){
        if(accountInScope({kind,key},units))for(const c of CHANNELS)remaining[c]+=account[c]?.remaining||0;
      }
    }
    return {flows,remaining};
  }
  return { render, low, hasAccount, statistics, accountText };
})();
