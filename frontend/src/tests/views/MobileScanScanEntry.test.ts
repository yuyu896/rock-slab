import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

const scannerHarness = vi.hoisted(() => ({
  onDetect: null as ((code: string) => void) | null,
  failStart: false,
  start: vi.fn(),
  stop: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 't-1' } }),
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/api/inventories', () => ({
  getInventoryTask: vi.fn(),
  getInventoryProgress: vi.fn(),
  checkInventoryItem: vi.fn(),
  checkInventoryInstance: vi.fn(),
  getInventoryChecks: vi.fn(),
  getInventoryReport: vi.fn(),
  getInventoryScanItems: vi.fn(),
  updateInventoryInstanceAssigneeCorrection: vi.fn(),
  submitInventory: vi.fn(),
}))

vi.mock('@/api/departments', () => ({
  getAssigneeDepartmentOptions: vi.fn(),
}))

vi.mock('@/store/user', () => ({
  useUserStore: () => ({ can: (code: string) => {
    if (code === 'edit_inventory') return permissionState.canManage
    if (code === 'change_instance_assignee') return permissionState.canCorrect
    return false
  } }),
}))

const permissionState = vi.hoisted(() => ({ canManage: true, canCorrect: true }))

vi.mock('@/api/assets', () => ({ getAssetStocks: vi.fn() }))

vi.mock('@/composables/useBarcodeScanner', async () => {
  const { ref } = await import('vue')
  return {
    useBarcodeScanner: (_videoRef: unknown, options: { onDetect: (code: string) => void }) => {
      const active = ref(false)
      const error = ref('')
      scannerHarness.onDetect = options.onDetect
      return {
        active,
        error,
        start: vi.fn(async () => {
          scannerHarness.start()
          if (scannerHarness.failStart) {
            error.value = '无法访问摄像头（NotAllowedError），请检查权限或改用手动输入'
            return
          }
          active.value = true
        }),
        stop: vi.fn(() => {
          scannerHarness.stop()
          active.value = false
        }),
      }
    },
  }
})

import MobileScan from '@/views/MobileScan.vue'
import { getInventoryTask, getInventoryProgress, getInventoryChecks, getInventoryScanItems, getInventoryReport, checkInventoryInstance, updateInventoryInstanceAssigneeCorrection } from '@/api/inventories'
import { getAssigneeDepartmentOptions } from '@/api/departments'

function mockTask(kind: string) {
  vi.mocked(getInventoryTask).mockResolvedValue({
    data: { id: 't-1', name: '测试任务', branch: '北京分公司', inventoryKind: kind, status: 'in_progress' },
  } as any)
  vi.mocked(getInventoryProgress).mockResolvedValue({
    data: { totalItems: 10, checkedItems: 3, surplusCount: 0, missingCount: 0 },
  } as any)
  vi.mocked(getInventoryScanItems).mockResolvedValue({ data: [] } as any)
}

async function mountPage() {
  const wrapper = mount(MobileScan)
  await flushPromises()
  return wrapper
}

describe('MobileScan 扫码入口按任务类型条件渲染', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    scannerHarness.onDetect = null
    scannerHarness.failStart = false
    permissionState.canManage = true
    permissionState.canCorrect = true
    vi.mocked(getInventoryChecks).mockResolvedValue({ data: { results: [] } } as any)
  })

  it('数量盘任务：无摄像头按钮、无不支持提示，编号输入定位保留', async () => {
    mockTask('stock')
    const wrapper = await mountPage()
    expect(wrapper.find('.camera-toggle-btn').exists()).toBe(false)
    expect(wrapper.find('.camera-not-supported').exists()).toBe(false)
    expect(wrapper.find('.scan-input').exists()).toBe(true)
    expect(getInventoryScanItems).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('实例盘任务（旧路由深链）：摄像头入口保留并可使用 jsQR 回退，不显示相机错误', async () => {
    mockTask('instance')
    const wrapper = await mountPage()
    expect(wrapper.find('.camera-toggle-btn').exists()).toBe(true)
    expect(wrapper.find('.camera-error').exists()).toBe(false)
    expect(getInventoryScanItems).toHaveBeenCalledWith('t-1', { page: 1, pageSize: 20 })
    expect(getInventoryReport).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('识别到实例编号后调用现有核对流程一次并关闭摄像头', async () => {
    const item = {
      id: 'item-camera', instance: 'instance-camera', instanceCode: 'AS-CAM-01',
      assetName: '扫码测试设备', holder: '张三', result: 'unchecked', checkedAt: null,
    }
    mockTask('instance')
    vi.mocked(getInventoryScanItems).mockResolvedValue({ data: [item] } as any)
    vi.mocked(checkInventoryInstance).mockResolvedValue({
      data: { ...item, result: 'matched', checkedAt: '2026-12-23T09:00:00Z' },
    } as any)

    const wrapper = await mountPage()
    await wrapper.find('.camera-toggle-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.camera-view').exists()).toBe(true)

    scannerHarness.onDetect?.('AS-CAM-01')
    await flushPromises()

    expect(checkInventoryInstance).toHaveBeenCalledOnce()
    expect(checkInventoryInstance).toHaveBeenCalledWith('t-1', { instanceId: 'instance-camera', found: true })
    expect(scannerHarness.stop).toHaveBeenCalledOnce()
    expect(wrapper.find('.camera-view').exists()).toBe(false)
    wrapper.unmount()
  })

  it('未识别到二维码时保持摄像头会话，且不触发实例核对', async () => {
    mockTask('instance')
    const wrapper = await mountPage()
    await wrapper.find('.camera-toggle-btn').trigger('click')
    await flushPromises()

    expect(wrapper.find('.camera-view').exists()).toBe(true)
    expect(checkInventoryInstance).not.toHaveBeenCalled()
    expect(wrapper.find('.camera-error').exists()).toBe(false)
    wrapper.unmount()
  })

  it('摄像头启动失败时展示错误并保留手动输入核对', async () => {
    const item = {
      id: 'item-manual', instance: 'instance-manual', instanceCode: 'AS-MANUAL-01',
      assetName: '手动核对设备', result: 'unchecked', checkedAt: null,
    }
    mockTask('instance')
    scannerHarness.failStart = true
    vi.mocked(getInventoryScanItems).mockResolvedValue({ data: [item] } as any)
    vi.mocked(checkInventoryInstance).mockResolvedValue({
      data: { ...item, result: 'matched', checkedAt: '2026-12-23T09:00:00Z' },
    } as any)

    const wrapper = await mountPage()
    await wrapper.find('.camera-toggle-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.camera-error').text()).toContain('NotAllowedError')
    expect(wrapper.find('.camera-view').exists()).toBe(false)

    await wrapper.find('.scan-input').setValue('AS-MANUAL-01')
    await wrapper.find('.scan-btn').trigger('click')
    await flushPromises()
    expect(checkInventoryInstance).toHaveBeenCalledWith('t-1', { instanceId: 'instance-manual', found: true })
    wrapper.unmount()
  })

  it('缺少维护权限时不加载盘点数据或显示操作入口', async () => {
    permissionState.canManage = false
    const wrapper = await mountPage()

    expect(getInventoryTask).not.toHaveBeenCalled()
    expect(getInventoryProgress).not.toHaveBeenCalled()
    expect(wrapper.find('.scan-btn').exists()).toBe(false)
    expect(wrapper.find('.bottom-btn.primary').exists()).toBe(false)
    wrapper.unmount()
  })

  it('有权限的盘点员可在核对后记录使用人更正，档案数据只作为待审批内容展示', async () => {
    const item = {
      id: 'item-1', instance: 'instance-1', instanceCode: 'AS-001', serialNumber: 'SN-1',
      assetName: '测试电脑', holder: '张三', department: '行政部', departmentId: 'dept-1',
      instanceStatus: '在用', result: 'unchecked', checkedAt: null,
    }
    mockTask('instance')
    vi.mocked(getInventoryScanItems)
      .mockResolvedValueOnce({ data: [item] } as any)
      .mockResolvedValue({ data: [{ ...item, result: 'matched', checkedAt: '2026-12-23T09:00:00Z' }] } as any)
    vi.mocked(checkInventoryInstance).mockResolvedValue({
      data: { ...item, result: 'matched', checkedAt: '2026-12-23T09:00:00Z' },
    } as any)
    vi.mocked(getAssigneeDepartmentOptions).mockResolvedValue({ data: [
      { id: 'dept-1', name: '行政部' }, { id: 'dept-2', name: '技术部' },
    ] } as any)
    vi.mocked(updateInventoryInstanceAssigneeCorrection).mockResolvedValue({
      data: {
        ...item, result: 'matched', checkedAt: '2026-12-23T09:00:00Z',
        correctionStatus: 'confirmed', proposedAssignee: '李四', proposedDepartment: 'dept-2',
        proposedDepartmentName: '技术部', assigneeCorrectionReason: '现场确认已调岗',
      },
    } as any)

    const wrapper = await mountPage()
    await wrapper.find('.scan-input').setValue('AS-001')
    await wrapper.find('.scan-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.correction-open-btn').text()).toContain('使用人不符')

    await wrapper.find('.correction-open-btn').trigger('click')
    await flushPromises()
    expect(getAssigneeDepartmentOptions).toHaveBeenCalledOnce()
    await wrapper.find('#mobile-correction-assignee').setValue('李四')
    await wrapper.find('#mobile-correction-department').setValue('dept-2')
    await wrapper.find('#mobile-correction-reason').setValue('现场确认已调岗')
    await wrapper.find('.correction-dialog').trigger('submit')
    await flushPromises()

    expect(updateInventoryInstanceAssigneeCorrection).toHaveBeenCalledWith('t-1', 'item-1', {
      action: 'save', assignee: '李四', department: 'dept-2', reason: '现场确认已调岗',
    })
    expect(wrapper.text()).toContain('当前使用人：张三')
    expect(wrapper.text()).toContain('拟更正为：李四 · 技术部')
    wrapper.unmount()
  })

  it('没有实例更正权限时仍可盘点，但不显示更正入口', async () => {
    permissionState.canCorrect = false
    mockTask('instance')
    vi.mocked(getInventoryScanItems).mockResolvedValue({ data: [{
      id: 'item-1', instance: 'instance-1', instanceCode: 'AS-001', assetName: '测试电脑',
      holder: '张三', department: '行政部', departmentId: 'dept-1', instanceStatus: '在用',
      result: 'matched', checkedAt: '2026-12-23T09:00:00Z',
    }] } as any)
    const wrapper = await mountPage()
    expect(wrapper.find('.scan-input').exists()).toBe(true)
    expect(wrapper.find('.correction-open-btn').exists()).toBe(false)
    expect(getAssigneeDepartmentOptions).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('驳回后待复核的更正必须重新确认或清除', async () => {
    const item = {
      id: 'item-2', instance: 'instance-2', instanceCode: 'AS-002', assetName: '测试电脑',
      holder: '张三', department: '行政部', departmentId: 'dept-1', instanceStatus: '在用',
      result: 'matched', checkedAt: '2026-12-23T09:00:00Z', correctionStatus: 'needs_review',
      proposedAssignee: '李四', proposedDepartment: 'dept-2', proposedDepartmentName: '技术部',
      assigneeCorrectionReason: '曾在上次盘点提出',
    }
    mockTask('instance')
    vi.mocked(getInventoryScanItems).mockResolvedValue({ data: [item] } as any)
    vi.mocked(getAssigneeDepartmentOptions).mockResolvedValue({ data: [
      { id: 'dept-1', name: '行政部' }, { id: 'dept-2', name: '技术部' },
    ] } as any)
    vi.mocked(updateInventoryInstanceAssigneeCorrection).mockResolvedValue({
      data: { ...item, correctionStatus: 'confirmed' },
    } as any)

    const wrapper = await mountPage()
    expect(wrapper.find('.correction-open-btn').text()).toContain('复核使用人更正')
    await wrapper.find('.correction-open-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.correction-review-hint').text()).toContain('曾被驳回')
    expect((wrapper.find('#mobile-correction-assignee').element as HTMLInputElement).value).toBe('李四')
    await wrapper.find('.correction-dialog').trigger('submit')
    await flushPromises()
    expect(updateInventoryInstanceAssigneeCorrection).toHaveBeenCalledWith('t-1', 'item-2', {
      action: 'save', assignee: '李四', department: 'dept-2', reason: '曾在上次盘点提出',
    })
    wrapper.unmount()
  })

  it('扫码清单首屏外的实例核对后仍保留在最近记录并可更正', async () => {
    const item = {
      id: 'item-outside', instance: 'instance-outside', instanceCode: 'AS-OUTSIDE',
      assetName: '清单后部电脑', holder: '张三', department: '行政部', departmentId: 'dept-1',
      instanceStatus: '在用', result: 'unchecked', checkedAt: null,
    }
    mockTask('instance')
    vi.mocked(getInventoryScanItems)
      .mockResolvedValueOnce({ data: { results: [] } } as any)
      .mockResolvedValueOnce({ data: { results: [item] } } as any)
    vi.mocked(checkInventoryInstance).mockResolvedValue({
      data: { ...item, result: 'matched', checkedAt: '2026-12-23T09:00:00Z' },
    } as any)

    const wrapper = await mountPage()
    await wrapper.find('.scan-input').setValue('AS-OUTSIDE')
    await wrapper.find('.scan-btn').trigger('click')
    await flushPromises()

    expect(getInventoryScanItems).toHaveBeenNthCalledWith(2, 't-1', { code: 'AS-OUTSIDE', page: 1, pageSize: 1 })
    expect(wrapper.text()).toContain('AS-OUTSIDE')
    expect(wrapper.find('.correction-open-btn').exists()).toBe(true)
    wrapper.unmount()
  })
})
