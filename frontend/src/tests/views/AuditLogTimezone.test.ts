import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

const mocks = vi.hoisted(() => ({
  getAuditLogs: vi.fn(),
  getAuditFilterOptions: vi.fn(),
  getAuditStatistics: vi.fn(),
  getAuditByAction: vi.fn(),
  getAuditByResource: vi.fn(),
}))

vi.mock('@/api/audit', () => ({
  getAuditLogs: mocks.getAuditLogs,
  getAuditFilterOptions: mocks.getAuditFilterOptions,
  getAuditStatistics: mocks.getAuditStatistics,
  getAuditByAction: mocks.getAuditByAction,
  getAuditByResource: mocks.getAuditByResource,
}))

import AuditLog from '@/views/AuditLog.vue'

const logs = [
  {
    id: 'log-0930',
    userName: '审计用户',
    action: 'export' as const,
    actionDisplay: '导出',
    resourceType: '报告',
    resourceName: '资产月报',
    isSuccess: true,
    createdAt: '2026-12-07T01:30:00Z',
  },
  {
    id: 'log-before-midnight',
    userName: '午夜前用户',
    action: 'view' as const,
    actionDisplay: '查看',
    resourceType: '资产',
    resourceName: '设备 A',
    isSuccess: true,
    createdAt: '2026-12-06T15:59:59Z',
  },
  {
    id: 'log-after-midnight',
    userName: '午夜后用户',
    action: 'update' as const,
    actionDisplay: '更新',
    resourceType: '资产',
    resourceName: '设备 B',
    isSuccess: false,
    createdAt: '2026-12-06T16:00:00Z',
  },
  {
    id: 'log-invalid-time',
    userName: '无效时间用户',
    action: 'login' as const,
    actionDisplay: '登录',
    resourceType: '用户',
    resourceName: '审计用户',
    isSuccess: true,
    createdAt: 'not-a-valid-timestamp',
  },
  {
    id: 'log-missing-time',
    userName: '缺失时间用户',
    action: 'delete' as const,
    actionDisplay: '删除',
    resourceType: '分类',
    resourceName: '旧分类',
    isSuccess: false,
  },
]

async function mountAuditLog() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/audit', component: AuditLog }],
  })
  await router.push('/audit')
  await router.isReady()

  const wrapper = mount(AuditLog, {
    global: {
      plugins: [createPinia(), router],
      stubs: { BasePagination: true, ElDatePicker: true },
      directives: {
        loading: {},
      },
    },
  })
  await flushPromises()

  return { wrapper, router }
}

describe('AuditLog timezone display', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getAuditLogs.mockResolvedValue({ data: { results: logs, count: logs.length } })
    mocks.getAuditStatistics.mockResolvedValue({ data: [] })
    mocks.getAuditByAction.mockResolvedValue({ data: [] })
    mocks.getAuditByResource.mockResolvedValue({ data: [] })
    mocks.getAuditFilterOptions.mockResolvedValue({
      data: {
        actions: logs.map(log => ({ value: log.action, label: log.actionDisplay })),
        resources: [],
      },
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each(['Asia/Shanghai', 'America/New_York'])(
    '在 %s 设备时区显示一致的北京时间和日志字段',
    async (deviceTimeZone) => {
      vi.stubEnv('TZ', deviceTimeZone)
      expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(deviceTimeZone)

      const { wrapper } = await mountAuditLog()
      const headers = wrapper.findAll('thead th').map((header) => header.text())
      const rows = wrapper.findAll('tbody tr')
      const rowTexts = rows.map((row) => row.findAll('td').map((cell) => cell.text()))

      expect(headers).toEqual(['时间（北京时间）', '操作人', '操作类型', '资源', '状态', '操作'])
      expect(rowTexts.map((cells) => cells[0])).toEqual([
        '2026-12-07 09:30:00',
        '2026-12-06 23:59:59',
        '2026-12-07 00:00:00',
        '—',
        '—',
      ])

      expect(rowTexts[0]).toEqual([
        '2026-12-07 09:30:00',
        '审计用户',
        '导出',
        '报告资产月报',
        '成功',
        '查看详情',
      ])
      expect(rowTexts[3].slice(1)).toEqual([
        '无效时间用户',
        '登录',
        '用户审计用户',
        '成功',
        '查看详情',
      ])
      expect(rowTexts[4].slice(1)).toEqual([
        '缺失时间用户',
        '删除',
        '分类旧分类',
        '失败',
        '查看详情',
      ])
      expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1)

      wrapper.unmount()
    },
  )
})
