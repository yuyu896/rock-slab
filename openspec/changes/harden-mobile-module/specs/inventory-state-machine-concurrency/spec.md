## ADDED Requirements

### Requirement: 移动入口不得绕过盘点状态机

移动端进入盘点写入页面 MUST 先读取任务状态并遵循后端状态机。客户端不得仅凭列表点击就调用 `check` 或 `check-instance`。

#### Scenario: 待执行任务
- **WHEN** 移动端收到 `pending` 任务
- **THEN** 先调用开始盘点动作
- **AND** 开始失败时不显示可提交的扫码表单

#### Scenario: 非进行中任务
- **WHEN** 移动端收到 `pending_review`、`completed`、`rejected` 或 `cancelled` 任务
- **THEN** 页面根据状态显示审批、重盘或只读操作
- **AND** 不调用核对写入接口

#### Scenario: 并发状态变化
- **WHEN** 任务在页面打开后被其他用户改变状态
- **THEN** 写入接口返回的状态错误被展示给用户
- **AND** 页面刷新任务状态后停止过期操作
