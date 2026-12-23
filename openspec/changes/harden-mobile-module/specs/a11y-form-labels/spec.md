## ADDED Requirements

### Requirement: 移动表单控件必须有可关联标签

移动采购、调拨、领用、审批和密码表单中的每个输入控件 MUST 具有可见标签，并通过 `for`/`id` 或隐式包装建立关联。仅有 placeholder 不满足要求。

#### Scenario: 移动业务表单
- **WHEN** 用户打开采购、调拨或领用表单
- **THEN** 每个 input、select 和 textarea 都能被读屏识别为对应字段
- **AND** 必填字段同时提供 `aria-required="true"`

#### Scenario: 审批和密码输入
- **WHEN** 用户打开驳回原因或修改密码输入框
- **THEN** 输入框具有对应的可见标签和错误提示关联
- **AND** 错误信息不会只通过颜色传达
