import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h, nextTick, watch } from 'vue'
import type { AuditFilterOptions, AuditLogDetail, AuditLogSummary } from '@/api/audit'

const mocks = vi.hoisted(() => ({
  getAuditLogs: vi.fn(),
  getAuditFilterOptions: vi.fn(),
  getAuditLogDetail: vi.fn(),
  getAuditStatistics: vi.fn(),
  getAuditByAction: vi.fn(),
  getAuditByResource: vi.fn(),
}))

vi.mock('@/api/audit', () => mocks)

import AuditLog from '@/views/AuditLog.vue'

enableAutoUnmount(afterEach)

const optionDirectory: AuditFilterOptions = {
  actions: [
    { value: 'change_password', label: '修改密码' },
    { value: 'submit', label: '提交' },
    { value: 'withdraw', label: '撤回' },
    { value: 'rematch', label: '重新匹配' },
    { value: 'create', label: '创建' },
  ],
  resources: [
    { value: 'Asset', label: '资产' },
    { value: 'FixedAsset', label: '固定资产' },
    { value: 'Transfer', label: '调拨单' },
    { value: 'User', label: '用户' },
    { value: 'InventoryTask', label: '盘点任务' },
    { value: 'ReconciliationTask', label: '对账任务' },
    { value: 'ReconciliationIssue', label: '对账问题' },
    { value: 'AuditAttachment', label: '审计附件' },
  ],
}

const log: AuditLogSummary = {
  id: 'audit-1',
  userName: '操作人',
  action: 'change_password',
  actionDisplay: '修改密码',
  resourceType: 'ReconciliationTask',
  resourceName: '',
  isSuccess: true,
  createdAt: '2026-12-08T01:30:00Z',
}

function makeDetail(overrides: Partial<AuditLogDetail> = {}): AuditLogDetail {
  return {
    ...log,
    resourceId: 'task-1',
    description: '更新对账任务',
    ipAddress: null,
    requestMethod: 'PATCH',
    requestPath: '/api/reconciliation/tasks/task-1/',
    userAgent: 'Synthetic browser',
    failureSummary: null,
    snapshot: { state: 'unavailable', message: '没有字段快照', fields: [], maskedFields: [] },
    ...overrides,
  }
}

const DrawerStub = defineComponent({
  props: {
    modelValue: { type: Boolean, default: false },
    title: { type: String, default: '' },
  },
  emits: ['update:modelValue', 'opened', 'closed'],
  setup(props, { emit, slots }) {
    watch(() => props.modelValue, (visible) => {
      if (visible) void nextTick(() => emit('opened'))
      else void nextTick(() => emit('closed'))
    })

    return () => props.modelValue
      ? h('div', { role: 'dialog', 'aria-modal': 'true', 'aria-label': props.title }, [
        slots.header?.(),
        slots.default?.(),
      ])
      : null
  },
})

async function mountPage(path = '/audit') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/audit', component: AuditLog }],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(AuditLog, {
    attachTo: document.body,
    global: {
      plugins: [createPinia(), router],
      stubs: {
        BasePagination: true,
        ElDatePicker: true,
        ElDrawer: DrawerStub,
      },
      directives: { loading: {} },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

type PageWrapper = Awaited<ReturnType<typeof mountPage>>['wrapper']

function optionLabels(wrapper: PageWrapper, selector: string) {
  return wrapper.get<HTMLSelectElement>(selector).findAll('option').map(option => option.text().trim())
}

function selectedOption(wrapper: PageWrapper, selector: string) {
  const select = wrapper.get<HTMLSelectElement>(selector).element
  return select.selectedOptions[0]?.textContent?.trim()
}

describe('审计日志筛选选项目录', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getAuditLogs.mockResolvedValue({ data: { results: [log], count: 1, next: null, previous: null } })
    mocks.getAuditFilterOptions.mockResolvedValue({ data: optionDirectory })
    mocks.getAuditLogDetail.mockResolvedValue({ data: makeDetail() })
    mocks.getAuditStatistics.mockResolvedValue({ data: [] })
    mocks.getAuditByAction.mockResolvedValue({
      data: [
        { action: 'change_password', count: 12 },
        { action: 'legacy_action', count: 3 },
      ],
    })
    mocks.getAuditByResource.mockResolvedValue({
      data: [
        { resourceType: 'ReconciliationTask', count: 9 },
        { resourceType: 'LegacyResource', count: 2 },
      ],
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('把动态动作和全部资源目录显示为标签，同时仍按原始代码筛选', async () => {
    const { wrapper } = await mountPage()

    expect(optionLabels(wrapper, '#audit-action')).toEqual([
      '全部', '修改密码', '提交', '撤回', '重新匹配', '创建',
    ])
    expect(optionLabels(wrapper, '#audit-resource-type')).toEqual([
      '全部', '资产', '固定资产', '调拨单', '用户', '盘点任务', '对账任务', '对账问题', '审计附件',
    ])
    expect(optionLabels(wrapper, '#audit-resource-type')).toHaveLength(9)

    await wrapper.get<HTMLSelectElement>('#audit-action').setValue('change_password')
    await wrapper.get<HTMLSelectElement>('#audit-resource-type').setValue('ReconciliationTask')
    await wrapper.get('button[type="submit"]').trigger('click')
    await flushPromises()

    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(2)
    expect(mocks.getAuditLogs.mock.calls[1][0]).toMatchObject({
      action: 'change_password',
      resource_type: 'ReconciliationTask',
      page: 1,
      pageSize: 50,
    })
  })

  it.each(['目录加载成功', '目录加载失败'])('恢复并保留不在目录内的历史代码（%s）', async (state) => {
    if (state === '目录加载失败') {
      mocks.getAuditFilterOptions.mockRejectedValue(new Error('directory unavailable'))
    } else {
      mocks.getAuditFilterOptions.mockResolvedValue({
        data: {
          actions: optionDirectory.actions,
          resources: optionDirectory.resources,
        },
      })
    }
    const historicalLog = {
      ...log,
      action: 'legacy_action',
      actionDisplay: 'legacy_action',
      resourceType: 'LegacyResource',
      resourceName: '旧资源',
    }
    mocks.getAuditLogs.mockResolvedValue({
      data: { results: [historicalLog], count: 1, next: null, previous: null },
    })
    const { wrapper } = await mountPage('/audit?action=legacy_action&resourceType=LegacyResource')

    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditLogs.mock.calls[0][0]).toMatchObject({
      action: 'legacy_action',
      resource_type: 'LegacyResource',
    })
    expect(wrapper.get<HTMLSelectElement>('#audit-action').element.value).toBe('legacy_action')
    expect(selectedOption(wrapper, '#audit-action')).toBe('legacy_action')
    expect(wrapper.get<HTMLSelectElement>('#audit-resource-type').element.value).toBe('LegacyResource')
    expect(selectedOption(wrapper, '#audit-resource-type')).toBe('LegacyResource')
    expect(wrapper.get('.action-tag').text()).toBe('legacy_action')
    expect(wrapper.get('.resource-type').text()).toBe('LegacyResource')
    if (state === '目录加载失败') {
      expect(wrapper.get('[role="alert"]').text()).toContain('筛选选项暂时无法加载')
      expect(wrapper.get('.filter-options-feedback button').text()).toContain('重试筛选选项')
    }
  })

  it('在日志、详情和两类统计中使用相同的操作与资源标签', async () => {
    const { wrapper } = await mountPage()

    expect(wrapper.get('.log-table tbody').text()).toContain('修改密码')
    expect(wrapper.get('.log-table tbody').text()).toContain('对账任务')
    const actionTables = wrapper.findAll('table[aria-label^="操作类型及次数"]')
    const resourceTables = wrapper.findAll('table[aria-label^="资源类型及数量"]')
    expect(actionTables).toHaveLength(2)
    expect(resourceTables).toHaveLength(2)
    for (const table of actionTables) {
      expect(table.text()).toContain('修改密码')
      expect(table.text()).toContain('legacy_action')
    }
    for (const table of resourceTables) {
      expect(table.text()).toContain('对账任务')
      expect(table.text()).toContain('LegacyResource')
    }

    await wrapper.get('#audit-log-detail-action-audit-1').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="dialog"] .drawer-title').text()).toBe('修改密码 · 对账任务')
    expect(wrapper.get('[role="dialog"]').text()).toContain('修改密码')
    expect(wrapper.get('[role="dialog"]').text()).toContain('对账任务')
    expect(mocks.getAuditLogDetail).toHaveBeenCalledTimes(1)
  })

  it('目录重试只重新获取目录，不重新请求列表、统计或已打开的详情', async () => {
    mocks.getAuditFilterOptions
      .mockRejectedValueOnce(new Error('directory unavailable'))
      .mockResolvedValueOnce({ data: optionDirectory })
    const { wrapper } = await mountPage()

    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditStatistics).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditByAction).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditByResource).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditLogDetail).not.toHaveBeenCalled()

    await wrapper.get('#audit-log-detail-action-audit-1').trigger('click')
    await flushPromises()
    expect(mocks.getAuditLogDetail).toHaveBeenCalledTimes(1)

    await wrapper.get('.filter-options-feedback button').trigger('click')
    await flushPromises()

    expect(mocks.getAuditFilterOptions).toHaveBeenCalledTimes(2)
    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditStatistics).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditByAction).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditByResource).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditLogDetail).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.drawer-title').text()).toContain('修改密码')
  })

  it('离开页面时中止尚未完成的目录请求', async () => {
    let signal: AbortSignal | undefined
    let rejectOptions!: (error: unknown) => void
    mocks.getAuditFilterOptions.mockImplementation((_requestSignal?: AbortSignal) => {
      signal = _requestSignal
      return new Promise((_resolve, reject) => { rejectOptions = reject })
    })
    const { wrapper } = await mountPage()

    expect(signal?.aborted).toBe(false)
    expect(wrapper.get('.filter-options-feedback[role="status"]').text()).toContain('正在加载')
    expect(wrapper.get('.log-table tbody').text()).toContain('change_password')
    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1)
    wrapper.unmount()

    expect(signal?.aborted).toBe(true)
    rejectOptions(new Error('aborted catalog request'))
    await flushPromises()
  })
})
