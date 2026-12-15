## Why

审计日志的两张分布表在五位数量时会将 `16210` 拆成 `1621` 和 `0`，造成误读并撑高行高。两个表当前累计所有时间的日志，数量随时间增长，且与旁边近七天的操作趋势采用不同的统计范围，管理员需要统一查看近期活动。

## What Changes

- 将操作类型分布和资源类型分布统一为北京时间今天及往前六个自然日，采用与操作趋势相同的时间边界。
- 根据七日内的日志重新聚合和排序，页面展示操作前 8 项、资源前 6 项，标题分别为“操作类型分布（近 7 天）”和“资源类型分布（近 7 天）”。
- 为两张表的数字列提供足够宽度和单行显示规则，完整展示五位、六位、七位数量。窄屏空间不足时每行展示一组“类型＋数量”。
- 审计日志明细列表未指定日期范围时默认查询北京时间近 7 个自然日，并在开始日期和结束日期控件中显示实际范围；“重置”恢复该默认范围，用户可显式选择其他日期或清空两个日期查询全部日期。
- 补充时间边界、近期空数据、大数值与窄屏验收，并在实施时同步审计日志用户手册和页面设计说明。

## Capabilities

### New Capabilities

- `audit-log-distribution-tables` 定义两张分布表的七日统计范围、可见标题、精确数量显示和窄屏排列。
- `audit-log-list-default-range` 定义审计明细列表无显式日期时的默认七日范围、日期控件展示和全部日期显式查询。

### Modified Capabilities

当前主规范目录尚无审计统计能力。已完成的 `fix-audit-log-statistics` 将 `audit-log-statistics` 保存在变更目录中。本提案承接其已实现行为，以本提案的七日分布及标题要求替代其中“审计动作和资源分布是稳定的全量统计”和“三张审计统计卡各自展示状态并可独立重试”中的全量范围、全部日志标题条款。归档整合时需按这一先后关系处理重叠内容。

## Impact

- 后端涉及 `backend/apps/audit/views.py` 中操作和资源聚合的时间过滤，以及 `backend/tests/test_audit_statistics.py` 的固定时钟与边界回归。
- 前端涉及 `frontend/src/views/AuditLog.vue` 和 `frontend/src/utils/auditLogFilters.ts` 中两张分布表布局、列表默认日期、日期控件和查询 URL 状态，以及现有审计页面用例和浏览器验收。
- 文档涉及 `docs/USER_MANUAL.md` 的审计列表默认范围和统计说明，以及 `docs/design/audit-log-page-design.md` 的统计卡和日期筛选口径。

[既有统计提案](../fix-audit-log-statistics/proposal.md) · [既有页面适配提案](../adapt-audit-log-page/proposal.md)
