import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { defineComponent, h, nextTick, watch } from 'vue'

const mocks = vi.hoisted(() => ({
  getAuditLogs: vi.fn(),
  getAuditFilterOptions: vi.fn(),
  getAuditLogDetail: vi.fn(),
  getAuditStatistics: vi.fn(),
  getAuditByAction: vi.fn(),
  getAuditByResource: vi.fn(),
}))

vi.mock('@/api/audit', () => ({
  getAuditLogs: mocks.getAuditLogs,
  getAuditFilterOptions: mocks.getAuditFilterOptions,
  getAuditLogDetail: mocks.getAuditLogDetail,
  getAuditStatistics: mocks.getAuditStatistics,
  getAuditByAction: mocks.getAuditByAction,
  getAuditByResource: mocks.getAuditByResource,
}))

import AuditLog from '@/views/AuditLog.vue'
import type { AuditLogDetail, AuditLogSummary } from '@/api/audit'

const DrawerStub = defineComponent({
  props: {
    modelValue: { type: Boolean, default: false },
    title: { type: String, default: '' },
    actionLabel: { type: String, default: '' },
    resourceTypeLabel: { type: String, default: '' },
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

const logs: AuditLogSummary[] = [
  {
    id: 'log-a',
    userName: '操作人甲',
    action: 'update',
    actionDisplay: '更新',
    resourceType: 'Transfer',
    resourceName: '单据甲',
    isSuccess: true,
    createdAt: '2026-12-07T01:30:00Z',
  },
  {
    id: 'log-b',
    userName: '操作人乙',
    action: 'delete',
    actionDisplay: '删除',
    resourceType: 'Transfer',
    resourceName: '单据乙',
    isSuccess: false,
    createdAt: '2026-12-07T02:00:00Z',
  },
]

function makeDetail(log: AuditLogSummary, overrides: Partial<AuditLogDetail> = {}): AuditLogDetail {
  return {
    ...log,
    resourceId: `resource-${log.id}`,
    description: `完整说明 ${log.resourceName}`,
    ipAddress: '192.0.2.20',
    requestMethod: 'PATCH',
    requestPath: '/api/transfers/example',
    userAgent: 'Synthetic browser',
    failureSummary: log.isSuccess ? null : '操作未成功，未记录可展示的失败原因',
    snapshot: {
      state: 'comparable',
      message: null,
      fields: [{
        key: 'note',
        label: '备注',
        beforePresent: true,
        beforeValue: '原值',
        afterPresent: true,
        afterValue: '新值',
      }],
      maskedFields: [{ key: 'password', label: '密码', value: '***' }],
    },
    ...overrides,
  }
}

const details = new Map(logs.map((log) => [log.id, makeDetail(log)]))

async function mountAuditLog(initialUrl = '/audit?page=2&search=单据') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/audit', component: AuditLog }],
  })
  await router.push(initialUrl)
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

function detailAction(wrapper: Awaited<ReturnType<typeof mountAuditLog>>['wrapper'], id: string) {
  return wrapper.find(`#audit-log-detail-action-${id}`)
}

describe('AuditLog detail drawer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getAuditLogs.mockResolvedValue({ data: { results: logs, count: logs.length } })
    mocks.getAuditLogDetail.mockImplementation((id: string) => Promise.resolve({ data: details.get(id) }))
    mocks.getAuditStatistics.mockResolvedValue({ data: [] })
    mocks.getAuditByAction.mockResolvedValue({ data: [] })
    mocks.getAuditByResource.mockResolvedValue({ data: [] })
    mocks.getAuditFilterOptions.mockResolvedValue({ data: { actions: [], resources: [] } })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('loads only the selected safe detail, displays masked fields separately, and restores focus on close', async () => {
    const { wrapper, router } = await mountAuditLog()
    const originalRoute = router.currentRoute.value.fullPath
    const headers = wrapper.findAll('thead th').map((header) => header.text())
    expect(headers).toEqual(['时间（北京时间）', '操作人', '操作类型', '资源', '状态', '操作'])
    expect(wrapper.text()).not.toContain('192.0.2.20')
    expect(wrapper.text()).not.toContain('原始错误')
    expect(mocks.getAuditLogDetail).not.toHaveBeenCalled()

    await detailAction(wrapper, 'log-a').trigger('click')
    await flushPromises()

    expect(mocks.getAuditLogDetail).toHaveBeenCalledTimes(1)
    expect(mocks.getAuditLogDetail).toHaveBeenCalledWith('log-a')
    expect(document.activeElement).toBe(wrapper.find('.drawer-title').element)
    expect(wrapper.get('[role="dialog"]').text()).toContain('完整说明 单据甲')
    expect(wrapper.get('[role="dialog"]').text()).toContain('记录 IP')
    expect(wrapper.get('[role="dialog"]').text()).toContain('备注')
    expect(wrapper.get('[role="dialog"]').text()).toContain('原值')
    expect(wrapper.get('[role="dialog"]').text()).toContain('新值')
    expect(wrapper.get('.masked-fields-note').text()).toContain('密码：***')
    expect(wrapper.get('.masked-fields-note').text()).toContain('不能据此判断字段是否发生变化')
    expect(wrapper.get('[role="dialog"]').text()).not.toContain('13800000000')
    expect(wrapper.get('[role="dialog"]').text()).not.toContain('pbkdf2_sha256$')

    await wrapper.get('[aria-label="关闭审计记录详情"]').trigger('click')
    await flushPromises()
    await nextTick()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe(originalRoute)
    expect(document.activeElement).toBe(wrapper.get('#audit-log-detail-action-log-a').element)
    wrapper.unmount()
  })

  it('ignores an earlier response after switching to another log', async () => {
    let resolveA!: (response: { data: AuditLogDetail }) => void
    let resolveB!: (response: { data: AuditLogDetail }) => void
    mocks.getAuditLogDetail.mockImplementation((id: string) => new Promise((resolve) => {
      if (id === 'log-a') resolveA = resolve
      else resolveB = resolve
    }))

    const { wrapper } = await mountAuditLog()
    await detailAction(wrapper, 'log-a').trigger('click')
    await nextTick()
    await detailAction(wrapper, 'log-b').trigger('click')
    await nextTick()

    resolveB({ data: makeDetail(logs[1]) })
    await flushPromises()
    expect(wrapper.get('.drawer-title').text()).toContain('单据乙')
    expect(wrapper.get('[role="dialog"]').text()).toContain('完整说明 单据乙')

    resolveA({ data: makeDetail(logs[0]) })
    await flushPromises()
    expect(wrapper.get('[role="dialog"]').text()).toContain('完整说明 单据乙')
    expect(wrapper.get('[role="dialog"]').text()).not.toContain('完整说明 单据甲')
    wrapper.unmount()
  })

  it('keeps the drawer closed and focus restored when a request resolves after closing', async () => {
    let resolveRequest!: (response: { data: AuditLogDetail }) => void
    mocks.getAuditLogDetail.mockImplementation(() => new Promise((resolve) => {
      resolveRequest = resolve
    }))

    const { wrapper } = await mountAuditLog()
    await detailAction(wrapper, 'log-a').trigger('click')
    await nextTick()
    await wrapper.get('[aria-label="关闭审计记录详情"]').trigger('click')
    await flushPromises()

    resolveRequest({ data: makeDetail(logs[0]) })
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('#audit-log-detail-action-log-a').element)
    wrapper.unmount()
  })

  it('preserves content and table scroll and focuses the named list when the row is gone', async () => {
    const { wrapper, router } = await mountAuditLog()
    const content = document.createElement('main')
    content.className = 'content'
    document.body.append(content)
    content.append(wrapper.element)
    const list = wrapper.get<HTMLElement>('.log-table-container').element
    content.scrollTop = 120
    list.scrollTop = 60
    list.scrollLeft = 210

    await detailAction(wrapper, 'log-a').trigger('click')
    await flushPromises()
    mocks.getAuditLogs.mockResolvedValueOnce({ data: { results: [logs[1]], count: 1 } })
    await router.push('/audit?search=单据乙')
    await flushPromises()
    expect(detailAction(wrapper, 'log-a').exists()).toBe(false)
    content.scrollTop = 0
    list.scrollTop = 0
    list.scrollLeft = 0
    await wrapper.get('[aria-label="关闭审计记录详情"]').trigger('click')
    await flushPromises()

    expect(list.getAttribute('aria-label')).toBe('审计日志列表')
    expect(document.activeElement).toBe(list)
    expect([content.scrollTop, list.scrollTop, list.scrollLeft]).toEqual([120, 60, 210])
    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    content.remove()
  })

  it('shows safe forbidden and retry states without rendering raw errors', async () => {
    mocks.getAuditLogDetail
      .mockRejectedValueOnce({ response: { status: 403 }, message: 'raw-secret-forbidden' })
      .mockRejectedValueOnce({ response: { status: 404 }, message: 'raw-secret-missing' })
      .mockRejectedValueOnce(new Error('raw-password=do-not-display'))
      .mockResolvedValueOnce({ data: makeDetail(logs[0]) })

    const { wrapper } = await mountAuditLog()
    await detailAction(wrapper, 'log-a').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('无权查看')
    expect(wrapper.text()).not.toContain('raw-secret-forbidden')

    await detailAction(wrapper, 'log-b').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('已不存在')
    expect(wrapper.text()).not.toContain('raw-secret-missing')

    await detailAction(wrapper, 'log-a').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('暂时无法读取')
    expect(wrapper.text()).not.toContain('raw-password=do-not-display')
    await wrapper.get('.detail-retry-button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="dialog"]').text()).toContain('完整说明 单据甲')
    wrapper.unmount()
  })

  it('states when snapshots cannot be compared and renders one-sided values accurately', async () => {
    details.set('log-a', makeDetail(logs[0], {
      snapshot: {
        state: 'unavailable',
        message: '此记录的字段快照无法比较',
        fields: [],
        maskedFields: [],
      },
    }))
    mocks.getAuditLogDetail.mockImplementation((id: string) => Promise.resolve({ data: details.get(id) }))
    const { wrapper } = await mountAuditLog()
    await detailAction(wrapper, 'log-a').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('此记录的字段快照无法比较')
    expect(wrapper.find('.snapshot-table').exists()).toBe(false)

    details.set('log-b', makeDetail(logs[1], {
      snapshot: {
        state: 'after_only',
        message: null,
        fields: [{
          key: 'quantity', label: '数量', beforePresent: false, beforeValue: null,
          afterPresent: true, afterValue: 0,
        }],
        maskedFields: [],
      },
    }))
    await detailAction(wrapper, 'log-b').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('仅有变更后快照')
    expect(wrapper.find('.snapshot-table').text()).toContain('未记录')
    expect(wrapper.find('.snapshot-table').text()).toContain('0')
    wrapper.unmount()
  })
})
