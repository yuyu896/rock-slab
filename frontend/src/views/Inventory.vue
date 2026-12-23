<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useQueryFilters } from '@/composables/useQueryFilters'
import { useRouter } from 'vue-router'
import { useInventoryStore } from '@/store/inventory'
import {
  getInventoryTasks,
  startInventory as startInventoryApi,
  cancelInventory,
  approveInventory,
  rejectInventory,
  recountInventory,
  getInventoryReport,
  getInventoryChecks,
  exportInventoryReport,
  submitInventory,
  downloadInventoryTemplate,
  importInventoryResult,
  checkInventoryInstance,
} from '@/api/inventories'
import { getBranches } from '@/api/branches'
import { getCategories } from '@/api/categories'
import { handleApiError } from '@/utils/request'
import { usePermission } from '@/hooks/usePermission'
import {
  MISSED_RULE_LABELS, REPEAT_RULE_LABELS, INVENTORY_RESULT_MAP,
  INSTANCE_RESULT_MAP, STOCK_BIN_LABELS, INVENTORY_KIND_LABELS,
} from '@/constants'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { MissedRuleType, RepeatRuleType } from '@/types'

import InventoryTaskList from './inventory/InventoryTaskList.vue'
import InventoryCheckPanel from './inventory/InventoryCheckPanel.vue'
import InventoryReport from './inventory/InventoryReport.vue'
import ApprovePreviewDialog from './inventory/ApprovePreviewDialog.vue'

const inventoryStore = useInventoryStore()
const router = useRouter()
const { can } = usePermission()
const inventoryTaskAccessOperations = [
  'view_inventory', 'edit_inventory', 'review_inventory',
]
const importOnly = computed(() => false)
const canViewOrganizations = computed(() => can('view_organizations'))
const canViewCategories = computed(() => can('view_categories'))

// 当前视图状态
const currentView = ref<'list' | 'detail' | 'scanning'>('list')

// 加载状态
const loading = ref(false)

// 盘点任务列表
const inventoryTasks = ref<any[]>([])

// 分页
const pagination = ref({ page: 1, pageSize: 50, total: 0 })

// 当前选中的任务
const selectedTask = ref<any>(null)

// 全局状态统计
const statusStats = ref({ pending: 0, inProgress: 0, pendingReview: 0 })

// 报告弹窗
const reportVisible = ref(false)
const reportRef = ref<InstanceType<typeof InventoryReport> | null>(null)

// 筛选条件
const filters = ref({ status: '', branch: [] as string[], keyword: '' })
// 筛选与页码持久化到路由 query（详情页往返保留；恢复须先于下方 fetch-watch）
useQueryFilters(filters, pagination, { arrayKeys: ['branch'] })

// 分公司选项
const branchOptions = ref<{ value: string; label: string }[]>([])

// 获取规则标签
const getMissedRuleLabel = (rule: string) => MISSED_RULE_LABELS[rule as MissedRuleType] || '-'
const getRepeatRuleLabel = (rule: string) => REPEAT_RULE_LABELS[rule as RepeatRuleType] || '-'
const getResultLabel = (result: string) => INVENTORY_RESULT_MAP[result as keyof typeof INVENTORY_RESULT_MAP] ?? result
const getInstanceResultLabel = (result: string) =>
  (result === 'missing' ? `${INSTANCE_RESULT_MAP[result]}（待跟进）` : INSTANCE_RESULT_MAP[result]) ?? result

const isInstanceTask = (task: any) => task?.inventoryKind === 'instance'
const isTaskInProgress = (task: any) => task?.status === 'in_progress'
const stockBinLabel = (task: any) => STOCK_BIN_LABELS[(task?.stockBin ?? 'stock') as keyof typeof STOCK_BIN_LABELS] || '在库'

// ========== 实例盘：按使用人分组逐台核对 ==========
const instanceBusyId = ref('')
const instanceScanInput = ref('')

const holderGroups = computed(() => {
  if (!selectedTask.value || !isInstanceTask(selectedTask.value)) return []
  const groups = new Map<string, any[]>()
  for (const item of detailItems.value) {
    const key = item.holder || '（未填使用人）'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(item)
  }
  return [...groups.entries()].map(([holder, items]) => ({ holder, items }))
})

const markInstance = async (item: any, found: boolean) => {
  if (!can('edit_inventory') || !selectedTask.value || instanceBusyId.value) return
  instanceBusyId.value = item.id
  try {
    const { data } = await checkInventoryInstance(selectedTask.value.id, {
      instanceId: item.instance, found,
    })
    const idx = detailItems.value.findIndex((x: any) => x.id === item.id)
    if (idx >= 0) detailItems.value[idx] = data
    // 本地同步进度统计
    const checked = detailItems.value.filter((x: any) => x.result === 'matched' || x.result === 'missing').length
    const missing = detailItems.value.filter((x: any) => x.result === 'missing').length
    selectedTask.value.checkedItems = checked
    selectedTask.value.missingCount = missing
    selectedTask.value.progress = detailItems.value.length
      ? Math.round(checked / detailItems.value.length * 100) : 0
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    instanceBusyId.value = ''
  }
}

/** 扫码/输入内部编号（或序列号）快速定位并打钩 */
const submitInstanceScan = async () => {
  const code = instanceScanInput.value.trim()
  if (!code || !selectedTask.value) return
  const target = detailItems.value.find((x: any) =>
    x.instanceCode === code || (x.serialNumber && x.serialNumber === code))
  if (!target) {
    ElMessage.warning(`清单中未找到「${code}」（按内部编号或序列号精确匹配）`)
    return
  }
  if (target.result === 'matched') {
    ElMessage.info(`「${code}」已核对过`)
    instanceScanInput.value = ''
    return
  }
  await markInstance(target, true)
  instanceScanInput.value = ''
}

// 明细差异：文本与着色（盘盈绿 / 盘亏红，沿用报告弹窗口径）
const diffText = (item: any) => {
  if (item.actualQty == null) return '-'
  const diff = item.actualQty - item.expectedQty
  return (diff > 0 ? '+' : '') + diff
}
const diffStyle = (item: any) => {
  if (item.actualQty == null) return ''
  const diff = item.actualQty - item.expectedQty
  if (diff > 0) return 'var(--color-success)'
  if (diff < 0) return 'var(--color-danger)'
  return ''
}

// 从扫码视图提交审批
const submitFromScan = async (task: any) => {
  if (!can('edit_inventory')) return
  try {
    await ElMessageBox.confirm('确定要提交审批吗？提交后将无法继续盘点。', '提交确认', {
      confirmButtonText: '提交', cancelButtonText: '取消', type: 'warning',
    })
    await submitInventory(task.id)
    ElMessage.success('已提交审核')
    backToList()
    await fetchTasks()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(handleApiError(error))
    }
  }
}

// 获取任务列表
async function fetchTasks() {
  loading.value = true
  try {
    const { data } = await getInventoryTasks({
      page: pagination.value.page,
      pageSize: pagination.value.pageSize,
      status: importOnly.value ? 'in_progress' : filters.value.status || undefined,
      branchId: !importOnly.value && canViewOrganizations.value && filters.value.branch.length ? filters.value.branch.join(',') : undefined,
    })
    inventoryTasks.value = data.results
    pagination.value.total = data.count
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    loading.value = false
  }
}

// 获取分公司选项
async function fetchBranches() {
  if (importOnly.value || !canViewOrganizations.value) return
  try {
    const { data } = await getBranches()
    branchOptions.value = data.map(b => ({ value: b.id, label: b.name }))
  } catch (error) {
    console.error('Failed to fetch branches:', error)
  }
}

// 获取资产类目选项
const categoryOptions = ref<{ value: string; label: string }[]>([])
async function fetchCategories() {
  if (importOnly.value || !canViewCategories.value) return
  try {
    const { data } = await getCategories({ pageSize: 500 })
    const categories = (data.results || []) as any[]
    categoryOptions.value = categories.map(c => ({
      value: c.id,
      label: `${c['资产类目']} - ${c['物品分类']}${c['资产名称'] ? ' - ' + c['资产名称'] : ''}`,
    }))
  } catch (error) {
    console.error('Failed to fetch categories:', error)
  }
}

// 获取全局状态统计
async function fetchStatusStats() {
  if (importOnly.value) return
  try {
    const [pendingRes, inProgressRes, pendingReviewRes] = await Promise.all([
      getInventoryTasks({ status: 'pending', pageSize: 1 }),
      getInventoryTasks({ status: 'in_progress', pageSize: 1 }),
      getInventoryTasks({ status: 'pending_review', pageSize: 1 }),
    ])
    statusStats.value = {
      pending: pendingRes.data.count,
      inProgress: inProgressRes.data.count,
      pendingReview: pendingReviewRes.data.count,
    }
  } catch { /* ignore */ }
}

// 查看任务详情（report 一次取全：进度 + 物品明细）
const detailItems = ref<any[]>([])

const viewTask = async (task: any) => {
  const enriched = { ...task }
  detailItems.value = []
  try {
    const { data: report } = await getInventoryReport(task.id)
    const progress = report.progress ?? {}
    enriched.totalItems = progress.totalItems
    enriched.checkedItems = progress.checkedItems
    enriched.surplusCount = progress.surplusCount
    enriched.missingCount = progress.missingCount
    enriched.uncheckedCount = progress.uncheckedCount
    enriched.progress = progress.totalItems ? Math.round(progress.checkedItems / progress.totalItems * 100) : 0
    detailItems.value = report.items ?? []
  } catch { /* ignore */ }
  const branchOpt = branchOptions.value.find(b => b.value === task.branch)
  enriched.branchName = branchOpt?.label || task.branch || '全部分公司'
  enriched.creatorName = task.created_by_name || task.createdBy || '-'
  selectedTask.value = enriched
  currentView.value = 'detail'
  checkPersonFilter.value = ''
  checkPage.value = 1
  personOptions.value = []
  fetchChecks(task.id)
}

// ========== 盘点流水（按人查看） ==========
const checkList = ref<any[]>([])
const checkTotal = ref(0)
const checkPage = ref(1)
const checkPageSize = 100
const checkLoading = ref(false)
const checkPersonFilter = ref('')
const personOptions = ref<{ value: string; label: string }[]>([])

const checkTotalPages = computed(() => Math.max(1, Math.ceil(checkTotal.value / checkPageSize)))

async function fetchChecks(taskId: string) {
  checkLoading.value = true
  try {
    const { data } = await getInventoryChecks(taskId, {
      page: checkPage.value,
      pageSize: checkPageSize,
      checkedBy: checkPersonFilter.value || undefined,
    })
    checkList.value = data.results
    checkTotal.value = data.count
    for (const record of data.results) {
      if (record.checkedBy && !personOptions.value.some(p => p.value === record.checkedBy)) {
        personOptions.value.push({ value: record.checkedBy, label: record.checkedByName || record.checkedBy })
      }
    }
  } catch { /* ignore */ } finally {
    checkLoading.value = false
  }
}

const onCheckPersonChange = () => {
  checkPage.value = 1
  if (selectedTask.value) fetchChecks(selectedTask.value.id)
}

const changeCheckPage = (delta: number) => {
  const next = checkPage.value + delta
  if (next < 1 || next > checkTotalPages.value) return
  checkPage.value = next
  if (selectedTask.value) fetchChecks(selectedTask.value.id)
}

const formatCheckTime = (value: string) => value ? value.slice(0, 16).replace('T', ' ') : '-'

// ========== 导出报告 ==========
const exportingReport = ref(false)
const exportReportAction = async (task: any) => {
  if (!can('view_inventory')) return
  exportingReport.value = true
  try {
    const { data } = await exportInventoryReport(task.id)
    const url = window.URL.createObjectURL(new Blob([data as any]))
    const link = document.createElement('a')
    link.href = url
    link.download = `盘点报告_${task.name}.xlsx`
    link.click()
    window.URL.revokeObjectURL(url)
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    exportingReport.value = false
  }
}

// 开始盘点
const startInventory = async (task: any) => {
  if (!can('edit_inventory')) return
  try {
    await startInventoryApi(task.id)
    ElMessage.success('盘点已开始')
    router.push(`/mobile/scan/${task.id}`)
  } catch (error) {
    ElMessage.error(handleApiError(error))
  }
}

// 返回列表
const backToList = () => {
  currentView.value = 'list'
  selectedTask.value = null
}

// ========== 删除盘点任务 ==========
const deleteTask = async (task: any) => {
  if (!can('edit_inventory')) return
  try {
    await ElMessageBox.confirm(
      `确定要删除盘点任务「${task.name}」吗？此操作不可撤销。`,
      '删除确认',
      { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' }
    )
    await inventoryStore.deleteTask(task.id)
    ElMessage.success('任务已删除')
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(handleApiError(error))
    }
  }
}

// ========== 作废盘点任务 ==========
const cancelTask = async (task: any) => {
  if (!can('edit_inventory')) return
  try {
    await ElMessageBox.confirm(
      `确定要作废盘点任务「${task.name}」吗？此操作不可撤销。`,
      '作废确认',
      { confirmButtonText: '作废', cancelButtonText: '取消', type: 'warning' }
    )
    await cancelInventory(task.id)
    ElMessage.success('任务已作废')
    await fetchTasks()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(handleApiError(error))
    }
  }
}

// ========== 审批通过（先弹差异预览：将生成 N 条调整单修正台账） ==========
const approvePreviewVisible = ref(false)
const approvePreviewTask = ref<any>(null)
const approvePreviewRef = ref<InstanceType<typeof ApprovePreviewDialog> | null>(null)

const approveTask = (task: any) => {
  if (!can('review_inventory')) return
  approvePreviewTask.value = task
  approvePreviewVisible.value = true
}

const confirmApprove = async () => {
  const task = approvePreviewTask.value
  if (!can('review_inventory') || !task) return
  try {
    await approveInventory(task.id)
    ElMessage.success(task.inventoryKind === 'instance'
      ? '审批已通过，盘点任务及已确认实例更正已生效'
      : '审批已通过，差异已生成调整单入账')
    approvePreviewVisible.value = false
    await fetchTasks()
  } catch (error) {
    approvePreviewRef.value?.done()
    ElMessage.error(`审批未完成，盘点任务和关联更正均未生效：${handleApiError(error)}`)
  }
}

// ========== 驳回 ==========
const rejectTask = async (task: any) => {
  if (!can('review_inventory')) return
  try {
    const { value: reason } = await ElMessageBox.prompt(
      `请输入驳回「${task.name}」的原因：`,
      '驳回审批',
      {
        confirmButtonText: '驳回',
        cancelButtonText: '取消',
        type: 'warning',
        inputValidator: (val: string | null) => (val && val.trim() ? true : '请输入驳回原因'),
      }
    )
    await rejectInventory(task.id, { reason })
    ElMessage.success('已驳回')
    await fetchTasks()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(handleApiError(error))
    }
  }
}

// ========== 重新盘点 ==========
const recountTask = async (task: any) => {
  if (!can('edit_inventory')) return
  try {
    await ElMessageBox.confirm(
      '仅重盘异常项（盘盈/盘亏/未盘点），已正常的项目保留盘点结果。',
      '重盘异常项',
      { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' },
    )
    await recountInventory(task.id, { reset_scope: 'abnormal_only' })
    ElMessage.success('已开始重新盘点')
    router.push(`/mobile/scan/${task.id}`)
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(handleApiError(error))
    }
  }
}

const recountAllTask = async (task: any) => {
  if (!can('edit_inventory')) return
  try {
    await ElMessageBox.confirm(
      '确定要重盘所有物品吗？已正常的项目也会被重置。',
      '全部重盘',
      { confirmButtonText: '全部重盘', cancelButtonText: '取消', type: 'warning' },
    )
    await recountInventory(task.id, { reset_scope: 'all' })
    ElMessage.success('已开始重新盘点')
    router.push(`/mobile/scan/${task.id}`)
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(handleApiError(error))
    }
  }
}

// ========== 下载模板 ==========
const downloadingTemplate = ref(false)
const downloadTemplateAction = async (task: any) => {
  if (!can('edit_inventory')) return
  downloadingTemplate.value = true
  try {
    const { data } = await downloadInventoryTemplate(task.id)
    const url = window.URL.createObjectURL(new Blob([data as any]))
    const link = document.createElement('a')
    link.href = url
    link.download = `盘点表_${task.name}.xlsx`
    link.click()
    window.URL.revokeObjectURL(url)
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    downloadingTemplate.value = false
  }
}

// ========== 导入盘点结果 ==========
const importFileInput = ref<HTMLInputElement | null>(null)
const importingTaskId = ref<string | null>(null)
const importConfirming = ref(false)
const importUploading = ref(false)
const importBusy = computed(() => importConfirming.value || importUploading.value)

const triggerImport = (task: any) => {
  if (!can('edit_inventory') || importBusy.value) return
  const input = importFileInput.value
  if (!input) return
  importingTaskId.value = task.id
  input.value = ''
  input.click()
}

const handleImportCancel = () => {
  if (importBusy.value) return
  importingTaskId.value = null
  if (importFileInput.value) importFileInput.value.value = ''
}

const summarizeImportErrors = (errors: string[]) => {
  const counts = new Map<string, number>()
  for (const error of errors) {
    const detail = error.replace(/^第\s*\d+\s*行[:：]\s*/, '')
    let reason = '条记录存在其他填写错误'
    if (/^(?:资产编号|内部编号)\s+.+\s+不在盘点范围内$/.test(detail)) {
      reason = '条记录不属于本次盘点清单'
    } else if (detail.startsWith('实盘数量必须为整数')) {
      reason = '条记录的实盘数量格式不正确'
    } else if (detail.startsWith('核对结果须为')) {
      reason = '条记录的核对结果格式不正确'
    }
    counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  return [
    '整份文件未导入',
    ...Array.from(counts, ([reason, count]) => `有 ${count} ${reason}`),
    '请核对盘点表后重新上传',
  ].join('。') + '。'
}

const handleImportFile = async (event: Event) => {
  if (!can('edit_inventory') || importBusy.value) return
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  const taskId = importingTaskId.value
  if (!file || !taskId) {
    importingTaskId.value = null
    input.value = ''
    return
  }

  const ext = file.name.split('.').pop()?.toLowerCase()
  if (ext !== 'xlsx' && ext !== 'xls') {
    ElMessage.warning('请上传 Excel 文件（.xlsx 或 .xls）')
    importingTaskId.value = null
    input.value = ''
    return
  }

  importConfirming.value = true
  try {
    await ElMessageBox.confirm(
      `文件：${file.name}\n确认后将立即写入盘点结果，是否继续？`,
      '确认导入',
      {
        confirmButtonText: '确认导入',
        cancelButtonText: '取消',
        type: 'warning',
        distinguishCancelAndClose: true,
      },
    )
    if (importingTaskId.value !== taskId) return
    importUploading.value = true
  } catch (error) {
    importingTaskId.value = null
    input.value = ''
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(handleApiError(error))
    }
    return
  } finally {
    importConfirming.value = false
  }

  try {
    const { data } = await importInventoryResult(taskId, file)
    const result = data as any
    if (result.errors?.length > 0) {
      const message = summarizeImportErrors(result.errors)
      ElMessageBox.alert(message, '盘点结果未导入', {
        confirmButtonText: '关闭',
        type: 'error',
      })
    } else {
      ElMessage.success(`导入成功：${result.imported} 条`)
    }
    // 空清单根因提示（inventory-checklist-safety）：清单为空导致的批量不匹配点明病因
    if (result.hint) ElMessage.warning(result.hint)
    await fetchTasks()
  } catch (error) {
    const responseData = (error as {
      response?: { data?: { detail?: string; errors?: unknown; hint?: string } }
    })?.response?.data
    const rowErrors = Array.isArray(responseData?.errors)
      ? responseData.errors.filter((item): item is string => typeof item === 'string')
      : []
    if (rowErrors.length) {
      const message = [summarizeImportErrors(rowErrors), responseData?.hint]
        .filter((item): item is string => Boolean(item))
        .join('\n')
      ElMessageBox.alert(message, '盘点结果未导入', {
        confirmButtonText: '关闭',
        type: 'error',
      })
    } else {
      ElMessage.error(handleApiError(error))
    }
  } finally {
    importUploading.value = false
    importingTaskId.value = null
    input.value = ''
  }
}

onBeforeUnmount(() => {
  importingTaskId.value = null
  if (importFileInput.value) importFileInput.value.value = ''
})

// ========== 查看报告 ==========
const viewReport = (task: any) => {
  if (!can('view_inventory')) return
  reportRef.value?.open(task.id)
}

// 筛选后的任务列表
const filteredTasks = computed(() => {
  return inventoryTasks.value.filter(task => {
    if (importOnly.value && task.status !== 'in_progress') return false
    if (filters.value.keyword && !task.name.includes(filters.value.keyword)) return false
    return true
  })
})

const importingTaskName = computed(() => inventoryTasks.value
  .find(task => task.id === importingTaskId.value)?.name ?? '')

// 统计数据
const stats = computed(() => ({
  total: pagination.value.total,
  pending: statusStats.value.pending,
  inProgress: statusStats.value.inProgress,
  pendingReview: statusStats.value.pendingReview,
}))

// 监听筛选条件变化
watch(filters, () => {
  pagination.value.page = 1
  fetchTasks()
}, { deep: true })

// 初始化
onMounted(() => {
  fetchTasks()
  if (!importOnly.value) {
    fetchBranches()
    fetchCategories()
    fetchStatusStats()
  }
})
</script>

<template>
  <div class="inventory-page page-fill">
    <!-- 任务列表视图 -->
    <template v-if="currentView === 'list'">
      <InventoryTaskList
        :loading="loading"
        :tasks="filteredTasks"
        :stats="stats"
        :filters="filters"
        :branch-options="branchOptions"
        :can-view-organizations="canViewOrganizations"
        :import-busy="importBusy"
        :import-only="importOnly"
        :import-task-name="importingTaskName"
        @update:filters="filters = $event"
        @create="router.push('/inventory/create')"
        @view="viewTask"
        @start="startInventory"
        @delete="deleteTask"
        @cancel="cancelTask"
        @approve="approveTask"
        @reject="rejectTask"
        @recount="recountTask"
        @recount-all="recountAllTask"
        @report="viewReport"
        @download-template="downloadTemplateAction"
        @import="triggerImport"
        @submit="submitFromScan"
      />

      <!-- 隐藏的文件导入 input -->
      <input
        ref="importFileInput"
        type="file"
        accept=".xlsx,.xls"
        style="display: none"
        @change="handleImportFile"
        @cancel="handleImportCancel"
        :disabled="importBusy"
      />
    </template>

    <!-- 任务详情视图 -->
    <template v-else-if="currentView === 'detail' && selectedTask">
      <div class="detail-view">
        <div class="detail-header">
          <button class="back-btn" @click="backToList">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="15 18 9 12 15 6"/>
            </svg>
            返回列表
          </button>
          <div class="header-actions">
            <button v-if="can('view_inventory')" class="btn-secondary" :disabled="exportingReport" @click="exportReportAction(selectedTask)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              {{ exportingReport ? '导出中...' : '导出报告' }}
            </button>
          </div>
        </div>

        <div class="detail-content">
          <h2 class="detail-title">{{ selectedTask.name }}</h2>

          <div class="detail-grid">
            <!-- 基本信息 -->
            <div class="info-card">
              <h4 class="info-card-title">基本信息</h4>
              <div class="info-list">
                <div class="info-item">
                  <span class="info-label">盘点范围</span>
                  <span class="info-value">
                    {{ selectedTask.branchName || '全部分公司' }}
                    <template v-if="isInstanceTask(selectedTask)">{{ selectedTask.departmentName ? ` · ${selectedTask.departmentName}` : '' }}（{{ INVENTORY_KIND_LABELS.instance }}）</template>
                    <template v-else> · {{ stockBinLabel(selectedTask) }}</template>
                  </span>
                </div>
                <div class="info-item">
                  <span class="info-label">创建时间</span>
                  <span class="info-value">{{ selectedTask.createdAt?.slice(0, 10) || '-' }}</span>
                </div>
                <div class="info-item">
                  <span class="info-label">开始时间</span>
                  <span class="info-value">{{ selectedTask.startedAt?.slice(0, 10) || '-' }}</span>
                </div>
                <div class="info-item">
                  <span class="info-label">创建人</span>
                  <span class="info-value">{{ selectedTask.creatorName }}</span>
                </div>
              </div>
            </div>

            <!-- 盘点统计 -->
            <div class="info-card stats-card">
              <h4 class="info-card-title">盘点统计</h4>
              <div class="stats-grid">
                <div class="stat-box">
                  <span class="stat-number">{{ selectedTask.totalItems }}</span>
                  <span class="stat-text">{{ isInstanceTask(selectedTask) ? '应到（台）' : '应盘数量' }}</span>
                </div>
                <div class="stat-box success">
                  <span class="stat-number">{{ isInstanceTask(selectedTask) ? (selectedTask.checkedItems ?? 0) - (selectedTask.missingCount ?? 0) : selectedTask.checkedItems }}</span>
                  <span class="stat-text">{{ isInstanceTask(selectedTask) ? '实到（台）' : '已盘点' }}</span>
                </div>
                <div class="stat-box warning" v-if="!isInstanceTask(selectedTask)">
                  <span class="stat-number">{{ selectedTask.surplusCount }}</span>
                  <span class="stat-text">盘盈</span>
                </div>
                <div class="stat-box danger">
                  <span class="stat-number">{{ selectedTask.missingCount }}</span>
                  <span class="stat-text">{{ isInstanceTask(selectedTask) ? '缺失（台）' : '盘亏' }}</span>
                </div>
              </div>
              <div class="progress-info">
                <div class="progress-bar-lg">
                  <div class="progress-fill-lg" :style="{ width: selectedTask.progress + '%' }" />
                </div>
                <span class="progress-text">完成度 {{ selectedTask.progress }}%</span>
              </div>
            </div>
          </div>

          <!-- 盘点规则 -->
          <div class="checkers-card">
            <h4 class="info-card-title">盘点规则</h4>
            <div class="info-list">
              <div class="info-item">
                <span class="info-label">漏盘规则</span>
                <span class="info-value">{{ getMissedRuleLabel(selectedTask.missedRule) }}</span>
              </div>
              <div class="info-item">
                <span class="info-label">重复盘点规则</span>
                <span class="info-value">{{ getRepeatRuleLabel(selectedTask.repeatRule) }}</span>
              </div>
              <div v-if="selectedTask.rejectReason" class="info-item">
                <span class="info-label">驳回原因</span>
                <span class="info-value" style="color: var(--color-danger)">{{ selectedTask.rejectReason }}</span>
              </div>
            </div>
          </div>

          <!-- 物品明细（台账盘：数量明细表 / 实例盘：按使用人分组逐台核对） -->
          <div class="checkers-card">
            <div v-if="isInstanceTask(selectedTask)" class="checks-card-header">
              <h4 class="info-card-title">实例清单（按使用人分组，逐台核对）</h4>
              <div v-if="isTaskInProgress(selectedTask) && can('edit_inventory')" class="scan-row">
                <input
                  v-model="instanceScanInput"
                  class="scan-input"
                  placeholder="扫码 / 输入内部编号或序列号，回车打钩"
                  @keyup.enter="submitInstanceScan"
                />
                <button class="pager-btn" @click="submitInstanceScan">打钩</button>
              </div>
            </div>
            <h4 v-else class="info-card-title">物品明细</h4>

            <template v-if="isInstanceTask(selectedTask)">
              <div v-if="holderGroups.length">
                <div v-for="group in holderGroups" :key="group.holder" class="holder-group">
                  <div class="holder-header">
                    <strong>{{ group.holder }}</strong>
                    <span class="holder-count">
                      {{ group.items.filter(i => i.result === 'matched').length }}/{{ group.items.length }} 台已找到
                    </span>
                  </div>
                  <div class="detail-table-wrapper">
                    <table class="detail-table">
                      <thead>
                        <tr>
                          <th>内部编号</th>
                          <th>资产名称</th>
                          <th>状态</th>
                          <th>序列号</th>
                          <th>核对结果</th>
                          <th v-if="isTaskInProgress(selectedTask) && can('edit_inventory')">操作</th>
                          <th>备注</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="item in group.items" :key="item.id">
                          <td>{{ item.instanceCode ?? '-' }}</td>
                          <td>{{ item.assetName ?? '-' }}</td>
                          <td>{{ item.instanceStatus ?? '-' }}</td>
                          <td>{{ item.serialNumber || '（待补录）' }}</td>
                          <td :style="{ color: item.result === 'missing' ? 'var(--color-danger)' : item.result === 'matched' ? 'var(--color-success)' : '' }">
                            {{ getInstanceResultLabel(item.result) }}
                          </td>
                          <td v-if="isTaskInProgress(selectedTask) && can('edit_inventory')">
                            <button
                              class="pager-btn ok-btn"
                              :disabled="instanceBusyId === item.id || item.result === 'matched'"
                              @click="markInstance(item, true)"
                            >已找到</button>
                            <button
                              class="pager-btn miss-btn"
                              :disabled="instanceBusyId === item.id"
                              @click="markInstance(item, false)"
                            >未找到</button>
                          </td>
                          <td>{{ item.remarks || '-' }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
              <div v-else class="table-empty">
                {{ selectedTask.status === 'pending' ? '盘点开始后生成实例清单（该部门名下在用实例）' : '该部门名下暂无在用实例' }}
              </div>
            </template>

            <div v-else-if="detailItems.length" class="detail-table-wrapper">
              <table class="detail-table">
                <thead>
                  <tr>
                    <th>资产编号</th>
                    <th>资产名称</th>
                    <th>应盘</th>
                    <th>实盘</th>
                    <th>差异</th>
                    <th>结果</th>
                    <th>备注</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="item in detailItems" :key="item.id">
                    <td>{{ item.assetCode ?? '-' }}</td>
                    <td>{{ item.assetName ?? '-' }}</td>
                    <td>{{ item.expectedQty }}</td>
                    <td>{{ item.actualQty ?? '未盘' }}</td>
                    <td :style="{ color: diffStyle(item) }">{{ diffText(item) }}</td>
                    <td>{{ getResultLabel(item.result) }}</td>
                    <td>{{ item.remarks || '-' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="table-empty">
              {{ selectedTask.status === 'pending' ? '盘点开始后生成物品清单' : '暂无盘点明细' }}
            </div>
          </div>

          <!-- 盘点流水（按人查看；实例盘无数量流水） -->
          <div v-if="!isInstanceTask(selectedTask)" class="checkers-card">
            <div class="checks-card-header">
              <h4 class="info-card-title">盘点流水</h4>
              <select
                v-model="checkPersonFilter"
                class="filter-select"
                aria-label="筛选盘点人"
                @change="onCheckPersonChange"
              >
                <option value="">全部盘点人</option>
                <option v-for="opt in personOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </div>
            <div v-if="checkList.length" class="detail-table-wrapper">
              <table class="detail-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>盘点人</th>
                    <th>资产编号</th>
                    <th>资产名称</th>
                    <th>数量</th>
                    <th>设备</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="record in checkList" :key="record.id">
                    <td>{{ formatCheckTime(record.checkedAt) }}</td>
                    <td>{{ record.checkedByName || '-' }}</td>
                    <td>{{ record.assetCode ?? '-' }}</td>
                    <td>{{ record.assetName ?? '-' }}</td>
                    <td>{{ record.qty }}</td>
                    <td>{{ record.device || '-' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="table-empty">
              {{ checkLoading ? '加载中...' : '暂无盘点记录' }}
            </div>
            <div v-if="checkTotal > checkPageSize" class="checks-pager">
              <span class="pager-text">共 {{ checkTotal }} 条 · 第 {{ checkPage }}/{{ checkTotalPages }} 页</span>
              <div class="pager-btns">
                <button class="pager-btn" :disabled="checkPage <= 1" @click="changeCheckPage(-1)">上一页</button>
                <button class="pager-btn" :disabled="checkPage >= checkTotalPages" @click="changeCheckPage(1)">下一页</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- 扫码盘点视图 -->
    <template v-else-if="currentView === 'scanning' && selectedTask">
      <InventoryCheckPanel
        :task="selectedTask"
        @back="backToList"
        @submit="submitFromScan"
      />
    </template>

    <!-- 报告弹窗 -->
    <InventoryReport ref="reportRef" :visible="reportVisible" @update:visible="reportVisible = $event" />

    <!-- 审批差异预览弹窗（通过前明示将生成的调整单） -->
    <ApprovePreviewDialog
      v-if="approvePreviewTask"
      ref="approvePreviewRef"
      :visible="approvePreviewVisible"
      :task-id="approvePreviewTask.id"
      :task-name="approvePreviewTask.name"
      @close="approvePreviewVisible = false"
      @confirm="confirmApprove"
    />
  </div>
</template>

<style scoped>
.inventory-page { width: 100%; max-width: 1600px; margin: 0 auto; overflow-y: auto; }

/* 详情视图 */
.detail-view { display: flex; flex-direction: column; gap: 24px; flex-shrink: 0; }
.detail-header { display: flex; justify-content: space-between; align-items: center; }
.back-btn { display: flex; align-items: center; gap: 6px; background: none; border: 1px solid var(--color-border); border-radius: 8px; padding: 8px 16px; cursor: pointer; color: var(--color-text-secondary); font-size: 14px; }
.back-btn svg { width: 16px; height: 16px; }
.header-actions { display: flex; gap: 12px; }
.btn-secondary { display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 20px; border-radius: 10px; font-size: 14px; font-weight: 500; cursor: pointer; border: none; background: var(--color-bg-elevated); color: var(--color-text-secondary); border: 1px solid var(--color-border); }
.btn-secondary:disabled { opacity: 0.6; cursor: not-allowed; }
.btn-secondary svg { width: 16px; height: 16px; }
.detail-title { font-size: 20px; font-weight: 600; margin: 0; }
.detail-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.info-card { background: var(--color-bg-elevated); border-radius: 12px; padding: 20px; border: 1px solid var(--color-border); }
.info-card-title { font-size: 14px; font-weight: 600; margin: 0 0 16px; }
.info-list { display: flex; flex-direction: column; gap: 12px; }
.info-item { display: flex; justify-content: space-between; font-size: 14px; }
.info-label { color: var(--color-text-secondary); }
.info-value { font-weight: 500; }
.stats-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 16px; }
.stat-box { text-align: center; padding: 12px; background: var(--color-bg); border-radius: 8px; }
.stat-box.success { border-left: 3px solid var(--color-success); }
.stat-box.warning { border-left: 3px solid var(--color-warning); }
.stat-box.danger { border-left: 3px solid var(--color-danger); }
.stat-number { display: block; font-size: 24px; font-weight: 700; }
.stat-text { font-size: 12px; color: var(--color-text-secondary); }
.progress-info { display: flex; align-items: center; gap: 12px; }
.progress-bar-lg { flex: 1; height: 8px; background: var(--color-bg); border-radius: 4px; overflow: hidden; }
.progress-fill-lg { height: 100%; background: var(--color-primary); border-radius: 4px; transition: width 0.3s; }
.progress-text { font-size: 13px; color: var(--color-text-secondary); white-space: nowrap; }
.checkers-card { background: var(--color-bg-elevated); border-radius: 12px; padding: 20px; border: 1px solid var(--color-border); }
.checks-card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
.checks-card-header .info-card-title { margin: 0; }
.filter-select { padding: 8px 12px; border: 1px solid var(--color-border); border-radius: 8px; font-size: 14px; background: var(--color-bg-elevated); outline: none; min-width: 140px; }
.detail-table-wrapper { overflow: auto; max-height: 420px; border: 1px solid var(--color-border); border-radius: 8px; }
.detail-table { width: 100%; border-collapse: collapse; }
.detail-table th { position: sticky; top: 0; z-index: 1; padding: 10px 12px; text-align: left; font-size: 13px; font-weight: 600; color: var(--color-text-secondary); background: var(--color-bg-table-header); border-bottom: 1px solid var(--color-border); }
.detail-table td { padding: 10px 12px; text-align: left; font-size: 14px; border-bottom: 1px solid var(--color-border); }
.table-empty { text-align: center; color: var(--color-text-secondary); padding: 32px 0; font-size: 14px; }
.checks-pager { display: flex; justify-content: space-between; align-items: center; margin-top: 12px; }
.pager-text { font-size: 13px; color: var(--color-text-secondary); }
.pager-btns { display: flex; gap: 8px; }
.pager-btn { padding: 4px 12px; border-radius: 6px; font-size: 13px; cursor: pointer; color: var(--color-text-secondary); background: none; border: 1px solid var(--color-border); }
.pager-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.scan-row { display: flex; gap: 8px; align-items: center; }
.scan-input { width: 300px; padding: 8px 12px; border: 1px solid var(--color-border); border-radius: 8px; font-size: 14px; background: var(--color-bg-elevated); outline: none; }
.scan-input:focus { border-color: var(--color-primary-400); }
.holder-group { margin-bottom: 16px; }
.holder-group:last-child { margin-bottom: 0; }
.holder-header { display: flex; justify-content: space-between; align-items: center; padding: 8px 4px; font-size: 14px; }
.holder-count { font-size: 13px; color: var(--color-text-secondary); }
.ok-btn { color: var(--color-success); border-color: var(--color-success); }
.miss-btn { color: var(--color-danger); border-color: var(--color-danger); }

/* 模态框 */
.modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: 1000; }
.modal-dialog { background: var(--color-bg-elevated); border-radius: 12px; width: 90%; max-width: 500px; }
.modal-header { display: flex; justify-content: space-between; align-items: center; padding: 20px 24px; border-bottom: 1px solid var(--color-border); }
.modal-title { font-size: 18px; font-weight: 600; margin: 0; }
.modal-close { background: none; border: none; cursor: pointer; padding: 4px; color: var(--color-text-secondary); }
.modal-close svg { width: 20px; height: 20px; }
.modal-body { padding: 24px; }
.modal-footer { padding: 16px 24px; border-top: 1px solid var(--color-border); display: flex; justify-content: flex-end; gap: 12px; }
.form-group { margin-bottom: 16px; }
.form-label { display: block; font-size: 14px; font-weight: 500; margin-bottom: 6px; }
.required { color: var(--color-danger); }
.form-input { width: 100%; padding: 10px 12px; border: 1px solid var(--color-border); border-radius: 8px; font-size: 14px; background: var(--color-bg); outline: none; }
.form-input:focus { border-color: var(--color-primary); }
</style>
