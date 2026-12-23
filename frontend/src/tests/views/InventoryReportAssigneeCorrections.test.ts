import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/api/inventories', () => ({
  getInventoryReport: vi.fn(),
}))

import InventoryReport from '@/views/inventory/InventoryReport.vue'
import { getInventoryReport } from '@/api/inventories'

describe('InventoryReport 使用人更正展示', () => {
  it('展示当前值、拟更正值、原因、提出人和状态，不改动盘点结果语义', async () => {
    vi.mocked(getInventoryReport).mockResolvedValue({
      data: {
        task: { inventoryKind: 'instance', status: 'completed' },
        progress: { totalItems: 1, matchedCount: 1, missingCount: 0, uncheckedCount: 0 },
        items: [{
          id: 'ii-1', instanceCode: 'PC-BJ-1', assetName: '办公电脑',
          instanceStatus: '在用', serialNumber: 'SN-1', holder: '王五', department: '技术部',
          result: 'matched', correctionStatus: 'applied',
          assigneeBeforeSnapshot: '张三', departmentBeforeSnapshot: '行政部',
          proposedAssignee: '王五', proposedDepartmentName: '技术部',
          assigneeCorrectionReason: '现场领用关系核实', correctionSubmittedByName: '盘点员李四',
        }],
      },
    } as any)

    const wrapper = mount(InventoryReport, { props: { visible: true } })
    await (wrapper.vm as any).open('task-1')
    await flushPromises()

    expect(wrapper.text()).toContain('当前使用人') // existing section title is covered via table below
    expect(wrapper.text()).toContain('王五 / 技术部')
    expect(wrapper.text()).toMatch(/张三\s*\/\s*行政部/)
    expect(wrapper.text()).toContain('现场领用关系核实')
    expect(wrapper.text()).toContain('盘点员李四')
    expect(wrapper.text()).toContain('已生效')
    expect(wrapper.text()).toContain('已找到')
    expect(wrapper.text()).toContain('使用人更正 1 项已生效')
  })
})
