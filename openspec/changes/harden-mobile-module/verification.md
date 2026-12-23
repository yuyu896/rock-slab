# 实施验证记录

## 自动化与构建

- `npm test -- --reporter=dot` 通过，79 个测试文件共 544 项全部通过。
- `npm run build` 通过，包含 TypeScript 检查。主入口 JS 约 91.66 KB，入口 HTML 只预加载 Vue vendor，不再预加载桌面 Element Plus。
- 移动页面从 Element Plus message 和 message-box 子路径导入反馈功能。桌面组件插件由解析后的路由在渲染前按需安装。移动首屏不请求约 760 KB 的桌面组件插件，也不请求 `xlsx` 或 `exceljs`。生产构建仍会为桌面 Excel 和 Element Plus 输出大于 500 KB 的独立懒加载 chunk，这是现存构建警告。
- `pytest -q backend/tests/test_inventories.py backend/tests/test_inventory_concurrency.py` 通过，49 项全部通过。pytest 报告既有的未知 `override_ini` 配置警告和分页 QuerySet 未排序警告。
- `npm audit --registry=https://registry.npmjs.org --omit=dev` 通过，生产依赖漏洞为 0。`xlsx` 使用 SheetJS 官方 0.20.3 tarball，ExcelJS 相关 `unzipper` 与 `uuid` 分别固定到 0.12.5 与 11.1.1。
- `openspec validate harden-mobile-module --type change --no-interactive` 通过，`git diff --check` 通过。

## 浏览器验证

- 使用本机 Chromium 在 320 × 780 视口打开移动调拨表单。文档和 body 宽度均为 320px，没有越界元素。备注输入 300 字符后仍可换行，textarea 的 scrollWidth 与 clientWidth 均为 286px。
- 固定提交栏底边与移动导航顶边均为 716px，没有横向溢出。浏览器环境未模拟 iPhone Home Indicator，因此真实 safe-area 遮挡仍待设备验证。
- 通过本地静态 SPA 测试服务器直接打开 `/mobile/submit/transfer`，页面正常加载。权限受限的合成用户直接打开 `/mobile/scan` 后按既有权限回退到 `/assets/summary`，桌面 Element Plus 组件正确初始化，台账页正常渲染。
- 无凭证直接打开 `/mobile/scan` 后跳转到 `/login?redirect=/mobile/scan`。本地构建的入口和登录页面哈希资源均返回 HTTP 200。既有路由测试覆盖权限拒绝与旧扫码链接，API 错误测试覆盖网络断开、超时、服务端错误和无权限响应。
- 移动调拨页面网络请求没有包含桌面 Element Plus 插件大 chunk、ExcelJS 或 xlsx。浏览器使用本地合成认证与 API 响应，没有连接生产环境，也没有执行业务写入。

## 末轮移动质量复核

| 维度 | 评分 | 复核结果 |
|---|---:|---|
| 可访问性 | 3/4 | 表单标签、必填状态、导航名称、当前导航项和密码弹窗焦点行为有组件测试 |
| 移动性能 | 4/4 | 入口不预加载桌面 UI，移动路由未请求 Excel 依赖或桌面组件插件大 chunk |
| 响应式布局 | 3/4 | Chromium 320px 表单无横向溢出，真实 iOS 安全区与 Android 设备仍待检查 |
| 主题一致性 | 3/4 | 保持现有蓝白品牌色与设计 token，未引入新的 UI 框架 |
| 反模式检查 | 4/4 | 移动页面保留现有高效、清晰、偏工具性的界面层级 |
| **合计** | **17/20** | **P1 缺陷为 0** |

尚未完成 Android Chrome、iPhone Safari 的扫码相机、手动输入、盘点、登录回跳和安装提示验收，也尚未在预发布环境验证直接刷新、静态资源哈希、旧链接和实际 API 错误行为。对应任务保持未完成。

## 发布回滚与兼容字段记录

- 本变更尚未发布。发布前端资源时，应先在发布目录保存当前 `dist` 快照和当前 `index.html` 的 SHA-256，再上传新哈希资源，保留旧哈希文件，最后原子替换 `index.html`。出现问题时恢复此前保存的 `index.html`，旧哈希资源在确认回滚后再按既有清理流程处理。
- 已有生产发布记录中的前端回滚锚点是 `RELEASE_BASELINE.md` 记载的 2026-12-18 `previous-index.html`，SHA-256 为 `ec6d6306b2a8f1763049a619308326b329899c0ca54eda60e443882a07d30e4e`。这是历史基线，实际发布前仍须核验当前入口并建立本次发布自己的快照。
- 后端新增盘点展示字段 `branch_name`、`total_count`、`checked_count` 作为兼容性扩展，既有字段和写入权限不变。旧字段不得随本次改动删除，后续如需退役，应先确认旧客户端已停止使用并另立变更。
- 本轮未执行部署、数据库迁移或业务数据写入。预发布刷新回退和实际发布快照仍待环境验收。

依赖来源为 [SheetJS 官方安装说明](https://docs.sheetjs.com/docs/getting-started/installation/frameworks/)、[unzipper 安全公告](https://github.com/advisories/GHSA-2756-j7rr-9464) 和 [uuid 安全公告](https://github.com/advisories/GHSA-w5hq-g745-h8pq)。
