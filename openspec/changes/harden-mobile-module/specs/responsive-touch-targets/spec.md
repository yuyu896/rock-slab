## ADDED Requirements

### Requirement: 移动页面必须适配安全区和窄屏

移动布局 MUST 为底部固定导航和提交栏预留 `safe-area-inset-bottom`，并在 320px 及以上视口中避免横向溢出。长文本和编号 MUST 可换行或滚动展示。

#### Scenario: iPhone 底部安全区
- **WHEN** 页面运行在带底部 Home Indicator 的设备
- **THEN** 固定导航和提交栏不遮挡最后一个可操作控件
- **AND** 内容底部留有安全区空间

#### Scenario: 320px 窄屏
- **WHEN** 用户使用 320px 宽视口
- **THEN** 资产编号、按钮和表单内容不产生页面级横向滚动
- **AND** 长备注可以完整输入和查看
