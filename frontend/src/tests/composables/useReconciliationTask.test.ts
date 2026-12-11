import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'

// Mutable mock state so each test can configure route.query / api responses independently.
// vi.hoisted keeps the object reference stable across vi.resetModules() re-evaluations.
const mockState = vi.hoisted(() => ({
  route: { query: {} as Record<string, unknown> },
  replace: vi.fn(),
  tasksResponse: { results: [] as unknown[], suppliers: [] as unknown[] },
  getTask: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => mockState.route,
  useRouter: () => ({ replace: mockState.replace }),
}))

vi.mock('@/api/reconciliation', () => ({
  getReconciliationTasks: vi.fn(async () => ({ data: mockState.tasksResponse })),
  getReconciliationTask: mockState.getTask,
}))

function taskResponse(id: string, supplierName = id) {
  return { data: { id, supplierName, period: '2026-09' } }
}

function deferTaskResponse() {
  let resolve!: (value: ReturnType<typeof taskResponse>) => void
  let reject!: (error: Error) => void
  const promise = new Promise<ReturnType<typeof taskResponse>>((done, fail) => {
    resolve = done
    reject = fail
  })
  mockState.getTask.mockReturnValueOnce(promise)
  return { resolve, reject }
}

async function importComposable() {
  const mod = await import('@/composables/useReconciliationTask')
  return mod.useReconciliationTask
}

describe('useReconciliationTask', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    vi.resetModules()
    mockState.route = { query: {} }
    mockState.tasksResponse = { results: [], suppliers: [] }
    mockState.getTask.mockReset().mockImplementation(async (id: string) => taskResponse(id))
  })

  it('exposes currentTaskId ref', async () => {
    const useReconciliationTask = await importComposable()
    const { currentTaskId } = useReconciliationTask()
    expect(currentTaskId.value).toBe('')
  })

  it('setTask updates currentTaskId', async () => {
    const useReconciliationTask = await importComposable()
    const { currentTaskId, setTask } = useReconciliationTask()
    const request = setTask('abc')
    expect(currentTaskId.value).toBe('abc')
    await request
  })

  it('initializes currentTaskId from route.query.task on first call', async () => {
    mockState.route = { query: { task: 'abc' } }
    const useReconciliationTask = await importComposable()
    const { currentTaskId, currentTask, taskSelectionVersion } = useReconciliationTask()
    await flushPromises()
    expect(currentTaskId.value).toBe('abc')
    expect(currentTask.value?.id).toBe('abc')
    expect(taskSelectionVersion.value).toBe(1)

    mockState.route.query.task = 'other'
    expect(useReconciliationTask().currentTaskId.value).toBe('abc')
    expect(mockState.getTask).toHaveBeenCalledTimes(1)
  })

  it('clears previous detail immediately and ignores an older response during a switch', async () => {
    const useReconciliationTask = await importComposable()
    const { currentTaskId, currentTask, taskLoading, taskLoadError, setTask } = useReconciliationTask()
    await setTask('a')
    const older = deferTaskResponse()
    const olderRequest = setTask('a')
    const latest = deferTaskResponse()
    const latestRequest = setTask('b')

    expect(currentTaskId.value).toBe('b')
    expect(currentTask.value).toBeNull()
    expect(taskLoading.value).toBe(true)

    latest.resolve(taskResponse('b'))
    await latestRequest
    older.resolve(taskResponse('a'))
    await olderRequest

    expect(currentTask.value?.id).toBe('b')
    expect(taskLoading.value).toBe(false)
    expect(taskLoadError.value).toBe(false)
  })

  it('keeps the latest selection when the user returns to the same task ID', async () => {
    const useReconciliationTask = await importComposable()
    const { currentTask, taskSelectionVersion, setTask } = useReconciliationTask()
    const firstA = deferTaskResponse()
    const firstRequest = setTask('a')
    await setTask('b')

    mockState.getTask.mockResolvedValueOnce(taskResponse('a', '当前版本'))
    await setTask('a')
    firstA.resolve(taskResponse('a', '旧版本'))
    await firstRequest

    expect(currentTask.value?.supplierName).toBe('当前版本')
    expect(taskSelectionVersion.value).toBe(3)
  })

  it('ignores an older failure while the current request is still loading', async () => {
    const useReconciliationTask = await importComposable()
    const { currentTask, taskLoading, taskLoadError, setTask } = useReconciliationTask()
    const older = deferTaskResponse()
    const olderRequest = setTask('a')
    const latest = deferTaskResponse()
    const latestRequest = setTask('b')

    older.reject(new Error('old failure'))
    await olderRequest
    expect(taskLoading.value).toBe(true)
    expect(taskLoadError.value).toBe(false)

    latest.resolve(taskResponse('b'))
    await latestRequest
    expect(currentTask.value?.id).toBe('b')
  })

  it('clears the selection and rejects the effect of in-flight responses', async () => {
    mockState.route.query = { other: 'retained' }
    const useReconciliationTask = await importComposable()
    const { clearTask, currentTask, currentTaskId, taskLoading, taskLoadError, taskSelectionVersion, setTask } = useReconciliationTask()
    const pending = deferTaskResponse()
    const request = setTask('a')
    mockState.route.query.task = 'a'
    clearTask()

    pending.resolve(taskResponse('a'))
    await request
    expect(currentTaskId.value).toBe('')
    expect(currentTask.value).toBeNull()
    expect(taskLoading.value).toBe(false)
    expect(taskLoadError.value).toBe(false)
    expect(taskSelectionVersion.value).toBe(2)
    expect(mockState.replace).toHaveBeenLastCalledWith({ query: { other: 'retained' } })
  })

  it('retries a failed refresh without changing the selection version', async () => {
    const useReconciliationTask = await importComposable()
    const { currentTask, taskLoading, taskLoadError, taskSelectionVersion, setTask } = useReconciliationTask()
    await setTask('a')
    const refresh = deferTaskResponse()
    const request = setTask('a')
    expect(currentTask.value?.id).toBe('a')
    expect(taskLoading.value).toBe(true)

    refresh.reject(new Error('current failure'))
    await request
    expect(currentTask.value).toBeNull()
    expect(taskLoadError.value).toBe(true)
    expect(taskLoading.value).toBe(false)

    const retry = setTask('a')
    expect(taskLoadError.value).toBe(false)
    await retry
    expect(currentTask.value?.id).toBe('a')
    expect(taskSelectionVersion.value).toBe(1)
    expect(mockState.getTask).toHaveBeenCalledTimes(3)
  })
})
