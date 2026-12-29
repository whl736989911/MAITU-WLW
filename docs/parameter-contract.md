# P3b1：单位/设备离线阈值覆盖与生效追溯

## 边界与继承

连接策略只用于推导状态，不改写上报、告警和人工记录，也不表示已下发硬件。覆盖层次和截止时间由 [OfflinePolicySql](../backend/src/main/java/com/fireplatform/configuration/OfflinePolicySql.java) 统一计算；[边界用例](../backend/src/test/java/com/fireplatform/configuration/OfflinePolicySqlTest.java) 区分有依据的离线和状态未知。

## 生效与授权

[管理端接口](../backend/src/main/java/com/fireplatform/configuration/ParameterController.java) · [单位自助](../backend/src/main/java/com/fireplatform/configuration/CustomerParameterController.java)

读取显示有效值和来源；清除覆盖后重新继承，不删除历史。修改须校验当前权限、真实目标和版本，保留理由及幂等回执。策略变更后核对列表、详情、统计和扫描任务，不能用默认值填补未知结果。
