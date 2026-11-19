# 第一阶段架构与部署边界

## 最新约束

本工程采用模块化单体，**整个当前工程仅支持Ubuntu/Linux**，当前Ubuntu24.04 LTS amd64；旧双系统工具/CI/部署支持已退役。最小运行依赖为Java21和数据库；前端构建后是静态文件，不需Node常驻。生产数据库PostgreSQL17；H2仅供开发和自动化测试，不能用于生产容量承诺。当前操作与实际Ubuntu验证分别见[部署](<ubuntu-deployment.md>)/[迁移验收](<ubuntu-only-migration.md>)。下文旧包/旧宿主成绩仅历史，不自动成为迁移后Linux出口。

不强制Redis、EMQX、MinIO、Docker、WSL2。若真实设备直接连接MQTT，则需要经验证的MQTT接入服务；厂商云HTTP推送和轮询不依赖EMQX。当前模拟或通用HTTP捕获都不代表任何厂家协议已支持。

文件存储通过明确的存储接口演进；首阶段本地目录只适合单机，后续拆机前必须引入共享文件服务或对象存储，不能将本地路径直接发给另一机器。

## P8b3有限客户端恢复边界（本地有限验证完成）

B1持久发布与B2票/permit/同node native head采样均保持原模型；新增服务端策略bean只在GET读取集中环境值，无新表、线程、timer、worker、依赖或feed业务SQL。成功走原fresh身份/显式scope，无重hash刷新/授票/许可/写。可省Origin的普通同源GET不改原POST/Upgrade必须显式canonical Origin的规则。

客户端supervisor随原panel懒加载，只由当前手动首valid后的明确用户选择创建一次性计划；已取得B2 connect_timeout_ms限定policy的status/body期限。click T0钉window，成功/心跳不重置N或窗口。重试从当前同基线HTTP C拿anchor，每次重新POST单用票，并保每阶段owner/AE/baseline/attempt/monotonic期限围栏。末次成功后保原healthy通道但终止retry计划，后续head/AUTH仍走原B2。stop/expiry只撤未确认候选与自己的timer/fetch；不补拉、改统计/实体/复核或存储opt-in。

四新增env参数默认flagfalse；配置快照不是服务端授权/租约，也不能作为即时吊销旧plan的kill switch。真正授权/连接cap继续由B2服务端现范围约束。D896候选596/34向量虽全0，Root追加200头后body deadline误按retry的缺失反例，旧源actual1F后task45按HTTP Response分界窄修（含status前已知stage绝对期限）；修后C8CE完整597及新双profile真实TCP/Chrome已0，原32也同C8CE原flags全部0，最终597/34/6原图/只自有清理闭合并保留既存PG18，不复用D896；透明HTTP1测试relay仅造真实EOF/reset/原生1006，不能变成WSS/TLS/LB/HA或容量方案。详[合同](<alarm-change-reconnect-contract.md>)/[最新验证](<verification.md>)。

## 目标模块

| 模块 | 所有权 | 可拆分前置条件 |
|---|---|---|
| 身份权限 | 用户、会话、租户访问、权限 | 所有进程使用相同的持久会话/授权真相 |
| 配置与产品 | 参数目录、配置值、产品及解析版本 | 发布版本快照可跨进程读取 |
| 设备 | 平台身份、所属租户、连接与物理状态 | 主源映射和更新并发规则统一 |
| 接入 | 通道、厂商适配器、原始消息 | 接收确认前持久化消息与任务 |
| 处理 | 解析、归一化、事件、报警 | 持久任务、幂等、乱序与恢复关联 |
| 任务 | 通知、命令、画像、导出 | 租约、attempt、回执和不确定状态 |
| 查询呈现 | 双端API、页面、后续WebSocket | 数据范围一致，WS跨进程投递和补拉 |

P1/P2实现身份、配置、设备与模拟报警，P3增加独立product领域及设备版本绑定，不是全模块已实现。product只依赖配置/身份/公共层；device通过PublishedVersionCatalog只读不可变快照，不直接改产品表；product不依赖device/alarm。领域表写入由各自服务持有，同一事务通过公开服务组合，架构测试禁止反向依赖与跨域写表。P4a独立ingestion领域持有来源/绑定/原报文/预览，identity提供TenantFence、device提供只读加锁目录、product提供已发布版本归一化接口；下层不反依赖ingestion。捕获/人工预览保持NOT_APPLIED。P5a新增独立processing领域持有任务/attempt，公开CapturedMessageCatalog、ExecutionAuthorization、SimulatedMessageApplication等端口组合同一事务；device持有task应用幂等并通过alarm端口只恢复指定模拟报警。只有人工明确提交的模拟任务会消费，真实来源仍不自动推进。

P7a新增notification叶子域，持有加密联系人/key-guard、SIMULATION不可变正文模板、单位规则/接收人、dispatch/record/attempt/history。通过device→alarm公开只读加锁端口确认模拟身份与当前人工状态，不写旧业务表；新权限单独委派，客户仅安全记录投影。为纯fake选择单record短事务：coord→actor→tenant→配置→device→alarm→record顺序锁、纯计算与attempt/result/history/audit原子提交，无网络/文件/脚本副作用或外呼lease。当前全局安全coord串行是吞吐限制；不能把这个函数直接替换为真实provider联网，生产外呼必须另外实现事务外调用、持久发送尝试、租约fence和UNCERTAIN对账。原P5真实DB租约fencing不改变。

P7b1在此叶子域增加单位自动policy/immutable changes-sealed plan/intent三表。alarm定义单个必需同步AlarmCreatedParticipant，notification实现只做同原Tx无锁capture；没有下层import叶子、Spring异步/afterCommit或可空listener。P1先新增coord公开围栏再旧actor/tenant/device；P5保持既有coord先行，实际连接必须READ_COMMITTED并拒绝加入外RR。策略保存时封存完整资源及授权代数，FIRE只复制/compare，不重新批准；关闭/未配置/source flagoff为terminalSKIPPED，不扫旧alarm或回填V10以前事实。planner与record正常前置fence、最后intent/record锁，纯DB writer与ack/audit同事务；已有dispatch只关联优先，自动SYSTEM与授权owner分离，manual不读自动epoch。本机坏key/flagoff暂停且候选不挡manual。全部只模拟，完整包/原生PG/Chrome实际出口见[验证记录](<verification.md>)，设计本身不是生产外呼或跨机器可靠性证明。

## 运行角色演进

目标角色：all、api、ingest、worker。首批工程只允许真正实现的运行模式生效；不能因health显示一个字符串就声称已支持多机任务消费。

- 一台：all + PostgreSQL + 静态前端。
- 两台：应用和工作进程一台，PostgreSQL一台。
- 四台：API；接入与处理；任务；PostgreSQL。
- 六台：进一步分离接入和处理，基础服务按需独立。

这是部署组合而非高可用保证；数据库、接入源、文件仍可能单点。P5a已在同一Windows宿主的原生PG17上实际运行api+两个worker JVM，覆盖过期owner晚回写失败、强停恢复、独立worker产生模拟报警由API读取；不是跨机器/真实源/跨机推送和文件共享的生产出口。all/api可显式排队，all/worker需双模拟开关才消费，ingest仍没有实现消费者。

## 数据与事务原则

- 客户租户由有效会话确定，平台跨租户必须显式选择并被授权。
- aud与用户类型绑定，不允许登录参数提升身份。
- ID以字符串出API，避免JavaScript大整数精度损失。
- 会话令牌仅传输一次，数据库只保存摘要，浏览器仅内存保存。
- 模拟消息按稳定消息ID去重，复核按乐观版本和幂等请求处理。
- 人工处置不修改物理恢复；物理恢复不自动完成处置；新设备未上报为UNKNOWN。
- 版本发布不可变，设备钉住具体版本；迁移只改绑定并留历史，不改物理事实或历史报警快照。
- 声明式解析用于合成样例、捕获版本人工预览及明确模拟任务，不执行通用脚本/网络；有输入字节/深度/数值上界和实际chunked流计数。独立worker JVM已有固定JSON异步任务，但不是任意脚本的OS资源沙箱。
- 任务领取只锁job短事务，解析在事务外；完成按协调→actor→tenant→source→device→job→alarm，当前三代数、绑定/版本/设备revision和观测时间重验后原子推进；末次DB完整时钟owner/token CAS失败回滚全部业务。PG用clock_timestamp，H2实际statement时钟，持久时间向下微秒避免round-up瞬时不eligible。
- P5a仅明确模拟源/设备，源/单位/账号disable→enable也不能复活旧任务；RECOVERY只关联明确同设备模拟报警，其它活动FIRE不解除。未知/畸形/失配不写业务。NUMERIC(64,36)电量不经double/Integer截断，null不抹掉旧观测。
- 通用捕获在鉴权后持久化原始UTF8和捕获版本，稳定消息身份跨到达时间去重；预览不推进设备/报警。原文/原始事件需独立权限，旧幂等结果按当前权限重投影。
- 接入凭据至少256bit随机，只首次响应传明文、数据库仅摘要；丢首次响应须显式轮换，不从幂等账本找回。接收锁顺序tenant→source→device，与停用/绑定协调。
- 配置数值有类型、单位、边界、作用域和审计；默认值为集中可覆盖的初始值，而不是散落页面常量。
- 协议字段宽度、HTTP状态码、算法参数不属于任意可改业务数值；突破安全限制需要评审。

## P3b1离线参数读模型

configuration持有新增覆盖/不可变变化记录，设备通过shared ParameterTargets独立只读目录与目标锁端口供配置命令核对，配置不反向依赖DeviceQueryService。固定OfflinePolicySql只读投影由device列表/单读/summary共用；设备只组合d别名和参数绑定，不跨写配置。锁命令沿协调→actor→tenant→目标device→覆盖，与P5不倒序；读取device锁时先单表FOR UPDATE再非锁JOIN，不误锁全局或其它设备策略。

优先级DEVICE>TENANT>GLOBAL。一条SQL快照内解析值/来源/revision，精确>=截止为ONLINE、NULL时间仍UNACTIVATED；summary在SQL按每设备有效值聚合。H2测1与52条列表均3次准备查询、summary2次且含SUM，PG双API实测无内存陈旧值。evaluated_at是查询评估时间，不是设备新上报；配置不写设备/报警/事件/任务。

全局旧settings保留原CAS/审计兼容；新覆盖采用二次密码/当前授权、敏感幂等、单调revision/tombstone及不可变历史，清除不删历史。V7只补根账户新权限，客户device:read只见安全有效策略；产品层和硬件下发仍未实现。合同见[参数覆盖](<parameter-contract.md>)。

## P6a1报警业务轨迹

alarm领域持有alarm_trace_entries，四种既有alarm写路径创建/复核/指定模拟恢复/旧按设备恢复在原事务追加；没有独立成功日志事务或跨领域表写。旧device恢复按alarm id排序取锁逐条留先后态；复核只actor/tenant→alarm不反向索device。P5最终owner/token/DB时钟CAS失败仍回滚业务及轨迹。人工actor快照通过identity已锁当前身份公开边界读取，非请求body或未来用户名。

V8只将旧报警当前状态记作MIGRATION_BASELINE（空先态/发生时刻/身份，真实迁移记录时间），不猜原始操作。历史查询RR事务包含当前record+SQL聚合覆盖度+限定页，唯一revision与动作判据区分从创建/迁移以来/不完整。当前详情与历史快照分开显示；旧review返回的缓存snapshot不能充当当前物理态。

alarm:history与alarm:read组合授权；只有根账户默认补新权限，客户需显式委派。当前详情不携备注；历史管理视图才有actor_id/name快照，客户直接不同投影omit这两key而非null掩饰，无raw/凭据/租约。只有业务事务写入，没有补写/编辑/删除轨迹接口；不代表通知发件箱、领取锁或完整P6状态机已实现。合同见[报警轨迹](<alarm-trace-contract.md>)。

## P6a2报警查询工作台

用户明确不做领取/独占处理，有既有复核权限者直接提交、原CAS/幂等不变；10分钟选择不作为无消费者配置。新增management/customer alarm-workbench只需alarm:read，完整报警页消费新同口径API，dashboard compact和原所有API保留。

AlarmWorkbenchFilter集中验证/规范query，字面SQL LOWER+LIKE转义，enum AND与occurred_at显式offset微秒[from,to)；只新端点拒绝未知/重复参数。RR内先取既有默认页大小及实际DB as_of，再同一where/bindings的单aggregate与LIMIT页，固定4查询，没有整库Java汇总/额外COUNT或N+1。统计是真实全部匹配页的当前轴/当前结论，不猜创建日期、今日窗口、故障或通知；查询as_of不替代设备/报警时刻。P6a2本身不增加schema、领取锁、新权限或写API（后续V9只属于P7a通知域，旧功能继续在latest schema验证）。

前端草稿/已应用条件与当前单位generation隔离，显式北京时间输入不依浏览器zone；响应时间/filters/定义/指标/页行验证后才显示已确认口径，不把错误/损坏metadata当0。后端统计不是客户端按页重算，已知页计数和确定过滤只能用于拒绝自相矛盾响应，不能替代全量值。合同见[工作台](<alarm-workbench-contract.md>)。

## P8a1最小设备读取与精确关联报警

新增双端device:read详情只投影现DeviceRow十七安全字段及实际离线有效策略；所存product_name/model/版本是开户或最近显式迁移保存的元信息，不追latest。public只读RR入口验证active只读事务与JDBC物理隔离，外RC或可写RR拒绝，不凭注解假升级；新DB clock UTC微秒as_of与同JOIN策略求值只两查询，不改旧Clock列表/effective。as_of是评估而非提交水位，H2虚拟时钟本身不承诺锚定首次业务表快照。

关联报警需device:read+alarm:read，经shared ParameterTargets由独立DeviceParameterTargets核对父归属，alarm不直接依赖device/产生反向循环。父归属、默认条数、DB时间、同一tenant+device+用户filter的SQL聚合与页均在同一实际只读RR，固定五查询；不按名称/EUI匹配、不锁行或在Java取全库。新device_id范围不塞进旧六filters，旧全单位工作台wire/权限/四查询保留。未知或别单位设备404而不是空列表，拒绝仍记录原安全DENIED；成功GET不写业务/审计/幂等。

前端详情与API/strict decoder独立lazy：parseJsonDocument拒重复/非有限，原始span逐个检查revision/版本/策略/页/统计/报警revision普通安全整数字面，保留decimal原文，不把parse舍入当正确。device facts、报警历史名称地址与两次HTTP的as_of分清；独立alarm权限且显式读，不挂review/history/notification子界面、不借其它目录。精确北京时间文本验证后显式+08，实际server UTC条件独立显示；关闭/刷新设备/单位/对象/权限代数清理关联与草稿，迟到响应不可恢复。合同见[设备详情](<device-detail-contract.md>)。

Root新模块同D3包已实际H2/PG/Chrome/严格390通过，原生PG私有clock gate仅属合成验收仪表（结束后撤回），观测实际GET RR跨并发提交及第二API读配置；全schema成功读与仅DENIED拒绝分开核对。完整163/239不是跨机器/真实厂商/容量证明；最后旧链和总清理见[验证记录](<verification.md>)。

## P8a2显式设备筛选工作台

新增双端device-workbench只需device:read，不借summary/报警/产品/参数目录权限。旧DeviceQueryService的Clock方法和写调用原样；新public方法验证active只读/JDBC RR，默认条数→一次DB UTC微秒as_of→聚合→页共四业务SQL。固定旧select()/row()十七字段mapper，外层派生q过滤computed_connectivity，tenant在内层；一个不可变SQL计划及同as_of绑定供两次SELECT，非N+1/Java全库、写锁或提交水位。查询预算不等于全量扫描恒时或容量验收。

五个AND条件只当前保存name/EUI/address字面、连接、物理、接入及三态模拟标记。false须显式boolean/绑定参数，present空值400，不宽松coerce。九桶在全部匹配页分别按连接三分区、物理三分区、模拟二分区，不能把未上报算离线、UNKNOWN算正常、FIRE算人工未处理，或non_simulated当已接厂家。固定版本保存元数据不追latest。成功读零业务/审计/幂等写；拒绝安全DENIED另验。

默认基础列表不改，用户显式打开高级才lazy加载新API/UI，基础hook disabled/abort、只留一表；高级仅独立P8a1详情，写/迁移/历史继续原基础入口。切换清条件和对象、返回basic默认重查；草稿/已应用/server条件分开，晚scope/页不可回填。两新lazy读路径共享原raw-span十七字段安全Row验证，保持旧P8a1额外字段白名单丢弃/旧P6行为；页、九统计、Row整数均验原词法并保decimal。新WB-only table marker/LEGACY标签中性，默认旧表不变。实现及259前端已冻结，Root完整175与CBE整包新H2/PG/真实双端Chrome/390首次全0，同CBE旧16/10链亦全0，14:39:56+08总清理核验0；合计新旧28有限运行阶段，并非实时推送或生产认证。见[合同](<device-workbench-contract.md>)与[验证](<verification.md>)。

## P8b1持久报警变更提示边界

alarm自有V11三表：独立publisher coord、tenant head和outbox。AlarmTraceWriter原MANDATORY事务插入四类新APPLICATION轨迹后同Tx必装capture，异常向外传播；不碰业务fence/head或跨域表，不回填历史，不提供TTL/清理。read/publish默认off仍capture，成本和存储故障耦合不可隐藏。两个worker仅feed coord→候选/head→outbox/CAS短事务writable RC，无业务表查询/锁/网络；publication sequence只表示每单位发布次序，不是UUID/time/revision或业务提交顺序。

双端新GET fresh alarm:read与固定tenant/session/audience约束；规范base64url坐标不是授权。只读/JDBC RR内先真实默认条数表读，再DB UTC微秒求值、单SQL head+pending，CHANGES加稳定C<seq<=T页；业务SQL预算3/4不含既有身份鉴权。null0的显式T0只归一epoch不扩大位置，缺页/epoch/越界安全失败。pending为已提交未发布任务，0不证明发布器活性；整库回退同epoch也不总能检测。

前端显式H→专属nonce/query/generation的旧工作台validator兼容可见成功ACK→手动范围分页，零默认暗读/轮询/patch。父dirtyEpoch独立游标、跨panel关闭保留，老WB ACK不能抹新提示；scope/session/权限变化销毁范围，复核草稿与原直接CAS/幂等不变。新协议独立raw/Long/canonical检查；旧shared/P6 decoder不被借机重写或升级词法保证。

有限PG仪表只在自有initdb：低UUID/旧时间/LongMAX是明确私有publisher输入模型；真实HTTP capture INSERT故障全表rollback；coord事务结束屏障后单快照核跨tenant MAX批回滚；精确private gate+DB/user/backend_start PID的连接终止与pure client kill unknown-COMMIT分开，不假称client death必rollback。alias普通角色仅继承现表owner权限、不是继承SUPERUSER；自定义clock仅验actual server只读RR、跨发布的旧head/page，pending 1→0与3/4查询预算另由JUnit组合证明。不以data hash冒称角色/函数/序列或数据库断电验证。合同/完整出口见[变更合同](<alarm-changes-contract.md>)与[验证记录](<verification.md>)。

## P8b2显式head信号边界（本地有限验证完成）

在P8b1持久head之上另建raw WebSocket，不使用STOMP/SockJS/Redis广播。POST受既有Bearer/tenant/audience/alarm:read/首次改密及显式规范Origin围栏；独立43字符随机票仅registry摘要，绑定内部会话/范围/Origin，同node单用。pending→claimed→active→closing始终计同一个总/会话许可；claim后重新授权再101，失败/超期不可复活。仅精确两条真实Upgrade GET跳过原Bearer filter，普通HTTP保持原逻辑，无alarm→identity反向环。

head读取仅feed-head单SELECT、实际RO/JDBC RR，无pending COUNT/业务表/造head；事务返回释放后再fresh用户/会话/密码/audience/权限/grant/unit再候选发送。统一4字段frame只有失效head和三个严格语义，不携实体/数量/积压/重复scope。timer不做JDBC或同步网络，DB/必要close用有限worker与2×cap派生队列，native Tomcat Jakarta asyncRemote timeout/completion单inflight。8数值集中配置、关系启动校验；不能把Future.cancel/decorator当阻塞发送已终止的证明。

新WS owner/连接epoch与HTTP operation/C/T独立；同baseline max(有效HTTP C,有效WS W)只去重，普通HB/信号不抹草稿、不自动读或重连。只有当前正确协议精确授权关闭才建authorityEpoch屏障，独立dirty并封闭旧行/卡/摘要/Sheet/旧回调，显式恢复actual-start+本次finally completed与原WB validator合取。所有network/协议/票据未确认不冒充撤权。source新增guarded bootstrap fetch只在当前完整owner和attempt成立时处理401/body，原共享request不借机改变。

同origin不等于同API node，进程本地票需要单API或粘性路由；独立publisher通过持久head可读，不是ticket共享/跨机HA。浏览器/网络缓冲不能保证彻底擦票或撤权提交后零在途帧；反代需要屏蔽敏感subprotocol header日志。Runtime已以3个确定可交错模型旧3F/修后12全过，极短Connection状态锁与dispatch owner同组发布phase/start、expiry同锁先设closing fence，锁内没有JDBC/JSON/network/execute/registry；不据此归因历史native关闭。最终CDBA完整538、新双存储native/4Chrome/6原图与同包原H218/PG12共32阶段全过，00:42:55+08资源清理只读核验0、既存PG18保留，见[信号合同](<alarm-change-channel-contract.md>)与[验证记录](<verification.md>)，不作生产/WSS/代理/容量保证。

## 当前验证边界

Windows是当前开发宿主。Java和Maven使用项目内便携工具，不修改系统安装。Docker客户端存在但引擎未运行，因此不能把容器测试当作已完成。

Windows构建、H2测试/HTTP/Chrome、原生PostgreSQL17.11的prod配置P2/P3/P4a、P5a多JVM租约/worker崩溃恢复及P3b1参数继承/审计回滚/第二API读值、P6a1 V7→V8迁移基线/轨迹SQL与审计回滚/轨迹已写后租约CAS失败回滚/双端详情，以及P6a2同条件聚合与分页/显式微秒时间边界/最小alarm:read/零业务写/UTC浏览器双端与390页面均已实测。P7a额外实测135后端/184前端、H2与PG独立API/双worker、持久phone加密与key-guard、SQL完成故障原子回滚、实际rule due/有限重试/复核抑制/代数围栏、双端Chrome四管理入口/客户最小授权及390px；仍仅purefake，不能推定真实外呼或自动生产调度可靠性。P7b1进一步在最终CFA完整包实际151后端/215前端及H2十五/原生PG九阶段全0，含新FIRE原子意图、两worker、capture/planner/原审计与末次CAS故障回滚、停启旧epoch不复活、已有manual优先、坏key暂停不挡manual、真实最小新read显式未核验ID/未知403恢复/零旧目录、两端Chrome/390稳定布局；全部进程与PG标记清理并保持原hash。详见[验证记录](<verification.md>)。Linux运行、PG已有生产数据升级、数据库断电/备份恢复、跨机器消费者尚未验收。正式接入源与阿里云暂不调用，禁止发送真实电话或短信。
