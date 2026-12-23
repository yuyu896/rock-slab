## ADDED Requirements

### Requirement: 移动入口依赖必须独立拆分

移动路由的生产入口 MUST 避免预加载桌面专用导入导出依赖。构建检查 MUST 保留对移动入口首屏 chunk 体积的验证。

#### Scenario: 移动首屏构建
- **WHEN** 执行生产构建
- **THEN** 移动入口不预加载 Excel 导入导出库
- **AND** 移动首屏 chunk 处于项目约定的体积上限内
