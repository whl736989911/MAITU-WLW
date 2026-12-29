# 业务链路、关键状态与验证边界

[调查首页](README.md) · [双端入口矩阵](pages.md)

[最新业务决策](product.md)区分了现场扫码换海康、选已导入设备换机和原有同版本换机代码。下文“归档”指现有实现，不能直接当作移入本单位“归档”特殊位置。

下面按业务结果而非菜单分章。每节区分“源码能追到什么”和“下一步如何证明可用”。接口以 `/api` 为根，`{端}` 表示 `management` 或 `customer`，不表示两端获得相同授权。表名用于追踪主要写入和消费关系，不是完整数据库字典。场景是讨论与验收依据，**本次没有执行**。

## 1. 一个用户能看什么、能改什么

**入口**：登录、用户和角色管理、范围树、页面操作及批量任务。客户请求的单位由服务端会话决定，不能用请求头另选；平台聚合读取可省略单一单位，具体写入仍要明确对象。`user_tenant_grants`、`user_device_scopes`、`user_device_scope_devices`、`user_device_scope_places` 分别涉及单位和设备可见范围。

[RequestSecurity](../../backend/src/main/java/com/fireplatform/identity/RequestSecurity.java#L42) 校验门户与会话；[DeviceScopes](../../backend/src/main/java/com/fireplatform/identity/DeviceScopes.java#L195) 在查询时组合整个单位、指定设备和位置子树。多选筛选是读取条件，不替代这些授权。设备分组存储在 `device_groups`、`device_group_members`，不能当作授权组。角色预览用于解释授权，真正执行以请求当时的服务端判断为准。

**待验证**：给两名用户分别授权同一台设备和该设备所在的位置子树。移出子树后比较列表、详情、趋势、历史、导出和已打开表单；新增另一台设备时也比较两人可见结果。区分设备移位和跨单位移交，不预设所有历史均随资产迁走。用户填好 A 单位的表单后改看 B，保存目标不能静默变更。排队后撤销权限，还要检查执行阶段。

## 2. 从设备登记到可追溯资产

| 路径 | 操作与主要记录 | 判断完成的依据 |
|---|---|---|
| 旧烟感单台或 Excel | 明确单位、位置、产品和标识；本地资产、别名与来源匹配分别核对 | 设备在正确范围可见，真实上报能归到它；未上报时保留未激活 |
| 海康已发现设备 | `hikvision_discovered_devices` 是发现记录，批量关联不是批量云端开户 | 本地资产和 `device_source_bindings` 对应正确；冲突或已有绑定不能静默改属 |
| 厂商新增及后续登记 | 厂商新增入口与 `device-registrations` 登记流程均需辨别；后者有 `device_registrations`、`device_registration_events` 和继续、核对接口 | 核实所用入口、云端结果、本地落实、来源绑定四件事，不假定所有入口都经过同一服务 |
| 移位、移交、替换、归档 | 位置变化和移交分别留有 `device_place_history`、`device_transfers` 等记录，别名和历史也受影响 | 旧事件、旧命令和审计仍可解释；本地归档、来源解绑、厂商注销不得相互替代 |

[设备登记工作区](../../frontend/src/components/device-registration-workspace.tsx)、[厂商新增组件](../../frontend/src/components/vendor-device-creator.tsx)、[设备服务接口](../../backend/src/main/java/com/fireplatform/deviceservice/DeviceServiceController.java#L199) 和 [登记服务](../../backend/src/main/java/com/fireplatform/deviceservice/DeviceRegistrationService.java#L379) 是不同观察点。后者允许对部分 `DRAFT`、`CLOUD_REGISTERED`、`FAILED`、`UNKNOWN` 记录继续处理；云端结果未知且最近核查不是 `NOT_FOUND` 时存在重试屏障。`CLOUD_REGISTERED` 不能翻译成“全部完成”。

**待验证**：选同一机身号分别走新增、已发现关联和旧表模板，核对是否出现重复本地资产或重复云写。模拟云端已成功但本地保存中断，刷新后应能找到原操作和核对依据；真实开户须另行授权。需要用户说明现场常用的是哪条路径、为何并存。

## 3. 从上报到当前状态

| 来源 | 接收、归属和应用证据 | 需要单独保留的行为 |
|---|---|---|
| 旧来源 | 直报与镜像并存；`legacy_ingest_messages`、`legacy_ingest_events`、隔离记录；[LegacyFactApplier](../../backend/src/main/java/com/fireplatform/legacyingest/facts/LegacyFactApplier.java#L69) 更新有效上报、电量和物理状态 | 原始产品映射、待解码、重复消息、来源时间可信度和历史标识 |
| 海康 | 回调、订阅、同步与补拉；`hikvision_raw_records`、`hikvision_alarm_state`、`hikvision_fault_state`；[HikvisionIngestion](../../backend/src/main/java/com/fireplatform/hikvision/HikvisionIngestion.java#L154) 区分归属、故障、警情、监测 | 发现不等于归属；回调和补拉可能描述同一事实；恢复必须匹配对应事件 |
| 通用接入 | `POST /ingest/{source}/messages`，`raw_messages` → 解析/应用 → `device_message_watermark`；[MessageApplyCommands](../../backend/src/main/java/com/fireplatform/ingestion/MessageApplyCommands.java#L83) 检查序号、时间和应用方式 | 过期消息可记录而不覆盖新状态；无来源时间的真实火警仍可置警，但不能据此刷新活跃时间、电量新鲜度或水位。该处对外事实发布受 `automatic` 条件限制 |

**跨模块关系**：三条链路都可能更新 `devices`。`BusinessFactPublisher` 的名称容易被理解为统一写入入口，但其关键职责是筛选可向应用投递的事实，并不承包全部设备状态计算。变更状态规则时，应同时核对三处写入和下列读取。

| 读取对象 | 源码判断 | 消费者和歧义 |
|---|---|---|
| 生效阈值 | [OfflinePolicySql](../../backend/src/main/java/com/fireplatform/configuration/OfflinePolicySql.java#L43)：设备 → 生效位置 → 单位 → 全局 | 参数详情可解释来源；列表和[离线扫描](../../backend/src/main/java/com/fireplatform/legacyingest/facts/OfflineEventTask.java#L31) 共用策略。导出和通知还需同一批样本核对 |
| 连接 | 无有效上报为 `UNACTIVATED`；达到或晚于截止时间为 `ONLINE`；早于截止时间且有心跳证据才为 `OFFLINE`；其余 `UNKNOWN` | 客户主标签、设备统计和报警风险不是一回事。平台最近收到数据不等于设备刚刚主动上报 |
| 业务摘要 | [DeviceStatusComposer](../../backend/src/main/java/com/fireplatform/legacyingest/facts/DeviceStatusComposer.java#L28) 查询未处理火警、生效屏蔽和未解除故障；离线可以优先为主标签 | 一个主标签不能完整表达报警、故障、连接和屏蔽；详情必须能还原各自依据 |

**待验证**：同一设备的消息重复到达、乱序、缺时间；最后上报恰在阈值、刚越界、有无有效心跳；移动到另一位置后继承阈值改变。用同一评估时间比较摘要、列表、详情、扫描和导出。分清配置变更导致的重算与设备真实新上报。

### 3.1 旧烟感上报：从原文到可用字段

**证据边界**：用户提供的旧平台说明称，TTL、CAT1 在旧入口转发，抽样 5,000 条 HTTP 请求均返回 202；Turmass 另走 MQTT。以下为当前仓库的静态核对，不是生产接收率、在用脚本版本或设备实测结果。镜像的是上行报文，不是旧平台合并参数 `d_param`、设备台账、历史报警、处置、通知或下行回执。转发开始前的历史不能由新上报补出。

| 链路及旧平台说明中的型号 | 新平台现有处理和可核对字段 | 仍需核实的边界 |
|---|---|---|
| AEP：p323、p500、p476 等 | [AEP 外层](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/AepTurboNormalizer.java#L20)保留 `payload` 和 `eventContent` 等参数，待型号解码。指定报告类型将整段 JSON 转 HEX 交给脚本，其他情况尝试从 `payload` 取 HEX。[p323 测试脚本](../../backend/src/test/resources/legacy-codecs/decoders/323.js#L72)处理 `eventContent`，样本预期含 ICCID、IMEI、IMSI、电量、电压、RSRP、SINR、软硬件版本等 | 不能假设 `parseMsg` 在所有 AEP 外层都会自动展开。p223 在旧资料里没有卡号，暂记未知，不断言设备无卡 |
| TYY：p119、p172、p174、p313 等 | [外层](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/TyyTurboNormalizer.java#L16)识别 `service.data.payload` 的 HEX。[p119 脚本](../../backend/src/test/resources/legacy-codecs/decoders/119.js#L170)读 `70`；[p174 脚本](../../backend/src/test/resources/legacy-codecs/decoders/174.js#L153)在对应 D9 分支取从零开始的字节 27 至 36。还可核对烟雾、温度、电量、信号及状态码 | 只对对应型号和帧型使用该规则。不能按一个固定偏移处理所有 7E 帧，空卡号不证明拆卡 |
| CAT1：p589 等 | [表单取 msg](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/LegacyIngestService.java#L87)后，[解析器](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/FormTtlNormalizer.java#L29)处理 `parseMsg` 数组或 `params`，支持最多两层字符串 JSON。对象内的卡号等字段可随事件保留。已有[回归用例](../../backend/src/test/java/com/fireplatform/legacyingest/ingest/LegacyRealtimeNormalizerRegressionTest.java#L56)覆盖嵌套参数、温度、烟雾、电量、状态码和来源时间 | `params` 为数组时当前只取首项，需核实是否存在多项有效值。不能仅凭型号名与 AEP 共用解析规则 |
| Turmass：p509、p524 网关；p516、p514 终端 | [MQTT 默认订阅](../../backend/src/main/java/com/fireplatform/legacyingest/mqtt/LegacyMqttSubscriber.java#L30)含 `gateway/+/uplink`。[7E 解析](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/TurmassNormalizer.java#L96)已处理 `0x70` ICCID、`0x66` IMSI、RSSI、SNR、RSRP、电量、电压等；另有温度、烟雾和报警状态分支 | [设备识别](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/TurmassNormalizer.java#L129)优先非零终端地址。区分网关参数帧和终端上行，不能把网关卡号记到下挂烟感。旧资料中 p516、p514 无终端 ICCID |
| LoRaWAN：p480、p334、p107 等 | [外层](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/LorawanTurboNormalizer.java#L19)提取 `data`、帧计数、RSSI、`lsnr`、电量、时间等，再按产品解码。p480 测试样本预期含温度、烟雾与电量 | 旧平台说明中这些终端无 SIM，不要求 ICCID。外层参数不等于成功解码后的事件字段，需核对 `lsnr`、RSSI 是否保留及网关 `stat` 是否另有处理 |

**原文、参数、展示要分别核对：**

1. [HTTP 入口](../../backend/src/main/java/com/fireplatform/legacyingest/web/LegacyMirrorIngestController.java#L33)受理并写入镜像队列后返回 202；[后台处理](../../backend/src/main/java/com/fireplatform/legacyingest/mirror/LegacyMirrorIntakeService.java#L160)再调用接入服务。处理计数不检查返回的业务状态。不能用 HTTP 计数代表设备匹配、解码或应用成功，也不能用它验证 MQTT。
2. [接入服务](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/LegacyIngestService.java#L48)在初步解析和去重后保存 `legacy_ingest_messages.payload_raw`。检查 `state`、`failure_code`、设备归属、重复及隔离情况。外层无效或缺设备标识的请求还需查接收队列处置，不能只查消息表。待解码消息需核对设备产品、[脚本库实际版本](../../backend/src/main/java/com/fireplatform/legacyingest/codec/LegacyCodecRegistry.java#L23)及[传给脚本的输入](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/LegacyIngestService.java#L147)。仓库测试脚本和样本不等于生产已启用的脚本。
3. 按消息 ID 关联[事件参数](../../backend/src/main/java/com/fireplatform/legacyingest/facts/LegacyFactApplier.java#L115) `legacy_ingest_events.params_json`，检查实际键名、大小写、层级、类型、单位和时间。成功解码可替换外层事件参数，原文中有字段不代表最终事件保留。`NORMALIZED` 也不是每个字段都正确的证明。
4. [监测读数](../../backend/src/main/java/com/fireplatform/duty/DutyTelemetryQueries.java#L240)只选取符合指标定义和类型的字段，不是整份参数浏览器。[回归预期](../../backend/src/test/java/com/fireplatform/legacyingest/ingest/LegacyRealtimeNormalizerRegressionTest.java#L127)中电量 255 不作有效读数，烟雾值 255 仍保留。区分电量百分比与电压、实测温度与告警阈值、RSSI 与 RSRP；不把 IMEI、IMSI、ICCID 当数值曲线。
5. [管理端设备详情 ICCID](../../frontend/src/components/device-iccid.tsx)显示当前登记与待核实的实报值。新报文按[来源、型号与主体](../../backend/src/main/java/com/fireplatform/legacyingest/ingest/ReportedIccid.java)识别，不从历史原文批量推断。首次无冲突的可信卡号自动登记；无登记、无实报才可补录。卡号变化或同卡换机须先核对，缺少原设备权限、跨单位或证据矛盾时不自动改绑。没有上报卡号不等于已拆卡，不推算到期时间。
6. 管理端消息追踪中，接收时间、来源时间、应用完成时间分别对应不同环节。仅接收、待解码、隔离以及未留处理时间的旧消息不能用接收时间补成已应用。设备事件与监测历史按北京时间每日保留最近一次有效普通心跳的展示，技术追踪仍能核查单次消息；这不等于已清理旧原文。

**后续只读核对建议**：按链路、型号、帧型分别选择有权限的脱敏样本，包括参数帧、心跳、报警、故障和恢复。按同一设备、来源时间、接收时间及消息关联核对上述各层；仅统计字段出现、解码、保留和可见情况，不抄录原始卡号或报文。特别覆盖无卡终端、网关与终端共用上行、换卡后迟到的旧帧、重复上报、缺来源时间及卡号冲突。没有样本标为待核实，不用测试夹具推算生产覆盖率，不为核对永久增加原文副本。

## 4. 从设备能力到远程执行

`GET /{端}/devices/{id}/service-capabilities` 提供能力信息；`POST /{端}/devices/{id}/service-commands` 提交命令。命令、尝试、参数快照分别在 `device_service_commands`、`device_service_command_attempts`、`device_parameter_snapshots` 追踪。命令详情、取消、核对有独立接口。

[DeviceServiceCommandService](../../backend/src/main/java/com/fireplatform/deviceservice/DeviceServiceCommandService.java#L485) 先领取，再检查单位、操作者、绑定和驱动，随后调用并记录结果。`ACCEPTED` 与 `SUCCEEDED` 分开；`UNKNOWN` 不能按明确失败重发。源码将 `ACCEPTED` 和 `UNKNOWN` 列为可核对结果，见[核对条件](../../backend/src/main/java/com/fireplatform/deviceservice/DeviceServiceCommandService.java#L470)。

**待验证**：命令排队后撤权、禁用单位、变更来源绑定；网络中断后从历史找到原命令，而非生成第二条控制请求。核实每个厂商、型号究竟能证明请求受理、参数读回还是设备实际动作。真实控制不纳入未经授权的体验测试。

## 5. 从火警到核查和恢复

```mermaid
flowchart TD
  A[出现火警] --> B[报警记录 alarms]
  B --> C[来源维度 physical_state]
  B --> D[人工维度 response_state]
  C --> E[对应来源恢复]
  D --> F[复核结论、备注与审计]
  F --> G[取消对应的后续提醒]
  B --> H[归并会话及成员]
  B --> I[变更信号和有权重读]
```

- [报警事件服务](../../backend/src/main/java/com/fireplatform/alarm/AlarmEventService.java#L31) 处理物理恢复。[复核服务](../../backend/src/main/java/com/fireplatform/alarm/AlarmReviewService.java#L20) 校验权限、范围、版本和幂等，写入人工结论、轨迹、审计并取消相应提醒。两个动作不互相替代。
- `alarm_sessions`、`alarm_session_members` 和 `alarm_notification_claims` 使归并成员与通知占用可追踪。归并会话数、原始报警数、未处理数、当前物理火警数和发送次数不能互作分母。
- `alarm_trace_entries` 记录变化；[前端变更频道](../../frontend/src/lib/alarm-change-channel.ts#L5) 为失效信号，触发有权重读，不直接覆盖业务对象。[客户报警监测](../../frontend/src/components/customer-alarm-monitor.tsx#L93) 还保留约五秒补查。刷新失败不是“当前无报警”。

**待验证**：先恢复再核查、先核查再恢复、同一设备两次报警仅恢复其中一次、两人同时核查、断网重连及切换账号。核查后分别看实时报警、历史、设备主标签、提醒记录和大屏，确认没有用同一“完成”标签掩盖不同结果。按 067 验证换机时不复核仍可完成换机，原物业与公司有权人员仍可复核旧警情；两端同时提交只生效一次，旧机归档后新报警不进入物业待办。

## 6. 从故障到维修与维护历史

设备聚合入口 `/{端}/duty/device-faults` 与事件入口 `/{端}/duty/faults` 的统计单位不同。[单条故障处置](../../backend/src/main/java/com/fireplatform/duty/FaultHandlingService.java#L19) 写 `duty_fault_handlings` 和历史，带版本、幂等和审计。[设备摘要](../../backend/src/main/java/com/fireplatform/legacyingest/facts/DeviceStatusComposer.java#L41) 排除已处置和已有对应海康恢复证据的事件。离开当前列表并不能证明硬件恢复。

[工单生命周期](../../backend/src/main/java/com/fireplatform/maintenance/MaintenanceLifecycle.java#L9) 与[操作命令](../../backend/src/main/java/com/fireplatform/maintenance/MaintenanceCommands.java#L48) 独立维护 `maintenance_work_orders`、`maintenance_work_logs`、`maintenance_work_order_transitions`。草稿须先开启；进行中可提交审核，待审核可审核，关闭后可重开。开放状态允许按条件工作，不应把“先分派”画成所有工单必经步骤。

[现场维护记录](../../backend/src/main/java/com/fireplatform/shared/FieldMaintenance.java#L10) 则跟踪新增、更换、归档与故障处置操作。它与维保工单、设备生命周期记录、来源原始故障是不同证据，不能直接用处置条数统计故障发生次数。

**待验证**：同机两条故障只处置一条，另一条仍需单独判断；工单被退回、重开或关闭时核对故障来源状态、处理历史和负责人。请用户说明“谁报修、谁派工、谁接单、谁验收”，以及是否存在平台外处理环节。

## 7. 从通知资格到外部回执

| 阶段 | 主要证据 | 排查问题 |
|---|---|---|
| 配置与预览 | [NotificationAssuranceController](../../backend/src/main/java/com/fireplatform/notification/NotificationAssuranceController.java#L87) 读取事件种类、接收人、渠道与位置策略、屏蔽、升级延时和授权可见的余额 | 给定设备和 FIRE / FAULT，哪些人具备资格？是否为测试替代目标？配置预览不发送、不扣量 |
| 实际执行 | [RealNotificationService](../../backend/src/main/java/com/fireplatform/notification/RealNotificationService.java#L127) 按当时事件是否恢复、已处理、订阅、屏蔽、通道及规则等判断 | 当时为什么没发？现在重做预览不是当时的执行证据。预览复用部分方法，但与实际发送并非完全同一段判断 |
| 次数与请求 | [发送尝试](../../backend/src/main/java/com/fireplatform/notification/RealNotificationService.java#L270) 先记录尝试并预留短信或语音资源，再调用供应商；`notification_provider_attempts` 和 `notification_resource_ledger` 分别记录 | 确定失败走返还路径；异常或不确定结果记 `UNKNOWN`，不能直接当失败返还或重发。微信路径不能直接套用短信扣量规则 |
| 结果证据 | `notification_delivery_receipts`、`notification_delivery_receipt_observations`；[回执映射](../../backend/src/main/java/com/fireplatform/notification/NotificationDeliveryReceiptEvidence.java#L25) | 短信须核对运营商结果，语音分完整听取、部分接通、未接通和证据不足。请求成功不替代以上证据 |

**待验证**：同一单位两台设备、不同位置和不同收件人；分别检查 FIRE、FAULT 的启停、屏蔽、测试目标、升级顺序、资源不足及回执缺失。观察实际目标和扣量，不只检查页面提示。先在隔离环境验证；不擅自真实发信或呼叫。

## 8. 从充值订单到资源入账

`notification_resource_orders` 保存目标、渠道、数量和金额。客户可选项受政策和授权影响。微信支付回调 `POST /payments/wechat/native/notify` 与主动查询是两条证据路径，不是两笔充值。

[PaymentOrderService](../../backend/src/main/java/com/fireplatform/notification/PaymentOrderService.java#L87) 校验通知和金额；[入账逻辑](../../backend/src/main/java/com/fireplatform/notification/PaymentOrderService.java#L286) 核对交易身份并记录 `payment_paid_transactions`，再关联订单、账户和流水。`payment_reconciliation_runs` 及差异用于对账。另有[资源账户操作](../../backend/src/main/java/com/fireplatform/notification/NotificationResourceService.java#L200) 记录短信、语音的预留与返还。资源变更不应反推支付渠道已退款。

**待验证**：金额不符、重复回调、回调晚于主动查询、关闭结果未知后收到有效付款、相同交易号关联不同订单。核对“订单状态、交易唯一记录、对应渠道余额、流水”四处，不能只核对支付页文案。真实资金流需要授权与外部凭证。

## 9. 规则发布、配置生效和应用输出

**规则流**：编辑器 → [编译器](../../backend/src/main/java/com/fireplatform/ruleflow/RuleFlowCompiler.java#L58) → 发布版本 `rule_flow_revisions` → [启用事务](../../backend/src/main/java/com/fireplatform/ruleflow/RuleFlowTransactions.java#L127) → `rule_flow_consumer_bindings` 和具体消费者。发布时 `enabled=FALSE`；启用前核对已发布版本、权限、配置漂移和当前修订，随后调用报警基础配置、归并策略等写入。画布可见不代表对应能力是任意可运行节点。

**应用输出**：[BusinessFactPublisher](../../backend/src/main/java/com/fireplatform/integration/BusinessFactPublisher.java#L65) 先判断允许外部影响、归属和设备所有权，再选输出路由。单设备原文和标准消息要求不同。`application_delivery_outbox` 保存待投递项，`application_delivery_attempts` 保存尝试。[投递恢复](../../backend/src/main/java/com/fireplatform/application/ApplicationDeliveryProcessor.java#L192) 对中断且无法确认的在途项记录 `UNKNOWN`，不盲目重发。HTTP 受理也不能证明对方已完成业务处理。

**待验证**：只发布未启用、启用前手工修改底层配置、连续重复启停、撤销应用授权、设备移交后仍有待投递项、外部已接收但本地尚未写回就中断。比较规则版本、实际消费配置和执行结果，不仅检查画布颜色。参见[应用输出合同](../application-output-contract.md)。

## 10. 批量操作、历史和数据保留

- [通用数据处理](../../backend/src/main/java/com/fireplatform/bulkio/DataTransferService.java) 有计划、逐行任务、失败行、导出及下载对象，对应 `data_transfer_plans`、`data_transfer_jobs`、`data_transfer_job_rows`、`data_transfer_exports`。设备专项模板、海康已发现设备导入和旧字典导入还存在独立入口；不能因为都使用 Excel 就假定写入对象相同。
- 典型验收：跨单位混合行、同名位置、前导零和长编号、预检后权限撤销、部分失败后再处理、导出准备好后失权。核实成功行不重复写、失败行有可处理原因、下载仍在当前范围内。参考[批量操作合同](../bulk-io-contract.md)。
- 原始上报、解析记录、报警轨迹、通知尝试、账目和操作审计是不同证据。清理前先确认每一类由谁查询、保留多久、能否恢复、哪些关联会断开。查看治理界面不等于已验证恢复；参考[保留与备份合同](../retention-backup-contract.md)。

## 已有测试入口与仍缺的证明

下列为已定位的测试类和场景线索，仅静态阅读，未运行。可在 `backend/src/test` 按类名查找。外部结果需另取证，不能用测试类存在代替。

| 主题 | 已有测试线索 | 还需谁或什么证据 |
|---|---|---|
| 范围与移交 | `N04ScopeConsumersIntegrationTest`、`PlaceSubtreeTransferTest` | 实际岗位、历史归属要求、跨单位操作路径 |
| 来源与在线 | `HikvisionIngestionTest`、`OfflineEventTaskTest`、`LegacyFactApplyTest` | 设备型号的心跳契约、来源时间与真实恢复样本 |
| 外部操作 | `QueuedCommandAuthorityRevocationRegressionTest`、`DeviceRegistrationAuthorityTest` | 厂商查询证据、设备执行或读回、未完成登记的现场处理方式 |
| 火警与维保 | `AlarmWorkbenchIntegrationTest`、`MaintenanceLifecycleTest` | 双端授权账号走查、交接人与异常处置规则 |
| 通知与充值 | `NotificationResourceTest`、`PaymentLifecycleIntegrationTest` | 真实目标、运营商回执、支付流水及客户实际结算规则 |
| 规则与投递 | `RuleFlowConsumerLifecycleIntegrationTest`、`ApplicationOutputIntegrationTest` | 哪些外部应用在用、对方业务确认方式和重复投递约定 |

**讨论顺序建议**：先选一个真实客户的设备交付和一次真实事件，用脱敏描述补足责任、实际入口和结束条件。接着确认通知费用、历史兼容和外部依赖。最后再决定哪些流程值得简化，哪些必须原样保留。不需要在此阶段提交个人号码、密码、生产密钥或原始客户数据。
