# N16：数据保留与备份恢复（Frozen v1，实施合同）

## 目标与边界

生产数据治理的两块可执行能力：**显式保留策略**与**可执行的备份恢复演练**。

- 保留策略默认**未配置 = 不启用**；30/90 天等既有确认值只能由有权限人员显式写入，本切片不重置、不猜测。
- 清理只按显式策略执行，先试算再执行，每次运行留痕。
- 备份恢复演练只声称**H2 已验证**；工具链未提供 `pg_dump/pg_basebackup`，PG 备份不在本切片声称通过。

## 保留策略（V31）

保留策略按单位和数据类别配置，试算与执行分别留痕。

删除规则：

| kind | 范围与保护 |
|---|---|
| `RAW_MESSAGES` | 仅清理接收时间早于截止点、来源时间有效且已有更晚有效心跳的已应用通用心跳原文及其预览。首报、处理和重解析任务引用、报警判定引用均保留。试算后新增预览须重新试算。清理后保留消息身份、摘要、去重依据和业务事实，不能再取原文、预览或重解析。不涉及旧镜像和海康。 |
| `DEVICE_COMMANDS` | 仅删终态（`ACKED/REJECTED/TIMEOUT/UNCERTAIN`）且超期的命令与尝试；`PENDING/DISPATCHED` 永不删除 |
| `AUDIT_LOG` | 删除 `occurred_at < cutoff` 的审计行 |

管理端查询策略和运行历史可按授权范围筛选。写入须明确目标单位；清理先生成冻结预览，确认时绑定预览和当前策略版本。请求类型、权限和分页以 [RetentionController](../backend/src/main/java/com/fireplatform/governance/RetentionController.java) 为准。

未配置 → 409 `RETENTION_NOT_CONFIGURED`；未启用 → 409 `RETENTION_DISABLED`；两种情况都不删除任何数据。

## 备份恢复演练

历史 H2 演练记录（旧脚本已退役，不是当前恢复步骤）：

1. 启动 H2 实例并写入种子（设备/来源/消息）；
2. 停止实例，复制 `*.mv.db` 作为备份，计算 SHA-256；
3. 用副本启动实例（`--app.development=false`，不重建演示数据/账号）；
4. 通过 API 读取设备总数并与源实例比较；
5. 输出 `{ok, source_devices, restored_devices, backup_sha256, restored_sha256, storage, pg_backup_verified}`。

实测结果：`ok=true`，3 = 3，SHA 相同；`pg_backup_verified=false`（工具链无 PG 备份工具，不冒认）。
