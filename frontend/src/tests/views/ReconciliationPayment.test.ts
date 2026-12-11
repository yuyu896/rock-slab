import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, h, inject, nextTick, provide, ref, type ComputedRef } from 'vue'
import type { AxiosResponse } from 'axios'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { ReconciliationPaymentSummary, ReconciliationTaskDetail } from '@/api/reconciliation'

const permissionState = vi.hoisted(() => ({
  can: vi.fn((_code: string) => true),
}))

const mockCurrentTaskId = ref('task-1')
const mockCurrentTask = ref<ReconciliationTaskDetail | null>(null)
const mockTaskSelectionVersion = ref(0)
const mockTaskRequestVersion = ref(0)
const mockTaskLoading = ref(false)
const mockTaskLoadError = ref(false)
const mockSetTask = vi.fn(async (_id: string) => {})

enableAutoUnmount(afterEach)

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn() },
}))

vi.mock('@/store/user', () => ({
  useUserStore: () => ({ isAdmin: false, can: permissionState.can }),
}))

vi.mock('@/utils/request', () => ({
  handleApiError: vi.fn((error: unknown) => {
    const msg = (error as { message?: string })?.message || '请求失败'
    return msg
  }),
}))

vi.mock('@/composables/useReconciliationTask', () => ({
  useReconciliationTask: () => ({
    currentTaskId: mockCurrentTaskId,
    currentTask: mockCurrentTask,
    taskSelectionVersion: mockTaskSelectionVersion,
    taskRequestVersion: mockTaskRequestVersion,
    taskLoading: mockTaskLoading,
    taskLoadError: mockTaskLoadError,
    taskOptions: { value: [] },
    loadTaskOptions: vi.fn(async () => {}),
    setTask: mockSetTask,
    clearTask: vi.fn(),
  }),
}))

vi.mock('@/api/reconciliation', () => ({
  getPaymentSummary: vi.fn(),
  exportPayment: vi.fn(),
  archiveReconciliationTask: vi.fn(),
}))

import ReconciliationPayment from '@/views/reconciliation/ReconciliationPayment.vue'
import {
  getPaymentSummary,
  exportPayment,
  archiveReconciliationTask,
} from '@/api/reconciliation'

const ButtonStub = defineComponent({
  emits: ['click'],
  setup(_props, { attrs, emit, slots }) {
    return () => h('button', { ...attrs, type: 'button', onClick: (event) => emit('click', event) }, slots.default?.())
  },
})

const TagStub = defineComponent({
  name: 'ElTag',
  props: { type: { type: String, default: '' }, size: { type: String, default: '' } },
  setup(_props, { slots }) {
    return () => h('span', { class: 'el-tag-stub' }, slots.default?.())
  },
})

const TooltipStub = defineComponent({
  name: 'ElTooltip',
  props: { content: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  setup(props, { slots }) {
    return () => h('div', { class: 'el-tooltip-stub' }, [
      h('span', { class: 'tooltip-content', 'data-content': props.content, 'data-disabled': String(props.disabled) }, props.content),
      slots.default?.(),
    ])
  },
})

const tableRowsKey = Symbol('tableRows')

const TableColumnStub = defineComponent({
  name: 'ElTableColumn',
  props: {
    type: { type: String, default: '' },
    label: { type: String, default: '' },
    prop: { type: String, default: '' },
    width: { type: [String, Number], default: '' },
    align: { type: String, default: '' },
  },
  setup(props, { slots }) {
    const rows = inject<ComputedRef<Array<Record<string, any>>>>(tableRowsKey)!
    return () => {
      return h('div', { class: 'table-col' }, [
        h('span', { class: 'col-label' }, props.label || props.prop),
        ...rows.value.map((row, index) => {
          const slotContent = slots.default?.({ row, $index: index, scope: { row } })
          const hasContent = Array.isArray(slotContent) ? slotContent.some((v) => v) : !!slotContent
          return h('div', { class: 'table-cell', key: index },
            hasContent ? slotContent : (props.prop ? [String(row[props.prop] ?? '')] : []))
        }),
      ])
    }
  },
})

const TableStub = defineComponent({
  name: 'ElTable',
  props: { data: { type: Array, default: () => [] } },
  setup(props, { attrs, slots }) {
    provide(tableRowsKey, computed(() => props.data as Array<Record<string, any>>))
    return () => h('div', { ...attrs, class: [attrs.class, 'table-stub'] }, [slots.default?.()])
  },
})

const mountPage = () => mount(ReconciliationPayment, {
  global: {
    stubs: {
      'el-button': ButtonStub,
      'el-table': TableStub,
      'el-table-column': TableColumnStub,
      'el-tag': TagStub,
      'el-tooltip': TooltipStub,
    },
    directives: { loading: {} },
  },
})

const mockBranches = [
  {
    branchId: 'b1',
    branchName: '杭州分公司',
    confirmedAmount: '2000.00',
    pendingAmount: '0.00',
    totalAmount: '2000.00',
    diffCount: 0,
    rows: [
      {
        serial: 'ABC001',
        internalCode: 'IC-1',
        resultType: 'matched',
        leaseStartDate: '2026-01-01',
        accountingDate: '2026-11-01',
        billingDays: 30,
        monthlyRent: '1000.00',
        monthAmount: '1000.00',
      },
      {
        serial: 'ABC003',
        internalCode: 'IC-3',
        resultType: 'matched',
        leaseStartDate: '2026-03-01',
        accountingDate: '2026-11-01',
        billingDays: 30,
        monthlyRent: '2000.00',
        monthAmount: '2000.00',
      },
    ],
  },
  {
    branchId: 'b2',
    branchName: '上海分公司',
    confirmedAmount: '500.00',
    pendingAmount: '1000.00',
    totalAmount: '1500.00',
    diffCount: 1,
    rows: [
      {
        serial: 'ABC002',
        internalCode: 'IC-2',
        resultType: 'order_only',
        leaseStartDate: null,
        accountingDate: null,
        billingDays: null,
        monthlyRent: null,
        monthAmount: '500.00',
      },
    ],
  },
]

function makeSummary(canArchive: boolean): ReconciliationPaymentSummary {
  return {
    confirmedAmount: '2500.00',
    pendingAmount: '1000.00',
    totalAmount: '3500.00',
    canArchive,
    branches: mockBranches,
  }
}

const taskOne: ReconciliationTaskDetail = {
  id: 'task-1', supplierId: 'supplier-1', supplierName: '甲供应商',
  period: '2026-11', billingPeriod: '2026-10', currentVersion: 3, status: 'draft',
  rowCount: 3, totalAmount: '3500.00', counts: {}, branchTotals: [],
  createdAt: '2026-11-01', uploadedAt: null, uploadedBy: null, archivedAt: null,
  comparisons: [], versions: [], unresolvedIssues: [],
}

const taskTwo: ReconciliationTaskDetail = {
  ...taskOne,
  id: 'task-2', supplierId: 'supplier-2', supplierName: '乙供应商',
  period: '2026-12', billingPeriod: '2026-09', currentVersion: 4,
}

const secondSummary: ReconciliationPaymentSummary = {
  ...makeSummary(false),
  confirmedAmount: '73.00', pendingAmount: '20.00', totalAmount: '93.00',
  branches: [{ ...mockBranches[0], branchId: 'b3', branchName: '苏州分公司', diffCount: 2 }],
}

function response<T>(data: T): AxiosResponse<T> {
  return { data } as AxiosResponse<T>
}

function deferred<T>() {
  let resolve!: (result: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function selectTask(id: string, detail: ReconciliationTaskDetail | null) {
  mockCurrentTaskId.value = id
  mockCurrentTask.value = detail
  mockTaskLoadError.value = false
  mockTaskLoading.value = Boolean(id && !detail)
  mockTaskSelectionVersion.value += 1
  mockTaskRequestVersion.value += 1
}

function button(wrapper: ReturnType<typeof mountPage>, label: string) {
  const match = wrapper.findAll('button').find((candidate) => candidate.text() === label)
  if (!match) throw new Error(`未找到按钮：${label}`)
  return match
}

describe('ReconciliationPayment 页3', () => {
  const confirmed = 'confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>

  beforeEach(() => {
    vi.resetAllMocks()
    permissionState.can.mockImplementation(() => true)
    selectTask(taskOne.id, taskOne)
    vi.mocked(getPaymentSummary).mockResolvedValue(response(makeSummary(true)))
    vi.mocked(ElMessageBox.confirm).mockResolvedValue(confirmed)
    vi.mocked(archiveReconciliationTask).mockResolvedValue(response({ ...taskOne, status: 'archived' }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('渲染金额汇总（已确认/待确认/本月应计）', async () => {
    const wrapper = mountPage()
    await flushPromises()

    expect(getPaymentSummary).toHaveBeenCalledWith('task-1')

    const cards = wrapper.findAll('.amount-card')
    expect(cards).toHaveLength(3)

    expect(cards[0].text()).toContain('已确认')
    expect(cards[0].text()).toContain('¥2,500.00')

    expect(cards[1].text()).toContain('待确认')
    expect(cards[1].text()).toContain('¥1,000.00')

    expect(cards[2].text()).toContain('本月应计')
    expect(cards[2].text()).toContain('¥3,500.00')
  })

  it('canArchive=false 时归档按钮禁用且 tooltip 显示未处理差异数', async () => {
    // b2 has diffCount=1 => pendingRowCount = 1
    vi.mocked(getPaymentSummary).mockResolvedValue(response(makeSummary(false)))

    const wrapper = mountPage()
    await flushPromises()

    const tooltip = wrapper.findComponent(TooltipStub)
    expect(tooltip.exists()).toBe(true)
    expect(tooltip.props('disabled')).toBe(false)
    expect(tooltip.props('content')).toBe('仍有 1 条差异未处理')

    expect(button(wrapper, '归档').element.disabled).toBe(true)
  })

  it('显示当前任务的供应商、月份、版本和分公司明细', async () => {
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.get('.supplier-banner').text()).toContain('甲供应商')
    expect(wrapper.get('.supplier-banner').text()).toContain('对账月份 2026-11')
    expect(wrapper.get('.supplier-banner').text()).toContain('结算账期 2026-10')
    expect(wrapper.get('.supplier-banner').text()).toContain('v3')
    expect(wrapper.text()).toContain('杭州分公司')
    expect(wrapper.text()).toContain('上海分公司')
  })

  it('切换时清除旧金额和明细，等当前任务的详情和汇总就绪', async () => {
    const nextSummary = deferred<AxiosResponse<ReconciliationPaymentSummary>>()
    vi.mocked(getPaymentSummary).mockResolvedValueOnce(response(makeSummary(true))).mockReturnValueOnce(nextSummary.promise)
    const wrapper = mountPage()
    await flushPromises()

    selectTask(taskTwo.id, taskOne)
    mockTaskLoading.value = true
    await nextTick()
    expect(wrapper.text()).not.toContain('甲供应商')
    expect(wrapper.text()).not.toContain('¥3,500.00')
    expect(wrapper.text()).not.toContain('杭州分公司')
    expect(button(wrapper, '导出').element.disabled).toBe(true)
    expect(button(wrapper, '归档').element.disabled).toBe(true)
    expect(getPaymentSummary).toHaveBeenLastCalledWith(taskTwo.id)

    nextSummary.resolve(response(secondSummary))
    await flushPromises()
    expect(wrapper.text()).not.toContain('¥93.00')
    expect(button(wrapper, '导出').element.disabled).toBe(true)

    mockCurrentTask.value = taskTwo
    mockTaskLoading.value = false
    await nextTick()
    expect(wrapper.get('.supplier-banner').text()).toContain('乙供应商')
    expect(wrapper.get('.supplier-banner').text()).toContain('对账月份 2026-12')
    expect(wrapper.get('.supplier-banner').text()).toContain('结算账期 2026-09')
    expect(wrapper.get('.supplier-banner').text()).toContain('v4')
    expect(wrapper.text()).toContain('¥93.00')
    expect(wrapper.text()).toContain('苏州分公司')
    expect(button(wrapper, '导出').element.disabled).toBe(false)
    expect(button(wrapper, '归档').element.disabled).toBe(true)
  })

  it('快速切回同一任务时只保留最新汇总并忽略旧请求失败', async () => {
    const first = deferred<AxiosResponse<ReconciliationPaymentSummary>>()
    const second = deferred<AxiosResponse<ReconciliationPaymentSummary>>()
    const latest = deferred<AxiosResponse<ReconciliationPaymentSummary>>()
    vi.mocked(getPaymentSummary)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(latest.promise)
    const wrapper = mountPage()

    selectTask(taskTwo.id, taskTwo)
    selectTask(taskOne.id, taskOne)
    await nextTick()
    expect(getPaymentSummary).toHaveBeenNthCalledWith(1, taskOne.id)
    expect(getPaymentSummary).toHaveBeenNthCalledWith(2, taskTwo.id)
    expect(getPaymentSummary).toHaveBeenNthCalledWith(3, taskOne.id)

    second.reject(new Error('旧请求失败'))
    await flushPromises()
    expect(wrapper.text()).not.toContain('加载待付金额失败')
    expect(ElMessage.error).not.toHaveBeenCalled()
    expect(button(wrapper, '导出').element.disabled).toBe(true)

    latest.resolve(response({ ...makeSummary(false), totalAmount: '412.00' }))
    await flushPromises()
    first.resolve(response(makeSummary(true)))
    await flushPromises()
    expect(wrapper.text()).toContain('¥412.00')
    expect(wrapper.text()).not.toContain('¥3,500.00')
    expect(button(wrapper, '归档').element.disabled).toBe(true)
  })

  it('刷新当前任务后只显示本次请求的汇总', async () => {
    const first = deferred<AxiosResponse<ReconciliationPaymentSummary>>()
    const refreshed = deferred<AxiosResponse<ReconciliationPaymentSummary>>()
    vi.mocked(getPaymentSummary).mockReturnValueOnce(first.promise).mockReturnValueOnce(refreshed.promise)
    const wrapper = mountPage()

    mockTaskLoading.value = true
    mockTaskRequestVersion.value += 1
    await nextTick()
    expect(getPaymentSummary).toHaveBeenNthCalledWith(1, taskOne.id)
    expect(getPaymentSummary).toHaveBeenNthCalledWith(2, taskOne.id)

    refreshed.resolve(response({ ...makeSummary(false), totalAmount: '412.00' }))
    mockTaskLoading.value = false
    await flushPromises()
    first.resolve(response(makeSummary(true)))
    await flushPromises()

    expect(wrapper.text()).toContain('¥412.00')
    expect(wrapper.text()).not.toContain('¥3,500.00')
    expect(button(wrapper, '归档').element.disabled).toBe(true)
  })

  it('清空任务后忽略迟到的付款响应', async () => {
    const pending = deferred<AxiosResponse<ReconciliationPaymentSummary>>()
    vi.mocked(getPaymentSummary).mockReturnValueOnce(pending.promise)
    const wrapper = mountPage()

    selectTask('', null)
    pending.resolve(response(makeSummary(true)))
    await flushPromises()
    expect(wrapper.text()).toContain('尚未选择对账任务')
    expect(wrapper.text()).not.toContain('甲供应商')
    expect(wrapper.text()).not.toContain('¥3,500.00')
    expect(wrapper.findAll('button')).toHaveLength(0)
  })

  it('重试当前任务的付款汇总失败', async () => {
    vi.mocked(getPaymentSummary).mockRejectedValueOnce(new Error('付款服务暂不可用'))
    const wrapper = mountPage()
    await flushPromises()
    expect(wrapper.text()).toContain('加载待付金额失败')
    expect(wrapper.text()).not.toContain('¥3,500.00')
    expect(button(wrapper, '归档').element.disabled).toBe(true)

    await button(wrapper, '重试').trigger('click')
    await flushPromises()
    expect(getPaymentSummary).toHaveBeenCalledTimes(2)
    expect(getPaymentSummary).toHaveBeenLastCalledWith(taskOne.id)
    expect(wrapper.text()).not.toContain('加载待付金额失败')
    expect(wrapper.text()).toContain('¥3,500.00')
  })

  it('重试当前任务的详情失败', async () => {
    mockCurrentTask.value = null
    mockTaskLoadError.value = true
    mockSetTask.mockImplementationOnce(async () => {
      mockTaskLoadError.value = false
      mockCurrentTask.value = taskOne
      mockTaskRequestVersion.value += 1
    })
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.text()).toContain('加载对账任务失败')
    expect(wrapper.text()).not.toContain('¥3,500.00')
    expect(button(wrapper, '导出').element.disabled).toBe(true)
    await button(wrapper, '重试').trigger('click')
    await flushPromises()
    expect(mockSetTask).toHaveBeenCalledWith(taskOne.id)
    expect(wrapper.text()).not.toContain('加载对账任务失败')
    expect(wrapper.text()).toContain('¥3,500.00')
  })

  it('导出响应在切换后返回时继续使用发起任务的工作簿和文件名', async () => {
    const pendingExport = deferred<AxiosResponse<Blob>>()
    vi.mocked(exportPayment).mockReturnValueOnce(pendingExport.promise)
    const workbook = new Blob(['test'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const createObjectURL = vi.fn(() => 'blob:test-url')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const onDownload = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      onDownload(this.download)
    })
    const wrapper = mountPage()
    await flushPromises()

    await button(wrapper, '导出').trigger('click')
    selectTask(taskTwo.id, taskTwo)
    await flushPromises()
    expect(wrapper.text()).toContain('乙供应商')
    pendingExport.resolve(response(workbook))
    await flushPromises()

    expect(exportPayment).toHaveBeenCalledExactlyOnceWith(taskOne.id)
    expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(workbook)
    expect(onDownload).toHaveBeenCalledExactlyOnceWith('付款明细-2026-11-甲供应商.xlsx')
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test-url')
  })

  it('归档确认显示供应商和两个账期，确认后提交并刷新同一任务', async () => {
    const confirmation = deferred<typeof confirmed>()
    vi.mocked(ElMessageBox.confirm).mockReturnValueOnce(confirmation.promise)
    mockSetTask.mockImplementationOnce(async () => {
      mockCurrentTask.value = { ...taskOne, status: 'archived' }
      mockTaskRequestVersion.value += 1
    })
    const wrapper = mountPage()
    await flushPromises()

    await button(wrapper, '归档').trigger('click')
    const message = vi.mocked(ElMessageBox.confirm).mock.calls[0]?.[0]
    expect(message).toContain(taskOne.supplierName)
    expect(message).toContain(taskOne.period)
    expect(message).toContain(taskOne.billingPeriod)
    expect(archiveReconciliationTask).not.toHaveBeenCalled()

    confirmation.resolve(confirmed)
    await flushPromises()
    expect(archiveReconciliationTask).toHaveBeenCalledExactlyOnceWith(taskOne.id)
    expect(mockSetTask).toHaveBeenCalledExactlyOnceWith(taskOne.id)
    expect(vi.mocked(getPaymentSummary).mock.calls.map(([id]) => id)).toEqual([taskOne.id, taskOne.id])
    expect(button(wrapper, '归档').element.disabled).toBe(true)
  })

  it('归档确认期间切换后选回原任务，仍提示重新核对且不提交', async () => {
    const confirmation = deferred<typeof confirmed>()
    vi.mocked(ElMessageBox.confirm).mockReturnValueOnce(confirmation.promise)
    const wrapper = mountPage()
    await flushPromises()

    await button(wrapper, '归档').trigger('click')
    selectTask(taskTwo.id, taskTwo)
    selectTask(taskOne.id, taskOne)
    await flushPromises()

    confirmation.resolve(confirmed)
    await flushPromises()
    expect(archiveReconciliationTask).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalledWith('当前对账任务或归档条件已变化，请重新核对')
  })

  it('归档确认期间同一任务的新版本已载入，提示重新核对且不提交', async () => {
    const confirmation = deferred<typeof confirmed>()
    vi.mocked(ElMessageBox.confirm).mockReturnValueOnce(confirmation.promise)
    const wrapper = mountPage()
    await flushPromises()

    await button(wrapper, '归档').trigger('click')
    mockCurrentTask.value = { ...taskOne, currentVersion: 4 }
    await nextTick()
    expect(wrapper.get('.supplier-banner').text()).toContain('v4')

    confirmation.resolve(confirmed)
    await flushPromises()
    expect(archiveReconciliationTask).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalledWith('当前对账任务或归档条件已变化，请重新核对')
  })

  it('同一任务刷新后出现未处理差异时，归档确认不提交', async () => {
    const confirmation = deferred<typeof confirmed>()
    vi.mocked(ElMessageBox.confirm).mockReturnValueOnce(confirmation.promise)
    const wrapper = mountPage()
    await flushPromises()
    await button(wrapper, '归档').trigger('click')

    vi.mocked(getPaymentSummary).mockResolvedValueOnce(response(makeSummary(false)))
    mockTaskRequestVersion.value += 1
    await flushPromises()
    expect(wrapper.findComponent(TooltipStub).props('content')).toBe('仍有 1 条差异未处理')

    confirmation.resolve(confirmed)
    await flushPromises()
    expect(archiveReconciliationTask).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenCalledWith('当前对账任务或归档条件已变化，请重新核对')
  })

  it('归档请求完成时已切换任务，不刷新当前付款汇总', async () => {
    const pendingArchive = deferred<AxiosResponse<ReconciliationTaskDetail>>()
    vi.mocked(archiveReconciliationTask).mockReturnValueOnce(pendingArchive.promise)
    const wrapper = mountPage()
    await flushPromises()

    await button(wrapper, '归档').trigger('click')
    await flushPromises()
    selectTask(taskTwo.id, taskTwo)
    await flushPromises()
    pendingArchive.resolve(response({ ...taskOne, status: 'archived' }))
    await flushPromises()

    expect(archiveReconciliationTask).toHaveBeenCalledExactlyOnceWith(taskOne.id)
    expect(mockSetTask).not.toHaveBeenCalled()
    expect(vi.mocked(getPaymentSummary).mock.calls.map(([id]) => id)).toEqual([taskOne.id, taskTwo.id])
  })

  it('仅有查看权限时可以导出，归档操作不可用', async () => {
    permissionState.can.mockImplementation((code) => code === 'view_reconciliation')
    const wrapper = mountPage()
    await flushPromises()

    expect(button(wrapper, '导出').element.disabled).toBe(false)
    expect(wrapper.findAll('button').some((candidate) => candidate.text() === '归档')).toBe(false)
    expect(archiveReconciliationTask).not.toHaveBeenCalled()
  })

  it('缺少查看权限时隐藏导出操作', async () => {
    permissionState.can.mockImplementation(() => false)
    const wrapper = mountPage()
    await flushPromises()

    expect(wrapper.findAll('button').some((candidate) => candidate.text() === '导出')).toBe(false)
    expect(exportPayment).not.toHaveBeenCalled()
  })
})
