import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getReconciliationTasks, getReconciliationTask } from '@/api/reconciliation'
import type { ReconciliationTaskDetail } from '@/api/reconciliation'

// Module-level refs — shared state across all component instances (singleton pattern)
const currentTaskId = ref('')
const currentTask = ref<ReconciliationTaskDetail | null>(null)
const taskOptions = ref<Array<{ value: string; label: string }>>([])
const taskLoading = ref(false)
const taskLoadError = ref(false)
const taskSelectionVersion = ref(0)
const taskRequestVersion = ref(0)
// Guard: track whether we've already restored from URL so it only runs once per session
let restoredFromUrl = false

export function useReconciliationTask() {
  const route = useRoute()
  const router = useRouter()

  async function loadTaskOptions() {
    try {
      const { data } = await getReconciliationTasks()
      taskOptions.value = (data.results ?? []).map((task) => ({
        value: task.id,
        label: `${task.supplierName} ${task.period}`,
      }))
    } catch {
      // silently ignore — caller decides error handling
    }
  }

  async function setTask(id: string) {
    if (!id) return
    taskLoading.value = true
    taskLoadError.value = false
    if (currentTaskId.value !== id) {
      currentTask.value = null
      currentTaskId.value = id
      taskSelectionVersion.value++
    }
    const requestVersion = ++taskRequestVersion.value
    void updateTaskQuery(id)

    try {
      const { data } = await getReconciliationTask(id)
      if (requestVersion === taskRequestVersion.value) currentTask.value = data
    } catch {
      if (requestVersion === taskRequestVersion.value) {
        currentTask.value = null
        taskLoadError.value = true
      }
    } finally {
      if (requestVersion === taskRequestVersion.value) taskLoading.value = false
    }
  }

  async function updateTaskQuery(id: string) {
    const query = { ...route.query }
    if (id) query.task = id
    else delete query.task
    try {
      await router.replace({ query })
    } catch {
      // Navigation failure does not affect the current selection or detail request.
    }
  }

  function clearTask() {
    currentTaskId.value = ''
    currentTask.value = null
    taskLoading.value = false
    taskLoadError.value = false
    taskSelectionVersion.value++
    taskRequestVersion.value++
    void updateTaskQuery('')
  }

  // Fix 1: initialise from route.query.task on first call (once per session)
  if (!restoredFromUrl) {
    restoredFromUrl = true
    const queryTask = route.query.task
    if (typeof queryTask === 'string' && queryTask) {
      void setTask(queryTask)
    }
  }

  return {
    currentTaskId,
    currentTask,
    taskLoading,
    taskLoadError,
    taskSelectionVersion,
    taskRequestVersion,
    taskOptions,
    loadTaskOptions,
    setTask,
    clearTask,
  }
}
