import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('element-plus', async importOriginal => {
  const actual = await importOriginal<typeof import('element-plus')>()
  return {
    ...actual,
    ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  }
})

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/api/reports', () => ({
  getOverview: vi.fn(),
  getByBranch: vi.fn(),
  getByStatus: vi.fn(),
  getByCategory: vi.fn(),
  getTransferReport: vi.fn(),
  getConsumptionReport: vi.fn(),
  getReportBranches: vi.fn().mockResolvedValue({ data: [] }),
  getChangesByItem: vi.fn().mockResolvedValue({ data: { columns: ['入库', '领用', '归还', '调拨', '回收'], results: [] } }),
}))

vi.mock('xlsx', () => ({
  utils: {
    book_new: vi.fn(() => ({ sheets: [] as unknown[] })),
    json_to_sheet: vi.fn((rows: unknown[]) => ({ rows })),
    book_append_sheet: vi.fn((book: { sheets: unknown[] }, sheet: unknown, name: string) => {
      book.sheets.push({ name, sheet })
    }),
  },
  writeFile: vi.fn(),
}))

import Reports from '@/views/Reports.vue'
import { ElDatePicker } from 'element-plus'
import {
  getOverview,
  getByBranch,
  getByStatus,
  getByCategory,
  getTransferReport,
  getConsumptionReport,
  getChangesByItem,
} from '@/api/reports'
import * as XLSX from 'xlsx'

const DatePickerStub = {
  props: ['modelValue', 'type', 'format', 'valueFormat', 'startPlaceholder', 'endPlaceholder', 'rangeSeparator'],
  emits: ['update:modelValue'],
  template: '<input class="date-input" :aria-label="$attrs[\'aria-label\']" :value="Array.isArray(modelValue) ? modelValue.join(\' 至 \') : modelValue" />',
}
const SelectStub = { template: '<div><slot /></div>' }
const OptionStub = { template: '<div />' }

function _mockAll(overrides: Record<string, any> = {}) {
  vi.mocked(getOverview).mockResolvedValue({
    data: {
      totalAssets: 10, totalValue: 1500, activeRate: 80, growthRate: 5,
      valueGrowthRate: 12.5, lowStockCount: 3,
      ...overrides.overview,
    },
  } as any)
  vi.mocked(getByBranch).mockResolvedValue({
    data: overrides.byBranch ?? [
      { name: '分公司A', branchId: 'b1', stock: 6, inUse: 2, recycle: 2, value: 10, percentage: 66.67, amount: 1500, amountPercentage: 100 },
      { name: '分公司B', branchId: 'b2', stock: 2, inUse: 1, recycle: 2, value: 5, percentage: 33.33, amount: 0, amountPercentage: 0 },
    ],
  } as any)
  vi.mocked(getByStatus).mockResolvedValue({ data: overrides.byStatus ?? [] } as any)
  vi.mocked(getByCategory).mockResolvedValue({
    data: overrides.byCategory ?? [
      { category: '固定资产', count: 8, percentage: 53.33 },
      { category: '办公用品', count: 7, percentage: 46.67 },
    ],
  } as any)
  vi.mocked(getTransferReport).mockResolvedValue({
    data: overrides.transfers ?? [],
  } as any)
  vi.mocked(getConsumptionReport).mockResolvedValue({
    data: overrides.consumption ?? {
      months: ['2026-07', '2026-08'],
      rows: [
        {
          department: '行政部', itemId: 'i1', code: 'B-b00001', name: '打印纸', unit: '包',
          quantities: { '2026-07': 2, '2026-08': 8 }, total: 10,
        },
      ],
      grandTotal: { '2026-07': 2, '2026-08': 8, total: 10 },
    },
  } as any)
}

async function mountReports({ realDatePicker = false }: { realDatePicker?: boolean } = {}) {
  const wrapper = mount(Reports, {
    global: {
      components: {
        ElDatePicker: realDatePicker ? ElDatePicker : DatePickerStub,
        ElSelect: SelectStub,
        ElOption: OptionStub,
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('Reports 报表页真实数据契约（P3 刀二）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    _mockAll()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('defaults all period-based requests to the latest seven Shanghai calendar days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'))

    const wrapper = await mountReports()
    const params = { dateRange: '2026-12-11,2026-12-17' }

    const datePicker = wrapper.findComponent(DatePickerStub)
    expect(datePicker.props('modelValue')).toEqual(['2026-12-11', '2026-12-17'])
    expect(datePicker.props('type')).toBe('daterange')
    expect(datePicker.props('rangeSeparator')).toBe('至')
    expect(getTransferReport).toHaveBeenLastCalledWith(params)
    expect(getConsumptionReport).toHaveBeenLastCalledWith(params)
    expect(getChangesByItem).toHaveBeenLastCalledWith(params)
  })

  it('keeps the range calendar open after selecting the start date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'))
    const wrapper = await mountReports({ realDatePicker: true })
    const dateRangeInput = wrapper.find('.el-date-editor')

    await dateRangeInput.trigger('click')
    await flushPromises()
    const calendar = document.body.querySelector('.el-date-range-picker')
    expect(calendar).not.toBeNull()

    const leftCalendar = calendar!.querySelector('.el-picker-panel__content')
    const dateCells = leftCalendar!.querySelectorAll('table tbody td.available')
    const firstDate = dateCells[0]
    const secondDate = dateCells[1]
    expect(firstDate).not.toBeNull()
    expect(secondDate).not.toBeNull()
    const clickDate = (cell: Element) => {
      cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      cell.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      cell.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    clickDate(firstDate!)
    await flushPromises()

    expect(document.body.querySelector('.el-date-range-picker')).not.toBeNull()
    clickDate(secondDate!)
    await flushPromises()
    expect(getTransferReport).toHaveBeenLastCalledWith(expect.objectContaining({
      dateRange: expect.stringMatching(/^\d{4}-\d{2}-\d{2},\d{4}-\d{2}-\d{2}$/),
    }))
  })

  it('uses one normalized custom date range for all period-based endpoints', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'))
    const wrapper = await mountReports()

    const datePicker = wrapper.findComponent(DatePickerStub)
    datePicker.vm.$emit('update:modelValue', ['2026-12-12', '2026-12-15'])
    await flushPromises()

    const params = { dateRange: '2026-12-12,2026-12-15' }
    expect(getTransferReport).toHaveBeenLastCalledWith(params)
    expect(getConsumptionReport).toHaveBeenLastCalledWith(params)
    expect(getChangesByItem).toHaveBeenLastCalledWith(params)
  })

  it('blocks reversed custom ranges and clears data that could be exported as current', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'))
    const wrapper = await mountReports()

    vi.mocked(getTransferReport).mockClear()
    wrapper.findComponent(DatePickerStub).vm.$emit('update:modelValue', ['2026-12-18', '2026-12-17'])
    await flushPromises()

    expect(getTransferReport).not.toHaveBeenCalled()
    expect(wrapper.find('[role="alert"]').text()).toContain('开始日期不能晚于结束日期')
    expect(wrapper.find('.btn-export').attributes('disabled')).toBeDefined()
  })

  it('shows date API errors and prevents exporting previous-range results', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'))
    const wrapper = await mountReports()
    vi.mocked(getTransferReport).mockRejectedValueOnce(new Error('日期范围请求失败'))

    wrapper.findComponent(DatePickerStub).vm.$emit('update:modelValue', ['2026-12-18', '2026-12-31'])
    await flushPromises()

    expect(wrapper.find('[role="alert"]').text()).toContain('日期范围请求失败')
    expect(wrapper.find('.btn-export').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).not.toContain('分公司A')
  })

  it('指标卡全接真数据：库存不足 3、总值增速 12.5%，无 +12.3%/+2.1% 假角标', async () => {
    const wrapper = await mountReports()
    const text = wrapper.text()
    expect(text).toContain('12.5%')       // 总值增速（valueGrowthRate）
    expect(text).not.toContain('+12.3%')  // 旧硬编码
    expect(text).not.toContain('+2.1%')   // 旧硬编码
    // 库存不足卡显示 lowStockCount 而非固定 12
    const warningCard = wrapper.find('.metric-card.warning')
    expect(warningCard.text()).toContain('库存不足')
    expect(warningCard.find('.metric-value').text()).toBe('3')
  })

  it('分公司排行数量/价值切换数据源', async () => {
    const wrapper = await mountReports()
    const tabs = wrapper.findAll('.chart-tab')
    expect(tabs.map(t => t.text())).toEqual(['数量', '价值'])

    // 默认数量口径
    expect(wrapper.find('.bar-value').text()).toBe('10')

    await tabs[1].trigger('click')
    expect(wrapper.find('.bar-value').text()).toContain('1,500')
  })

  it('分类环图数据来自 by_category，不再取已删除的品目字段', async () => {
    const wrapper = await mountReports()
    expect(getByCategory).toHaveBeenCalled()
    const legend = wrapper.findAll('.legend-item')
    expect(legend).toHaveLength(2)
    expect(legend[0].text()).toContain('固定资产')
    expect(legend[0].text()).toContain('8')
  })

  it('最近七天趋势逐日分桶并补齐没有流水的日期', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-08-03T04:00:00.000Z'))
    _mockAll({
      transfers: [
        { id: 't1', date: '2026-08-01', docNumber: 'CG1', assetCode: 'A', assetName: 'x', quantity: 5, status: '已通过', actionType: 'purchase', fromBranch: '甲', toBranch: '乙', operator: '张三' },
        { id: 't2', date: '2026-08-01', docNumber: 'GH1', assetCode: 'A', assetName: 'x', quantity: 3, status: '已通过', actionType: 'return', fromBranch: '甲', toBranch: '乙', operator: '王五' },
        { id: 't3', date: '2026-08-03', docNumber: 'LY1', assetCode: 'A', assetName: 'x', quantity: 2, status: '已通过', actionType: 'assign', fromBranch: '甲', toBranch: '乙', operator: '李四' },
        { id: 't4', date: '2026-10-03', docNumber: 'OUT-OF-RANGE', assetCode: 'A', assetName: 'x', quantity: 99, status: '已通过', actionType: 'purchase', fromBranch: '甲', toBranch: '乙', operator: '测试' },
      ],
    })
    const wrapper = await mountReports()
    const groups = wrapper.findAll('.trend-group')
    expect(groups).toHaveLength(7)
    expect(groups[0].find('.trend-label').text()).toBe('07/28')
    expect(groups[6].find('.trend-label').text()).toBe('08/03')
    expect(groups[4].find('.trend-bar.inbound').attributes('style')).toContain('height: 8%')
    expect(groups[4].find('.trend-bar.outbound').attributes('style')).toContain('height: 0%')
    expect(wrapper.text()).not.toContain('2026-01')
  })

  it('无流水时趋势仍展示七个零值日期并显示空态', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'))
    const wrapper = await mountReports()
    expect(wrapper.text()).toContain('暂无流水数据')
    expect(wrapper.findAll('.trend-group')).toHaveLength(7)
  })

  it('aggregates ranges longer than 31 days by month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'))
    _mockAll({
      transfers: [
        { id: 't1', date: '2026-01-15', quantity: 5, actionType: 'purchase' },
        { id: 't2', date: '2026-12-15', quantity: 2, actionType: 'assign' },
      ],
    })
    const wrapper = await mountReports()

    wrapper.findComponent(DatePickerStub).vm.$emit('update:modelValue', ['2026-01-01', '2026-12-17'])
    await flushPromises()

    expect(wrapper.findAll('.trend-group').map(group => group.find('.trend-label').text())).toEqual(['1月', '12月'])
  })

  it('exports the same filtered changes dataset used by the active tab', async () => {
    vi.mocked(getChangesByItem).mockResolvedValue({
      data: {
        columns: ['入库', '领用', '归还', '调拨', '回收'],
        results: [
          { itemId: 'i1', code: 'FILTERED-ITEM', name: '筛选品目', unit: '台', cols: { 入库: 2, 领用: 0, 归还: 0, 调拨: 0, 回收: 0 } },
        ],
      },
    } as any)
    const wrapper = await mountReports()
    const tab = wrapper.findAll('.tab-btn').find(b => b.text() === '变动明细')
    await tab!.trigger('click')
    await wrapper.find('.btn-export').trigger('click')
    await flushPromises()

    expect(vi.mocked(XLSX.utils.json_to_sheet)).toHaveBeenCalledWith([
      {
        序号: 1,
        品目编号: 'FILTERED-ITEM',
        品目名称: '筛选品目',
        单位: '台',
        入库: 2,
        领用: 0,
        归还: 0,
        调拨: 0,
        回收: 0,
      },
    ])
  })

  it('变动明细 tab 按品目聚合渲染（不再逐单据行）', async () => {
    const { getChangesByItem } = await import('@/api/reports')
    vi.mocked(getChangesByItem).mockResolvedValue({
      data: {
        columns: ['入库', '领用', '归还', '调拨', '回收'],
        results: [
          { itemId: 'i1', code: 'NB-1', name: '笔记本', unit: '台', cols: { 入库: 15, 领用: 3, 归还: 0, 调拨: 0, 回收: 1 } },
        ],
      },
    } as any)
    const wrapper = await mountReports()
    const tab = wrapper.findAll('.tab-btn').find(b => b.text() === '变动明细')
    await tab!.trigger('click')

    const headers = wrapper.findAll('thead th').map(th => th.text())
    expect(headers).toEqual(['序号', '品目编号', '品目名称', '单位', '入库', '领用', '归还', '调拨', '回收'])
    const cells = wrapper.find('tbody tr').findAll('td').map(td => td.text())
    expect(cells).toEqual(['1', 'NB-1', '笔记本', '台', '15', '3', '0', '0', '1'])
  })

  it('变动明细查询沿用当前分公司筛选', async () => {
    const { getChangesByItem } = await import('@/api/reports')
    const wrapper = await mountReports()
    ;(wrapper.vm as any).selectedBranches = ['branch-a', 'branch-b']

    await (wrapper.vm as any).fetchReportData()
    await flushPromises()

    expect(getChangesByItem).toHaveBeenLastCalledWith(expect.objectContaining({
      branches: 'branch-a,branch-b',
    }))
  })

  it('消耗统计表按月份列展开并渲染总计行', async () => {
    const wrapper = await mountReports()
    const tab = wrapper.findAll('.tab-btn').find(b => b.text() === '消耗统计')
    await tab!.trigger('click')

    // 表头：固定四列 + 两个月份 + 合计
    const headers = wrapper.findAll('.data-table thead th').map(th => th.text())
    expect(headers).toEqual(['部门', '品目编号', '品目名称', '单位', '2026-07', '2026-08', '合计'])

    // 数据行：缺月补 0（该行两月都有值）
    const row = wrapper.find('.data-table tbody tr')
    expect(row.findAll('td').map(td => td.text())).toEqual([
      '行政部', 'B-b00001', '打印纸', '包', '2', '8', '10',
    ])

    // 总计行置底
    const foot = wrapper.find('.data-table tfoot tr')
    expect(foot.findAll('td').map(td => td.text())).toEqual([
      '总计', '', '', '', '2', '8', '10',
    ])
  })

  it('消耗统计无流水时空态提示', async () => {
    _mockAll({ consumption: { months: [], rows: [], grandTotal: {} } })
    const wrapper = await mountReports()
    const tab = wrapper.findAll('.tab-btn').find(b => b.text() === '消耗统计')
    await tab!.trigger('click')
    expect(wrapper.text()).toContain('暂无消耗品发放流水')
    expect(wrapper.find('.data-table tfoot').exists()).toBe(false)
  })
})
