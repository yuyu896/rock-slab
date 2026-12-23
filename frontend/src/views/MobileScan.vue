<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getInventoryTask, getInventoryProgress, checkInventoryItem, checkInventoryInstance, getInventoryChecks, getInventoryScanItems, submitInventory, updateInventoryInstanceAssigneeCorrection } from '@/api/inventories'
import { getAssigneeDepartmentOptions, type Department } from '@/api/departments'
import { getAssetStocks } from '@/api/assets'
import { useUserStore } from '@/store/user'
import { handleApiError } from '@/utils/request'
import { useBarcodeScanner } from '@/composables/useBarcodeScanner'
import { ElMessage } from 'element-plus/es/components/message/index.mjs'
import type { AssetStock } from '@/types'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
const canManageInventory = computed(() => userStore.can('edit_inventory'))
const canCorrectInstanceAssignee = computed(() =>
  canManageInventory.value && userStore.can('change_instance_assignee'),
)
const taskId = route.params.taskId as string
const taskStatus = ref('')

// 摄像头扫码相关
const showCamera = ref(false)
const videoRef = ref<HTMLVideoElement | null>(null)
const barcodeScanner = useBarcodeScanner(videoRef, { onDetect: handleCameraScan })
const cameraError = barcodeScanner.error

function toggleCamera() {
  if (showCamera.value) {
    stopCamera()
  } else {
    startCamera()
  }
}

async function startCamera() {
  if (!canManageInventory.value) return
  // 数量盘物资无二维码可扫：脚本层守卫，防 URL 直达绕过界面隐藏
  if (!isInstanceTask.value) return
  showCamera.value = true
  await nextTick()
  await barcodeScanner.start()
  if (cameraError.value) showCamera.value = false
}

function stopCamera() {
  showCamera.value = false
  barcodeScanner.stop()
}

function handleCameraScan(code: string) {
  if (!canManageInventory.value || !isInstanceTask.value || taskStatus.value !== 'in_progress') return
  scanInput.value = code
  stopCamera()
  void handleInstanceScan()
}

// 任务信息
const taskInfo = ref<{
  id: string
  name: string
  branch: string
  totalItems: number
  checkedItems: number
  surplusCount: number
  missingCount: number
}>({
  id: taskId,
  name: '',
  branch: '',
  totalItems: 0,
  checkedItems: 0,
  surplusCount: 0,
  missingCount: 0
})

// 扫码输入
const scanInput = ref('')
const isScanning = ref(false)

// 实例盘任务状态（inventoryKind=instance：扫码=按内部编号/序列号逐台打钩）
const isInstanceTask = ref(false)
const instanceItems = ref<any[]>([])

// 最近扫描记录
const recentScans = ref<any[]>([])

const correctionItem = ref<any | null>(null)
const correctionVisible = ref(false)
const correctionSaving = ref(false)
const correctionDepartments = ref<Department[]>([])
const correctionForm = ref({ assignee: '', department: '', reason: '' })
const correctionNeedsReview = computed(() => correctionItem.value?.correctionStatus === 'needs_review')

function refreshInstanceRecentScans() {
  recentScans.value = [...instanceItems.value]
    .filter((item: any) => item.checkedAt)
    .sort((a: any, b: any) => (b.checkedAt || '').localeCompare(a.checkedAt || ''))
    .slice(0, 10)
    .map((item: any) => ({
      ...item,
      assetCode: item.instanceCode,
      qty: item.result === 'matched' ? '✓ 已找到' : '× 未找到',
      checkedByName: item.checkedByName || '',
    }))
}

async function openAssigneeCorrection(item: any) {
  if (!canCorrectInstanceAssignee.value || item.result !== 'matched' || item.instanceStatus !== '在用') return
  correctionItem.value = item
  correctionForm.value = {
    assignee: item.proposedAssignee || item.holder || '',
    department: item.proposedDepartment || item.departmentId || '',
    reason: item.assigneeCorrectionReason || '',
  }
  try {
    const { data } = await getAssigneeDepartmentOptions()
    correctionDepartments.value = data
    correctionVisible.value = true
  } catch (error) {
    ElMessage.error(handleApiError(error))
  }
}

async function saveAssigneeCorrection() {
  const item = correctionItem.value
  if (!item || !correctionForm.value.assignee.trim()) {
    ElMessage.warning('请输入新的使用人')
    return
  }
  if (!correctionForm.value.department && !item.departmentId) {
    ElMessage.warning('该实例没有当前部门，请选择部门')
    return
  }
  const wasNeedsReview = correctionNeedsReview.value
  correctionSaving.value = true
  try {
    const { data } = await updateInventoryInstanceAssigneeCorrection(taskId, item.id, {
      action: 'save',
      assignee: correctionForm.value.assignee.trim(),
      ...(correctionForm.value.department ? { department: correctionForm.value.department } : {}),
      reason: correctionForm.value.reason.trim(),
    })
    const sourceItem = instanceItems.value.find((entry: any) => entry.id === item.id)
    if (sourceItem) Object.assign(sourceItem, data)
    Object.assign(item, data)
    refreshInstanceRecentScans()
    correctionVisible.value = false
    ElMessage.success(wasNeedsReview ? '更正已重新确认，待盘点审批' : '更正已记录，待盘点审批')
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    correctionSaving.value = false
  }
}

async function clearAssigneeCorrection() {
  const item = correctionItem.value
  if (!item) return
  correctionSaving.value = true
  try {
    const { data } = await updateInventoryInstanceAssigneeCorrection(taskId, item.id, { action: 'clear' })
    const sourceItem = instanceItems.value.find((entry: any) => entry.id === item.id)
    if (sourceItem) Object.assign(sourceItem, data)
    Object.assign(item, data)
    refreshInstanceRecentScans()
    correctionVisible.value = false
    ElMessage.success('已清除待更正信息')
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    correctionSaving.value = false
  }
}

// 弹窗状态
const showResultModal = ref(false)
const currentScanResult = ref<{ stockId: string; code: string; name: string; expected: number; actual: number | null; result: string } | null>(null)
const actualQty = ref(1)

// 进度计算
const progress = computed(() => {
  if (taskInfo.value.totalItems === 0) return 0
  return Math.round(taskInfo.value.checkedItems / taskInfo.value.totalItems * 100)
})

// 获取任务详情和进度
async function fetchTaskData() {
  if (!canManageInventory.value) return
  try {
    const [taskRes, progressRes] = await Promise.all([
      getInventoryTask(taskId),
      getInventoryProgress(taskId)
    ])
    taskStatus.value = taskRes.data.status || ''
    if (taskStatus.value !== 'in_progress') {
      const statusText: Record<string, string> = {
        pending: '任务尚未开始，请从盘点任务列表开始盘点',
        pending_review: '任务已提交审核，暂不能继续盘点',
        rejected: '任务已驳回，请从盘点任务列表重新开始',
        completed: '任务已完成，不能继续盘点',
        cancelled: '任务已作废，不能继续盘点',
      }
      ElMessage.warning(statusText[taskStatus.value] || '当前任务状态不允许盘点')
      router.replace('/mobile/inventory')
      return
    }
    isInstanceTask.value = taskRes.data.inventoryKind === 'instance'
    taskInfo.value = {
      id: taskId,
      name: taskRes.data.name,
      branch: (taskRes.data as any).branchName || taskRes.data.branch || '',
      totalItems: progressRes.data.totalItems,
      checkedItems: progressRes.data.checkedItems,
      surplusCount: progressRes.data.surplusCount,
      missingCount: progressRes.data.missingCount
    }
    if (isInstanceTask.value) await fetchInstanceItems()
  } catch (error) {
    ElMessage.error(handleApiError(error))
  }
}

/** 实例盘：拉清单（最近扫描按核对时间倒序展示） */
async function fetchInstanceItems() {
  try {
    const { data } = await getInventoryScanItems(taskId, { page: 1, pageSize: 20 })
    instanceItems.value = Array.isArray(data) ? data : (data.results || [])
    refreshInstanceRecentScans()
  } catch (error) {
    console.error('Failed to fetch instance items:', error)
  }
}

// 获取最近盘点记录
async function fetchRecentChecks() {
  if (isInstanceTask.value) return
  try {
    const { data } = await getInventoryChecks(taskId, { pageSize: 10 })
    recentScans.value = data.results
  } catch (error) {
    console.error('Failed to fetch checks:', error)
  }
}

// 扫码处理 — 台账盘：查台账行弹数量确认；实例盘：按内部编号/序列号直接打钩
const handleScan = async () => {
  if (!canManageInventory.value || taskStatus.value !== 'in_progress') return
  if (!scanInput.value.trim()) return

  if (isInstanceTask.value) {
    await handleInstanceScan()
    return
  }

  isScanning.value = true
  try {
    const { data } = await getAssetStocks({ keyword: scanInput.value.trim(), pageSize: 1 })
    const results = data.results || data as any
    const rows = Array.isArray(results) ? results : []
    if (rows.length === 0) {
      ElMessage.warning('未找到该品目的台账行')
      isScanning.value = false
      return
    }
    const stock: AssetStock = rows[0]
    currentScanResult.value = {
      stockId: stock.id,
      code: stock.资产编号,
      name: stock.资产名称 || '',
      expected: stock.在库数量,
      actual: null,
      result: 'pending'
    }
    actualQty.value = stock.在库数量
    showResultModal.value = true
  } catch (error) {
    ElMessage.error(handleApiError(error))
    await fetchTaskData()
  } finally {
    isScanning.value = false
  }
}

/** 实例盘扫码：清单内精确匹配内部编号或序列号，找到即打钩 */
const handleInstanceScan = async () => {
  if (taskStatus.value !== 'in_progress') return
  const code = scanInput.value.trim()
  isScanning.value = true
  try {
    let target = instanceItems.value.find((x: any) =>
      x.instanceCode === code || (x.serialNumber && x.serialNumber === code))
    if (!target) {
      const { data } = await getInventoryScanItems(taskId, { code, page: 1, pageSize: 1 })
      const matches = Array.isArray(data) ? data : (data.results || [])
      target = matches[0]
      if (target) instanceItems.value.push(target)
    }
    if (!target) {
      ElMessage.warning(`清单中未找到「${code}」`)
      return
    }
    if (target.result === 'matched') {
      ElMessage.info(`「${target.instanceCode}」已核对过`)
      scanInput.value = ''
      return
    }
    const { data } = await checkInventoryInstance(taskId, { instanceId: target.instance, found: true })
    const existing = instanceItems.value.find((item: any) => item.id === data.id)
    if (existing) Object.assign(existing, data)
    else instanceItems.value.push(data)
    refreshInstanceRecentScans()
    ElMessage.success(`已核对：${data.instanceCode}（${data.assetName}${data.holder ? ' · ' + data.holder : ''}）`)
    scanInput.value = ''
    const { data: progressData } = await getInventoryProgress(taskId)
    taskInfo.value.checkedItems = progressData.checkedItems
    taskInfo.value.surplusCount = progressData.surplusCount
    taskInfo.value.missingCount = progressData.missingCount
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    isScanning.value = false
  }
}

// 确认盘点结果
const confirmScan = async () => {
  if (!canManageInventory.value || taskStatus.value !== 'in_progress') return
  if (!currentScanResult.value) return

  try {
    await checkInventoryItem(taskId, {
      stockId: currentScanResult.value.stockId,
      qty: actualQty.value
    })

    showResultModal.value = false
    scanInput.value = ''
    ElMessage.success('盘点完成')
    // 刷新数据
    await fetchTaskData()
    if (taskStatus.value === 'in_progress' && !isInstanceTask.value) await fetchRecentChecks()
  } catch (error) {
    ElMessage.error(handleApiError(error))
    await fetchTaskData()
  }
}

// 最近记录时间格式化（YYYY-MM-DD HH:mm）
const formatCheckTime = (value: string) => value ? value.slice(0, 16).replace('T', ' ') : '-'

// 完成盘点
const finishInventory = async () => {
  if (!canManageInventory.value || taskStatus.value !== 'in_progress') return
  try {
    await submitInventory(taskId)
    ElMessage.success('盘点已提交审核')
    router.back()
  } catch (error) {
    ElMessage.error(handleApiError(error))
    await fetchTaskData()
  }
}

// 暂停盘点
const pauseInventory = () => {
  router.back()
}

// 关闭页面
const closePage = () => {
  router.back()
}

// 键盘事件处理（监听扫码枪输入）
const handleKeydown = (e: KeyboardEvent) => {
  const target = e.target as HTMLElement | null
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
  if (e.key === 'Enter' && scanInput.value) {
    handleScan()
  }
}

onMounted(() => {
  if (!canManageInventory.value) return
  window.addEventListener('keydown', handleKeydown)
  void (async () => {
    await fetchTaskData()
    if (taskStatus.value === 'in_progress' && !isInstanceTask.value) await fetchRecentChecks()
  })()
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
  stopCamera()
})
</script>

<template>
  <div class="mobile-scan-page" :class="{ 'has-mobile-tabbar': (route.path || '').startsWith('/mobile/inventory/') }">
    <!-- 顶部状态栏 -->
    <div class="status-bar">
      <div class="task-info">
        <h2 class="task-name">{{ taskInfo.name }}</h2>
        <span class="task-branch">{{ taskInfo.branch }}</span>
      </div>
      <button class="close-btn" type="button" aria-label="关闭盘点页面" @click="closePage">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="18" y1="6" x2="6" y2="18"/>
          <line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </div>

    <!-- 进度卡片 -->
    <div class="progress-card" role="status" aria-live="polite">
      <div class="progress-ring">
        <svg viewBox="0 0 100 100">
          <circle
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke="var(--color-bg-elevated)"
            stroke-width="8"
          />
          <circle
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke="var(--color-primary-500)"
            stroke-width="8"
            stroke-linecap="round"
            :stroke-dasharray="264"
            :stroke-dashoffset="264 * (1 - progress / 100)"
            transform="rotate(-90 50 50)"
          />
        </svg>
        <div class="progress-center">
          <span class="progress-value">{{ progress }}%</span>
        </div>
      </div>
      <div class="progress-stats">
        <div class="progress-stat">
          <span class="stat-value">{{ taskInfo.checkedItems }}</span>
          <span class="stat-label">{{ isInstanceTask ? '已核对（台）' : '已盘点' }}</span>
        </div>
        <div class="progress-stat">
          <span class="stat-value">{{ taskInfo.totalItems - taskInfo.checkedItems }}</span>
          <span class="stat-label">{{ isInstanceTask ? '未核对（台）' : '未盘点' }}</span>
        </div>
      </div>
    </div>

    <!-- 扫码区域 -->
    <div class="scan-section">
      <div class="scan-input-wrapper">
        <div class="scan-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>
            <line x1="7" y1="12" x2="17" y2="12"/>
          </svg>
        </div>
        <input
          ref="scanInputRef"
          v-model="scanInput"
          type="text"
          id="mobile-old-scan-input"
          :placeholder="isInstanceTask ? '扫描/输入内部编号或序列号，回车打钩' : '扫描或输入资产编号...'"
          class="scan-input"
        />
        <button v-if="canManageInventory" type="button" aria-label="搜索并核对" class="scan-btn" @click="handleScan" :disabled="isScanning">
          <svg v-if="!isScanning" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="11" cy="11" r="8"/>
            <path d="M21 21l-4.35-4.35"/>
          </svg>
          <svg v-else class="spinning" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"/>
            <path d="M12 6v6l4 2"/>
          </svg>
        </button>
        <button v-if="canManageInventory && isInstanceTask" type="button" :aria-label="showCamera ? '停止摄像头扫码' : '打开摄像头扫码'" class="camera-toggle-btn" @click="toggleCamera" :class="{ active: showCamera }">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
            <circle cx="12" cy="13" r="4"/>
          </svg>
        </button>
      </div>
      <!-- 摄像头视图（仅实例盘；数量盘物资无二维码，扫码入口不出现） -->
      <div v-if="showCamera && isInstanceTask" class="camera-view">
        <video ref="videoRef" class="camera-video" playsinline muted></video>
        <div class="camera-overlay">
          <div class="scan-frame"></div>
        </div>
        <button class="camera-close-btn" type="button" aria-label="关闭摄像头" @click="stopCamera">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/>
            <line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
      <p class="scan-hint">支持扫码枪直接扫描，或手动输入编号后点击搜索</p>
      <p v-if="cameraError" class="scan-hint camera-error" role="alert">{{ cameraError }}</p>
    </div>

    <!-- 异常统计 -->
    <div class="abnormal-stats">
      <div class="abnormal-item surplus">
        <span class="abnormal-icon">↑</span>
        <div class="abnormal-content">
          <span class="abnormal-value">{{ taskInfo.surplusCount }}</span>
          <span class="abnormal-label">盘盈</span>
        </div>
      </div>
      <div class="abnormal-item missing">
        <span class="abnormal-icon">↓</span>
        <div class="abnormal-content">
          <span class="abnormal-value">{{ taskInfo.missingCount }}</span>
          <span class="abnormal-label">盘亏</span>
        </div>
      </div>
    </div>

    <!-- 最近扫描记录 -->
    <div class="recent-section">
      <div class="section-header">
        <h3 class="section-title">最近扫描</h3>
        <span class="section-count">{{ recentScans.length }}条记录</span>
      </div>
      <div class="recent-list">
        <div
          v-for="scan in recentScans"
          :key="scan.id"
          class="recent-item"
        >
          <div class="recent-icon">✓</div>
          <div class="recent-content">
            <div class="recent-code">{{ scan.assetCode }}</div>
            <div class="recent-name">{{ scan.assetName }}</div>
            <div class="recent-qty">
              数量: {{ scan.qty }}<span v-if="scan.checkedByName"> · {{ scan.checkedByName }}</span>
            </div>
            <template v-if="isInstanceTask">
              <div class="recent-holder">当前使用人：{{ scan.holder || '未登记' }} · {{ scan.department || '未登记部门' }}</div>
              <div v-if="scan.correctionStatus && scan.correctionStatus !== 'none'" class="correction-summary">
                <span>拟更正为：{{ scan.proposedAssignee }} · {{ scan.proposedDepartmentName || scan.department || '未登记部门' }}</span>
                <span class="correction-state">{{ scan.correctionStatus === 'needs_review' ? '驳回后待复核' : scan.correctionStatus === 'applied' ? '已生效' : '待审批' }}</span>
                <span v-if="scan.assigneeCorrectionReason">原因：{{ scan.assigneeCorrectionReason }}</span>
              </div>
              <button
                v-if="canCorrectInstanceAssignee && scan.result === 'matched' && scan.instanceStatus === '在用' && scan.correctionStatus !== 'applied'"
                type="button"
                class="correction-open-btn"
                @click="openAssigneeCorrection(scan)"
              >
                {{ scan.correctionStatus === 'needs_review' ? '复核使用人更正' : scan.correctionStatus === 'confirmed' ? '编辑待审批更正' : '使用人不符？更正' }}
              </button>
            </template>
          </div>
          <span class="recent-time">{{ formatCheckTime(scan.checkedAt) }}</span>
        </div>
      </div>
    </div>

    <!-- 底部操作栏 -->
    <div class="bottom-bar">
      <button class="bottom-btn secondary" @click="pauseInventory">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"/>
          <polyline points="12 6 12 12 16 14"/>
        </svg>
        暂停盘点
      </button>
      <button v-if="canManageInventory" class="bottom-btn primary" @click="finishInventory">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
          <polyline points="22 4 12 14.01 9 11.01"/>
        </svg>
        完成盘点
      </button>
    </div>

    <!-- 盘点结果弹窗 -->
    <div v-if="showResultModal" class="modal-overlay" role="presentation">
      <div class="modal-content" role="dialog" aria-modal="true" aria-labelledby="mobile-inventory-result-title">
        <div class="modal-header">
          <h3 id="mobile-inventory-result-title" class="modal-title">确认盘点数量</h3>
        </div>

        <div class="modal-body">
          <div class="asset-info">
            <span class="asset-code">{{ currentScanResult?.code }}</span>
            <span class="asset-name">{{ currentScanResult?.name }}</span>
          </div>

          <div class="qty-section">
            <div class="qty-row">
              <span class="qty-label">账面数量</span>
              <span class="qty-value expected">{{ currentScanResult?.expected }}</span>
            </div>
            <div class="qty-divider">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="12" y1="5" x2="12" y2="19"/>
                <polyline points="19 12 12 19 5 12"/>
              </svg>
            </div>
            <div class="qty-row actual">
              <span class="qty-label">实际数量</span>
              <div class="qty-input-group">
                <button class="qty-btn minus" type="button" aria-label="减少实际数量" @click="actualQty = Math.max(0, actualQty - 1)">-</button>
                <input v-model="actualQty" type="number" class="qty-input" min="0" />
                <button class="qty-btn plus" type="button" aria-label="增加实际数量" @click="actualQty++">+</button>
              </div>
            </div>
          </div>

          <div v-if="currentScanResult && actualQty !== currentScanResult.expected" class="qty-alert" :class="{ surplus: actualQty > currentScanResult.expected, missing: actualQty < currentScanResult.expected }">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/>
              <line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
            <span v-if="actualQty > currentScanResult.expected">盘盈 {{ actualQty - currentScanResult.expected }} 件</span>
            <span v-else>盘亏 {{ currentScanResult.expected - actualQty }} 件</span>
          </div>
        </div>

        <div class="modal-footer">
          <button class="modal-btn cancel" type="button" @click="showResultModal = false">取消</button>
          <button v-if="canManageInventory" class="modal-btn confirm" type="button" @click="confirmScan">确认</button>
        </div>
      </div>
    </div>

    <div v-if="correctionVisible && correctionItem" class="modal-overlay correction-overlay" role="presentation">
      <form class="correction-dialog" role="dialog" aria-modal="true" aria-labelledby="mobile-assignee-correction-title" @submit.prevent="saveAssigneeCorrection">
        <div class="modal-header">
          <h3 id="mobile-assignee-correction-title" class="modal-title">
            {{ correctionNeedsReview ? '复核使用人更正' : '记录使用人更正' }}
          </h3>
          <button type="button" class="correction-close" aria-label="关闭更正表单" @click="correctionVisible = false">×</button>
        </div>
        <div class="correction-body">
          <p class="correction-instance">{{ correctionItem.instanceCode }} · {{ correctionItem.assetName }}</p>
          <p v-if="correctionNeedsReview" class="correction-review-hint">盘点任务曾被驳回，请重新核对并确认这项更正仍然适用。</p>
          <p class="correction-current">当前使用人：{{ correctionItem.holder || '未登记' }} · {{ correctionItem.department || '未登记部门' }}</p>
          <label class="correction-label" for="mobile-correction-assignee">拟使用人</label>
          <input id="mobile-correction-assignee" v-model="correctionForm.assignee" class="correction-input" maxlength="100" required />
          <label class="correction-label" for="mobile-correction-department">拟部门</label>
          <select id="mobile-correction-department" v-model="correctionForm.department" class="correction-input">
            <option value="">沿用当前部门（{{ correctionItem.department || '未登记' }}）</option>
            <option v-for="department in correctionDepartments" :key="department.id" :value="department.id">{{ department.name }}</option>
          </select>
          <p v-if="!correctionItem.departmentId" class="correction-review-hint">该实例当前没有部门，请从列表中选择一个部门。</p>
          <label class="correction-label" for="mobile-correction-reason">更正原因</label>
          <textarea id="mobile-correction-reason" v-model="correctionForm.reason" class="correction-input correction-reason" maxlength="500" placeholder="说明现场核对情况（选填）" />
        </div>
        <div class="correction-footer">
          <button v-if="correctionItem.correctionStatus && correctionItem.correctionStatus !== 'none'" type="button" class="correction-clear-btn" :disabled="correctionSaving" @click="clearAssigneeCorrection">
            清除待更正信息
          </button>
          <button type="button" class="correction-cancel-btn" :disabled="correctionSaving" @click="correctionVisible = false">取消</button>
          <button type="submit" class="correction-save-btn" :disabled="correctionSaving">
            {{ correctionSaving ? '保存中…' : correctionNeedsReview ? '确认仍需更正' : '保存待审批更正' }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
/* 移动端适配 */
.mobile-scan-page {
  min-height: 100vh;
  background: var(--color-bg-page);
  padding-bottom: calc(180px + env(safe-area-inset-bottom));
  max-width: 480px;
  margin: 0 auto;
}

/* 状态栏 */
.status-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-4);
  background: var(--color-bg-card);
  border-bottom: 1px solid var(--color-border);
  position: sticky;
  top: 0;
  z-index: 10;
}

.task-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.task-name {
  font-size: var(--text-base);
  font-weight: 600;
  margin: 0;
}

.task-branch {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.close-btn {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-elevated);
  border: none;
  border-radius: 50%;
  color: var(--color-text-tertiary);
}

.close-btn svg {
  width: 20px;
  height: 20px;
}

/* 进度卡片 */
.progress-card {
  display: flex;
  align-items: center;
  gap: var(--space-6);
  padding: var(--space-5);
  margin: var(--space-4);
  background: var(--color-bg-card);
  border-radius: 16px;
  border: 1px solid var(--color-border);
}

.progress-ring {
  width: 100px;
  height: 100px;
  position: relative;
  flex-shrink: 0;
}

.progress-ring svg {
  width: 100%;
  height: 100%;
}

.progress-center {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  text-align: center;
}

.progress-value {
  font-size: var(--text-xl);
  font-weight: 700;
  color: var(--color-primary-600);
}

.progress-stats {
  display: flex;
  gap: var(--space-6);
}

.progress-stat {
  text-align: center;
}

.stat-value {
  display: block;
  font-size: var(--text-2xl);
  font-weight: 700;
  color: var(--color-text-primary);
}

.stat-label {
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
}

/* 扫码区域 */
.scan-section {
  padding: var(--space-4);
}

.scan-input-wrapper {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  background: var(--color-bg-card);
  border: 2px solid var(--color-primary-300);
  border-radius: 12px;
  padding: var(--space-2);
}

.scan-icon {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-primary-500);
}

.scan-icon svg {
  width: 24px;
  height: 24px;
}

.scan-input {
  flex: 1;
  height: 40px;
  border: none;
  background: transparent;
  font-size: var(--text-base);
  font-family: var(--font-mono);
}

.scan-input:focus {
  outline: none;
}

.scan-btn {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-primary-500);
  border: none;
  border-radius: 10px;
  color: white;
}

.scan-btn svg {
  width: 20px;
  height: 20px;
}

.scan-btn:disabled {
  opacity: 0.5;
}

.spinning {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.scan-hint {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
  text-align: center;
  margin-top: var(--space-2);
}

.camera-error {
  color: var(--color-warning);
}

.camera-toggle-btn {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-elevated);
  border: none;
  border-radius: 10px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.camera-toggle-btn svg {
  width: 20px;
  height: 20px;
}

.camera-toggle-btn.active {
  background: var(--color-primary-500);
  color: white;
}

.camera-view {
  position: relative;
  width: 100%;
  height: 240px;
  margin-top: var(--space-3);
  border-radius: 12px;
  overflow: hidden;
  background: #000;
}

.camera-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.camera-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.3);
}

.scan-frame {
  width: 200px;
  height: 120px;
  border: 2px solid rgba(255, 255, 255, 0.8);
  border-radius: 8px;
}

.camera-close-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.5);
  border: none;
  border-radius: 50%;
  color: white;
  cursor: pointer;
}

.camera-close-btn svg {
  width: 16px;
  height: 16px;
}

/* 异常统计 */
.abnormal-stats {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-3);
  padding: 0 var(--space-4);
  margin-bottom: var(--space-4);
}

.abnormal-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-4);
  background: var(--color-bg-card);
  border-radius: 12px;
  border: 1px solid var(--color-border);
}

.abnormal-item.surplus {
  border-left: 4px solid var(--color-success);
}

.abnormal-item.missing {
  border-left: 4px solid var(--color-danger);
}

.abnormal-icon {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-lg);
  font-weight: 700;
}

.abnormal-item.surplus .abnormal-icon {
  background: var(--color-primary-100);
  color: var(--color-success);
}

.abnormal-item.missing .abnormal-icon {
  background: oklch(0.92 0.10 25);
  color: var(--color-danger);
}

.abnormal-content {
  display: flex;
  flex-direction: column;
}

.abnormal-value {
  font-size: var(--text-xl);
  font-weight: 700;
}

.abnormal-label {
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
}

/* 最近扫描 */
.recent-section {
  padding: 0 var(--space-4);
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-3);
}

.section-title {
  font-size: var(--text-base);
  font-weight: 600;
  margin: 0;
}

.section-count {
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
}

.recent-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.recent-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3);
  background: var(--color-bg-card);
  border-radius: 12px;
  border: 1px solid var(--color-border);
}

.recent-icon {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: var(--text-lg);
  flex-shrink: 0;
  background: var(--color-primary-100);
  color: var(--color-success);
}

.recent-content {
  flex: 1;
  min-width: 0;
}

.recent-code {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-primary-600);
}

.recent-name {
  font-size: var(--text-sm);
  color: var(--color-text-primary);
  margin: var(--space-1) 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.recent-qty {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.recent-holder, .correction-summary {
  margin-top: 6px;
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}

.correction-summary { display: flex; flex-direction: column; gap: 3px; color: var(--color-warning); }
.correction-state { font-weight: 600; }
.correction-open-btn {
  min-height: 40px;
  margin-top: 8px;
  padding: 0 12px;
  border: 1px solid var(--color-primary-300);
  border-radius: 8px;
  color: var(--color-primary-700);
  background: var(--color-primary-50);
  font-size: var(--text-sm);
}

.correction-overlay { z-index: 30; padding: 16px; }
.correction-dialog {
  width: min(100%, 440px);
  max-height: calc(100dvh - 32px - env(safe-area-inset-bottom));
  overflow: auto;
  border-radius: 14px;
  background: var(--color-bg-card);
  box-shadow: 0 16px 48px rgba(0, 0, 0, .24);
}
.correction-close {
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 24px;
}
.correction-body { display: flex; flex-direction: column; gap: 8px; padding: 16px; }
.correction-instance { margin: 0; color: var(--color-primary-700); font-weight: 600; overflow-wrap: anywhere; }
.correction-current, .correction-review-hint { margin: 0; color: var(--color-text-secondary); font-size: var(--text-sm); overflow-wrap: anywhere; }
.correction-review-hint { color: var(--color-warning); }
.correction-label { margin-top: 4px; color: var(--color-text-primary); font-size: var(--text-sm); font-weight: 600; }
.correction-input {
  width: 100%;
  min-height: 44px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  font: inherit;
  box-sizing: border-box;
}
.correction-reason { min-height: 80px; resize: vertical; }
.correction-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--color-border);
}
.correction-footer button { min-height: 40px; padding: 0 12px; border-radius: 8px; font-size: var(--text-sm); }
.correction-clear-btn, .correction-cancel-btn { border: 1px solid var(--color-border); background: var(--color-bg-elevated); color: var(--color-text-primary); }
.correction-clear-btn { margin-right: auto; }
.correction-save-btn { border: 1px solid var(--color-primary-500); background: var(--color-primary-500); color: #fff; }
.correction-footer button:disabled { opacity: .6; }

.recent-time {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

/* 底部操作栏 */
.bottom-bar {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  display: flex;
  gap: var(--space-3);
  padding: var(--space-4);
  padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom));
  background: var(--color-bg-card);
  border-top: 1px solid var(--color-border);
  max-width: 480px;
  margin: 0 auto;
}

.mobile-scan-page.has-mobile-tabbar .bottom-bar {
  bottom: calc(64px + env(safe-area-inset-bottom));
}

.bottom-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  height: 48px;
  border-radius: 12px;
  font-size: var(--text-base);
  font-weight: 500;
  border: none;
}

.bottom-btn svg {
  width: 20px;
  height: 20px;
}

.bottom-btn.secondary {
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
}

.bottom-btn.primary {
  background: var(--color-primary-500);
  color: white;
}

/* 弹窗 */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  z-index: 100;
}

.modal-content {
  width: 100%;
  max-width: 360px;
  background: var(--color-bg-card);
  border-radius: 20px;
  overflow: hidden;
}

.modal-header {
  padding: var(--space-5);
  text-align: center;
  border-bottom: 1px solid var(--color-border-light);
}

.modal-title {
  font-size: var(--text-lg);
  font-weight: 600;
  margin: 0;
}

.modal-body {
  padding: var(--space-5);
}

.asset-info {
  text-align: center;
  margin-bottom: var(--space-5);
}

.asset-code {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  color: var(--color-primary-600);
  background: var(--color-primary-50);
  padding: 4px 12px;
  border-radius: 6px;
  margin-bottom: var(--space-2);
}

.asset-name {
  display: block;
  font-size: var(--text-base);
  font-weight: 500;
}

.qty-section {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}

.qty-row {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
}

.qty-label {
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
}

.qty-value {
  font-size: var(--text-2xl);
  font-weight: 700;
}

.qty-value.expected {
  color: var(--color-text-tertiary);
}

.qty-divider {
  width: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-tertiary);
}

.qty-divider svg {
  width: 24px;
  height: 24px;
}

.qty-input-group {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.qty-btn {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-elevated);
  border: none;
  border-radius: 10px;
  font-size: var(--text-xl);
  font-weight: 500;
  color: var(--color-text-primary);
}

.qty-btn:active {
  background: var(--color-primary-100);
  color: var(--color-primary-600);
}

.qty-input {
  width: 60px;
  height: 40px;
  text-align: center;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  font-size: var(--text-lg);
  font-weight: 600;
  background: var(--color-bg-page);
}

.qty-alert {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: 10px;
  font-size: var(--text-sm);
  font-weight: 500;
}

.qty-alert svg {
  width: 18px;
  height: 18px;
}

.qty-alert.surplus {
  background: var(--color-primary-100);
  color: var(--color-success);
}

.qty-alert.missing {
  background: oklch(0.92 0.10 25);
  color: var(--color-danger);
}

.modal-footer {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-5);
  border-top: 1px solid var(--color-border-light);
}

.modal-btn {
  flex: 1;
  height: 48px;
  border-radius: 12px;
  font-size: var(--text-base);
  font-weight: 500;
  border: none;
}

.modal-btn.cancel {
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
}

.modal-btn.confirm {
  background: var(--color-primary-500);
  color: white;
}
</style>
