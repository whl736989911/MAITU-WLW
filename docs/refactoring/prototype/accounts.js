// 账号与权限：统一账号、分端角色、分端单位/位置范围。数据保存在 state.accounts。
// 当前演示操作人固定为超管 admin；只演示角色、范围与有效权限，不保存登录密码，不发任何请求。
const Accounts = (() => {
  const OPERATOR_LOGIN = 'admin';
  const OPERATOR_NAME = '演示超管';
  const LOGIN_RE = /^[a-z][a-z0-9._-]{2,23}$/;
  const END_KEYS = ['office', 'user', 'h5'];
  const END_META = {
    office: {name: '管理端', hint: '公司内部人员使用'},
    user: {name: '用户端', hint: '物业值班人员使用'},
    h5: {name: 'H5 维护端', hint: '现场维护人员使用'}
  };

  const esc = value => typeof escapeHtml === 'function'
    ? escapeHtml(String(value ?? ''))
    : String(value ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));

  // 权限目录按端分模块列出；special 为必须单独授权的操作，预设默认不勾选。
  const P = (key, name, desc, special = false) => special ? {key, name, desc, special: true} : {key, name, desc};
  const MODULES = {
    office: [
      {key: 'devices', name: '设备管理', hint: '设备档案、换机与移除', perms: [
        P('devices.view', '查看设备', '查看授权范围内设备列表、详情、档案与历史。'),
        P('devices.add', '新增设备', '登记新设备；不包含换机、归档或其他特殊操作。'),
        P('devices.edit', '修改设备', '修改设备资料、安装位置与分组。'),
        P('devices.remove', '移除设备', '从当前范围移除设备记录，历史仍保留。'),
        P('devices.export', '导出设备', '导出授权范围内设备台账。'),
        P('devices.replace', '原点换机', '特殊授权：以备机替换原点在用设备，默认关闭。', true),
        P('devices.archive', '归档设备', '特殊授权：将设备移入归档库，影响在用数量，默认关闭。', true),
        P('devices.control', '远程控制', '特殊授权：发起消音、自检、复位等设备指令，默认关闭。', true)
      ]},
      {key: 'points', name: '安装点档案', hint: '安装位置与履历', perms: [
        P('points.view', '查看安装点', '查看安装点位置、在用设备与履历。'),
        P('points.add', '新增安装点', '在授权单位下新建安装位置。'),
        P('points.edit', '修改安装点', '调整位置层级、名称或移动位置。'),
        P('points.remove', '撤销安装点', '撤销未在用或已清空的位置。'),
        P('points.export', '导出安装点', '导出授权范围内安装点清单。'),
        P('points.unlock', '安装点解锁', '特殊授权：解除安装点锁定，允许移出或变更，默认关闭。', true)
      ]},
      {key: 'watch', name: '报警管理', hint: '火警查看与复核', perms: [
        P('watch.view', '查看报警', '查看授权范围内待复核与历史报警。'),
        P('watch.review', '复核报警', '提交单组火警复核结论；不替代来源恢复。'),
        P('watch.export', '导出报警', '导出授权范围内报警记录。'),
        P('watch.batchReview', '批量复核', '特殊授权：一次复核多组报警，默认关闭。', true),
        P('watch.correctReview', '复核更正', '特殊授权：更正已提交的复核结论并留痕，默认关闭。', true)
      ]},
      {key: 'faults', name: '异常管理', hint: '设备异常与处理', perms: [
        P('faults.view', '查看异常', '查看授权范围内当前及历史异常。'),
        P('faults.handle', '处理异常', '登记异常处理结果。'),
        P('faults.export', '导出异常', '导出异常记录。')
      ]},
      {key: 'work', name: '维护与变更记录', hint: '维护、换机与位置变更历史', perms: [
        P('work.view', '查看记录', '查看授权范围内维护与变更记录。'),
        P('work.add', '登记记录', '补登维护或变更记录。'),
        P('work.edit', '更正记录', '更正记录内容并保留原值。'),
        P('work.export', '导出记录', '导出维护与变更记录。')
      ]},
      {key: 'notifications', name: '通知与资源', hint: '通知记录、联系人与资源对账', perms: [
        P('notifications.view', '查看通知', '查看通知发送记录与联系人。'),
        P('notifications.edit', '管理通知配置', '调整通知方案、联系人范围与屏蔽。'),
        P('notifications.export', '导出通知记录', '导出通知记录。'),
        P('credits.view', '查看资源余额', '查看授权单位资源余额与扣次。'),
        P('credits.recharge', '模拟充值', '特殊授权：发起模拟充值并影响演示余额，默认关闭。', true)
      ]},
      {key: 'analysis', name: '数据分析', hint: '趋势、统计与报告', perms: [
        P('analysis.view', '查看分析', '查看授权范围趋势、占比与统计。'),
        P('analysis.export', '导出分析', '导出分析结果与报告。')
      ]},
      {key: 'organization', name: '单位与位置', hint: '单位档案与位置树', perms: [
        P('organization.view', '查看单位', '查看授权单位档案与位置层级。'),
        P('organization.add', '新增单位/位置', '新建单位或下级位置。'),
        P('organization.edit', '修改单位/位置', '修改单位资料、移动位置。'),
        P('organization.remove', '删除单位/位置', '删除未使用的空节点。'),
        P('organization.export', '导出单位', '导出单位与位置清单。')
      ]},
      {key: 'accounts', name: '账号与角色', hint: '统一账号、分端角色与授权', perms: [
        P('accounts.view', '查看账号', '查看获准管理范围内的账号及授权。'),
        P('accounts.create', '新建账号', '创建内部或客户账号并授予分端角色。'),
        P('accounts.edit', '修改账号与授权', '调整资料、分端角色、数据范围与启停。'),
        P('accounts.reset', '重置密码', '重置他人登录密码；本原型不保存真实密码。'),
        P('accounts.remove', '删除账号', '删除账号并撤销全部会话，保留历史记录。'),
        P('roles.view', '查看角色', '查看分端角色与权限矩阵。'),
        P('roles.edit', '管理角色与权限', '新建、复制、调整分端角色及预设；不自动获得数据范围。')
      ]},
      {key: 'technology', name: '接入与设备型号', hint: '厂商接入、参数与通信排查', perms: [
        P('technology.view', '查看接入', '查看厂商接入状态、设备参数与消息追踪。'),
        P('technology.edit', '维护接入与参数', '调整接入配置、设备型号与通信参数。'),
        P('technology.export', '导出技术数据', '导出接入与通信排查数据。')
      ]},
      {key: 'activity', name: '操作日志与审计', hint: '操作记录、清理与审计查询', perms: [
        P('activity.view', '查看操作日志', '查询授权范围内操作与审计记录。'),
        P('activity.export', '导出操作日志', '导出操作日志。'),
        P('activity.clean', '数据清理', '配置清理期限并预览影响。')
      ]}
    ],
    user: [
      {key: 'devices', name: '设备查看', hint: '授权范围内的在用设备', perms: [
        P('devices.view', '查看设备', '查看授权范围内在用设备、安装位置与档案。'),
        P('devices.mute', '设备消音', '特殊授权：对授权范围内设备消音，默认关闭。', true),
        P('devices.test', '设备自检', '特殊授权：对授权范围内设备发起自检，默认关闭。', true)
      ]},
      {key: 'watch', name: '报警', hint: '值班报警查看与复核', perms: [
        P('watch.view', '查看报警', '查看授权范围内待复核报警与历史火警。'),
        P('watch.review', '复核报警', '提交单组报警复核结论；不替代来源恢复。'),
        P('watch.export', '导出报警时段', '导出授权范围内报警时段记录。'),
        P('watch.batchReview', '批量复核', '特殊授权：一次复核多组报警，默认关闭。', true)
      ]},
      {key: 'faults', name: '异常及历史', hint: '授权范围内设备异常', perms: [
        P('faults.view', '查看异常', '查看授权范围内当前异常及历史。'),
        P('faults.export', '导出故障时段', '导出授权范围内故障时段记录。')
      ]},
      {key: 'notifications', name: '报警联系人', hint: '核对接收号码与范围', perms: [
        P('notifications.view', '查看报警联系人', '查看授权范围内联系人、脱敏号码与通知开关。'),
        P('notifications.fullPhone', '查看完整号码', '特殊授权：查看授权范围内完整手机号码，默认关闭。', true)
      ]}
    ],
    h5: [
      {key: 'devices', name: '现场设备', hint: '扫码、换机、换点与归档', perms: [
        P('devices.view', '查看现场设备', '扫码、编号或逐级位置查看授权范围内设备。'),
        P('devices.register', '登记新增设备', '现场登记新增设备并提交核对。'),
        P('devices.replace', '原点换机', '在原点以备机接替在用设备，随换机归档原机。'),
        P('devices.relocate', '更换安装点', '按授权在目标安装点之间移机或安装。'),
        P('devices.archive', '归档设备', '特殊授权：归档设备或清空历史，默认关闭。', true),
        P('devices.unlock', '安装点解锁', '特殊授权：解除安装点锁定，默认关闭。', true),
        P('devices.controlMute', '现场消音', '特殊授权：发起设备消音，默认关闭。', true),
        P('devices.controlTest', '现场自检', '特殊授权：发起设备自检，默认关闭。', true),
        P('devices.controlReset', '现场复位', '特殊授权：发起设备复位，默认关闭。', true),
        P('devices.controlRead', '读取设备信息', '特殊授权：实时读取设备快照，默认关闭。', true)
      ]},
      {key: 'maintenance', name: '维护记录', hint: '现场维护内容与备注', perms: [
        P('maintenance.view', '查看维护记录', '查看授权设备的历史维护内容与备注。'),
        P('maintenance.add', '登记维护记录', '登记现场维护内容、备注并按授权留照片。')
      ]},
      {key: 'alarms', name: '现场警情', hint: '现场报警查看与随换机复核', perms: [
        P('alarms.view', '查看现场警情', '查看授权设备当前及历史现场警情。'),
        P('alarms.review', '随换机复核', '按授权在换机时复核旧警情；不关闭来源恢复。')
      ]},
      {key: 'defects', name: '现场异常', hint: '异常查看与现场登记', perms: [
        P('defects.view', '查看异常', '查看授权设备异常与历史。'),
        P('defects.add', '登记现场异常', '现场登记异常情况与备注。')
      ]},
      {key: 'notifications', name: '点位联系人', hint: '按授权登记点位联系人', perms: [
        P('notifications.view', '查看点位联系人', '查看授权点位的联系人及接收范围。'),
        P('notifications.edit', '登记点位联系人', '按授权登记或修改点位联系人；不可开关或延长屏蔽。')
      ]},
      {key: 'history', name: '设备历史', hint: '历史、照片及备注', perms: [
        P('history.view', '查看历史', '查看授权设备的历史、照片及备注；不包含批量导出。')
      ]}
    ]
  };
  const PERM = {office: {}, user: {}, h5: {}};
  END_KEYS.forEach(end => {
    MODULES[end].forEach(mod => {
      mod.perms.forEach(item => {
        item.end = end;
        item.prefix = item.key.split('.')[0];
        item.module = mod.key;
        item.moduleName = mod.name;
        PERM[end][item.key] = item;
      });
    });
  });
  const permOf = (end, key) => (PERM[end] && PERM[end][key]) || null;

  const moduleKeys = end => MODULES[end].flatMap(mod => mod.perms.map(item => item.key));
  const standardKeys = end => moduleKeys(end).filter(key => !permOf(end, key).special);
  const viewKeys = end => MODULES[end].flatMap(mod => mod.perms.filter(item => /\.view$/.test(item.key)).map(item => item.key));

  const PRESETS = [
    {id: 'pr-office-platform', end: 'office', name: '平台管理员', purpose: '平台整体管理（特殊操作默认不勾选）', perms: standardKeys('office')},
    {id: 'pr-office-business', end: 'office', name: '业务管理员', purpose: '单位、设备、安装点、报警及维护管理', perms: [
      'organization.view', 'organization.edit', 'devices.view', 'devices.add', 'devices.edit', 'devices.export',
      'points.view', 'points.add', 'points.edit', 'points.remove', 'points.export',
      'watch.view', 'watch.review', 'watch.export', 'faults.view', 'faults.handle', 'faults.export',
      'work.view', 'work.add', 'work.edit', 'work.export', 'notifications.view', 'analysis.view'
    ]},
    {id: 'pr-office-tech', end: 'office', name: '技术管理员', purpose: '厂商接入、设备参数及通信排查', perms: [
      'technology.view', 'technology.edit', 'technology.export', 'devices.view', 'points.view',
      'watch.view', 'faults.view', 'work.view', 'notifications.view', 'analysis.view', 'activity.view', 'organization.view'
    ]},
    {id: 'pr-office-readonly', end: 'office', name: '只读查看', purpose: '数据查询及统计', perms: viewKeys('office')},
    {id: 'pr-user-duty', end: 'user', name: '物业值班', purpose: '查看和复核报警、查看设备', perms: [
      'devices.view', 'watch.view', 'watch.review', 'faults.view', 'notifications.view'
    ]},
    {id: 'pr-user-readonly', end: 'user', name: '只读查看', purpose: '仅查看授权数据', perms: [
      'devices.view', 'watch.view', 'faults.view', 'notifications.view'
    ]},
    {id: 'pr-h5-field', end: 'h5', name: '现场维护', purpose: '新增、更换设备及登记维护记录（特殊操作默认不勾选）', perms: [
      'devices.view', 'devices.register', 'devices.replace', 'devices.relocate',
      'maintenance.view', 'maintenance.add', 'alarms.view', 'defects.view', 'history.view'
    ]}
  ];
  const SEED_ROLES = [
    ['r-office-platform', 'office', '平台管理员', 'pr-office-platform'],
    ['r-office-business', 'office', '业务管理员', 'pr-office-business'],
    ['r-office-tech', 'office', '技术管理员', 'pr-office-tech'],
    ['r-office-readonly', 'office', '只读查看', 'pr-office-readonly'],
    ['r-user-duty', 'user', '物业值班', 'pr-user-duty'],
    ['r-user-readonly', 'user', '只读查看', 'pr-user-readonly'],
    ['r-h5-field', 'h5', '现场维护', 'pr-h5-field']
  ];
  const emptyEnd = () => ({roleId: '', units: [], positions: []});
  const emptyEnds = () => ({office: emptyEnd(), user: emptyEnd(), h5: emptyEnd()});

  function seedRoles() {
    const roles = PRESETS.map(p => ({id: p.id, end: p.end, name: p.name, preset: true, purpose: p.purpose, perms: p.perms.slice()}));
    SEED_ROLES.forEach(([id, end, name, presetId]) => {
      const preset = PRESETS.find(p => p.id === presetId);
      roles.push({id, end, name, preset: false, source: 'preset', perms: preset.perms.slice()});
    });
    return roles;
  }
  function seedState() {
    const roles = seedRoles();
    const accounts = [
      {id: 'a-1', login: 'admin', name: OPERATOR_NAME, category: 'internal', phone: '', unit: '青川街道', enabled: true, superAdmin: true,
        ends: {office: {roleId: 'r-office-platform', units: ['青川街道', '云浦街道'], positions: []}, user: emptyEnd(), h5: emptyEnd()}},
      {id: 'a-2', login: 'ops.wang', name: '运营·王敏', category: 'internal', phone: '13900002001', unit: '青川街道', enabled: true, superAdmin: false,
        ends: {office: {roleId: 'r-office-business', units: ['青川街道'], positions: []}, user: {roleId: 'r-user-duty', units: [], positions: [0]}, h5: emptyEnd()}},
      {id: 'a-3', login: 'tech.li', name: '技术·李工', category: 'internal', phone: '', unit: '', enabled: true, superAdmin: false,
        ends: {office: {roleId: 'r-office-readonly', units: ['青川街道'], positions: []}, user: emptyEnd(), h5: {roleId: 'r-h5-field', units: [], positions: [0]}}},
      {id: 'a-4', login: 'field.zhao', name: '现场·赵师傅', category: 'internal', phone: '13700003003', unit: '云浦街道', enabled: true, superAdmin: false,
        ends: {office: emptyEnd(), user: emptyEnd(), h5: {roleId: 'r-h5-field', units: [], positions: [0, 2]}}},
      {id: 'a-5', login: 'qc.property', name: '青川物业值班', category: 'customer', phone: '13800001234', unit: '青川街道', enabled: true, superAdmin: false,
        ends: {office: emptyEnd(), user: {roleId: 'r-user-duty', units: ['青川街道'], positions: []}, h5: emptyEnd()}},
      {id: 'a-6', login: 'qc.shared', name: '青川共用账号', category: 'customer', phone: '', unit: '青川街道', enabled: true, superAdmin: false,
        ends: {office: emptyEnd(), user: {roleId: '', units: [], positions: [1]}, h5: emptyEnd()}},
      {id: 'a-7', login: 'yp.property', name: '云浦物业（停用示例）', category: 'customer', phone: '', unit: '云浦街道', enabled: false, superAdmin: false,
        ends: {office: emptyEnd(), user: {roleId: 'r-user-readonly', units: ['云浦街道'], positions: [2]}, h5: emptyEnd()}}
    ];
    return {version: 1, roles, accounts, nextAccount: 1, nextRole: 1};
  }

  // ---------- 读取、清洗与持久化 ----------
  const categoryName = category => category === 'customer' ? '客户账号' : '内部账号';
  const normalizeLogin = value => String(value ?? '').trim().toLowerCase();
  const cleanName = value => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
  const cleanPhone = value => String(value ?? '').trim();
  const clone = value => JSON.parse(JSON.stringify(value));
  const data = () => state.accounts ??= seedState();

  // 跳过稀疏数组空位，始终按稳定下标读取 areas。
  function unitNames() {
    const names = [];
    areas.forEach(item => {
      if (item && !names.includes(item.unit)) names.push(item.unit);
    });
    return names;
  }
  function indexedAreas() {
    const list = [];
    areas.forEach((item, i) => { if (item) list.push(i); });
    return list;
  }
  function indexLabel(index) {
    const item = areas[index];
    return item ? `${item.unit} · ${item.name}` : `位置 #${index}`;
  }
  function cleanUnits(raw, units) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    raw.forEach(unit => { if (typeof unit === 'string' && units.includes(unit) && !out.includes(unit)) out.push(unit); });
    return out;
  }
  function cleanPositions(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    raw.forEach(index => {
      if (Number.isInteger(index) && index >= 0 && index < areas.length && areas[index]) seen.add(index);
    });
    return Array.from(seen).sort((a, b) => a - b);
  }
  function cleanPerms(raw, end) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set(), out = [];
    raw.forEach(key => {
      if (typeof key === 'string' && permOf(end, key) && !seen.has(key)) { seen.add(key); out.push(key); }
    });
    return out;
  }
  function sanitizeRoles(raw) {
    const saved = Array.isArray(raw) ? raw : [];
    const result = [], ids = new Set();
    PRESETS.forEach(preset => {
      const found = saved.find(item => item && item.preset === true && item.id === preset.id && item.end === preset.end);
      const perms = found && Array.isArray(found.perms) ? cleanPerms(found.perms, preset.end) : preset.perms.slice();
      result.push({id: preset.id, end: preset.end, name: preset.name, preset: true, purpose: preset.purpose, perms});
      ids.add(preset.id);
    });
    const names = new Set();
    saved.forEach(item => {
      if (!item || typeof item !== 'object' || item.preset === true) return;
      if (!END_KEYS.includes(item.end) || typeof item.id !== 'string' || ids.has(item.id)) return;
      if (!/^[A-Za-z0-9_-]{1,60}$/.test(item.id)) return;
      const name = cleanName(item.name);
      if (!name) return;
      const nameKey = item.end + '|' + name.toLowerCase();
      if (names.has(nameKey)) return;
      const source = ['preset', 'copy', 'blank'].includes(item.source) ? item.source : 'blank';
      result.push({id: item.id, end: item.end, name, preset: false, source, perms: cleanPerms(item.perms, item.end)});
      ids.add(item.id);
      names.add(nameKey);
    });
    return result;
  }
  function sanitizeAccounts(raw, roles) {
    if (!Array.isArray(raw)) return seedState().accounts;
    const units = unitNames();
    const result = [], ids = new Set(), logins = new Set();
    const hasRole = (end, id) => Boolean(id) && roles.some(role => !role.preset && role.end === end && role.id === id);
    raw.forEach(item => {
      if (!item || typeof item !== 'object') return;
      const id = typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,50}$/.test(item.id) ? item.id : '';
      const login = normalizeLogin(item.login);
      if (!id || ids.has(id) || !LOGIN_RE.test(login) || logins.has(login)) return;
      const name = cleanName(item.name) || login;
      const category = item.category === 'customer' ? 'customer' : 'internal';
      const ends = {};
      END_KEYS.forEach(end => {
        const source = item.ends && typeof item.ends[end] === 'object' ? item.ends[end] : {};
        const allowed = !(category === 'customer' && end !== 'user');
        ends[end] = {
          roleId: allowed && hasRole(end, source.roleId) ? source.roleId : '',
          units: allowed ? cleanUnits(source.units, units) : [],
          positions: allowed ? cleanPositions(source.positions) : []
        };
      });
      ids.add(id); logins.add(login);
      result.push({
        id, login, name, category,
        phone: cleanPhone(item.phone),
        unit: units.includes(item.unit) ? item.unit : '',
        enabled: item.enabled !== false,
        superAdmin: category === 'internal' && item.superAdmin === true,
        ends
      });
    });
    return result.length ? result : seedState().accounts;
  }
  function maxSuffix(ids, pattern) {
    let max = 0;
    ids.forEach(id => {
      const match = typeof id === 'string' ? pattern.exec(id) : null;
      if (match) max = Math.max(max, Number(match[1]));
    });
    return max;
  }
  function load(raw) {
    mode='list';tab='all';endTab='office';searchTerm='';
    accountDraft=null;roleDraft=null;
    if (!raw || typeof raw !== 'object') return seedState();
    const roles = Array.isArray(raw.roles) ? sanitizeRoles(raw.roles) : seedRoles();
    const accounts = sanitizeAccounts(raw.accounts, roles);
    const derivedAccount = maxSuffix(accounts.map(account => account.id), /^acc-(\d+)$/) + 1;
    const derivedRole = maxSuffix(roles.map(role => role.id), /^r-(?:office|user|h5)-(\d+)$/) + 1;
    const nextAccount = Math.max(Number.isInteger(raw.nextAccount) ? raw.nextAccount : 1, derivedAccount);
    const nextRole = Math.max(Number.isInteger(raw.nextRole) ? raw.nextRole : 1, derivedRole);
    return {version: 1, roles, accounts, nextAccount, nextRole};
  }

  // ---------- 范围与有效权限 ----------
  const orgPath = Organization.path;
  const unitDisabled = Organization.disabled;
  function disabledUnitsTouched(scope) {
    const raw = scope || {};
    const units = Array.isArray(raw.units) ? raw.units : [];
    const positions = Array.isArray(raw.positions) ? raw.positions : [];
    const touched = [];
    unitNames().forEach(unit => {
      if (!unitDisabled(unit)) return;
      const byUnit = units.includes(unit);
      const byPos = positions.some(index => areas[index] && areas[index].unit === unit);
      if ((byUnit || byPos) && !touched.includes(unit)) touched.push(unit);
    });
    return touched;
  }
  function effectiveIndices(scope, end) {
    const raw = scope || {};
    const units = new Set(Array.isArray(raw.units) ? raw.units : []);
    const positions = new Set(Array.isArray(raw.positions) ? raw.positions : []);
    const out = [];
    areas.forEach((item, index) => {
      if (!item) return;
      if (end === 'user' && unitDisabled(item.unit)) return;
      if (units.has(item.unit)) { out.push(index); return; }
      if (positions.size && orgPath(index).some(part => positions.has(part))) out.push(index);
    });
    return out;
  }
  function actualRole(roles, end, roleId) {
    if (!roleId) return null;
    return roles.find(role => !role.preset && role.end === end && role.id === roleId) || null;
  }
  const roleFor = (account, end) => actualRole(data().roles, end, account?.ends?.[end]?.roleId);
  function effectivePermKeys(account, end, roles = data().roles) {
    const role = actualRole(roles, end, account?.ends?.[end]?.roleId);
    if (!role) return [];
    if (end === 'office' && account.superAdmin && account.category === 'internal') return moduleKeys('office');
    return role.perms.filter(key => permOf(end, key));
  }
  function rawScopeSummary(account, end) {
    const scope = account?.ends?.[end] || {};
    const parts = [];
    const units = Array.isArray(scope.units) ? scope.units : [];
    const positions = Array.isArray(scope.positions) ? scope.positions : [];
    if (units.length) parts.push('单位 ' + units.join('、'));
    if (positions.length) parts.push('位置 ' + positions.map(indexLabel).join('、'));
    return parts.join('；');
  }
  function scopeBrief(account, end, roles) {
    const role = actualRole(roles, end, account?.ends?.[end]?.roleId);
    if (!role) return '未分配角色 · 不能登录';
    if (end === 'office' && account.superAdmin) return '全平台 · 全部管理端权限';
    const eff = effectiveIndices(account.ends[end], end);
    const perms = effectivePermKeys(account, end, roles).length;
    const scope = eff.length ? `${eff.length} 个位置` : '无数据范围';
    return `${scope} · ${perms} 项权限`;
  }
  function isValidSuper(account, roles) {
    return Boolean(account && account.superAdmin === true && account.enabled === true && account.category === 'internal'
      && account.ends && account.ends.office && account.ends.office.roleId
      && roles.some(role => !role.preset && role.end === 'office' && role.id === account.ends.office.roleId));
  }
  function validSuperCount(accounts, roles) {
    let total = 0;
    accounts.forEach(account => { if (isValidSuper(account, roles)) total++; });
    return total;
  }
  function superGuard(beforeAccounts, afterAccounts, roles) {
    if (validSuperCount(afterAccounts, roles) < 1) {
      return '不能保存：平台必须始终保留至少一名已启用且具备管理端登录资格的超级管理员。请先为另一名内部账号分配管理端角色、设为超级管理员并确认启用。';
    }
    const beforeOp = beforeAccounts.find(account => account.login === OPERATOR_LOGIN) || null;
    if (beforeOp && isValidSuper(beforeOp, roles)) {
      const afterOp = afterAccounts.find(account => account.login === OPERATOR_LOGIN) || null;
      if (!afterOp || !isValidSuper(afterOp, roles)) {
        return '当前演示操作人 admin 不能停用、删除或撤销自身的管理端登录资格与超级管理员身份；请先确保另一名有效超级管理员接任（原型固定演示操作人）。';
      }
    }
    return '';
  }

  // 位置移动/删除时供单位与位置页调用：仅统计精确绑定到这些下标的账号，不含整单位授权。
  function affected(indices) {
    const raw = Array.isArray(indices) ? indices : [indices];
    const targets = new Set();
    raw.forEach(index => { if (Number.isInteger(index)) targets.add(index); });
    if (!targets.size) return [];
    const names = [];
    data().accounts.forEach(account => {
      if (!account || !account.ends) return;
      const hit = END_KEYS.some(end => {
        const scope = account.ends[end];
        return scope && Array.isArray(scope.positions) && scope.positions.some(index => targets.has(index));
      });
      if (hit) names.push(account.name || account.login);
    });
    return Array.from(new Set(names));
  }

  // ---------- 页面状态 ----------
  let mode = 'list';
  let tab = 'all';
  let endTab = 'office';
  let searchTerm = '';
  let accountDraft = null;
  let roleDraft = null;

  function findAccount(id) { return data().accounts.find(account => account.id === id) || null; }
  function findRoleAny(id) { return data().roles.find(role => role.id === id) || null; }
  function roleUsage(role) { return data().accounts.filter(account => account.ends?.[role.end]?.roleId === role.id); }
  function sourceLabel(source) {
    return source === 'preset' ? '由预设创建' : source === 'copy' ? '复制同端角色' : '自定义';
  }
  function filteredAccounts() {
    const term = searchTerm.trim().toLowerCase();
    return data().accounts.filter(account => {
      if (tab !== 'all' && account.category !== tab) return false;
      if (!term) return true;
      const hay = [account.login, account.name, account.unit || '', account.phone || '', categoryName(account.category)];
      END_KEYS.forEach(end => {
        const role = roleFor(account, end);
        if (role) hay.push(role.name);
      });
      return hay.join(' ').toLowerCase().includes(term);
    });
  }

  function accountRow(account, roles) {
    const ends = END_KEYS.map(end => {
      const meta = END_META[end];
      const blocked = account.category === 'customer' && end !== 'user';
      if (blocked) {
        return `<div class="acc-end acc-endblocked"><span class="acc-endlabel">${meta.name}</span><span class="acc-muted">不开放（客户仅用户端）</span></div>`;
      }
      const role = actualRole(roles, end, account.ends[end].roleId);
      if (!role) {
        return `<div class="acc-end"><span class="acc-endlabel">${meta.name}</span><span class="acc-nologin">未分配角色 · 不能登录</span></div>`;
      }
      const superTag = end === 'office' && account.superAdmin ? ' · 超级管理员' : '';
      return `<div class="acc-end"><span class="acc-endlabel">${meta.name}${superTag}</span><span class="acc-rolename">${esc(role.name)}</span><small>${esc(scopeBrief(account, end, roles))}</small></div>`;
    }).join('');
    return `<article class="acc-card ${account.enabled ? '' : 'acc-off'}" data-acc-id="${esc(account.id)}">
      <div class="acc-main">
        <div class="acc-title">
          <strong>${esc(account.name)}</strong>
          <span class="acc-badge">${categoryName(account.category)}</span>
          ${account.superAdmin ? '<span class="acc-badge acc-super">超级管理员</span>' : ''}
          <span class="acc-state ${account.enabled ? 'on' : 'off'}">${account.enabled ? '启用' : '停用'}</span>
          ${account.login === OPERATOR_LOGIN ? '<span class="acc-badge acc-op">当前演示操作人</span>' : ''}
        </div>
        <p class="acc-meta"><code>${esc(account.login)}</code> · 所属单位：${account.unit ? esc(account.unit) : '未填写（仅分类）'} · 手机：${account.phone ? esc(account.phone) : '未填写'}</p>
        <div class="acc-ends">${ends}</div>
      </div>
      <div class="acc-actions">
        <button type="button" data-acc-edit="${esc(account.id)}">编辑</button>
        <button type="button" data-acc-effective="${esc(account.id)}">有效权限</button>
        <button type="button" data-acc-toggle="${esc(account.id)}">${account.enabled ? '停用' : '启用'}</button>
        <button type="button" class="acc-danger" data-acc-delete="${esc(account.id)}">删除</button>
      </div>
    </article>`;
  }
  function paintList() {
    const box = $('accList');
    if (!box) return;
    const list = filteredAccounts();
    const on = list.filter(account => account.enabled).length;
    const off = list.length - on;
    const count = $('accCount');
    if (count) count.textContent = list.length ? `当前显示 ${list.length} 个账号 · 启用 ${on} · 停用 ${off}` : '';
    box.innerHTML = list.length
      ? list.map(account => accountRow(account, data().roles)).join('')
      : '<p class="acc-empty">没有符合条件的账号。可清空搜索或切换分类；筛选只改变列表，不改变授权。</p>';
  }

  function listShellHtml() {
    const accounts = data().accounts;
    const tabs = [['all', '全部账号'], ['internal', '内部账号'], ['customer', '客户账号']].map(([key, label]) => {
      const total = key === 'all' ? accounts.length : accounts.filter(account => account.category === key).length;
      return `<button type="button" role="tab" aria-selected="${tab === key}" data-acc-tab="${key}">${label} <b>${total}</b></button>`;
    }).join('');
    return `<div class="acc-head">
        <p class="sub">每个端单独授权。未分配角色，不能登录该端。</p>
        <div class="actions"><button type="button" class="primary" id="accNew">新建账号</button></div>
      </div>
      <div class="acc-modes" role="group" aria-label="账号与角色">
        <button type="button" id="accModeList" aria-pressed="true">账号列表</button>
        <button type="button" id="accModeRoles" aria-pressed="false">角色管理</button>
      </div>
      <div class="acc-tabs" role="tablist" aria-label="账号分类">${tabs}</div>
      <div class="acc-tools">
        <input type="search" id="accSearch" aria-label="搜索账号" placeholder="搜索登录名、名称、所属单位或角色" value="${esc(searchTerm)}">
        <span id="accCount" class="sub"></span>
      </div>
      <div id="accList" class="acc-list"></div>`;
  }

  function roleCard(role, roles) {
    if (role.preset) {
      return `<article class="acc-rolecard">
        <div class="acc-rolehead"><strong>${esc(role.name)}</strong><span class="acc-badge">预设 · ${role.perms.length} 项</span></div>
        <p class="acc-rolehint">${esc(role.purpose || '')}</p>
        <div class="acc-roleactions">
          <button type="button" data-acc-roleedit="${esc(role.id)}">调整权限</button>
          <button type="button" data-acc-rolefrom="${esc(role.id)}">由此新建角色</button>
        </div>
      </article>`;
    }
    const used = roles.accounts.filter(account => account.ends?.[role.end]?.roleId === role.id);
    const superUsed = role.end === 'office' ? used.filter(account => account.superAdmin).length : 0;
    const previewNames = used.slice(0, 3).map(account => esc(account.name)).join('、') + (used.length > 3 ? ' 等' : '');
    return `<article class="acc-rolecard">
      <div class="acc-rolehead"><strong>${esc(role.name)}</strong><span class="acc-badge">${sourceLabel(role.source)} · ${role.perms.length} 项</span></div>
      <p class="acc-rolehint">关联账号 ${used.length} 个${used.length ? '：' + previewNames : ''}${superUsed ? `（含 ${superUsed} 名超级管理员，管理端权限不受角色限制）` : ''}</p>
      <div class="acc-roleactions">
        <button type="button" data-acc-roleedit="${esc(role.id)}">编辑角色</button>
        <button type="button" data-acc-rolecopy="${esc(role.id)}">复制</button>
        <button type="button" data-acc-roleaccounts="${esc(role.id)}">查看账号</button>
        ${used.length === 0 ? `<button type="button" class="acc-danger" data-acc-roledelete="${esc(role.id)}">删除</button>` : ''}
      </div>
    </article>`;
  }

  function rolesHtml() {
    const roles = data().roles;
    const accounts = data().accounts;
    const endRoles = roles.filter(role => role.end === endTab);
    const presets = endRoles.filter(role => role.preset);
    const actual = endRoles.filter(role => !role.preset);
    const meta = END_META[endTab];
    const endTabs = END_KEYS.map(end => {
      const count = roles.filter(role => role.end === end && !role.preset).length;
      return `<button type="button" role="tab" aria-selected="${endTab === end}" data-acc-endtab="${end}">${END_META[end].name} <b>${count}</b></button>`;
    }).join('');
    return `<div class="acc-head">
        <div><h2>角色管理</h2><p class="sub">管理端、用户端、H5 维护端分别配置。角色只决定功能权限；单位与位置范围在账号上按端独立授权，角色不带范围。</p></div>
        <div class="actions"><button type="button" class="primary" id="accNewRole">新建角色</button></div>
      </div>
      <div class="acc-modes" role="group" aria-label="账号与角色">
        <button type="button" id="accModeList" aria-pressed="false">账号列表</button>
        <button type="button" id="accModeRoles" aria-pressed="true">角色管理</button>
      </div>
      <div class="acc-tabs" role="tablist" aria-label="使用端">${endTabs}</div>
      <p class="acc-note">${meta.name} · ${meta.hint}。修改已分配角色前会列出增减权限和受影响账号并二次确认；修改预设只影响以后新建角色的初始选择，不追溯已有角色和账号。超级管理员是独立身份，不属于普通角色，只有超级管理员可授予或撤销，并始终保留至少一名有效超管。</p>
      <section class="acc-roleblock">
        <div class="acc-blockhead"><h3>系统预设</h3><small>可调整；预设只是新建角色的起点，不能由预设获得数据范围或默认关闭的特殊操作</small></div>
        <div class="acc-roles">${presets.map(role => roleCard(role, {accounts, roles})).join('')}</div>
      </section>
      <section class="acc-roleblock">
        <div class="acc-blockhead"><h3>实际角色</h3><small>可分配给账号；副本独立维护，不随原角色变更</small></div>
        <div class="acc-roles">${actual.map(role => roleCard(role, {accounts, roles})).join('') || '<p class="acc-empty">此端暂无实际角色，请新建角色。</p>'}</div>
      </section>`;
  }

  function paint() {
    const content = $('content');
    if (!content) return;
    content.innerHTML = `<section id="accounts" class="acc panel pad">${mode === 'roles' ? rolesHtml() : listShellHtml()}</section>`;
    const root = $('accounts');
    root.onclick = event => {
      const button = event.target.closest('button');
      if (!button || !root.contains(button)) return;
      if (button.id === 'accNew') { openAccountEditor(null); return; }
      if (button.id === 'accNewRole') { openRoleCreator(endTab, 'blank'); return; }
      if (button.id === 'accModeList') { if (mode !== 'list') { mode = 'list'; paint(); } return; }
      if (button.id === 'accModeRoles') { if (mode !== 'roles') { mode = 'roles'; paint(); } return; }
      if (button.dataset.accTab) { tab = button.dataset.accTab; paint(); return; }
      if (button.dataset.accEndtab) { endTab = button.dataset.accEndtab; paint(); return; }
      if (button.dataset.accEdit) { const account = findAccount(button.dataset.accEdit); if (account) openAccountEditor(account); return; }
      if (button.dataset.accEffective) { const account = findAccount(button.dataset.accEffective); if (account) openEffective(account); return; }
      if (button.dataset.accToggle) { const account = findAccount(button.dataset.accToggle); if (account) askToggle(account); return; }
      if (button.dataset.accDelete) { const account = findAccount(button.dataset.accDelete); if (account) askDeleteAccount(account); return; }
      if (button.dataset.accRoleedit) { const role = findRoleAny(button.dataset.accRoleedit); if (role) openRoleEditor(role); return; }
      if (button.dataset.accRolefrom) {
        const role = findRoleAny(button.dataset.accRolefrom);
        if (role && role.preset) openRoleCreator(role.end, 'preset:' + role.id);
        return;
      }
      if (button.dataset.accRolecopy) {
        const role = findRoleAny(button.dataset.accRolecopy);
        if (role && !role.preset) openRoleCreator(role.end, 'copy:' + role.id);
        return;
      }
      if (button.dataset.accRoleaccounts) { const role = findRoleAny(button.dataset.accRoleaccounts); if (role) openRoleAccounts(role); return; }
      if (button.dataset.accRoleDelete) { const role = findRoleAny(button.dataset.accRoleDelete); if (role) askDeleteRole(role); return; }
    };
    const search = $('accSearch');
    if (search) search.oninput = event => { searchTerm = event.target.value; paintList(); };
    if (mode === 'list') paintList();
  }

  // ---------- 账号编辑抽屉 ----------
  function blankDraft() {
    return {__isNew: true, id: '', login: '', name: '', category: 'internal', phone: '', unit: '', enabled: true, superAdmin: false, ends: emptyEnds()};
  }
  function draftFromAccount(account) {
    const draft = {
      __isNew: false, id: account.id, login: account.login, name: account.name, category: account.category,
      phone: account.phone || '', unit: account.unit || '', enabled: account.enabled !== false, superAdmin: account.superAdmin === true,
      ends: {}
    };
    END_KEYS.forEach(end => {
      const scope = account.ends?.[end] || {};
      draft.ends[end] = {
        roleId: scope.roleId || '',
        units: Array.isArray(scope.units) ? scope.units.slice() : [],
        positions: Array.isArray(scope.positions) ? scope.positions.slice() : []
      };
    });
    return draft;
  }
  function roleOptions(end, draft) {
    const roles = data().roles.filter(role => !role.preset && role.end === end);
    const blocked = draft.category === 'customer' && end !== 'user';
    const first = blocked ? '客户账号不开放此端' : '未分配角色（不能登录该端）';
    if (!roles.some(role => role.id === draft.ends[end].roleId)) draft.ends[end].roleId = '';
    return `<option value="">${first}</option>` + roles.map(role =>
      `<option value="${esc(role.id)}" ${role.id === draft.ends[end].roleId ? 'selected' : ''}>${esc(role.name)}（${role.perms.length} 项权限）</option>`
    ).join('');
  }
  function endBoxHtml(draft, end) {
    const meta = END_META[end];
    const blocked = draft.category === 'customer' && end !== 'user';
    const superOffice = end === 'office' && draft.superAdmin && draft.category === 'internal';
    const scope = draft.ends[end];
    const units = unitNames();
    const sourceEnds = END_KEYS.filter(key => key !== end && !(draft.category === 'customer' && key !== 'user'));
    let scopeBody;
    if (blocked) {
      scopeBody = '<p class="acc-hint">客户账号现阶段仅可使用用户端；此端角色与范围不可设置。</p>';
    } else if (superOffice) {
      scopeBody = '<p class="acc-hint">超级管理员拥有管理端全部功能权限和全平台数据访问范围，无需逐项选择管理端范围；管理端登录资格仍需分配角色。</p>';
    } else {
      const unitChecks = units.map(unit =>
        `<label class="acc-check"><input type="checkbox" data-acc-unit="${end}" value="${esc(unit)}" ${scope.units.includes(unit) ? 'checked' : ''}><span>${esc(unit)}</span></label>`
      ).join('');
      const posChecks = indexedAreas().map(index => {
        const item = areas[index];
        return `<label class="acc-check acc-check-pos"><input type="checkbox" data-acc-pos="${end}" value="${index}" ${scope.positions.includes(index) ? 'checked' : ''}><span>${esc(item.unit)} · ${esc(item.name)} <small>#${index}</small></span></label>`;
      }).join('');
      const copyBox = sourceEnds.length ? `<div class="acc-copy">
          <label class="acc-field"><span>复制其他端范围（不复制角色）</span><select data-acc-copysrc="${end}">${sourceEnds.map(key => `<option value="${key}">${END_META[key].name}</option>`).join('')}</select></label>
          <button type="button" class="acc-copybtn" data-acc-copy="${end}">复制范围到${meta.name}</button>
        </div>` : '<p class="acc-hint">没有其他可复制范围的端；客户账号仅可使用用户端。</p>';
      scopeBody = `<div class="acc-scope">
          <div class="acc-scopehead"><b>单位范围</b><small>整单位包含该单位下现有及以后新增的位置</small></div>
          <div class="acc-checks">${unitChecks || '<span class="acc-muted">暂无单位</span>'}</div>
          <div class="acc-scopehead"><b>位置范围</b><small>按稳定位置下标选择；上级位置授权包含下级位置</small></div>
          <div class="acc-checks acc-poschecks">${posChecks || '<span class="acc-muted">暂无位置</span>'}</div>
          <div class="acc-scopetools">
            <button type="button" class="acc-link" data-acc-allpos="${end}">全选位置</button>
            <button type="button" class="acc-link" data-acc-clear="${end}">清空范围</button>
          </div>
          ${copyBox}
        </div>`;
    }
    return `<fieldset class="acc-endbox ${blocked ? 'acc-endblocked' : ''}" data-acc-end="${end}">
      <legend>${meta.name} <small>${meta.hint}</small></legend>
      <label class="acc-field"><span>该端角色 <em>每端最多一个${superOffice ? '；超级管理员须分配角色才具备管理端登录资格' : ''}</em></span>
        <select data-acc-role="${end}" ${blocked ? 'disabled' : ''}>${roleOptions(end, draft)}</select>
      </label>
      ${scopeBody}
      <p class="acc-preview" data-acc-preview="${end}"></p>
    </fieldset>`;
  }
  function accountFormHtml(draft) {
    const units = unitNames();
    const unitOptions = '<option value="">未填写（仅分类，不授予权限）</option>' + units.map(unit =>
      `<option value="${esc(unit)}" ${draft.unit === unit ? 'selected' : ''}>${esc(unit)}</option>`
    ).join('');
    return `<form id="accForm" class="acc-form" novalidate>
      <p class="acc-err" id="accError" role="alert" hidden></p>
      <p class="acc-note">统一账号可在获授权的端分别登录；账号分类（内部/客户）只作列表筛选，不自动开通端或扩大授权。本原型不设置或保存真实登录密码。当前演示操作人 ${OPERATOR_LOGIN} 为超级管理员，可管理超级管理员账号；普通管理员不能修改超级管理员或授予该身份。</p>
      <div class="acc-grid2">
        <label class="acc-field"><span>登录名 <em>必填</em></span>
          <input id="accLogin" name="login" value="${esc(draft.login)}" ${draft.__isNew ? '' : 'readonly'} required maxlength="24" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="如 qc.property">
          <small>${draft.__isNew ? '3–24 位，以字母开头，可含小写字母、数字、点、下划线或短横线；停用不释放，删除后可复用。' : '登录名创建后不可修改；停用不释放，删除后释放。'}</small>
        </label>
        <label class="acc-field"><span>显示名称 <em>必填</em></span>
          <input id="accName" name="name" value="${esc(draft.name)}" required maxlength="30" autocomplete="off" placeholder="如 青川物业值班">
        </label>
      </div>
      <div class="acc-grid2">
        <label class="acc-field"><span>账号分类</span>
          <select id="accCategory" name="category">
            <option value="internal" ${draft.category === 'internal' ? 'selected' : ''}>内部账号（按授权访问各端）</option>
            <option value="customer" ${draft.category === 'customer' ? 'selected' : ''}>客户账号（现阶段仅用户端）</option>
          </select>
        </label>
        <label class="acc-field"><span>所属单位 <em>选填，仅分类</em></span>
          <select id="accUnit" name="unit">${unitOptions}</select>
          <small>不授予或撤销任何权限，也不作为操作默认目标；实际范围在下方按端设置。</small>
        </label>
      </div>
      <label class="acc-field"><span>手机号码 <em>选填，仅联系信息</em></span>
        <input id="accPhone" name="phone" value="${esc(draft.phone)}" inputmode="tel" maxlength="20" autocomplete="off" placeholder="不填也可创建和使用">
        <small>不用于登录、验证码或找回密码；填写或修改不会自动加入报警通知接收人。</small>
      </label>
      <div class="acc-switches">
        <label class="acc-check"><input type="checkbox" id="accEnabled" ${draft.enabled ? 'checked' : ''}><span><b>启用账号</b><small>停用立即失效三端已有会话并禁止登录；恢复后按现有授权重新登录。</small></span></label>
        <label class="acc-check ${draft.category === 'customer' ? 'acc-disabled' : ''}"><input type="checkbox" id="accSuper" ${draft.superAdmin ? 'checked' : ''} ${draft.category === 'customer' ? 'disabled' : ''}><span><b>超级管理员身份（独立于普通角色）</b><small>仅内部账号且仅超级管理员可授予/撤销；拥有管理端全部功能权限与全平台范围，需保留管理端登录资格；始终至少保留一名有效超管。</small></span></label>
      </div>
      ${END_KEYS.map(end => endBoxHtml(draft, end)).join('')}
      <div class="acc-form-actions">
        <button type="submit" class="primary" id="accSubmit">${draft.__isNew ? '核对并创建账号' : '核对并保存变更'}</button>
      </div>
    </form>`;
  }
  function previewText(draft, end) {
    const meta = END_META[end];
    if (draft.category === 'customer' && end !== 'user') return '客户账号仅可使用用户端；此端不可登录。';
    const role = actualRole(data().roles, end, draft.ends[end].roleId);
    const scope = draft.ends[end];
    const hasRaw = scope.units.length > 0 || scope.positions.length > 0;
    if (!role) {
      return `未分配角色 · 不能登录${meta.name}。${hasRaw ? '已选范围暂不生效，分配角色后按所选范围计算。' : ''}`;
    }
    let scopePart;
    if (end === 'office' && draft.superAdmin && draft.category === 'internal') {
      scopePart = '数据范围：全平台（超级管理员身份）';
    } else {
      const eff = effectiveIndices(scope, end);
      if (eff.length) {
        scopePart = `有效范围 ${eff.length} 个位置：${eff.map(indexLabel).join('、')}`;
      } else {
        scopePart = '可登录，但未授权任何单位或位置（无可见数据）';
      }
      if (end === 'user') {
        const excluded = disabledUnitsTouched(scope);
        if (excluded.length) scopePart += `；用户端有效范围已排除停用单位：${excluded.join('、')}`;
      }
    }
    const keys = effectivePermKeys(draft, end);
    const permPart = end === 'office' && draft.superAdmin && draft.category === 'internal'
      ? `全部管理端功能权限（${keys.length} 项，含特殊操作）`
      : `有效功能权限 ${keys.length} 项`;
    return `可登录${meta.name} · 角色「${role.name}」 · ${scopePart} · ${permPart}`;
  }
  function refreshPreviews() {
    if (!accountDraft) return;
    END_KEYS.forEach(end => {
      const node = document.querySelector(`#accForm [data-acc-preview="${end}"]`);
      if (node) node.textContent = previewText(accountDraft, end);
    });
  }
  function syncAccountDraft() {
    if (!accountDraft) return;
    const draft = accountDraft;
    const loginInput = $('accLogin');
    if (loginInput) draft.login = draft.__isNew ? normalizeLogin(loginInput.value) : draft.login;
    const nameInput = $('accName');
    if (nameInput) draft.name = nameInput.value.trim().replace(/\s+/g, ' ');
    const categoryInput = $('accCategory');
    if (categoryInput) draft.category = categoryInput.value === 'customer' ? 'customer' : 'internal';
    const phoneInput = $('accPhone');
    if (phoneInput) draft.phone = phoneInput.value.trim();
    const unitInput = $('accUnit');
    if (unitInput) draft.unit = unitInput.value;
    const enabledInput = $('accEnabled');
    if (enabledInput) draft.enabled = enabledInput.checked;
    const superInput = $('accSuper');
    if (superInput) draft.superAdmin = draft.category === 'internal' && superInput.checked;
    if (draft.category === 'customer') {
      draft.superAdmin = false;
      draft.ends.office = emptyEnd();
      draft.ends.h5 = emptyEnd();
    }
    const form = $('accForm');
    if (!form) return;
    END_KEYS.forEach(end => {
      const roleSelect = form.querySelector(`[data-acc-role="${end}"]`);
      if (roleSelect) draft.ends[end].roleId = roleSelect.value;
      // 超级管理员的管理端范围由身份覆盖，表单不渲染逐项选择；保留已有范围，撤销身份后仍可见。
      if (end === 'office' && !form.querySelector('[data-acc-unit="office"]')) return;
      draft.ends[end].units = Array.from(form.querySelectorAll(`[data-acc-unit="${end}"]:checked`), el => el.value).filter(unit => unitNames().includes(unit));
      draft.ends[end].positions = cleanPositions(Array.from(form.querySelectorAll(`[data-acc-pos="${end}"]:checked`), el => Number(el.value)));
    });
  }
  function showAccountError(message) {
    const node = $('accError');
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
    if (message && node.scrollIntoView) node.scrollIntoView({block: 'nearest'});
  }
  function paintAccountForm(open) {
    const title = accountDraft.__isNew ? '新建账号' : '编辑账号 · ' + accountDraft.login;
    if (open) {
      showPanel(title, accountFormHtml(accountDraft));
    } else {
      const scroller = $('popup');
      const top = scroller ? scroller.scrollTop : 0;
      const titleNode = $('popupTitle');
      if (titleNode) titleNode.textContent = title;
      const body = $('popupBody');
      if (body) body.innerHTML = accountFormHtml(accountDraft);
      if (scroller) scroller.scrollTop = top;
    }
    bindAccountForm();
    refreshPreviews();
  }
  function bindAccountForm() {
    const form = $('accForm');
    if (!form) return;
    form.addEventListener('submit', submitAccount);
    form.addEventListener('input', event => {
      if (event.target.id === 'accLogin') {
        event.target.value = event.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, '');
      }
      syncAccountDraft();
    });
    form.addEventListener('change', event => {
      const target = event.target;
      if (target.id === 'accCategory') {
        syncAccountDraft();
        if (accountDraft.category === 'customer') {
          accountDraft.superAdmin = false;
          accountDraft.ends.office = emptyEnd();
          accountDraft.ends.h5 = emptyEnd();
        }
        paintAccountForm(false);
        return;
      }
      if (target.id === 'accSuper') {
        syncAccountDraft();
        if (accountDraft.superAdmin) {
          accountDraft.ends.office.units = unitNames();
          accountDraft.ends.office.positions = [];
        }
        paintAccountForm(false);
        return;
      }
      syncAccountDraft();
      refreshPreviews();
    });
    form.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      const end = button.dataset.accAllpos || button.dataset.accClear || button.dataset.accCopy;
      if (!end) return;
      syncAccountDraft();
      if (button.dataset.accAllpos) {
        accountDraft.ends[end].positions = indexedAreas();
        paintAccountForm(false);
        return;
      }
      if (button.dataset.accClear) {
        accountDraft.ends[end].units = [];
        accountDraft.ends[end].positions = [];
        paintAccountForm(false);
        return;
      }
      if (button.dataset.accCopy) askCopyScope(end);
    });
  }
  function openAccountEditor(account) {
    accountDraft = account ? draftFromAccount(account) : blankDraft();
    if (accountDraft.category === 'customer') {
      accountDraft.ends.office = emptyEnd();
      accountDraft.ends.h5 = emptyEnd();
    }
    paintAccountForm(true);
  }
  function askCopyScope(target) {
    if (!accountDraft) return;
    if (accountDraft.category === 'customer' && target !== 'user') return;
    const form = $('accForm');
    const select = form ? form.querySelector(`[data-acc-copysrc="${target}"]`) : null;
    const source = select ? select.value : '';
    if (!source || source === target) return;
    if (accountDraft.category === 'customer' && source !== 'user') return;
    const sourceScope = accountDraft.ends[source];
    let units = cleanUnits(sourceScope.units, unitNames());
    let positions = cleanPositions(sourceScope.positions);
    if (source === 'office' && accountDraft.superAdmin && accountDraft.category === 'internal') {
      units = unitNames();
      positions = [];
    }
    const rawUnitCount = Array.isArray(sourceScope.units) ? sourceScope.units.length : 0;
    const rawPosCount = Array.isArray(sourceScope.positions) ? sourceScope.positions.length : 0;
    const dropped = Math.max(0, rawUnitCount - units.length) + Math.max(0, rawPosCount - positions.length);
    const srcMeta = END_META[source], tgtMeta = END_META[target];
    const text = `将把${srcMeta.name}的范围复制到${tgtMeta.name}：单位 ${units.length ? units.join('、') : '无'}；位置 ${positions.length ? positions.map(indexLabel).join('、') : '无'}。` +
      (dropped ? `原范围中有 ${dropped} 项已不在当前单位或位置列表，不会复制。` : '') +
      `不复制角色，也不开通${tgtMeta.name}登录；复制后各端独立，修改一端不联动其他端。` +
      (target === 'user' ? '用户端有效范围另排除停用单位。' : '') +
      `保存账号时仍按${tgtMeta.name}授权边界核对。`;
    confirmAction(`复制${srcMeta.name}范围到${tgtMeta.name}？`, text, () => {
      accountDraft.ends[target].units = units;
      accountDraft.ends[target].positions = positions;
      paintAccountForm(false);
      $('notice').textContent = `已复制${srcMeta.name}范围到${tgtMeta.name}；角色未复制，保存账号后生效。`;
    });
  }
  function validateAccountDraft(draft) {
    const accounts = data().accounts, roles = data().roles;
    const login = normalizeLogin(draft.login);
    if (!login) return '请填写登录名。';
    if (!LOGIN_RE.test(login)) return '登录名需为 3–24 位，以字母开头，只含小写字母、数字、点、下划线或短横线。';
    if (draft.__isNew && accounts.some(account => account.login === login)) return '登录名已被占用；停用账号不释放登录名，只有删除后才可复用。';
    if (!draft.__isNew && !accounts.some(account => account.id === draft.id)) return '原账号不存在，请关闭抽屉后重试。';
    if (!draft.name) return '请填写显示名称。';
    if (draft.name.length > 30) return '显示名称不能超过 30 个字符。';
    if (draft.phone && !/^[0-9+\- ]{5,20}$/.test(draft.phone)) return '手机号码仅作选填联系信息，请填写 5–20 位数字、空格、+ 或 -，或留空。';
    if (draft.unit && !unitNames().includes(draft.unit)) return '所属单位不在当前单位列表中，请重新选择或留空。';
    if (draft.category === 'customer' && draft.superAdmin) return '客户账号不能设为超级管理员。';
    if (draft.category === 'customer') {
      if (draft.ends.office.roleId || draft.ends.h5.roleId) return '客户账号现阶段仅可使用用户端，不能分配管理端或 H5 维护端角色。';
    }
    for (const end of END_KEYS) {
      if (draft.category === 'customer' && end !== 'user') continue;
      const roleId = draft.ends[end].roleId;
      if (roleId && !roles.some(role => !role.preset && role.end === end && role.id === roleId)) {
        return `${END_META[end].name}所选角色不存在或不属于该端，请重新选择。`;
      }
    }
    if (draft.superAdmin) {
      if (draft.category !== 'internal') return '只有内部账号可以设为超级管理员。';
      if (!draft.ends.office.roleId) return '超级管理员必须分配管理端角色，才具备管理端登录资格；请先在管理端选择角色。';
    }
    return '';
  }
  // 已删除账号的内部 ID 不复用；计数器随 state.accounts 一起持久化。
  function allocateAccountId(store) {
    let n = Number.isInteger(store.nextAccount) && store.nextAccount > 0 ? store.nextAccount : 1;
    while (store.accounts.some(account => account.id === `acc-${n}`)) n++;
    return {id: `acc-${n}`, next: n + 1};
  }
  function allocateRoleId(store, end) {
    let n = Number.isInteger(store.nextRole) && store.nextRole > 0 ? store.nextRole : 1;
    const taken = value => END_KEYS.some(key => store.roles.some(role => role.id === `r-${key}-${value}`));
    while (taken(n)) n++;
    return {id: `r-${end}-${n}`, next: n + 1};
  }
  function finalizeAccount(draft, accounts, idOverride) {
    const category = draft.category === 'customer' ? 'customer' : 'internal';
    const units = unitNames();
    const ends = {};
    END_KEYS.forEach(end => {
      if (category === 'customer' && end !== 'user') { ends[end] = emptyEnd(); return; }
      let scopeUnits = cleanUnits(draft.ends[end].units, units);
      let positions = cleanPositions(draft.ends[end].positions);
      if (end === 'office' && draft.superAdmin) { scopeUnits = units.slice(); positions = []; }
      ends[end] = {roleId: draft.ends[end].roleId || '', units: scopeUnits, positions};
    });
    return {
      id: draft.id || idOverride || '',
      login: normalizeLogin(draft.login),
      name: cleanName(draft.name),
      category,
      phone: cleanPhone(draft.phone),
      unit: units.includes(draft.unit) ? draft.unit : '',
      enabled: draft.enabled !== false,
      superAdmin: category === 'internal' && draft.superAdmin === true,
      ends
    };
  }
  function diffList(before, after) {
    const added = [], removed = [];
    before.forEach(item => { if (!after.includes(item)) removed.push(item); });
    after.forEach(item => { if (!before.includes(item)) added.push(item); });
    return {added, removed};
  }
  function accountChangeSummary(before, after, roles) {
    const lines = [];
    if (!before) {
      lines.push(`新建${categoryName(after.category)}「${after.name}」（登录名 ${after.login}），状态：${after.enabled ? '启用' : '停用'}。`);
      lines.push(`所属单位：${after.unit || '未填写（仅分类，不授予权限）'}；手机：${after.phone || '未填写（仅联系信息，不用于登录或通知）'}。`);
      if (after.superAdmin) lines.push('超级管理员身份：授予（独立于普通角色，拥有管理端全部功能权限与全平台数据范围；仅超级管理员可授予或撤销）。');
      END_KEYS.forEach(end => {
        const meta = END_META[end];
        if (after.category === 'customer' && end !== 'user') {
          lines.push(`${meta.name}：不开放（客户现阶段仅可使用用户端）。`);
          return;
        }
        const role = actualRole(roles, end, after.ends[end].roleId);
        const raw = rawScopeSummary(after, end);
        if (!role) {
          lines.push(`${meta.name}：未分配角色，不能登录${raw ? `；已选范围（${raw}）在分配角色前不生效` : ''}。`);
          return;
        }
        const superOffice = end === 'office' && after.superAdmin;
        const scopeText = superOffice ? '全平台（超级管理员身份）' : (raw || '未选择任何单位或位置（可登录，但无可见数据）');
        const permText = superOffice ? `全部管理端功能权限（${moduleKeys('office').length} 项，含特殊操作）` : `有效功能权限 ${effectivePermKeys(after, end, roles).length} 项`;
        lines.push(`${meta.name}：可登录；角色「${role.name}」；范围：${scopeText}；${permText}。`);
      });
      return lines.join('\n');
    }
    if (before.name !== after.name) lines.push(`显示名称：「${before.name}」 → 「${after.name}」。`);
    if (before.phone !== after.phone) lines.push(`手机：${before.phone || '未填写'} → ${after.phone || '未填写'}（仅联系信息，不影响登录与通知接收人）。`);
    if (before.unit !== after.unit) lines.push(`所属单位：${before.unit || '未填写'} → ${after.unit || '未填写'}（仅用于分类筛选，不授予或撤销任何权限）。`);
    if (before.category !== after.category) {
      lines.push(`账号分类：${categoryName(before.category)} → ${categoryName(after.category)}${after.category === 'customer' ? '（清除管理端与 H5 维护端角色及范围，客户仅可使用用户端）' : '（内部账号按各端授权访问）'}。`);
    }
    if (before.enabled !== after.enabled) {
      lines.push(after.enabled
        ? '状态：停用 → 启用（恢复后可按现有授权重新登录各端；历史授权保持不变）。'
        : '状态：启用 → 停用（立即失效三端已有会话并禁止再次登录；停用不释放登录名，恢复后按现有授权重新登录）。');
    }
    if (before.superAdmin !== after.superAdmin) {
      lines.push(after.superAdmin
        ? '超级管理员身份：授予（获得管理端全部功能权限与全平台数据范围，独立于普通角色；仅超级管理员可授予或撤销）。'
        : '超级管理员身份：撤销（不再享有管理端全权限与全平台范围，改按所分配管理端角色和数据范围生效）。');
    }
    END_KEYS.forEach(end => {
      const meta = END_META[end];
      if (after.category === 'customer' && end !== 'user') {
        const hadBefore = before.ends[end].roleId || before.ends[end].units.length || before.ends[end].positions.length;
        if (before.category !== 'customer' && hadBefore) lines.push(`${meta.name}：已关闭（客户账号仅可使用用户端）。`);
        return;
      }
      const beforeRole = actualRole(roles, end, before.ends[end].roleId);
      const afterRole = actualRole(roles, end, after.ends[end].roleId);
      if ((beforeRole && beforeRole.id) !== (afterRole && afterRole.id)) {
        const from = beforeRole ? `「${beforeRole.name}」` : '未分配（不能登录）';
        const to = afterRole ? `「${afterRole.name}」` : '未分配（不能登录）';
        const impact = !beforeRole && afterRole ? '；开通该端登录资格，按所选范围生效'
          : beforeRole && !afterRole ? '；取消该端登录资格，该端已有会话失效，不影响其他端'
          : '；按新角色权限生效';
        lines.push(`${meta.name}角色：${from} → ${to}${impact}。`);
      }
      const superOfficeNow = end === 'office' && (before.superAdmin || after.superAdmin);
      if (superOfficeNow) {
        if (before.superAdmin && after.superAdmin) {
          // 两端均超管：管理端范围固定全平台，不列选择差异。
        } else if (after.superAdmin) {
          lines.push(`${meta.name}数据范围：由所分配角色与单位/位置范围改为全平台（超级管理员身份覆盖）。`);
        } else {
          lines.push(`${meta.name}数据范围：撤销超级管理员覆盖，改按已保存单位/位置范围生效（当前为 ${rawScopeSummary(after, end) || '未选择任何单位或位置'}）。`);
        }
        return;
      }
      const unitDiff = diffList(before.ends[end].units, after.ends[end].units);
      const posBefore = before.ends[end].positions, posAfter = after.ends[end].positions;
      const posAdded = posAfter.filter(index => !posBefore.includes(index));
      const posRemoved = posBefore.filter(index => !posAfter.includes(index));
      const parts = [];
      if (unitDiff.added.length) parts.push('新增单位 ' + unitDiff.added.join('、'));
      if (unitDiff.removed.length) parts.push('移除单位 ' + unitDiff.removed.join('、'));
      if (posAdded.length) parts.push('新增位置 ' + posAdded.map(indexLabel).join('、'));
      if (posRemoved.length) parts.push('移除位置 ' + posRemoved.map(indexLabel).join('、'));
      if (parts.length) {
        lines.push(`${meta.name}范围：${parts.join('；')}。${afterRole ? '' : '（未分配角色，范围暂不生效）'}`);
      }
    });
    return lines.join('\n');
  }
  function submitAccount(event) {
    event.preventDefault();
    if (!accountDraft) return;
    syncAccountDraft();
    const raw = accountDraft;
    const error = validateAccountDraft(raw);
    if (error) { showAccountError(error); return; }
    const store = data();
    const accounts = store.accounts, roles = store.roles;
    const before = raw.__isNew ? null : accounts.find(account => account.id === raw.id) || null;
    if (!raw.__isNew && !before) { showAccountError('原账号不存在，请关闭抽屉后重试。'); return; }
    let allocation = null;
    if (!before) allocation = allocateAccountId(store);
    const after = finalizeAccount(raw, accounts, allocation ? allocation.id : '');
    const nextAccounts = before ? accounts.map(account => account.id === before.id ? after : account) : accounts.concat([after]);
    const guard = superGuard(accounts, nextAccounts, roles);
    if (guard) { showAccountError(guard); return; }
    const summary = accountChangeSummary(before, after, roles);
    if (!summary) { showAccountError('未修改任何内容。'); return; }
    const isNew = !before;
    const nextStore = {...store, accounts: nextAccounts, nextAccount: allocation ? allocation.next : (store.nextAccount || 1), nextRole: store.nextRole || 1};
    confirmAction(isNew ? '确认创建账号？' : '确认保存账号变更？', summary, () => {
      $('popup').close();
      save({accounts: nextStore});
      $('notice').textContent = isNew ? `已创建账号 ${after.login}。` : `已保存账号 ${after.login} 的变更。`;
    });
  }

  // ---------- 生效权限与角色关联账号 ----------
  function openEffective(account) {
    const roles = data().roles;
    let html = '<div class="acc-view">';
    html += `<div class="acc-summary"><p><strong>${esc(account.name)}</strong> <code>${esc(account.login)}</code> · ${categoryName(account.category)} · ${account.enabled ? '启用' : '停用'}${account.superAdmin ? ' · 超级管理员' : ''}</p><p class="acc-hint">所属单位：${account.unit ? esc(account.unit) : '未填写（仅分类）'} · 手机：${account.phone ? esc(account.phone) : '未填写（仅联系）'}</p></div>`;
    if (!account.enabled) html += '<p class="acc-warn">账号已停用：三端均不能登录，已有会话失效。以下为恢复启用后按现有授权生效的内容。</p>';
    if (account.category === 'customer') html += '<p class="acc-hint">客户账号现阶段仅可使用用户端；管理端与 H5 维护端不开放。</p>';
    END_KEYS.forEach(end => {
      const meta = END_META[end];
      html += `<section class="acc-effpanel"><h3>${meta.name}</h3>`;
      if (account.category === 'customer' && end !== 'user') {
        html += '<p class="acc-muted">不开放（客户仅可使用用户端）。</p></section>';
        return;
      }
      const role = actualRole(roles, end, account.ends[end].roleId);
      if (!role) {
        const raw = rawScopeSummary(account, end);
        html += `<p class="acc-warn">未分配角色 · 不能登录${meta.name}${raw ? `；已选范围（${esc(raw)}）暂不生效` : ''}。</p></section>`;
        return;
      }
      const superOffice = end === 'office' && account.superAdmin;
      html += `<p class="acc-effrole">可登录 · 角色「${esc(role.name)}」${superOffice ? ' · <span class="acc-badge acc-super">超级管理员覆盖</span>' : ''}</p>`;
      if (superOffice) {
        html += '<p class="acc-effscope"><b>数据范围：</b>全平台所有单位与位置（超级管理员身份，独立于角色与账号范围选择）。</p>';
      } else {
        const eff = effectiveIndices(account.ends[end], end);
        html += `<p class="acc-effscope"><b>数据范围：</b>${eff.length ? eff.map(index => esc(indexLabel(index))).join('、') : '未授权任何单位或位置（可登录，但无可见数据）'}</p>`;
        if (end === 'user') {
          const excluded = disabledUnitsTouched(account.ends[end]);
          if (excluded.length) html += `<p class="acc-hint">用户端有效范围已排除停用单位：${esc(excluded.join('、'))}。</p>`;
        }
        const raw = rawScopeSummary(account, end);
        if (raw) html += `<p class="acc-hint">已保存的授权：${esc(raw)}；位置授权按位置树生效，上级位置包含其下级位置。</p>`;
      }
      const keys = superOffice ? moduleKeys('office') : role.perms.filter(key => permOf(end, key));
      html += `<p class="acc-effperm"><b>有效功能权限（${keys.length} 项${superOffice ? '，含特殊操作' : ''}）：</b></p>`;
      if (!keys.length) html += '<p class="acc-muted">该角色暂无功能权限：可以登录，但无可见功能。</p>';
      else html += `<div class="acc-tags">${keys.map(key => { const item = permOf(end, key); return `<span class="acc-tag ${item.special ? 'acc-tag-special' : ''}">${esc(item.name)}${item.special ? ' · 特殊' : ''}</span>`; }).join('')}</div>`;
      html += '</section>';
    });
    html += '<p class="acc-hint">有效权限按各端角色与账号范围计算；超级管理员身份只覆盖管理端，不自动开通其他端。角色决定功能，调整角色不扩大单位或位置范围。</p></div>';
    showPanel('有效权限 · ' + account.name, html);
  }
  function openRoleAccounts(role) {
    const meta = END_META[role.end];
    const accounts = roleUsage(role);
    let html = `<div class="acc-view"><p class="acc-note">${meta.name} · ${role.preset ? '系统预设模板（不直接关联账号）' : '实际角色'}「${esc(role.name)}」 · ${role.perms.length} 项功能权限</p>`;
    if (role.preset) {
      html += '<p class="acc-hint">预设只作为新建角色时的初始选择，不直接分配给账号；调整预设不追溯修改已创建的角色和账号。</p>';
    } else if (!accounts.length) {
      html += '<p class="acc-empty">暂无账号分配此角色。角色不带数据范围；给账号分配角色后仍需在该端选择单位或位置范围。</p>';
    } else {
      html += `<ul class="acc-simplelist">${accounts.map(account => `<li><div><strong>${esc(account.name)}</strong> <code>${esc(account.login)}</code>${account.superAdmin && role.end === 'office' ? ' <span class="acc-badge acc-super">超级管理员</span>' : ''}</div><small>${account.enabled ? '启用' : '停用'} · 所属单位：${account.unit ? esc(account.unit) : '未填写'}</small></li>`).join('')}</ul>`;
      if (role.end === 'office') {
        const supers = accounts.filter(account => account.superAdmin).length;
        if (supers) html += `<p class="acc-hint">其中 ${supers} 名超级管理员在管理端仍拥有全部功能权限与全平台范围，角色权限变化不减少其有效权限，但仍影响该角色对其他账号的功能授权。</p>`;
      }
      html += '<p class="acc-hint">修改角色权限前会列出增减的权限及上述受影响账号并二次确认；变更只影响本端功能权限，不改变其他端角色、登录资格或单位/位置范围。</p>';
    }
    html += '</div>';
    showPanel('关联账号 · ' + role.name, html);
  }

  // ---------- 启停、删除、角色管理 ----------
  function askToggle(account) {
    const store = data();
    const accounts = store.accounts, roles = store.roles;
    const next = {...account, enabled: !account.enabled};
    const nextAccounts = accounts.map(item => item.id === account.id ? next : item);
    const guard = superGuard(accounts, nextAccounts, roles);
    if (guard) { $('notice').textContent = guard; return; }
    const assigned = END_KEYS.map(end => {
      const role = actualRole(roles, end, account.ends[end].roleId);
      return role ? `${END_META[end].name}：${role.name}` : '';
    }).filter(Boolean).join('；');
    const text = account.enabled
      ? `停用后立即失效该账号在三端的已有会话并禁止再次登录；恢复后可按现有授权重新登录，停用不释放登录名。${assigned ? `当前已授权端：${assigned}。` : '当前未分配任何端角色。'}${account.superAdmin ? '该账号是超级管理员，停用后不再计入有效超管人数。' : ''}`
      : `恢复后可按现有授权重新登录各端：${assigned || '当前未分配任何端角色，启用后仍不能登录，请先分配角色'}。${account.superAdmin ? '启用后将重新计入有效超管人数。' : ''}`;
    confirmAction(account.enabled ? '确认停用账号？' : '确认启用账号？', text, () => {
      save({accounts: {...store, accounts: nextAccounts, nextAccount: store.nextAccount || 1, nextRole: store.nextRole || 1}});
      $('notice').textContent = `已${account.enabled ? '停用' : '启用'}账号 ${account.login}。`;
    });
  }
  function askDeleteAccount(account) {
    const store = data();
    const accounts = store.accounts, roles = store.roles;
    const nextAccounts = accounts.filter(item => item.id !== account.id);
    const guard = superGuard(accounts, nextAccounts, roles);
    if (guard) { $('notice').textContent = guard; return; }
    const text = `删除后撤销该账号三端全部会话、移除账号及授权关系，并保留历史操作记录和原账号身份。登录名「${account.login}」删除后可复用；新账号使用全新内部 ID，不继承旧账号的权限、会话或历史操作归属。${account.superAdmin ? '该账号是超级管理员，删除后不再计入有效超管人数。' : ''}`;
    confirmAction('确认删除账号？', text, () => {
      save({accounts: {...store, accounts: nextAccounts, nextAccount: store.nextAccount || 1, nextRole: store.nextRole || 1}});
      $('notice').textContent = `已删除账号 ${account.login}；历史记录仍按原账号 ID 保留。`;
    });
  }
  function uniqueRoleName(end, base, roles, excludeId = '') {
    if (!base) return '';
    const exists = name => roles.some(role => !role.preset && role.end === end && role.id !== excludeId && role.name.toLowerCase() === name.toLowerCase());
    if (!exists(base)) return base;
    let candidate = `${base} 副本`;
    if (!exists(candidate)) return candidate;
    let n = 2;
    while (exists(`${base} 副本 ${n}`)) n++;
    return `${base} 副本 ${n}`;
  }
  function roleSourceOptions(draft) {
    const roles = data().roles.filter(role => role.end === draft.end);
    const selected = draft.sourceValue || 'blank';
    const options = [`<option value="blank" ${selected === 'blank' ? 'selected' : ''}>空白开始（自定义）</option>`];
    roles.filter(role => role.preset).forEach(role => options.push(`<option value="preset:${esc(role.id)}" ${selected === 'preset:' + role.id ? 'selected' : ''}>使用预设「${esc(role.name)}」（仅带入功能权限）</option>`));
    roles.filter(role => !role.preset).forEach(role => options.push(`<option value="copy:${esc(role.id)}" ${selected === 'copy:' + role.id ? 'selected' : ''}>复制同端实际角色「${esc(role.name)}」（只复制权限，副本独立）</option>`));
    return options.join('');
  }
  function applyRoleSource(draft, value) {
    const roles = data().roles;
    let source = 'blank', base = '', perms = [], sourceName = '';
    if (value.startsWith('preset:')) {
      const preset = roles.find(role => role.preset && role.end === draft.end && role.id === value.slice(7));
      if (preset) { source = 'preset'; base = preset.name; perms = preset.perms; sourceName = preset.name; }
    } else if (value.startsWith('copy:')) {
      const origin = roles.find(role => !role.preset && role.end === draft.end && role.id === value.slice(5));
      if (origin) { source = 'copy'; base = origin.name; perms = origin.perms; sourceName = origin.name; }
    }
    if (!base && value !== 'blank') { source = 'blank'; sourceName = ''; base = ''; perms = []; }
    const auto = draft.autoName;
    draft.source = source;
    draft.sourceValue = source === 'blank' ? 'blank' : value;
    draft.sourceName = sourceName;
    if (!draft.name || draft.name === auto) {
      draft.name = base ? uniqueRoleName(draft.end, base, roles, draft.id) : '';
      draft.autoName = draft.name;
    }
    draft.perms = new Set(cleanPerms(perms, draft.end));
  }
  function matrixHtml(draft) {
    const perms = draft.perms || new Set();
    return MODULES[draft.end].map(mod => `<fieldset class="acc-mod" data-acc-mod="${mod.key}">
      <legend>${esc(mod.name)} <small>${esc(mod.hint)}</small></legend>
      ${mod.perms.map(item => `<label class="acc-perm">
        <input type="checkbox" data-acc-perm="${item.key}" ${perms.has(item.key) ? 'checked' : ''}>
        <span><b>${esc(item.name)}</b>${item.special ? '<i class="acc-special">特殊授权 · 默认关闭</i>' : ''}<small>${esc(item.desc)}</small></span>
      </label>`).join('')}
    </fieldset>`).join('');
  }
  function roleFormHtml(draft) {
    const meta = END_META[draft.end];
    const sourceBlock = draft.__isNew ? `<label class="acc-field"><span>创建起点</span>
        <select id="accRoleSource">${roleSourceOptions(draft)}</select>
        <small>可从空白、同端预设或复制同端实际角色开始，只带入功能权限；不复制关联账号、登录资格、单位、位置或设备范围。</small>
      </label>` : '';
    const intro = draft.__isNew
      ? `新建${meta.name}角色。角色只含功能权限，不带数据范围；保存前核对权限并二次确认。`
      : draft.preset
        ? `系统预设「${esc(draft.name)}」· 修改只影响以后新建角色时的初始选择，不追溯已创建角色和账号；预设不能携带数据范围或默认关闭的特殊操作。`
        : `实际角色「${esc(draft.name)}」· ${meta.name}。变更保存前会列出增减权限和受影响账号并二次确认，确认后立即生效。`;
    return `<form id="accRoleForm" class="acc-form" novalidate>
      <p class="acc-err" id="accRoleError" role="alert" hidden></p>
      <p class="acc-note">${meta.name} · ${meta.hint}。${intro} 操作人：${OPERATOR_NAME}（${OPERATOR_LOGIN}，超级管理员）。</p>
      ${sourceBlock}
      <label class="acc-field"><span>角色名称 <em>必填</em>${draft.preset ? '（预设名称固定）' : ''}</span>
        <input id="accRoleName" value="${esc(draft.name)}" required maxlength="30" autocomplete="off" ${draft.preset ? 'readonly' : ''} placeholder="如 区域运维">
      </label>
      <div class="acc-permhead"><b>权限矩阵</b><span id="accPermCount" class="acc-badge">已选 ${draft.perms.size} 项</span></div>
      <p class="acc-hint">勾选任一操作会同时勾选同模块的查看权限；取消查看会清除同模块的其他操作。特殊授权单独列出、默认关闭，不随普通编辑权限自动获得。</p>
      <div class="acc-matrix">${matrixHtml(draft)}</div>
      <div class="acc-form-actions">
        <button type="submit" class="primary" id="accRoleSubmit">${draft.__isNew ? '核对并创建角色' : draft.preset ? '核对并保存预设' : '核对并保存角色'}</button>
      </div>
    </form>`;
  }
  function showRoleError(message) {
    const node = $('accRoleError');
    if (!node) return;
    node.textContent = message || '';
    node.hidden = !message;
    if (message && node.scrollIntoView) node.scrollIntoView({block: 'nearest'});
  }
  function syncRoleDraft() {
    if (!roleDraft) return;
    const nameInput = $('accRoleName');
    if (nameInput && !roleDraft.preset) roleDraft.name = nameInput.value.trim().replace(/\s+/g, ' ');
    const set = new Set();
    const form = $('accRoleForm');
    if (form) {
      form.querySelectorAll('[data-acc-perm]:checked').forEach(box => {
        const key = box.dataset.accPerm;
        if (permOf(roleDraft.end, key)) set.add(key);
      });
    }
    roleDraft.perms = set;
  }
  function updatePermCount() {
    const node = $('accPermCount');
    if (node && roleDraft) node.textContent = `已选 ${roleDraft.perms.size} 项`;
  }
  function bindRoleForm() {
    const form = $('accRoleForm');
    if (!form) return;
    form.addEventListener('submit', submitRole);
    form.addEventListener('input', event => {
      if (event.target.id === 'accRoleName' && roleDraft) roleDraft.name = event.target.value.trim().replace(/\s+/g, ' ');
    });
    form.addEventListener('change', event => {
      if (!roleDraft) return;
      if (event.target.id === 'accRoleSource') {
        syncRoleDraft();
        applyRoleSource(roleDraft, event.target.value);
        paintRoleForm(false);
        return;
      }
      const box = event.target.closest('[data-acc-perm]');
      if (!box) return;
      const item = permOf(roleDraft.end, box.dataset.accPerm);
      if (!item) return;
      const viewKey = item.prefix + '.view';
      if (box.checked) {
        if (item.key !== viewKey && permOf(item.end, viewKey)) {
          const viewBox = form.querySelector(`[data-acc-perm="${viewKey}"]`);
          if (viewBox) viewBox.checked = true;
        }
      } else if (item.key === viewKey) {
        form.querySelectorAll(`[data-acc-perm^="${item.prefix}."]`).forEach(other => {
          if (other.dataset.accPerm !== item.key) other.checked = false;
        });
      }
      syncRoleDraft();
      updatePermCount();
    });
  }
  function paintRoleForm(open) {
    const title = roleDraft.__isNew ? `新建${END_META[roleDraft.end].name}角色` : (roleDraft.preset ? '调整预设 · ' : '编辑角色 · ') + roleDraft.name;
    if (open) {
      showPanel(title, roleFormHtml(roleDraft));
    } else {
      const scroller = $('popup');
      const top = scroller ? scroller.scrollTop : 0;
      const titleNode = $('popupTitle');
      if (titleNode) titleNode.textContent = title;
      const body = $('popupBody');
      if (body) body.innerHTML = roleFormHtml(roleDraft);
      if (scroller) scroller.scrollTop = top;
    }
    bindRoleForm();
  }
  function openRoleCreator(end, sourceValue) {
    roleDraft = {__isNew: true, id: '', end, name: '', preset: false, source: 'blank', sourceValue: 'blank', sourceName: '', perms: new Set(), autoName: ''};
    if (sourceValue && sourceValue !== 'blank') applyRoleSource(roleDraft, sourceValue);
    paintRoleForm(true);
  }
  function openRoleEditor(role) {
    roleDraft = {
      __isNew: false, id: role.id, end: role.end, name: role.name, preset: role.preset === true,
      source: role.preset ? 'preset' : (role.source || 'blank'), sourceValue: '', sourceName: '', perms: new Set(role.perms || []), autoName: ''
    };
    paintRoleForm(true);
  }
  function permNames(end, keys, limit = 24) {
    const names = keys.map(key => { const item = permOf(end, key); return item ? item.name : key; });
    if (names.length <= limit) return names.join('、');
    return names.slice(0, limit).join('、') + ` 等 ${names.length} 项`;
  }
  function roleCreateSummary(role, draft) {
    const meta = END_META[role.end];
    const lines = [];
    if (draft.source === 'preset') lines.push(`创建方式：由${meta.name}预设「${draft.sourceName}」创建，只带入功能权限，可继续调整。`);
    else if (draft.source === 'copy') lines.push(`创建方式：复制${meta.name}实际角色「${draft.sourceName}」，只带入功能权限；副本独立维护，不随原角色变更。`);
    else lines.push('创建方式：从空白开始（自定义）。');
    lines.push(`角色名称：「${role.name}」；权限 ${role.perms.length} 项：${permNames(role.end, role.perms, 16)}。`);
    lines.push('不复制关联账号、登录资格、单位、位置或设备范围；复制或预设都不会扩大授权，特殊操作须单独勾选。保存前已按目标端核对，操作人 admin 为超级管理员，具备全部分配范围。');
    return lines.join('\n');
  }
  function roleChangeSummary(before, after, roles, accounts) {
    const lines = [];
    const oldPerms = new Set(before.perms || []);
    const added = after.perms.filter(key => !oldPerms.has(key));
    const removed = (before.perms || []).filter(key => !after.perms.includes(key));
    const renamed = before.name !== after.name;
    if (!renamed && !added.length && !removed.length) return '';
    const meta = END_META[after.end];
    const kind = before.preset ? '系统预设' : '实际角色';
    lines.push(`${meta.name}${kind}「${before.name}」${renamed ? ` 改名为 「${after.name}」` : ''}。`);
    if (added.length) lines.push(`新增权限（${added.length} 项）：${permNames(after.end, added)}。`);
    if (removed.length) lines.push(`减少权限（${removed.length} 项）：${permNames(after.end, removed)}。`);
    if (before.preset) {
      lines.push('修改预设只改变以后新建角色时的初始选择，不追溯修改已创建的角色和账号。预设不携带数据范围，不自动授予特殊操作。');
    } else {
      const affected = accounts.filter(account => account.ends?.[after.end]?.roleId === before.id);
      const names = affected.map(account => account.name + (account.enabled ? '' : '（已停用）'));
      lines.push(`受影响账号（${affected.length} 个）：${names.length ? names.join('、') : '暂无账号分配此角色'}。`);
      if (after.end === 'office') {
        const supers = affected.filter(account => account.superAdmin);
        if (supers.length) lines.push(`其中超级管理员 ${supers.length} 名（${supers.map(account => account.name).join('、')}）在管理端仍保持全部功能权限与全平台范围，不因角色权限变化而减少。`);
      }
      lines.push('保存后立即生效：新增权限随角色生效，取消的权限自下次请求起失效；只影响本端功能权限，不改变账号其他端角色、登录资格或单位/位置范围。');
    }
    return lines.join('\n');
  }
  function validateRoleDraft(draft) {
    if (!END_META[draft.end]) return '目标端无效。';
    const name = draft.preset ? draft.name : cleanName(draft.name);
    if (!draft.preset && !name) return '请填写角色名称。';
    if (!draft.preset && name.length > 30) return '角色名称不能超过 30 个字符。';
    const roles = data().roles;
    if (!draft.preset) {
      const duplicate = roles.some(role => !role.preset && role.end === draft.end && role.id !== draft.id && role.name.toLowerCase() === name.toLowerCase());
      if (duplicate) return `同一端已存在名为「${name}」的角色，请换一个名称。`;
    }
    if (!draft.perms || draft.perms.size === 0) return '至少保留一项功能权限；可从查看设备等基础权限开始。';
    for (const key of draft.perms) {
      if (!permOf(draft.end, key)) return '所选权限不属于目标端，请刷新后重试。';
    }
    return '';
  }
  function submitRole(event) {
    event.preventDefault();
    if (!roleDraft) return;
    syncRoleDraft();
    const draft = roleDraft;
    const error = validateRoleDraft(draft);
    if (error) { showRoleError(error); return; }
    const store = data();
    const roles = store.roles;
    const accounts = store.accounts;
    const before = draft.__isNew ? null : roles.find(role => role.id === draft.id) || null;
    if (!draft.__isNew && !before) { showRoleError('原角色不存在，请关闭抽屉后重试。'); return; }
    const perms = Array.from(draft.perms);
    let nextRoles, summary, notice, nextRole = store.nextRole || 1;
    if (!before) {
      const allocation = allocateRoleId(store, draft.end);
      nextRole = allocation.next;
      const role = {id: allocation.id, end: draft.end, name: cleanName(draft.name), preset: false, source: draft.source, perms};
      nextRoles = roles.concat([role]);
      summary = roleCreateSummary(role, draft);
      notice = `已创建${END_META[role.end].name}角色「${role.name}」。`;
    } else {
      const updated = {...before, name: before.preset ? before.name : cleanName(draft.name), perms};
      nextRoles = roles.map(role => role.id === before.id ? updated : role);
      summary = roleChangeSummary(before, updated, roles, accounts);
      if (!summary) { showRoleError('未修改任何角色名称或权限。'); return; }
      notice = `已保存${before.preset ? '预设' : '角色'}「${updated.name}」的变更。`;
    }
    const nextStore = {...store, version: 1, roles: nextRoles, accounts, nextAccount: store.nextAccount || 1, nextRole};
    confirmAction(before ? '确认保存角色变更？' : '确认新建角色？', summary, () => {
      $('popup').close();
      save({accounts: nextStore});
      $('notice').textContent = notice;
    });
  }
  function askDeleteRole(role) {
    if (role.preset) { $('notice').textContent = '系统预设不能删除，只能调整权限或由此新建角色。'; return; }
    const used = roleUsage(role);
    if (used.length) {
      $('notice').textContent = `角色「${role.name}」仍关联 ${used.length} 个账号，不能删除；请先为这些账号调整${END_META[role.end].name}角色。`;
      return;
    }
    const text = `将删除${END_META[role.end].name}实际角色「${role.name}」。该角色当前未关联任何账号，不影响现有登录、数据范围或其他端角色；同端副本和同名预设独立保留。`;
    confirmAction('确认删除角色？', text, () => {
      const store = data();
      const roles = store.roles.filter(item => item.id !== role.id);
      save({accounts: {...store, version: 1, roles, accounts: store.accounts, nextAccount: store.nextAccount || 1, nextRole: store.nextRole || 1}});
      $('notice').textContent = `已删除角色「${role.name}」。`;
    });
  }

  function render() {
    paint();
  }

  return {render, load, affected, operator: OPERATOR_LOGIN, operatorName: OPERATOR_NAME};
})();
