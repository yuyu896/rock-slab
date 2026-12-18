import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({
  permissions: [] as string[],
  isAdmin: false,
  push: vi.fn(),
  getOverview: vi.fn(),
  getByBranch: vi.fn(),
  getByStatus: vi.fn(),
  getByCategory: vi.fn(),
  getTransfers: vi.fn(),
  getInventoryTasks: vi.fn(),
  messageError: vi.fn(),
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: state.push }) }))
vi.mock('@/store/user', () => ({
  useUserStore: () => ({
    get isAdmin() { return state.isAdmin },
    profile: { name: '测试用户' },
    can: (code: string) => state.isAdmin || state.permissions.includes(code),
  }),
}))
vi.mock('@/api/reports', () => ({
  getOverview: state.getOverview,
  getByBranch: state.getByBranch,
  getByStatus: state.getByStatus,
  getByCategory: state.getByCategory,
}))
vi.mock('@/api/transfers', () => ({ getTransfers: state.getTransfers }))
vi.mock('@/api/inventories', () => ({ getInventoryTasks: state.getInventoryTasks }))
vi.mock('@/components/InstallQrCard.vue', () => ({
  default: { name: 'InstallQrCard', template: '<div />' },
}))
vi.mock('@/components/ContactWechatQrCard.vue', () => ({
  default: { name: 'ContactWechatQrCard', template: '<div />' },
}))
vi.mock('element-plus', () => ({ ElMessage: { error: state.messageError } }))

import Dashboard from '@/views/Dashboard.vue'

async function mountDashboard() {
  const wrapper = mount(Dashboard)
  await flushPromises()
  return wrapper
}

describe('Dashboard 工作台类目统计和卡片布局', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.permissions = ['view_assignment']
    state.isAdmin = false
    state.getOverview.mockResolvedValue({
      data: { totalAssets: 30, activeRate: 60, lowStockCount: 2, growthRate: 0 },
    })
    state.getByBranch.mockResolvedValue({ data: [] })
    state.getByStatus.mockResolvedValue({ data: [{ status: '在库', count: 30 }] })
    state.getByCategory.mockResolvedValue({ data: [{ category: '固定资产类', count: 30, percentage: 100 }] })
    state.getTransfers.mockResolvedValue({ data: { count: 0, results: [] } })
    state.getInventoryTasks.mockResolvedValue({ data: { count: 0, results: [] } })
  })

  it('有报表权限时请求并展示接口返回的类目统计，四张卡片按两行顺序排列', async () => {
    state.permissions = ['view_assignment', 'view_reports']

    const wrapper = await mountDashboard()

    expect(state.getByCategory).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.category-card').text()).toContain('固定资产类')
    expect(wrapper.find('.category-card').text()).toContain('30')
    expect(wrapper.findAll('.main-grid > .card .card-title').map(title => title.text())).toEqual([
      '资产状态分布', '待处理事项', '分公司资产排行', '资产类目分布',
    ])
    expect(wrapper.findAll('.main-grid > .card')).toHaveLength(4)
    expect(wrapper.find('.activity-section').exists()).toBe(true)
  })

  it('没有报表权限时不请求类目接口，也不显示类目和分公司卡片', async () => {
    const wrapper = await mountDashboard()

    expect(state.getByCategory).not.toHaveBeenCalled()
    expect(wrapper.find('.category-card').exists()).toBe(false)
    expect(wrapper.find('.branches-card').exists()).toBe(false)
    expect(wrapper.find('.distribution-card').exists()).toBe(true)
    expect(wrapper.find('.tasks-card').exists()).toBe(true)
    expect(wrapper.findAll('.main-grid > .card .card-title').map(title => title.text())).toEqual([
      '资产状态分布', '待处理事项',
    ])
  })

  it('没有流转或盘点查看权限时自动移除待办卡片，后续卡片顺序补位', async () => {
    state.permissions = ['view_reports']

    const wrapper = await mountDashboard()

    expect(state.getTransfers).not.toHaveBeenCalled()
    expect(state.getInventoryTasks).not.toHaveBeenCalled()
    expect(wrapper.find('.tasks-card').exists()).toBe(false)
    expect(wrapper.findAll('.main-grid > .card .card-title').map(title => title.text())).toEqual([
      '资产状态分布', '分公司资产排行', '资产类目分布',
    ])
  })

  it('类目结果为空时省略类目卡片', async () => {
    state.permissions = ['view_assignment', 'view_reports']
    state.getByCategory.mockResolvedValue({ data: [] })

    const wrapper = await mountDashboard()

    expect(state.getByCategory).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.category-card').exists()).toBe(false)
    expect(wrapper.find('.distribution-card').exists()).toBe(true)
    expect(wrapper.find('.branches-card').exists()).toBe(true)
    expect(wrapper.findAll('.main-grid > .card .card-title').map(title => title.text())).toEqual([
      '资产状态分布', '待处理事项', '分公司资产排行',
    ])
  })

  it('类目请求失败时不影响其他工作台内容', async () => {
    state.permissions = ['view_assignment', 'view_reports']
    state.getByCategory.mockRejectedValue(new Error('category request failed'))

    const wrapper = await mountDashboard()

    expect(wrapper.find('.category-card').exists()).toBe(false)
    expect(wrapper.find('.distribution-card').text()).toContain('在库')
    expect(wrapper.find('.tasks-card').exists()).toBe(true)
    expect(wrapper.find('.branches-card').exists()).toBe(true)
    expect(state.messageError).not.toHaveBeenCalled()
  })
})
