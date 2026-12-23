/* 磐盘 - Rock Slab 类型定义 */

// ============ 枚举 ============

/** 用户角色 */
export const UserRole = {
  ADMIN: 'admin',
  DIRECTOR: 'director',
  MANAGER: 'manager',
  SUPERVISOR: 'supervisor',
  LEADER: 'leader',
  STAFF: 'staff',
} as const
export type UserRoleType = (typeof UserRole)[keyof typeof UserRole]

/** 资产状态 */
export const AssetStatus = {
  IN_STOCK: '在库',
  IN_USE: '使用中',
  UNDER_REPAIR: '维修中',
  SCRAPPED: '报废',
} as const
export type AssetStatusType = (typeof AssetStatus)[keyof typeof AssetStatus]

/** 审批状态 */
export const ApprovalStatus = {
  DRAFT: '草稿',
  PENDING: '待审批',
  APPROVED: '已通过',
  REJECTED: '已驳回',
  WAREHOUSED: '已入库',
} as const
export type ApprovalStatusType = (typeof ApprovalStatus)[keyof typeof ApprovalStatus]

/** 盘点任务状态 */
export const InventoryTaskStatus = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  PENDING_REVIEW: 'pending_review',
  COMPLETED: 'completed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
} as const
export type InventoryTaskStatusType = (typeof InventoryTaskStatus)[keyof typeof InventoryTaskStatus]

/** 盘点结果 */
export const InventoryItemResult = {
  MATCHED: 'matched',
  SURPLUS: 'surplus',
  MISSING: 'missing',
  UNCHECKED: 'unchecked',
} as const
export type InventoryItemResultType = (typeof InventoryItemResult)[keyof typeof InventoryItemResult]

/** 实体状态 */
export const EntityStatus = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
} as const
export type EntityStatusType = (typeof EntityStatus)[keyof typeof EntityStatus]

/** 漏盘规则 */
export const MissedRule = {
  KEEP: 'keep',
  ZERO: 'zero',
} as const
export type MissedRuleType = (typeof MissedRule)[keyof typeof MissedRule]

/** 重复盘点规则 */
export const RepeatRule = {
  LAST: 'last',
  ACCUMULATE: 'accumulate',
} as const
export type RepeatRuleType = (typeof RepeatRule)[keyof typeof RepeatRule]

/** 盘点库别（台账盘目标列；实例盘固定盘在用实例） */
export const StockBin = {
  STOCK: 'stock',
  RECYCLE: 'recycle',
} as const
export type StockBinType = (typeof StockBin)[keyof typeof StockBin]

/** 盘点方式：台账盘（数量）/ 实例盘（部门逐台） */
export const InventoryKind = {
  STOCK: 'stock',
  INSTANCE: 'instance',
} as const
export type InventoryKindType = (typeof InventoryKind)[keyof typeof InventoryKind]

// ============ 数据接口 ============

/** 区域 */
export interface Region {
  id: string
  name: string
  code: string
  manager: string
  status: EntityStatusType
  canManage?: boolean
  createdAt: string
  updatedAt: string
}

/** 分公司（region 为派生只读字段 = team.region） */
export interface Branch {
  id: string
  name: string
  code: string
  region: string
  regionName?: string
  team: string
  teamName?: string
  address: string
  manager?: string
  phone?: string
  status: EntityStatusType
  createdAt: string
  updatedAt: string
}

/** 品目字典（P1：计数字段下线，数量事实唯一存放于台账） */
export interface Category {
  id?: string
  资产类目: string
  物品分类: string
  资产名称: string
  资产编号: string
  规格?: string
  管理方式?: 'quantity' | 'instance' | 'consumable'
  是否租用?: boolean
  默认供应商?: string
  计量单位: string
  警戒线?: number | null
  备注?: string
  /** 有存量（实例档案/台账非零）时管理方式锁定（后端派生只读） */
  managementLocked?: boolean
  createdAt?: string
  updatedAt?: string
}

/** 创建/更新分类的请求体（使用英文字段名） */
export interface CategoryRequest {
  asset_category: string
  item_category: string
  asset_name: string
  asset_code: string
  specification?: string
  management_type?: 'quantity' | 'instance' | 'consumable'
  is_rental?: boolean
  default_supplier?: string
  unit: string
  warning_line?: number | null
  remarks?: string
}


/** 台账行（P1：一行 = 分公司 × 品目，数量四列，品目信息联字典） */
export interface AssetStock {
  id: string
  branch: string
  branchName?: string
  item: string
  资产编号: string
  资产名称?: string
  规格?: string
  资产类目?: string
  物品分类?: string
  计量单位?: string
  管理方式?: 'quantity' | 'instance' | 'consumable'
  在库数量: number
  在用数量: number
  回收库数量: number
  总量?: number
  警戒线?: number | null
  生效警戒线?: number | null
  是否充足?: boolean
  createdAt?: string
  updatedAt?: string
}

/** 台账增量导入差异行 */
export interface LedgerImportDiff {
  行号: number
  分公司: string
  资产编号: string
  资产名称?: string
  现值: number
  导入值: number
  变动量: number
}

/** 台账调整单（P3：编号 + 来源盘点任务；创建即生效） */
export interface LedgerAdjustment {
  id: string
  单据编号: string
  branch: string
  branchName?: string
  item: string
  资产编号: string
  资产名称?: string
  目标列: string
  变动量: number
  事由: string
  经办人?: string | null
  经办人姓名?: string | null
  isInitial?: boolean
  sourceTask?: string | null
  来源任务?: string | null
  createdAt?: string
}

/** 用户 */
export interface User {
  id: string
  phone: string
  name: string
  branch?: string | null
  branchName?: string
  team?: string | null
  teamName?: string
  regionName?: string
  role: UserRoleType
  status: EntityStatusType
  avatar?: string
  systemAvatar?: string
  createdBy?: string
  createdAt: string
  updatedAt: string
}

/** 行政组 */
export interface Team {
  id: string
  name: string
  region: string
  regionName?: string
  leader?: string
  leaderName?: string
  memberCount?: number
  status: EntityStatusType
  canManage?: boolean
  createdAt: string
  updatedAt: string
}

/** 调拨/流转记录：单头 + 明细行（P2 明细行化） */
export type TransferActionType = 'purchase' | 'assign' | 'transfer' | 'recovery'

/** 品目字典摘要（ItemPicker 点选结果；qty 为台账检索时的对应列可用数量） */
export interface ItemSummary {
  id: string
  asset_code: string
  asset_name: string
  specification?: string
  unit?: string
  assetCategory?: string
  itemCategory?: string
  managementType?: string
  qty?: number
}

/** 流转单明细行（品目信息由后端联字典回显） */
export interface TransferLine {
  id: string
  行号: number
  item: string
  itemCode: string
  itemName: string
  itemSpec?: string
  unit?: string
  assetCategory?: string
  itemCategory?: string
  managementType?: 'quantity' | 'instance' | 'consumable'
  数量: number
  本批规格?: string
  /** 行级供应商（采购单：空=继承单头，展示层回退表头值） */
  供应商?: string
  单价?: number | null
  金额?: number | null
  使用人?: string
  department?: string | null
  departmentName?: string
  备注?: string
  存放位置?: string
  /** 行关联实例（实例管理品目）：内部编号列表，可跳转实例生平 */
  instances?: { id: string; code: string; 前编号?: string }[]
  /** 数量管理品目处置来源（仅 recovery+dispose 有效）：stock=在库，in_use=在用 */
  disposeSource?: 'stock' | 'in_use'
}

/** 明细行创建入参（品目为字典 uuid；实例引用为实例 uuid 数组） */
export interface TransferLineInput {
  item: string
  数量: number
  本批规格?: string
  单价?: number | null
  金额?: number | null
  使用人?: string
  department?: string | null
  备注?: string
  存放位置?: string
  instances?: string[]
  dispose_source?: 'stock' | 'in_use'
}

export interface TransferDocument {
  id: string
  单据编号: string
  调拨日期: string
  调出分公司?: string
  调出部门?: string
  调入分公司?: string
  调入部门?: string
  from_branch?: string
  to_branch?: string
  fromBranchName?: string
  toBranchName?: string
  调拨原因?: string
  供应商?: string
  需求部门?: string
  调入负责人?: string
  用途?: string
  回收分类?: string
  回收去向?: 'restock' | 'dispose' | 'recycle_bin'
  领用来源?: 'stock' | 'recycle_bin'
  处置方式?: '出售' | '报废' | '捐赠' | '退租' | ''
  处置金额?: number
  出库日期?: string
  经办人?: string
  备注?: string
  审批状态: ApprovalStatusType
  审批人?: string
  审批时间?: string
  创建人: string
  actionType?: TransferActionType
  /** 调拨单调入方只读（修订 3.1）：transfer 类型 = 范围含调出方；其余类型恒 true/缺省 */
  canOperate?: boolean
  /** 撤回入口显隐（服务端按账号身份判定）：采购单且待审批且当前用户为创建账号 */
  canWithdraw?: boolean
  /** 草稿/驳回后编辑和提交权限，由服务端按账号、状态和可操作范围计算 */
  canEditDraft?: boolean
  canInboundReject?: boolean
  调入方驳回原因?: string
  lines: TransferLine[]
  品项数?: number
  总数量?: number
  createdAt: string
  updatedAt: string
}

/** 兼容别名：既有代码沿用 Transfer 名 */
export type Transfer = TransferDocument

/** 单据摘要：多行单据的首行品目 + 等N项（通知/列表/移动端展示用） */
export function transferDocSummary(doc: TransferDocument): {
  name: string
  code: string
  qty: number
} {
  const lines = doc.lines ?? []
  if (lines.length === 0) return { name: doc.单据编号 || '-', code: '-', qty: 0 }
  const first = lines[0]
  return {
    name: first.itemName + (lines.length > 1 ? ` 等 ${lines.length} 项` : ''),
    code: first.itemCode,
    qty: lines.reduce((sum, line) => sum + (line.数量 || 0), 0),
  }
}

/** 盘点任务 */
export interface InventoryTask {
  id: string
  name: string
  branchId?: string
  branch?: string
  branchName?: string
  categoryId?: string
  stockBin?: StockBinType
  kind?: InventoryKindType
  department?: string
  inventoryKind?: InventoryKindType
  totalCount?: number
  checkedCount?: number
  status: InventoryTaskStatusType
  missedRule: MissedRuleType
  repeatRule: RepeatRuleType
  createdBy: string
  startedAt?: string
  submittedAt?: string
  completedAt?: string
  rejectedAt?: string
  rejectedBy?: string
  rejectReason?: string
  createdAt: string
  updatedAt: string
}

/** 盘点项 */
export interface InventoryItem {
  id: string
  taskId: string
  stockId: string
  assetCode?: string
  assetName?: string
  branchName?: string
  expectedQty: number
  actualQty?: number
  result: InventoryItemResultType
  checkCount: number
  checkedBy?: string
  checkedAt?: string
  remarks?: string
  createdAt: string
  updatedAt: string
}

/** 实例盘项（部门维度逐台核对，一台一行） */
export interface InventoryInstanceItem {
  id: string
  taskId: string
  instance: string
  instanceCode: string
  serialNumber: string
  assetCode: string
  assetName: string
  holder: string
  department: string
  departmentId?: string | null
  result: 'matched' | 'missing' | 'unchecked'
  checkCount: number
  checkedBy?: string
  checkedAt?: string
  remarks?: string
  correctionStatus?: 'none' | 'needs_review' | 'confirmed' | 'applied'
  proposedAssignee?: string
  proposedDepartment?: string | null
  proposedDepartmentName?: string
  assigneeCorrectionReason?: string
  correctionSubmittedByName?: string
  correctionSubmittedAt?: string | null
  assigneeBeforeSnapshot?: string
  departmentBeforeSnapshot?: string
  createdAt: string
  updatedAt: string
}

/** 固定资产实例档案（品目联字典、供应商/采购日期经出生行派生；不含采购单价） */
export interface FixedAsset {
  id: string
  内部编号: string
  序列号: string
  /** 序列号为空 = 待补录 */
  待补录?: boolean
  当前状态: '在库' | '在用' | '回收库' | '退役'
  使用人?: string
  department?: string | null
  departmentName?: string
  branch?: string | null
  branchName?: string
  item: string
  itemCode: string
  itemName: string
  itemSpec?: string
  assetCategory?: string
  itemCategory?: string
  managementType?: 'quantity' | 'instance' | 'consumable'
  入库日期?: string | null
  供应商?: string
  采购日期?: string | null
  备注?: string
  /** 物品图片 URL（未上传为空） */
  图片?: string | null
  /** 列表缩略图 URL；存量图片回填前可能为空 */
  缩略图?: string | null
  isRental?: 'pending' | 'owned' | 'rental'
  isRentalDisplay?: string
  createdAt: string
  updatedAt: string
  /** Backend serializer names retained for endpoints without response key conversion. */
  item_code?: string
  item_name?: string
  item_spec?: string
  branch_name?: string | null
  department_name?: string | null
}

export interface FixedAssetTransferTimelineEvent {
  kind: 'transfer'
  event_id: string
  transferId: string
  单据编号: string
  actionType: string
  日期: string
  时间: string
  行号: number
  品目编号: string
  数量: number
  使用人: string
  部门: string
  本批规格: string
  审批状态: string
  transfer_id?: string
  action_type?: string
}

export interface FixedAssetAssigneeChangeTimelineEvent extends Partial<Omit<FixedAssetTransferTimelineEvent, 'kind' | 'event_id'>> {
  kind: 'assignee_change'
  event_id: string
  时间: string
  旧使用人: string
  新使用人: string
  旧部门: string
  新部门: string
  操作账号: string
  操作人: string
  原因?: string
}

/** 实例生平：采购出生信息、流转行与专用使用人交接事件按时间倒序 */
export interface FixedAssetTimeline {
  instance: FixedAsset
  birth: {
    transferId: string
    单据编号: string
    日期: string
    供应商: string
    采购日期: string
    transfer_id?: string
  } | null
  timeline: (FixedAssetTransferTimelineEvent | FixedAssetAssigneeChangeTimelineEvent)[]
}

/** 盘点记录 */
export interface InventoryCheck {
  id: string
  taskId: string
  itemId: string
  stockId: string
  qty: number
  checkedBy: string
  checkedByName?: string
  checkedAt: string
  device?: string
  assetCode?: string
  assetName?: string
}

// ============ API 信封类型 ============

/** DRF 分页响应 */
export interface PaginatedResponse<T> {
  count: number
  next: string | null
  previous: string | null
  results: T[]
}

/** DRF 错误响应 */
export type ApiError = {
  detail?: string
} & Record<string, string | string[] | undefined>

/** 登录请求 */
export type LoginClientType = 'desktop' | 'mobile'

export interface LoginRequest {
  phone: string
  password: string
  client_type: LoginClientType
  confirm_replace?: boolean
}

/** 登录响应 */
export interface LoginResponse {
  token: string
  expiresAt: string
  clientType: LoginClientType
  user: User
}

// ============ 工具类型 ============

/** 分页参数 */
export interface PaginationParams {
  page?: number
  pageSize?: number
  keyword?: string
  code?: string
}

// ============ 报表类型 ============

/** 报表概览（数量=台账三列时点快照；金额/环比=已生效采购单明细行） */
export interface ReportOverview {
  totalAssets: number
  totalValue: number
  activeRate: number
  growthRate: number
  /** 采购金额月环比（%） */
  valueGrowthRate: number
  /** 在库数量低于生效警戒线的台账行数 */
  lowStockCount: number
}

/** 分公司统计（数量四列 + 采购金额，双口径） */
export interface BranchStat {
  name: string
  branchId?: string
  stock: number
  inUse: number
  recycle: number
  /** 总量 = 三列之和（数量口径值） */
  value: number
  percentage: number
  /** 已生效采购单金额（明细行求和，入库分公司归属） */
  amount: number
  amountPercentage?: number
}

/** 状态统计 */
export interface StatusStat {
  status: string
  count: number
  percentage: number
}

/** 分类统计 */
export interface CategoryStat {
  category: string
  count: number
  percentage: number
}

/** 消耗统计行（部门×品目，按月展开数量；quantities 键=月份 'YYYY-MM'） */
export interface ConsumptionRow {
  department: string
  itemId: string
  code: string
  name: string
  unit: string
  quantities: Record<string, number>
  total: number
}

/** 消耗统计响应（months 为有序月份键，供表头渲染） */
export interface ConsumptionReport {
  months: string[]
  rows: ConsumptionRow[]
  grandTotal: Record<string, number>
}

/** 调拨流水报表行（按明细行展开，字段与后端一一对应） */
export interface TransferReportRow {
  id: string
  date: string
  docNumber?: string | null
  assetCode: string
  assetName: string
  fromBranch?: string | null
  toBranch?: string | null
  quantity: number
  status: string
  actionType: string
  operator?: string
}

/** 盘点进度 */
export interface InventoryProgress {
  totalItems: number
  checkedItems: number
  matchedCount: number
  surplusCount: number
  missingCount: number
  uncheckedCount: number
  matchRate?: number
  surplusRate?: number
  missingRate?: number
}

/** 盘点报告 */
export interface InventoryReport {
  task: InventoryTask
  progress: InventoryProgress
  items: InventoryItem[]
}
