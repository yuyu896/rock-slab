## ADDED Requirements

### Requirement: 移动导航和扫码状态必须可被辅助技术感知

移动底部导航、Tab、扫码结果、错误提示和盘点进度 MUST 提供语义角色、当前状态和状态播报，不能只依赖颜色或视觉变化。

#### Scenario: 底部导航当前项
- **WHEN** 用户位于移动子页面
- **THEN** 对应导航按钮具有 `aria-current="page"`
- **AND** 导航容器有可理解的 accessible name

#### Scenario: 扫码状态变化
- **WHEN** 扫码成功、失败或盘点进度变化
- **THEN** 状态文本通过 `aria-live` 或等效机制播报
- **AND** 视觉提示仍保留给普通用户
