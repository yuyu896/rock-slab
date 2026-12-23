import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({
  permissions: [] as string[],
  push: vi.fn(),
  getInventoryTasks: vi.fn(),
  getInventoryReport: vi.fn(),
  approveInventory: vi.fn(),
  startInventory: vi.fn(),
  recountInventory: vi.fn(),
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: state.push }) }))
vi.mock('@/store/user', () => ({
  useUserStore: () => ({ can: (code: string) => state.permissions.includes(code) }),
}))
vi.mock('@/api/inventories', () => ({
  getInventoryTasks: state.getInventoryTasks,
  getInventoryReport: state.getInventoryReport,
  approveInventory: state.approveInventory,
  startInventory: state.startInventory,
  recountInventory: state.recountInventory,
  rejectInventory: vi.fn(),
}))
vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: vi.fn().mockResolvedValue(true), prompt: vi.fn() },
}))

vi.mock('element-plus/es/components/message/index.mjs', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}))

import MobileInventoryList from '@/views/mobile/InventoryList.vue'

describe('MobileInventoryList permission visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.permissions = []
    state.getInventoryTasks.mockResolvedValue({ data: { results: [] } })
    state.getInventoryReport.mockResolvedValue({ data: { task: {}, items: [] } })
    state.approveInventory.mockResolvedValue({})
    state.startInventory.mockResolvedValue({})
    state.recountInventory.mockResolvedValue({})
  })

  it('review-only sees only the assigned-review tab and queries pending review tasks', async () => {
    state.permissions = ['review_inventory']
    state.getInventoryTasks.mockResolvedValue({ data: { results: [{
      id: 'task-1', name: '分公司盘点', status: 'pending_review',
      createdAt: '2026-10-22', branchName: '分公司 A', checkedCount: 3, totalCount: 5,
    }] } })

    const wrapper = mount(MobileInventoryList)
    await flushPromises()

    expect(wrapper.findAll('.tab-bar button').map(button => button.text())).toEqual(['待审核'])
    expect(state.getInventoryTasks).toHaveBeenCalledWith({ status: 'pending_review', pageSize: 50 })
    expect(wrapper.find('.review-actions').exists()).toBe(true)
    expect(wrapper.find('.arrow-icon').exists()).toBe(false)
  })

  it('shows instance corrections before a mobile reviewer approves the task', async () => {
    state.permissions = ['review_inventory']
    state.getInventoryTasks.mockResolvedValue({ data: { results: [{
      id: 'task-correction', name: '实例盘点', status: 'pending_review',
      createdAt: '2026-10-22', branchName: '分公司A', checkedCount: 1, totalCount: 1,
    }] } })
    state.getInventoryReport.mockResolvedValue({ data: {
      task: { inventoryKind: 'instance', status: 'pending_review' },
      progress: {},
      items: [{
        id: 'row-1', instanceCode: 'PC-A-1', assetName: '办公电脑', result: 'matched',
        instanceStatus: '在用', holder: '王五', department: '技术部', correctionStatus: 'confirmed',
        assigneeBeforeSnapshot: '张三', departmentBeforeSnapshot: '行政部',
        proposedAssignee: '王五', proposedDepartmentName: '技术部',
        assigneeCorrectionReason: '盘点现场确认', correctionSubmittedByName: '盘点员',
      }],
    } } as any)

    const wrapper = mount(MobileInventoryList)
    await flushPromises()
    await wrapper.find('.approve-button').trigger('click')
    await flushPromises()

    expect(state.getInventoryReport).toHaveBeenCalledWith('task-correction')
    expect(wrapper.text()).toContain('PC-A-1')
    expect(wrapper.text()).toContain('盘点现场确认')
    expect(wrapper.text()).toContain('通过并应用更正')
    expect(state.approveInventory).not.toHaveBeenCalled()

    await wrapper.find('.btn-primary').trigger('click')
    await flushPromises()
    expect(state.approveInventory).toHaveBeenCalledWith('task-correction')
  })

  it.each(['import_inventory', 'rescan_inventory', 'view_inventory_report'])(
    '仅有 %s 时不加载移动盘点任务', async (permission) => {
      state.permissions = [permission]

      const wrapper = mount(MobileInventoryList)
      await flushPromises()

      expect(state.getInventoryTasks).not.toHaveBeenCalled()
      expect(wrapper.findAll('.tab-bar button')).toHaveLength(0)
    },
  )

  it('starts pending tasks before opening the scan page', async () => {
    state.permissions = ['view_inventory', 'edit_inventory']
    state.getInventoryTasks.mockResolvedValue({ data: { results: [{
      id: 'task-pending', name: '待开始盘点', status: 'pending',
      createdAt: '2026-10-22', branchName: '分公司 A', checkedCount: 0, totalCount: 5,
    }] } })

    const wrapper = mount(MobileInventoryList)
    await flushPromises()
    await wrapper.find('.task-open-button').trigger('click')
    await flushPromises()

    expect(state.startInventory).toHaveBeenCalledWith('task-pending')
    expect(state.push).toHaveBeenCalledWith('/mobile/inventory/task-pending')
  })

  it('does not open a scan page for completed or cancelled tasks', async () => {
    state.permissions = ['view_inventory', 'edit_inventory']
    state.getInventoryTasks.mockResolvedValue({ data: { results: [{
      id: 'task-done', name: '已完成盘点', status: 'completed',
      createdAt: '2026-10-22', branchName: '分公司 A', checkedCount: 5, totalCount: 5,
    }] } })

    const wrapper = mount(MobileInventoryList)
    await flushPromises()
    await wrapper.find('.task-open-button').trigger('click')
    await flushPromises()

    expect(state.startInventory).not.toHaveBeenCalled()
    expect(state.recountInventory).not.toHaveBeenCalled()
    expect(state.push).not.toHaveBeenCalled()
  })
})
