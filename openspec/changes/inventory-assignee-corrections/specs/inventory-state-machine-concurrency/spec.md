## MODIFIED Requirements

### Requirement: 盘点 approve 在并发下只能生效一次

盘点任务审批通过（`approve`）MUST 在 `transaction.atomic()` 内对任务行执行 `select_for_update` 并进行二次状态校验。同一任务的两个并发 approve MUST 只有一个成功应用业务结果，另一个 MUST 返回 400/409 且不重复应用库存差异或实例使用人更正。对于实例盘点，更正前置校验、所有确认的使用人及部门更正、实例交接历史写入和任务完成状态 MUST 属于同一事务。任一更正校验或写入失败时，全部更正和历史记录 MUST 回滚，任务 MUST 保持待审批。

#### Scenario: 并发审批不导致库存双扣
- **GIVEN** 一个 expected=10、actual=8（diff=-2）的待审批盘点任务
- **WHEN** 两个用户近乎同时调用 `approve`
- **THEN** 最终资产数量只减少 2（10→8），不出现 8→6 的双扣

#### Scenario: 实例更正与任务完成在同一事务生效
- **GIVEN** 一个待审批实例盘点任务含有多项已确认使用人更正，且所有实例仍符合审批条件
- **WHEN** 审批人批准任务
- **THEN** 所有实例档案更正、实例交接历史写入和任务完成状态一起提交

#### Scenario: 单项实例更正失败时全部回滚
- **GIVEN** 一个待审批实例盘点任务含有多项已确认使用人更正，其中一项的变更前快照不再匹配
- **WHEN** 审批人批准任务
- **THEN** 任务保持待审批，所有实例更正和本次生成的交接历史均未生效

### Requirement: 所有盘点状态机转换必须原子化且加锁

盘点任务的每个状态转换（`start` / `submit` / `reject` / `cancel` / `recount` / `approve`）MUST 在事务内 `select_for_update` 锁定任务行后、重取并校验 `can_transition` 再写入；不得出现"无锁读状态 → 改字段 → save"的检查-执行窗口。审批通过 MUST 在锁定任务行的同一事务中处理已确认实例使用人更正。驳回重盘转换 MUST 将保留的拟更正标记为待复核，且未经重新确认的拟更正不得重新提交。

#### Scenario: 同一分公司并发开始盘点只允许一个
- **WHEN** 两个用户近乎同时对同一分公司调用 `start`（该分公司无活动盘点）
- **THEN** 只有一个 start 成功，另一个返回 400（已有进行中盘点）或 409，最终只有一个 in_progress 任务

#### Scenario: cancel 与 approve 并发结果可预测
- **WHEN** 一个 `cancel` 与一个 `approve` 近乎同时作用于同一任务
- **THEN** 任务最终处于且仅处于二者其一对应的终态，资产库存最多被调整一次

#### Scenario: recount 将保留更正标记为待复核
- **WHEN** 含有拟更正的盘点任务被驳回后开始 recount
- **THEN** 盘点项保留拟更正内容并标记待复核
- **AND** 未重新确认的更正不能通过 submit 进入待审批状态
