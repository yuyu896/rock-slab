# 生产发布基线（2026-11-04）

本文记录当前生产版本、隔离发布候选、验证结果、数据库变更和部署前置事项。它是发布审阅材料，不代表候选已获准推送或部署。

## 当前基线与候选

| 项目 | 状态 |
|---|---|
| 生产代码基线 | `e19a8e9`（2026-10-29） |
| 候选代码提交 | `16885f3`，已推送到 `main` |
| 发布工作区 | `D:\Project\rock-slab-release-baseline` |
| 发布分支 | `codex/release-baseline-20261104`，本地隔离 worktree；候选提交已推送到 `main` |
| 候选功能 | 对账工作台与范围限制、确认后的权限体系、岗位基线与员工删除规则，以及二维码读取修复 |
| 生产状态 | 未运行数据库迁移、授权迁移、`--apply`、构建、重启或数据修复；仅将已确认与候选 blob 一致的 MPO 文件恢复到生产 `HEAD` 工作区版本，容器源码未挂载，运行服务和数据库未改变 |

候选包含对账提交 `047ff4e`、权限提交 `9a55c12` 和本地发布合并。生产主工作区保留原样；未将其混合改动整体复制到发布候选。实例编号清理测试的预期也已调整为清理后可复用最低空号；该提交仅改测试，不会在部署时运行清理命令或删除生产实例。

## 本地验证

- 后端全量测试：1,252 项通过，10 项跳过。
- 前端全量测试：70 个测试文件、409 项通过。
- 前端生产构建：`npm run build` 通过；Vite 提示少数打包块超过 500 KB，这是体积提示，不影响构建成功。
- `python manage.py check`：通过。
- `python manage.py makemigrations --check --dry-run`：通过，无未生成迁移。
- pytest 测试库完整应用迁移：通过。组织部门合并迁移 `organizations.0009` 已补充盘点迁移前置依赖，保证全新测试库先创建部门外键字段再执行合并。
- 服务器隔离副本已完成候选镜像构建、数据库迁移预演和回填核对；台账一致性无差异（5,839 行 × 3 列及实例镜像）。生产库没有执行候选迁移。
- 候选镜像 `rock-slab-rehearsal:20261104-3cebea1-lockfix` 的 Django system check 通过；容器构建成功，候选迁移在副本上完成约 16 秒。此时未验证正式维护窗口中的实际锁表时长。
- `backend/tests/test_position_baselines.py`：10 项通过；Django system check 通过。岗位基线应用接口在 PostgreSQL 副本中验证成功，具体结果见下文。

## 生产数据库迁移

截至本次基线记录，生产已应用迁移为：`organizations.0010`、`assets.0032`、`transfers.0031`、`inventories.0008`、`permissions.0004`、`reconciliation.0001`。候选新增的数据库迁移及影响如下：

| 迁移 | 影响 |
|---|---|
| `reconciliation.0002` | 增加上传版本汇总 JSON，并从已有对账明细计算行数、差异数、金额和分公司汇总。 |
| `reconciliation.0003` | 增加创建、上传、处理、结案和归档人员姓名快照；回填现有姓名；将相关员工外键改为可空，供员工硬删除后保留历史。 |
| `assets.0033` | 增加台账调整经办人姓名快照并回填；调整实例供应商和序列号字段索引/长度；增加规范化序列号表达式索引。 |
| `inventories.0009` | 增加盘点任务、盘点流水的创建人、驳回人和盘点人姓名快照，并从现有关联账号回填。 |
| `permissions.0005` | 更新权限码目录字段选项，新增岗位基线、基线状态和个人权限调整表；不会自动转换现有账号的旧权限码。 |
| `transfers.0032` | 调整流转明细供应商字段长度和索引。 |
| `organizations.0009` | 仅补迁移依赖，不改变迁移的数据或结构操作。生产已应用到 `organizations.0010`；该修复用于保证新建数据库的正确执行顺序。 |

对账汇总、姓名快照是由现有数据派生的新列。回滚迁移会丢弃这些列及其回填值；不能把代码回滚当作数据库回滚。以部署前完整备份作为数据库恢复依据，并在服务器预演迁移时间和锁表影响。

## 数据迁移预演与已确认的处理规则

演练副本位于服务器隔离数据库 `rock_slab_rehearsal_20261104`；快照、逐账号预览和完整授权状态保存在 root-only 目录 `/root/rock-slab-rehearsal-20261104/`。这些文件包含个人信息，不应复制到普通日志或聊天中。所有下列 `--apply` 模拟均只作用于该副本。

权限预览和副本模拟结果：

- 旧权限预览覆盖 131 个账号。260 条旧授权可自动映射；另有 422 条被预览标记为人工核对，其中 401 条完全无法映射，21 条只有部分映射。各类旧授权的处理规则现已逐项确认。
- 完全无法映射的 `approve_transfer`、`manage_assets`、`manage_instances`、`dispose_assets` 均保留为不生效旧码；对应业务操作仅由已确认的岗位基线提供。部分映射的 `approve_inventory` 和 `manage_organizations` 也不超出岗位基线，且不会授予“编辑部门字典”。生产迁移时旧码记录继续保留，目录外权限码不会通过当前 `User.can()` 检查。
- 已确认：4 条旧 `manage_organizations` 授权不自动授予“编辑部门字典”。这 4 个账号均为大区负责人；其岗位基线包含部门查看及组织节点管理，旧授权映射不增加部门编辑权限。
- 已确认：17 条旧 `approve_transfer` 不额外扩展审批权限。持有人按岗位基线获得模块级审批权限，并按当前数据范围审批；旧通用审批码保留为不生效记录。
- 已确认：128 条旧 `manage_assets` 不额外映射为“导入资产台账”或“调整资产台账”；持有人按已确认的岗位基线获得盘点和流转单编辑权限，旧码不再授予额外台账写权限。
- 已确认：128 条旧 `manage_instances` 不额外扩展实例权限；持有人按已确认的岗位基线获得实例查看、编辑和更换使用人权限，旧码保留为不生效记录。
- 已确认：128 条旧 `dispose_assets` 不额外转换为回收审批或直接处置权限；回收单操作及审批范围按各岗位基线执行，旧码保留为不生效记录。
- 已确认：17 条旧 `approve_inventory` 不额外扩展盘点审批权限；大区负责人和行政组长按岗位基线获得“查看盘点任务”和“审批盘点任务”，分公司行政不获得审批权限。旧码的迁移映射不超出该岗位基线。
- 预览列出 127 条来源不明的数据范围记录。已确认保留其中 11 条与当前组织任命一致的记录，重置其余 116 条不匹配记录（包含 2 条全组织范围）。副本按此规则核对后删除 116 条、保留 11 条，分组数量验证通过。
- 岗位基线预览覆盖 128 名在职员工，将增加 3,849 项权限、删除 0 项；无停用员工需要处理。使用实际管理员确认接口在副本中应用后，接口返回成功，重新预览显示基线已生效。后续调整数据范围没有改变岗位权限结果。
- 退役岗位只读预览为 0 名 `supervisor` 或 `staff` 在职账号；本轮无需运行 `migrate_positions --apply`。
- 旧权限、组织范围和岗位基线数据变更不由 schema migration 或 `deploy.sh` 自动完成，生产库尚未执行这些操作。

已完成事项：99 个品目转为消耗品已完成，不属于本次发布待办；本次部署不得重复执行 `migrate_consumables --apply`。

注意：候选版 `check_seed_grants` 只报告账号、授权和范围数量，即使普通账号没有显式授权也会通过；不能把部署脚本该步骤通过当作岗位基线已补齐。

生产仍运行 `e19a8e9`，健康接口返回 `200`，`main` 已包含候选代码提交 `16885f3`。旧生产代码的 `migrate --plan` 无待执行迁移；候选代码针对生产数据库有 6 项迁移待执行：`transfers.0032`、`assets.0033`、`inventories.0009`、`permissions.0005`、`reconciliation.0002` 和 `reconciliation.0003`；`organizations.0009` 已在生产迁移记录中。候选迁移预演已在数据库副本完成。生产 MPO 文件原本相对 `HEAD` 有未提交修改，但其 blob 与候选提交 `a27bd13` 完全一致；已只恢复该文件到生产 `HEAD`，容器不挂载源码，因此运行服务未改变。当前保留 `migration-reports/` 下两份未跟踪 XLSX 和 `nginx/rock-slab.conf`，均不在候选 Git 树中且未清理或覆盖。实际 Nginx 容器挂载的是仓库外 `/root/nginx.conf`；仓库内未跟踪的 `nginx/rock-slab.conf` 是另一文件，不应当作活动配置覆盖。

岗位基线确认接口曾在 PostgreSQL 副本中因锁定带可空分公司关联的员工查询失败。候选已改为只锁定员工表（`select_for_update(of=('self',))`），重建隔离镜像后，副本中的 128 人基线应用成功，相关 10 项测试和 Django system check 通过。

## 发布与回滚顺序

1. 候选已推送到 `main`。正式执行前重新生成权限迁移计划和授权快照，避免计划生成后生产授权或组织数据发生变化；计划与快照保存在 root-only 目录。
2. 维护窗口开始时创建即时数据库备份。生产 MPO 文件拉取阻塞已清除；保留两项不在候选树中的未跟踪内容，不运行 `git clean`。
3. 现有 `deploy.sh` 只执行 schema migration、种子检查、台账检查、构建和重启，不会迁移旧权限/数据范围或应用岗位基线。需在对外开放前按已确认顺序执行 schema migration、旧权限与数据范围迁移、岗位基线应用，再进行台账一致性检查、静态资源/前端构建、服务重启和健康检查；维护拦截方式须与生产 Nginx 配置协调。
4. 部署后核验员工实际权限勾选、数据范围、草稿隔离、审批范围、对账、审计和历史归还只读链路。

### 维护窗口操作清单

1. 先在活动 Nginx 配置 `/root/nginx.conf` 对 `qhpanpan.top` 启用临时维护门禁，只允许负责部署的管理员来源 IP 访问，其余请求返回维护响应；运行 `nginx -t` 通过后再 reload。不要改写仓库内未跟踪的 `nginx/rock-slab.conf`。
2. 备份生产数据库，确认生产分支仍为 `e19a8e9`、远端候选为 `16885f3`，执行拉取和构建。服务器上只保留 `migration-reports/` 和 `nginx/rock-slab.conf` 两项未跟踪状态；不要运行 `git clean`。
3. 执行候选 schema migration。随后用 `migrate_granular_permissions` 在 `/root` 权限为 `700` 的新目录中生成最新计划和发布前授权快照；文件含员工信息，不得写到标准输出或普通日志。目录名每次使用新的维护窗口时间：

   ```bash
   umask 077
   RELEASE_MIGRATION_DIR="/root/rock-slab-release-YYYYMMDD-HHMM"
   install -d -m 700 "$RELEASE_MIGRATION_DIR"
   docker compose run --rm backend python manage.py migrate_granular_permissions \
     --output "$RELEASE_MIGRATION_DIR/permission-plan.json" \
     --snapshot-output "$RELEASE_MIGRATION_DIR/authorization-before.json"
   ```

   核对账号、旧权限映射及数据范围数量符合已确认决策。预览中如不是保留 11 条匹配范围、删除 116 条不匹配范围，或其他映射数量有变化，暂停并重新核对。
4. 确认计划后用该计划的 `plan_id`、系统管理员 `actor_id` 和新快照路径执行。对计划里的每条保留范围重复传入 `--preserve-scope-id`，对每条删除范围重复传入 `--drop-scope-id`：

   ```bash
   docker compose run --rm backend python manage.py migrate_granular_permissions \
     --apply \
     --plan "$RELEASE_MIGRATION_DIR/permission-plan.json" \
     --confirm "<预览输出的 plan_id>" \
     --snapshot "$RELEASE_MIGRATION_DIR/authorization-after.json" \
     --actor-id "<系统管理员 UUID>" \
     --accept-unmapped \
     --preserve-scope-id "<匹配的范围记录 ID>" \
     --drop-scope-id "<不匹配的范围记录 ID>"
   ```

   示例中的范围参数需按新预览逐条添加；不得复用旧预演的 ID。命令会检查计划摘要与当前数据库一致；若检查失败，重新生成计划，不得绕过校验。
5. 在维护门禁仍开启时，用系统管理员进入“权限分配”页，预览并应用岗位基线；确认预览人数和新增/删除数量符合生产当时的在职员工情况。应用后重新预览，确保基线无待应用差异。
6. 确认台账一致性、授权迁移和岗位基线结果后，完成静态资源/前端构建、服务重启和健康检查；最后移除活动 Nginx 配置中的临时门禁，先 `nginx -t` 再 reload。

现有 `deploy.sh` 不会执行第 3 至第 5 步，所以不能在没有该维护门禁和人工核对的情况下单独运行整套部署。

`deploy.sh` 会打印代码回滚和完整数据库恢复命令。代码回滚不会撤销 schema migration，也不会自动恢复权限授权。若需要完整恢复，必须停后端后恢复部署前数据库备份；恢复会丢弃备份之后产生的全部数据库写入，须安排好停写窗口。权限快照只覆盖授权与数据范围，不能替代数据库备份。

## 仍未完成的发布门槛

- 候选 `16885f3` 已推送到 `main`；生产仍运行 `e19a8e9`，尚未部署，数据库和授权数据均未迁移。
- 生产拉取阻塞已清除；下一步需安排维护窗口，重新生成并核对生产授权迁移计划，执行 6 项候选 schema migration、已确认的旧权限/数据范围迁移和岗位基线应用，再完成业务验证。
# 当前候选复核（2026-12-11）

本节是本次只读生产核验和本地候选检查的最新状态。下方 2026-11-04 记录保留作历史，不作为当前生产版本、迁移状态或授权操作计划。

| 项目 | 已核实状态 |
|---|---|
| 生产代码 | `main` / `f5bd1365dae86b2c56f4af76e9e1c951f0a5c109`；与本地 `HEAD`、`origin/main` 相同 |
| 生产工作树 | 保留两项未跟踪文件：`delete_instances_prod.py`、`nginx/rock-slab.conf`；不得用 `git clean` 清理 |
| 数据库迁移 | 全部已应用，包括 `reconciliation.0005-.0006`、`assets.0035`、`transfers.0034`、`permissions.0005`、`inventories.0009`；生产 `migrate --plan` 无待执行项 |
| 本地候选迁移 | 当前改动没有模型或迁移文件；`makemigrations --check --dry-run` 输出 `No changes detected` |
| 线上检查 | 公网 HTTPS `/api/health/` 返回 200，HTTP 入口返回 301 到 HTTPS；当前生产账本检查为零差异，6250 行 × 3 列、6598 笔生效单据 |
| Django 部署检查 | 生产 `check --deploy` 报 `security.W008` 和 `security.W009`。W008 候选修正启用 Django HTTPS 重定向并为本机探针传递 HTTPS 协议头；上线前还必须将生产 `.env` 设为 `SECURE_SSL_REDIRECT=True`，并修正内层 Nginx 的协议头透传。W009 按用户指示暂不处理，本次没有读取或输出密钥内容 |
| 备份 | `/root/backups/rock_slab_20261211_030701.sql.gz` 存在，`gzip -t` 通过；正式发布时仍须由部署流程创建新的部署前备份 |
| 权限基线 | 生产基线为 `v1`，130 名在职非管理员均有基线分配；只读权限预览仍报告 44 条来源未分类的数据范围记录。当前候选不执行授权或数据范围变更 |
| 维护窗口 | 项目资料中未见已安排的时间；本次没有连接日历，无法核实外部安排 |

生产权限预览另有 32 条与当前组织任命相符的范围记录。来源未分类的记录需要逐项审阅后，才能决定是否保留或删除。不得把该审阅并入普通代码部署，也不得重复应用岗位基线。

`reconciliation.0005` 已在生产删除对账差异历史表和对应历史字段；`0006` 已完成账期回填并切换唯一约束。这些操作不是本次待执行迁移，数据影响属于当前生产历史。生产也没有旧 `return` 流转记录。本地候选恢复了旧归还 URL 的明确 410 响应，以及内部历史台账重放和报表列；创建端仍无可用归还入口，动作值仍未加入当前模型 choices。

原应用候选的 87 个文件已包含在 `edc9ad4`，全量测试修正已由 `337441e` 推送到 `origin/main`。W008 代码修正与导入指纹测试稳定化已由 `0d29293` 推送到 `origin/main`。应用源码依赖已在原提交中完整纳入，包括 `backend/apps/audit/catalog.py`、`backend/apps/audit/snapshots.py`、`frontend/src/components/AuditLogDetailDrawer.vue` 和 `frontend/src/utils/auditLogFilters.ts`。`frontend-audit-dist/` 是此前检查产生的 140 个构建文件，已通过本地 `.git/info/exclude` 排除，目录仍留在磁盘；不要把它加入提交或部署包。设计原型 `docs/prototypes/supplier-reconciliation-fees/` 已在原应用提交中作为文档保存，不属于运行时资源。

本地数据库、媒体文件和 `frontend/dist` 是忽略文件，不得通过整目录压缩上传。发布使用 Git 候选和服务器构建流程，避免把本地数据带到生产。

账本检查器当前候选已修正为读取 `categories` 当前迁移记录和 `assets` 历史迁移记录，并按领用审批时间重算。生产只读聚合显示迁移批次含 99 个品目、当前来源 1 条、旧来源 0 条；424 条有效领用明细中 222 条审批时间早于切换时间、202 条晚于切换时间，没有缺失或早于建单时间的审批时间。若记录冲突或审批时间缺失导致重算结果不确定，检查器会列出待核实明细并以退出码 1 阻止部署。已将审核过的检查器源码经标准输入送入生产容器执行，只读核验返回退出码 0、6250 行无差异、6599 笔生效单据；没有写入数据库或落盘源码。开发机没有 Docker，仍未完成隔离 PostgreSQL 数据库演练。

全量测试夹具和契约已按当前实现更新。当前前端全量测试 510 项全部通过，后端全量测试 1354 项通过、10 项跳过。后端 pytest 仍有两条非失败警告，分别是 `pytest.ini` 中未知 `override_ini` 配置项，以及一个历史测试使用 naive datetime。前端生产构建、Django `check`、迁移检查和先前的 `compileall` 通过。生产 `migrate --plan` 已确认无迁移。线上 HTTP 入口由公网 Nginx 跳转 HTTPS，但内层 Nginx 当前将 `X-Forwarded-Proto` 覆盖为 `http`，因此不能在修正该项前开启 Django HTTPS 重定向。当前工作区已准备 W008 代码修正，尚未提交或部署。W009 是独立的密钥强度问题，按用户指示暂不处理。

**当前部署准备仍有事项待办。** 全量测试修正 `337441e` 和 W008 代码修正 `0d29293` 已推送到 `origin/main`。生产内层 Nginx 和 `.env` 尚未更改，线上 W008 仍待应用配置修正。维护窗口尚未安排。W009 按用户指示暂不处理。开发机没有 Docker/PostgreSQL 客户端，因此没有隔离 PostgreSQL 环境；候选无新增迁移，更新后的账本检查器已在生产 PostgreSQL 上只读通过。

# 生产发布基线历史记录（2026-11-04）
