import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import AuditLog from '@/views/AuditLog.vue'

const mocks = vi.hoisted(() => ({
  getAuditLogs: vi.fn(),
  getAuditFilterOptions: vi.fn(),
  getAuditLogDetail: vi.fn(),
  getAuditStatistics: vi.fn(),
  getAuditByAction: vi.fn(),
  getAuditByResource: vi.fn(),
}))

vi.mock('@/api/audit', () => mocks)

enableAutoUnmount(afterEach)

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept
    reject = decline
  })
  return { promise, resolve, reject }
}

const trendData = [
  { date: '2026-12-02', total: 140, success: 130, failed: 10 },
  { date: '2026-12-03', total: 63, success: 60, failed: 3 },
  { date: '2026-12-04', total: 0, success: 0, failed: 0 },
  { date: '2026-12-05', total: 9, success: 9, failed: 0 },
  { date: '2026-12-06', total: 12, success: 10, failed: 2 },
  { date: '2026-12-07', total: 17, success: 15, failed: 2 },
  { date: '2026-12-08', total: 2, success: 1, failed: 1 },
]

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/audit', component: AuditLog }],
  })
  await router.push('/audit')
  await router.isReady()

  const wrapper = mount(AuditLog, {
    attachTo: document.body,
    global: {
      plugins: [createPinia(), router],
      stubs: { BasePagination: true, ElDatePicker: true },
      directives: { loading: {} },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

function statsCard(wrapper: Awaited<ReturnType<typeof mountPage>>['wrapper'], title: string) {
  return wrapper.findAll('.stats-card').find(card => card.find('h4').text().includes(title))!
}

describe('审计日志统计卡', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getAuditLogs.mockResolvedValue({
      data: {
        results: [{
          id: 'log-1',
          userName: '管理员',
          action: 'create',
          actionDisplay: '创建',
          resourceType: 'Transfer',
          resourceName: '测试流转单',
          isSuccess: true,
          createdAt: '2026-12-08T01:00:00Z',
        }],
        count: 1,
        next: null,
        previous: null,
      },
    })
    mocks.getAuditFilterOptions.mockResolvedValue({
      data: {
        actions: [{ value: 'change_password', label: '修改密码' }],
        resources: [{ value: 'ReconciliationTask', label: '租赁对账任务' }],
      },
    })
    mocks.getAuditLogDetail.mockResolvedValue({ data: {} })
    mocks.getAuditStatistics.mockResolvedValue({ data: trendData })
    mocks.getAuditByAction.mockResolvedValue({
      data: [{ action: 'change_password', count: 12 }],
    })
    mocks.getAuditByResource.mockResolvedValue({
      data: [{ resourceType: 'ReconciliationTask', count: 9 }],
    })
  })

  it('按七日最大值绘图并显示日期、总数、成功及失败数', async () => {
    const { wrapper } = await mountPage()
    await flushPromises()

    const trend = statsCard(wrapper, '操作趋势')
    const days = trend.findAll('.chart-day')
    expect(days).toHaveLength(7)
    expect(trend.get('.chart-y-axis').attributes('aria-hidden')).toBe('true')
    expect(trend.get('.chart-axis-maximum').text()).toBe('140')
    expect(trend.get('.chart-axis-zero').text()).toBe('0')
    expect(trend.findAll('.chart-plot')).toHaveLength(7)
    expect(days.map(day => day.find('.chart-day-label').text())).toEqual([
      '12-02', '12-03', '12-04', '12-05', '12-06', '12-07', '12-08',
    ])
    expect(days.map(day => day.find('.chart-total').text())).toEqual(['140', '63', '0', '9', '12', '17', '2'])
    expect((days[0].find('.chart-bar').element as HTMLElement).style.height).toBe('100%')
    expect((days[1].find('.chart-bar').element as HTMLElement).style.height).toBe('45%')
    expect((days[2].find('.chart-bar').element as HTMLElement).style.height).toBe('0%')
    expect(days[0].text()).toContain('成功 130')
    expect(days[0].text()).toContain('失败 10')
    expect(days[0].attributes('aria-label')).toContain('总计 140')
    expect(trend.text()).not.toContain('暂无审计日志')
  })

  it('用近七天标题呈现操作前八项和资源前六项，完整显示大数值', async () => {
    mocks.getAuditFilterOptions.mockResolvedValue({
      data: {
        actions: [
          { value: 'login', label: '登录' },
          { value: 'approve', label: '审批通过' },
        ],
        resources: [
          { value: 'LoginSession', label: '登录会话' },
          { value: 'Transfer', label: '流转单' },
        ],
      },
    })
    mocks.getAuditByAction.mockResolvedValue({
      data: [
        { action: 'login', count: 1234567 },
        { action: 'approve', count: 123456 },
        { action: 'purchase', count: 16210 },
        { action: 'inbound_reject', count: 21 },
        { action: 'update', count: 18 },
        { action: 'recovery', count: 13 },
        { action: 'resubmit', count: 9 },
        { action: 'start', count: 9 },
        { action: 'outside-top-eight', count: 1 },
      ],
    })
    mocks.getAuditByResource.mockResolvedValue({
      data: [
        { resourceType: 'LoginSession', count: 1234567 },
        { resourceType: 'Transfer', count: 123456 },
        { resourceType: 'InventoryTask', count: 16210 },
        { resourceType: 'ReconciliationTask', count: 8 },
        { resourceType: 'User', count: 8 },
        { resourceType: 'ReconciliationDifference', count: 6 },
        { resourceType: 'OutsideTopSix', count: 1 },
      ],
    })

    const { wrapper } = await mountPage()
    await flushPromises()

    const actionCard = statsCard(wrapper, '操作类型分布')
    const resourceCard = statsCard(wrapper, '资源类型分布')
    const actionTable = actionCard.get('table.distribution-table-paired')
    const resourceTable = resourceCard.get('table.distribution-table-paired')
    const actionStackedTable = actionCard.get('table.distribution-table-stacked')
    const resourceStackedTable = resourceCard.get('table.distribution-table-stacked')
    expect(statsCard(wrapper, '操作类型分布').get('h4').text()).toBe('操作类型分布（近 7 天）')
    expect(statsCard(wrapper, '资源类型分布').get('h4').text()).toBe('资源类型分布（近 7 天）')
    expect(actionTable.findAll('thead th').map(cell => cell.text())).toEqual([
      '操作类型', '次数', '操作类型', '次数',
    ])
    expect(actionTable.findAll('tbody tr')).toHaveLength(4)
    expect(actionTable.findAll('tbody tr')[0].findAll('td').map(cell => cell.text())).toEqual([
      '登录', '1234567', '审批通过', '123456',
    ])
    expect(actionTable.findAll('tbody td:nth-child(even)').map(cell => cell.text())).toEqual([
      '1234567', '123456', '16210', '21', '18', '13', '9', '9',
    ])
    expect(actionTable.text()).not.toContain('outside-top-eight')
    expect(resourceTable.findAll('thead th').map(cell => cell.text())).toEqual([
      '资源类型', '数量', '资源类型', '数量',
    ])
    expect(resourceTable.findAll('tbody tr')).toHaveLength(3)
    expect(resourceTable.findAll('tbody tr')[0].findAll('td').map(cell => cell.text())).toEqual([
      '登录会话', '1234567', '流转单', '123456',
    ])
    expect(resourceTable.findAll('tbody td:nth-child(even)').map(cell => cell.text())).toEqual([
      '1234567', '123456', '16210', '8', '8', '6',
    ])
    expect(resourceTable.text()).not.toContain('OutsideTopSix')

    expect(actionStackedTable.findAll('thead th').map(cell => cell.text())).toEqual(['操作类型', '次数'])
    expect(actionStackedTable.findAll('tbody tr')).toHaveLength(8)
    expect(actionStackedTable.findAll('tbody tr')[0].findAll('td').map(cell => cell.text())).toEqual([
      '登录', '1234567',
    ])
    expect(actionStackedTable.text()).not.toContain('outside-top-eight')
    expect(resourceStackedTable.findAll('thead th').map(cell => cell.text())).toEqual(['资源类型', '数量'])
    expect(resourceStackedTable.findAll('tbody tr')).toHaveLength(6)
    expect(resourceStackedTable.findAll('tbody tr')[0].findAll('td').map(cell => cell.text())).toEqual([
      '登录会话', '1234567',
    ])
    expect(resourceStackedTable.text()).not.toContain('OutsideTopSix')
  })

  it('分布项为奇数时左右行数一致，末行右侧留空', async () => {
    mocks.getAuditByAction.mockResolvedValue({
      data: [
        { action: 'change_password', count: 8 },
        { action: 'update', count: 3 },
        { action: 'delete', count: 2 },
      ],
    })
    mocks.getAuditByResource.mockResolvedValue({ data: [] })

    const { wrapper } = await mountPage()
    await flushPromises()

    const actionCard = statsCard(wrapper, '操作类型分布')
    const rows = actionCard.get('table.distribution-table-paired').findAll('tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].findAll('td').map(cell => cell.text())).toEqual(['修改密码', '8', 'update', '3'])
    expect(rows[1].findAll('td').map(cell => cell.text())).toEqual(['delete', '2', '', ''])

    const stackedRows = actionCard.get('table.distribution-table-stacked').findAll('tbody tr')
    expect(stackedRows).toHaveLength(3)
    expect(stackedRows[2].findAll('td').map(cell => cell.text())).toEqual(['delete', '2'])
  })

  it('独立展示三个端点的加载结果与失败，不影响日志列表', async () => {
    const trend = deferred<{ data: typeof trendData }>()
    const actions = deferred<{ data: Array<{ action: string; count: number }> }>()
    const resources = deferred<{ data: Array<{ resourceType: string; count: number }> }>()
    mocks.getAuditStatistics.mockReturnValue(trend.promise)
    mocks.getAuditByAction.mockReturnValue(actions.promise)
    mocks.getAuditByResource.mockReturnValue(resources.promise)

    const { wrapper } = await mountPage()
    expect(statsCard(wrapper, '操作趋势').text()).toContain('正在加载操作趋势')
    expect(statsCard(wrapper, '操作类型分布').text()).toContain('正在加载操作类型分布')
    expect(statsCard(wrapper, '资源类型分布').text()).toContain('正在加载资源类型分布')
    expect(wrapper.get('.log-table tbody').text()).toContain('测试流转单')

    trend.resolve({ data: trendData })
    actions.resolve({ data: [{ action: 'change_password', count: 12 }] })
    resources.reject(new Error('resource stats unavailable'))
    await flushPromises()

    expect(statsCard(wrapper, '操作趋势').findAll('.chart-day')).toHaveLength(7)
    expect(statsCard(wrapper, '操作类型分布').text()).toContain('修改密码')
    expect(statsCard(wrapper, '资源类型分布').get('[role="alert"]').text()).toContain('资源类型分布暂时无法加载')
    expect(statsCard(wrapper, '资源类型分布').text()).toContain('重试资源类型分布')
    expect(wrapper.get('.log-table tbody').text()).toContain('测试流转单')
  })

  it('重试某张统计卡只请求该卡并保留其他统计与列表', async () => {
    mocks.getAuditByAction
      .mockRejectedValueOnce(new Error('action stats unavailable'))
      .mockResolvedValueOnce({ data: [{ action: 'change_password', count: 13 }] })
    const { wrapper } = await mountPage()
    await flushPromises()

    expect(statsCard(wrapper, '操作类型分布').get('[role="alert"]').text()).toContain('操作类型分布暂时无法加载')
    expect(statsCard(wrapper, '操作趋势').findAll('.chart-day')).toHaveLength(7)
    expect(statsCard(wrapper, '资源类型分布').text()).toContain('租赁对账任务')

    await statsCard(wrapper, '操作类型分布').get('button').trigger('click')
    await flushPromises()

    expect(mocks.getAuditByAction).toHaveBeenCalledTimes(2)
    expect(mocks.getAuditStatistics).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditByResource).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1)
    expect(statsCard(wrapper, '操作类型分布').text()).toContain('13')
    expect(statsCard(wrapper, '操作趋势').findAll('.chart-day')).toHaveLength(7)
    expect(wrapper.get('.log-table tbody').text()).toContain('测试流转单')
  })

  it.each([
    ['操作趋势', 'getAuditStatistics', '重试趋势'],
    ['操作类型分布', 'getAuditByAction', '重试操作类型分布'],
    ['资源类型分布', 'getAuditByResource', '重试资源类型分布'],
  ] as const)('%s失败后独立重试，不影响另外两卡和列表', async (title, endpoint, retryLabel) => {
    const endpointMock = mocks[endpoint]
    endpointMock
      .mockRejectedValueOnce(new Error('statistics unavailable'))
      .mockResolvedValueOnce({
        data: endpoint === 'getAuditStatistics'
          ? trendData
          : endpoint === 'getAuditByAction'
            ? [{ action: 'change_password', count: 13 }]
            : [{ resourceType: 'ReconciliationTask', count: 10 }],
      })
    const { wrapper } = await mountPage()
    await flushPromises()

    const card = statsCard(wrapper, title)
    expect(card.get('[role="alert"]').text()).toContain('暂时无法加载')
    expect(wrapper.get('.log-table tbody').text()).toContain('测试流转单')

    await card.get('button').trigger('click')
    await flushPromises()

    expect(endpointMock).toHaveBeenCalledTimes(2)
    expect(mocks.getAuditStatistics).toHaveBeenCalledTimes(endpoint === 'getAuditStatistics' ? 2 : 1)
    expect(mocks.getAuditByAction).toHaveBeenCalledTimes(endpoint === 'getAuditByAction' ? 2 : 1)
    expect(mocks.getAuditByResource).toHaveBeenCalledTimes(endpoint === 'getAuditByResource' ? 2 : 1)
    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain(retryLabel.replace('重试', ''))
    expect(card.text()).not.toContain('暂时无法加载')
  })

  it('空分布明确展示无数据，七日全零仍显示所有日期和状态', async () => {
    mocks.getAuditStatistics.mockResolvedValue({
      data: trendData.map(stat => ({ ...stat, total: 0, success: 0, failed: 0 })),
    })
    mocks.getAuditByAction.mockResolvedValue({ data: [] })
    mocks.getAuditByResource.mockResolvedValue({ data: [] })
    const { wrapper } = await mountPage()
    await flushPromises()

    const trend = statsCard(wrapper, '操作趋势')
    expect(trend.findAll('.chart-day')).toHaveLength(7)
    expect(trend.get('[role="status"]').text()).toBe('近 7 天暂无审计日志')
    expect(trend.get('.chart-axis-maximum').text()).toBe('1')
    expect(trend.get('.chart-axis-zero').text()).toBe('0')
    expect(trend.findAll('.chart-bar').every(bar => (bar.element as HTMLElement).style.height === '0%')).toBe(true)
    expect(statsCard(wrapper, '操作类型分布').get('[role="status"]').text()).toBe('近 7 天暂无操作类型统计')
    expect(statsCard(wrapper, '资源类型分布').get('[role="status"]').text()).toBe('近 7 天暂无资源类型统计')
  })

  it('页面卸载后忽略尚未完成的统计响应', async () => {
    const trend = deferred<{ data: typeof trendData }>()
    let requestSignal: AbortSignal | undefined
    mocks.getAuditStatistics.mockImplementation((signal?: AbortSignal) => {
      requestSignal = signal
      return trend.promise
    })
    const { wrapper } = await mountPage()
    expect(wrapper.find('.stats-card').exists()).toBe(true)
    expect(requestSignal?.aborted).toBe(false)
    wrapper.unmount()
    expect(requestSignal?.aborted).toBe(true)
    trend.resolve({ data: trendData })
    await flushPromises()
  })
})
