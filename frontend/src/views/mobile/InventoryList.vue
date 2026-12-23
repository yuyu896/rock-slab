<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { approveInventory, getInventoryTasks, rejectInventory, recountInventory, startInventory as startInventoryApi } from '@/api/inventories'
import { ElMessage } from 'element-plus/es/components/message/index.mjs'
import { ElMessageBox } from 'element-plus/es/components/message-box/index.mjs'
import { useUserStore } from '@/store/user'
import { handleApiError } from '@/utils/request'
import ApprovePreviewDialog from '@/views/inventory/ApprovePreviewDialog.vue'

const router = useRouter()
const userStore = useUserStore()
const tasks = ref<any[]>([])
const loading = ref(false)
const busyTaskId = ref<string | null>(null)
const approvePreviewTask = ref<any | null>(null)
const approvePreviewVisible = ref(false)
const approvePreviewRef = ref<InstanceType<typeof ApprovePreviewDialog> | null>(null)
const canReview = computed(() => userStore.can('review_inventory'))
const canManage = computed(() => userStore.can('edit_inventory'))
const canViewTasks = computed(() => userStore.can('view_inventory') || canManage.value)
const activeTab = ref<'in_progress' | 'pending' | 'completed'>(
  canReview.value && !canViewTasks.value ? 'pending' : 'in_progress',
)

const statusLabels: Record<string, string> = {
  pending: '待盘点',
  in_progress: '盘点中',
  pending_review: '待审核',
  completed: '已完成',
  rejected: '已驳回',
  cancelled: '已作废',
}

const statusColors: Record<string, string> = {
  pending: 'var(--color-text-tertiary)',
  in_progress: 'var(--color-primary-500)',
  pending_review: 'var(--color-warning)',
  completed: 'var(--color-success)',
  rejected: 'var(--color-danger)',
  cancelled: 'var(--color-text-tertiary)',
}

async function fetchTasks() {
  if (activeTab.value === 'pending' ? !canReview.value : !canViewTasks.value) {
    tasks.value = []
    return
  }
  loading.value = true
  try {
    const statusMap: Record<string, string> = {
      in_progress: 'pending,in_progress',
      pending: 'pending_review',
      completed: 'completed,rejected,cancelled',
    }
    const { data } = await getInventoryTasks({
      status: statusMap[activeTab.value],
      pageSize: 50,
    })
    tasks.value = data.results || []
  } catch (error) {
    ElMessage.error('获取盘点任务失败')
  } finally {
    loading.value = false
  }
}

/** 待盘点先开始，驳回任务先重盘，只有进行中任务进入写入页面。 */
async function startInventory(task: any) {
  if (!canManage.value || busyTaskId.value) return
  if (!['pending', 'in_progress', 'rejected'].includes(task.status)) {
    ElMessage.info(task.status === 'pending_review' ? '任务待审核，暂不能继续盘点' : '当前任务状态不允许盘点')
    return
  }

  busyTaskId.value = task.id
  try {
    if (task.status === 'pending') {
      await startInventoryApi(task.id)
      ElMessage.success('盘点已开始')
    } else if (task.status === 'rejected') {
      await ElMessageBox.confirm('该任务已驳回，确认清空原盘点结果并重新开始？', '重新盘点', { type: 'warning' })
      await recountInventory(task.id, { reset_scope: 'all' })
      ElMessage.success('已重新开始盘点')
    }
    router.push(`/mobile/inventory/${task.id}`)
  } catch (error: any) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(handleApiError(error))
    await fetchTasks()
  } finally {
    busyTaskId.value = null
  }
}

async function approveTask(task: any) {
  if (!canReview.value || task.status !== 'pending_review') return
  approvePreviewTask.value = task
  approvePreviewVisible.value = true
}

async function confirmApprove() {
  const task = approvePreviewTask.value
  if (!canReview.value || !task) return
  try {
    await approveInventory(task.id)
    ElMessage.success('审批通过')
    approvePreviewVisible.value = false
    approvePreviewTask.value = null
    await fetchTasks()
  } catch (error: any) {
    approvePreviewRef.value?.done()
    ElMessage.error(`审批未完成，盘点任务和关联更正均未生效：${handleApiError(error)}`)
  }
}

async function rejectTask(task: any) {
  if (!canReview.value || task.status !== 'pending_review') return
  try {
    const { value } = await ElMessageBox.prompt('请输入驳回原因', '驳回盘点审批', {
      inputValidator: (value: string) => value.trim() ? true : '请输入驳回原因',
    })
    await rejectInventory(task.id, { reason: value })
    ElMessage.success('已驳回')
    await fetchTasks()
  } catch (error: any) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || '驳回失败')
  }
}

function formatDate(dateStr: string): string {
  if (!dateStr) return '-'
  return new Date(dateStr).toLocaleDateString('zh-CN')
}

onMounted(() => {
  fetchTasks()
})
</script>

<template>
  <div class="inventory-list-page">
    <div class="page-header">
      <h1>盘点任务</h1>
    </div>

    <!-- Tab 切换 -->
    <div class="tab-bar" role="tablist" aria-label="盘点任务状态">
      <button v-if="canViewTasks" type="button" role="tab" :aria-selected="activeTab === 'in_progress'" :class="{ active: activeTab === 'in_progress' }" @click="activeTab = 'in_progress'; fetchTasks()">
        进行中
      </button>
      <button v-if="canReview" type="button" role="tab" :aria-selected="activeTab === 'pending'" :class="{ active: activeTab === 'pending' }" @click="activeTab = 'pending'; fetchTasks()">
        待审核
      </button>
      <button v-if="canViewTasks" type="button" role="tab" :aria-selected="activeTab === 'completed'" :class="{ active: activeTab === 'completed' }" @click="activeTab = 'completed'; fetchTasks()">
        已完成
      </button>
    </div>

    <!-- 任务列表 -->
    <div class="task-list">
      <div
        v-for="task in tasks"
        :key="task.id"
        class="task-card"
        :class="{ clickable: canManage && ['pending', 'in_progress', 'rejected'].includes(task.status) }"
      >
        <button type="button" class="task-open-button" :disabled="!canManage || !['pending', 'in_progress', 'rejected'].includes(task.status)" @click="startInventory(task)">
          <div class="task-header">
            <span class="task-status" :style="{ color: statusColors[task.status] }">
              {{ statusLabels[task.status] }}
            </span>
            <span class="task-date">{{ formatDate(task.createdAt) }}</span>
          </div>
          <div class="task-body">
            <h3 class="task-name">{{ task.name }}</h3>
            <p class="task-branch">{{ task.branchName || '全部分公司' }}</p>
          </div>
        </button>
        <div class="task-footer">
          <div class="progress-info">
            <span class="progress-text">{{ task.checkedCount || 0 }} / {{ task.totalCount || 0 }}</span>
            <div class="progress-bar">
              <div
                class="progress-fill"
                :style="{
                  width: `${task.totalCount ? (task.checkedCount / task.totalCount * 100) : 0}%`,
                  background: statusColors[task.status]
                }"
              />
            </div>
          </div>
          <div v-if="canReview && task.status === 'pending_review'" class="review-actions">
            <button type="button" class="reject-button" @click.stop="rejectTask(task)">驳回</button>
            <button type="button" class="approve-button" @click.stop="approveTask(task)">通过</button>
          </div>
          <svg v-if="canManage && ['pending', 'in_progress', 'rejected'].includes(task.status)" class="arrow-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="9 18 15 12 9 6"/>
          </svg>
        </div>
      </div>

      <div v-if="!tasks.length && !loading" class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>
        </svg>
        <p>暂无盘点任务</p>
      </div>
    </div>
  </div>
  <ApprovePreviewDialog
    ref="approvePreviewRef"
    :visible="approvePreviewVisible"
    :task-id="approvePreviewTask?.id || ''"
    :task-name="approvePreviewTask?.name || ''"
    @close="approvePreviewVisible = false"
    @confirm="confirmApprove"
  />
</template>

<style scoped>
.inventory-list-page {
  padding: var(--space-4);
}

.page-header {
  margin-bottom: var(--space-4);
}

.page-header h1 {
  font-size: 20px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.tab-bar {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.tab-bar button {
  flex: 1;
  height: 40px;
  border: none;
  border-radius: 8px;
  font-size: 14px;
  background: var(--color-bg-card);
  color: var(--color-text-secondary);
}

.task-card.clickable { cursor: pointer; }
.task-open-button { width: 100%; padding: 0; border: 0; background: transparent; text-align: left; color: inherit; }
.task-open-button:not(:disabled) { cursor: pointer; }

.tab-bar button.active {
  background: var(--color-primary-500);
  color: white;
}

.task-card {
  background: var(--color-bg-card);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: var(--space-4);
  margin-bottom: var(--space-3);
  cursor: pointer;
}

.task-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-2);
}

.task-status {
  font-size: 12px;
  font-weight: 500;
}

.task-date {
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.task-name {
  font-size: 16px;
  font-weight: 500;
  color: var(--color-text-primary);
  margin: 0;
}

.task-branch {
  font-size: 13px;
  color: var(--color-text-secondary);
  margin: 4px 0 0;
}

.task-footer {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--space-3);
}

.review-actions { display: flex; gap: var(--space-2); }
.review-actions button { min-height: 44px; padding: 0 12px; border-radius: 6px; font-size: 13px; cursor: pointer; }
.reject-button { border: 1px solid var(--color-danger); background: var(--color-bg-card); color: var(--color-danger); }
.approve-button { border: 1px solid var(--color-primary-500); background: var(--color-primary-500); color: #fff; }

.progress-info {
  flex: 1;
}

.progress-text {
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.progress-bar {
  height: 4px;
  background: var(--color-bg-elevated);
  border-radius: 2px;
  margin-top: 4px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.3s;
}

.arrow-icon {
  width: 20px;
  height: 20px;
  color: var(--color-text-tertiary);
}

.empty-state {
  padding: var(--space-8);
  text-align: center;
  color: var(--color-text-tertiary);
}

.empty-state svg {
  width: 48px;
  height: 48px;
  margin-bottom: var(--space-3);
}
</style>
