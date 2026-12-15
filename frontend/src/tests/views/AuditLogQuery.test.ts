import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuditLogSummary, getAuditLogs } from '@/api/audit'
import BasePagination from '@/components/BasePagination.vue'
import { createDefaultAuditLogFilters } from '@/utils/auditLogFilters'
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

const DatePickerStub = defineComponent({
  props: { modelValue: String, type: String },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () => h('input', {
      value: props.modelValue ?? '',
      onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value || null),
    })
  },
})

type ListParams = Parameters<typeof getAuditLogs>[0]

function listResponse(name?: string, count = name ? 200 : 0) {
  const results: AuditLogSummary[] = name ? [{
    id: name,
    userName: '操作人',
    action: 'create',
    actionDisplay: '创建',
    resourceType: 'Transfer',
    resourceName: name,
    isSuccess: true,
    createdAt: '2026-12-07T01:30:00Z',
  }] : []
  return { data: { results, count, next: null, previous: null } }
}

function pendingList(params: ListParams, signal?: AbortSignal) {
  let resolve!: (value: ReturnType<typeof listResponse>) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<ReturnType<typeof listResponse>>((accept, decline) => {
    resolve = accept
    reject = decline
  })
  return { params, signal, promise, resolve, reject }
}

function httpError(status: number, code?: string) {
  return { isAxiosError: true, response: { status, data: { detail: '接口错误', code } } }
}

let requests: ReturnType<typeof pendingList>[]

const directoryResponse = {
  actions: [
    { value: 'login', label: '登录' },
    { value: 'logout', label: '登出' },
    { value: 'create', label: '创建' },
    { value: 'update', label: '更新' },
    { value: 'delete', label: '删除' },
    { value: 'approve', label: '审批通过' },
    { value: 'reject', label: '审批驳回' },
    { value: 'export', label: '导出' },
    { value: 'import', label: '导入' },
    { value: 'view', label: '查看' },
  ],
  resources: [{ value: 'Transfer', label: '流转单' }],
}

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
      stubs: { BasePagination: true, ElDatePicker: DatePickerStub },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

type PageWrapper = Awaited<ReturnType<typeof mountPage>>['wrapper']

function actionControl(wrapper: PageWrapper) {
  return wrapper.get<HTMLSelectElement>('#audit-action')
}

function searchInput(wrapper: PageWrapper) {
  return wrapper.get<HTMLInputElement>('#audit-search')
}

function resultControl(wrapper: PageWrapper) {
  return wrapper.get<HTMLSelectElement>('#audit-is-success')
}

function dateInput(wrapper: PageWrapper, field: 'start' | 'end') {
  return wrapper.get<HTMLInputElement>(`#audit-${field}-date`)
}

function withDefaultDateRange(query: Record<string, string>) {
  const { startDate, endDate } = createDefaultAuditLogFilters()
  return { ...query, dateRange: `${startDate},${endDate}` }
}

function submitFilters(wrapper: PageWrapper) {
  return wrapper.get('form').trigger('submit')
}

async function submitAction(wrapper: PageWrapper, action: string) {
  await actionControl(wrapper).setValue(action)
  await submitFilters(wrapper)
}

function pagination(wrapper: PageWrapper) {
  return wrapper.findComponent(BasePagination)
}

function expectLoading(wrapper: PageWrapper) {
  expect(wrapper.get('.log-table').attributes('aria-busy')).toBe('true')
  expect(wrapper.get('.log-table-container [role="status"]').text()).toBe('正在加载审计日志')
  expect(wrapper.findAll('.log-table tbody tr')).toHaveLength(0)
  expect(pagination(wrapper).exists()).toBe(false)
}

describe('审计日志列表查询', () => {
  beforeEach(() => {
    requests = []
    vi.resetAllMocks()
    mocks.getAuditLogs.mockImplementation((params: ListParams, signal?: AbortSignal) => {
      const request = pendingList(params, signal)
      requests.push(request)
      return request.promise
    })
    mocks.getAuditStatistics.mockResolvedValue({ data: [] })
    mocks.getAuditByAction.mockResolvedValue({ data: [] })
    mocks.getAuditByResource.mockResolvedValue({ data: [] })
    mocks.getAuditFilterOptions.mockResolvedValue({ data: directoryResponse })
  })

  it('无日期范围时预填并请求北京时间近七天，重置后恢复该范围', async () => {
    const defaults = createDefaultAuditLogFilters()
    const { wrapper, router } = await mountPage()

    expect(dateInput(wrapper, 'start').element.value).toBe(defaults.startDate)
    expect(dateInput(wrapper, 'end').element.value).toBe(defaults.endDate)
    expect(router.currentRoute.value.query.dateRange).toBe(`${defaults.startDate},${defaults.endDate}`)
    expect(requests[0].params).toMatchObject({
      start_date: defaults.startDate,
      end_date: defaults.endDate,
    })
    expect(requests.length).toBe(1)

    await wrapper.get('.reset-btn').trigger('click')

    expect(dateInput(wrapper, 'start').element.value).toBe(defaults.startDate)
    expect(dateInput(wrapper, 'end').element.value).toBe(defaults.endDate)
    expect(requests[1].params).toMatchObject({
      start_date: defaults.startDate,
      end_date: defaults.endDate,
    })
  })

  it('表单保存全部筛选草稿，仅提交时更新列表和链接，并可提交同一天或清空范围', async () => {
    const { wrapper, router } = await mountPage('/audit?search=旧查询&page=2&pageSize=20')
    requests[0].resolve(listResponse('旧查询结果'))
    await flushPromises()
    const previousQuery = router.currentRoute.value.query

    await actionControl(wrapper).setValue('delete')
    await wrapper.get('#audit-resource-type').setValue('Transfer')
    const failedOption = resultControl(wrapper).findAll('option').find((option) => option.text() === '失败')!
    await resultControl(wrapper).setValue(failedOption.element.value)
    await searchInput(wrapper).setValue('  关键词  ')
    await dateInput(wrapper, 'start').setValue('2026-12-07')
    await dateInput(wrapper, 'end').setValue('2026-12-07')
    await flushPromises()

    expect(requests).toHaveLength(1)
    expect(router.currentRoute.value.query).toEqual(previousQuery)
    expect(wrapper.get('.log-table tbody').text()).toContain('旧查询结果')
    const queryButton = wrapper.get<HTMLButtonElement>('button[type="submit"]')
    expect(queryButton.text()).toBe('查询')
    expect(wrapper.get('label[for="audit-start-date"]').text()).toContain('开始日期')
    expect(wrapper.get('label[for="audit-end-date"]').text()).toContain('结束日期')
    await queryButton.trigger('click')
    await flushPromises()

    expect(requests).toHaveLength(2)
    expect(requests[1].params).toMatchObject({
      page: 1,
      pageSize: 20,
      action: 'delete',
      resource_type: 'Transfer',
      is_success: false,
      search: '关键词',
      start_date: '2026-12-07',
      end_date: '2026-12-07',
    })
    expect(router.currentRoute.value.query).toEqual({
      pageSize: '20',
      action: 'delete',
      resourceType: 'Transfer',
      isSuccess: '0',
      search: '关键词',
      dateRange: '2026-12-07,2026-12-07',
    })

    await dateInput(wrapper, 'start').setValue('')
    await dateInput(wrapper, 'end').setValue('')
    await submitFilters(wrapper)
    await flushPromises()
    expect(requests).toHaveLength(3)
    expect(requests[2].params).toMatchObject({ search: '关键词', is_success: false, page: 1, pageSize: 20 })
    expect(requests[2].params?.start_date).toBeUndefined()
    expect(requests[2].params?.end_date).toBeUndefined()
    expect(router.currentRoute.value.query.dateRange).toBe('all')
  })

  it.each([
    { reason: '缺少结束日', start: '2026-12-07', end: '' },
    { reason: '结束日早于开始日', start: '2026-12-08', end: '2026-12-07' },
    { reason: '非法公历日期', start: '2026-02-30', end: '2026-12-07' },
  ])('拒绝提交无效日期范围（$reason），保留已应用查询', async ({ start, end }) => {
    const { wrapper, router } = await mountPage('/audit?search=原查询&page=2')
    requests[0].resolve(listResponse('仍有效的结果'))
    await flushPromises()
    await searchInput(wrapper).setValue('新草稿')
    await dateInput(wrapper, 'start').setValue(start)
    await dateInput(wrapper, 'end').setValue(end)
    await submitFilters(wrapper)
    await flushPromises()

    expect(requests).toHaveLength(1)
    expect(router.currentRoute.value.query).toEqual(withDefaultDateRange({ search: '原查询', page: '2' }))
    expect(wrapper.get('.log-table tbody').text()).toContain('仍有效的结果')
    expect(pagination(wrapper).props('currentPage')).toBe(2)
    expect(wrapper.find('form [role="alert"]').exists()).toBe(false)
    expect(document.body.querySelector('.el-message__content')?.textContent).toContain('日期')
    expect(dateInput(wrapper, 'start').element.value).toBe(start)
    expect(dateInput(wrapper, 'end').element.value).toBe(end)
    expect(searchInput(wrapper).element.value).toBe('新草稿')
  })

  it('相同条件可连续显式提交，每次提交仅发起一次列表请求', async () => {
    const { wrapper, router } = await mountPage('/audit?search=同一条件')
    await submitFilters(wrapper)
    await submitFilters(wrapper)
    await flushPromises()

    expect(requests).toHaveLength(3)
    expect(requests.map((request) => request.params)).toEqual(Array(3).fill(requests[0].params))
    expect(router.currentRoute.value.query).toEqual(withDefaultDateRange({ search: '同一条件' }))
    expectLoading(wrapper)
  })

  it('回到原筛选时忽略仍在同步的旧链接', async () => {
    const { wrapper, router } = await mountPage('/audit?action=create')
    let releaseNavigation!: () => void
    let announceNavigation!: () => void
    const navigationHold = new Promise<void>((resolve) => { releaseNavigation = resolve })
    const navigationStarted = new Promise<void>((resolve) => { announceNavigation = resolve })
    const removeGuard = router.beforeEach(async (to) => {
      if (to.query.action === 'delete') {
        announceNavigation()
        await navigationHold
      }
    })

    await submitAction(wrapper, 'delete')
    await navigationStarted
    await submitAction(wrapper, 'create')
    releaseNavigation()
    removeGuard()
    await flushPromises()

    expect(requests).toHaveLength(3)
    expect(requests.map((request) => request.params?.action)).toEqual(['create', 'delete', 'create'])
    expect(router.currentRoute.value.query).toEqual(withDefaultDateRange({ action: 'create' }))
    expect(actionControl(wrapper).element.value).toBe('create')
  })

  it('带失败筛选、历史代码、日期和每页条数的分享链接一次恢复完整查询', async () => {
    const { wrapper } = await mountPage(
      '/audit?action=legacy_action&resourceType=LegacyAsset&isSuccess=0&dateRange=2026-12-01,2026-12-07&search=报表&page=2&pageSize=20',
    )

    expect(requests).toHaveLength(1)
    expect(requests[0].params).toMatchObject({
      page: 2,
      pageSize: 20,
      action: 'legacy_action',
      resource_type: 'LegacyAsset',
      is_success: false,
      start_date: '2026-12-01',
      end_date: '2026-12-07',
      search: '报表',
    })
    expect(actionControl(wrapper).element.selectedOptions[0].textContent?.trim()).toBe('legacy_action')
    expect(wrapper.get<HTMLSelectElement>('#audit-resource-type').element.value).toBe('LegacyAsset')
    expect(resultControl(wrapper).element.selectedOptions[0].textContent?.trim()).toBe('失败')
    expect(dateInput(wrapper, 'start').element.value).toBe('2026-12-01')
    expect(dateInput(wrapper, 'end').element.value).toBe('2026-12-07')
    expect(searchInput(wrapper).element.value).toBe('报表')
    expectLoading(wrapper)
    requests[0].resolve(listResponse('分享链接结果'))
    await flushPromises()
    expect(pagination(wrapper).props()).toMatchObject({ currentPage: 2, pageSize: 20 })
  })

  it('同路由外部导航与历史前进后退恢复已保存的筛选，旧查询先结束也不干扰', async () => {
    const { wrapper, router } = await mountPage('/audit?action=create&page=2')
    const nextPath = '/audit?action=delete&search=历史查询&page=3&pageSize=20'
    await searchInput(wrapper).setValue('未提交的草稿')
    await router.push(nextPath)
    await flushPromises()

    expect(requests).toHaveLength(2)
    expect(requests[1].params).toMatchObject({ action: 'delete', search: '历史查询', page: 3, pageSize: 20 })
    expect(searchInput(wrapper).element.value).toBe('历史查询')
    requests[0].resolve(listResponse('过时的地址结果'))
    await flushPromises()
    expectLoading(wrapper)
    expect(router.currentRoute.value.fullPath).toBe(nextPath)

    router.back()
    await flushPromises()
    expect(requests).toHaveLength(3)
    expect(requests[2].params).toEqual(requests[0].params)
    expect(actionControl(wrapper).element.value).toBe('create')
    expect(searchInput(wrapper).element.value).toBe('')

    router.forward()
    await flushPromises()
    expect(requests).toHaveLength(4)
    expect(requests[3].params).toEqual(requests[1].params)
    expect(actionControl(wrapper).element.value).toBe('delete')
    expect(searchInput(wrapper).element.value).toBe('历史查询')
    requests[3].resolve(listResponse('当前的地址结果'))
    await flushPromises()
    expect(wrapper.get('.log-table tbody').text()).toContain('当前的地址结果')
    expect(pagination(wrapper).props()).toMatchObject({ currentPage: 3, pageSize: 20 })
  })

  it.each(['较早响应最后到达', '相同条件重新提交'])('仅显示最后提交的结果和总数（%s）', async (scenario) => {
    const { wrapper, router } = await mountPage()
    requests[0].resolve(listResponse('上一批记录'))
    await flushPromises()

    await submitAction(wrapper, 'create')
    expectLoading(wrapper)
    expect(wrapper.text()).not.toContain('上一批记录')
    await submitAction(wrapper, 'delete')
    if (scenario === '相同条件重新提交') await submitAction(wrapper, 'create')

    const latest = requests.at(-1)!
    const latestAction = scenario === '相同条件重新提交' ? 'create' : 'delete'
    expect(latest.params?.action).toBe(latestAction)
    latest.resolve(listResponse('最新一批记录', 99))
    await flushPromises()

    for (const outdated of requests.slice(1, -1)) outdated.resolve(listResponse('过时记录', 123))
    await flushPromises()
    expect(wrapper.get('.log-table tbody').text()).toContain('最新一批记录')
    expect(wrapper.text()).not.toContain('过时记录')
    expect(pagination(wrapper).props('total')).toBe(99)
    expect(router.currentRoute.value.query).toEqual(withDefaultDateRange({ action: latestAction }))
    expect(requests).toHaveLength(scenario === '相同条件重新提交' ? 4 : 3)
  })

  it.each([true, false])('旧请求先结束时保持新请求的加载状态（旧请求成功为 %s）', async (success) => {
    const { wrapper } = await mountPage()
    await submitAction(wrapper, 'delete')
    if (success) requests[0].resolve(listResponse('过时记录'))
    else requests[0].reject(httpError(503))
    await flushPromises()

    expectLoading(wrapper)
    expect(wrapper.text()).not.toContain('审计日志加载失败')
    requests[1].resolve(listResponse('最新一批记录'))
    await flushPromises()
    expect(wrapper.get('.log-table tbody').text()).toContain('最新一批记录')
  })

  it('提交新查询及离开页面时中止对应的在途请求', async () => {
    const { wrapper } = await mountPage()
    expect(requests[0].signal?.aborted).toBe(false)
    await submitAction(wrapper, 'delete')

    expect(requests[0].signal?.aborted).toBe(true)
    expect(requests[1].signal?.aborted).toBe(false)
    wrapper.unmount()
    expect(requests[1].signal?.aborted).toBe(true)
  })

  it('首屏服务异常显示错误与重试入口，近期查询成功空结果显示空态', async () => {
    const { wrapper } = await mountPage()
    requests[0].reject(httpError(503))
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('审计日志加载失败')
    expect(wrapper.get('.log-table-container').text()).not.toContain('暂无审计日志')
    expect(wrapper.get('.log-table-container').text()).not.toContain('没有符合条件的日志')
    await wrapper.findAll('button').find((button) => button.text() === '重试')!.trigger('click')
    requests[1].resolve(listResponse())
    await flushPromises()
    expect(wrapper.get('.log-table-container').text()).toContain('没有符合条件的日志')
  })

  it('有筛选的空结果可清除筛选并从第一页重新查询', async () => {
    const { wrapper } = await mountPage('/audit?search=未命中')
    requests[0].resolve(listResponse())
    await flushPromises()

    expect(wrapper.text()).toContain('没有符合条件的日志')
    expect(wrapper.get('.log-table-container').text()).not.toContain('暂无审计日志')
    const clear = wrapper.findAll('button').find((button) => button.text().includes('清除筛选'))
    expect(clear).toBeDefined()
    await clear!.trigger('click')
    await flushPromises()
    expect(requests).toHaveLength(2)
    expect(requests[1].params).toMatchObject({ page: 1, pageSize: 50 })
    expect(requests[1].params?.search).toBeUndefined()
    expect(searchInput(wrapper).element.value).toBe('')
  })

  it('失败后移除旧记录，重试使用原分页和条件而非尚未提交的输入', async () => {
    const { wrapper, router } = await mountPage('/audit?action=create&search=已提交&dateRange=2026-12-01,2026-12-07&pageSize=20')
    requests[0].resolve(listResponse('旧记录'))
    await flushPromises()
    pagination(wrapper).vm.$emit('change', 2, 20)
    await flushPromises()
    const failedParams = requests[1].params
    expect(failedParams).toMatchObject({
      action: 'create',
      search: '已提交',
      start_date: '2026-12-01',
      end_date: '2026-12-07',
      page: 2,
      pageSize: 20,
    })
    requests[1].reject(httpError(503))
    await flushPromises()

    expect(wrapper.findAll('.log-table tbody tr')).toHaveLength(0)
    expect(pagination(wrapper).exists()).toBe(false)
    expect(wrapper.get('[role="alert"]').text()).toContain('审计日志加载失败')
    await searchInput(wrapper).setValue('未提交的新输入')
    await dateInput(wrapper, 'start').setValue('2026-12-02')
    expect(requests).toHaveLength(2)
    await wrapper.findAll('button').find((button) => button.text() === '重试')!.trigger('click')
    expect(requests).toHaveLength(3)
    expect(requests[2].params).toEqual(failedParams)
    expect(searchInput(wrapper).element.value).toBe('未提交的新输入')
    expect(dateInput(wrapper, 'start').element.value).toBe('2026-12-02')
    expect(router.currentRoute.value.query).toEqual({
      action: 'create',
      search: '已提交',
      dateRange: '2026-12-01,2026-12-07',
      page: '2',
      pageSize: '20',
    })
    requests[2].resolve(listResponse('重试后的记录'))
    await flushPromises()
    expect(wrapper.get('.log-table tbody').text()).toContain('重试后的记录')
    expect(pagination(wrapper).props('currentPage')).toBe(2)
  })

  it.each([403, 401])('鉴权失败后不展示旧记录或空态（HTTP %s）', async (status) => {
    const { wrapper } = await mountPage()
    requests[0].resolve(listResponse('旧记录'))
    await flushPromises()
    await submitAction(wrapper, 'create')
    requests[1].reject(httpError(status))
    await flushPromises()

    expect(wrapper.text()).not.toContain('旧记录')
    expect(wrapper.get('.log-table-container').text()).not.toContain('暂无审计日志')
    expect(wrapper.get('.log-table-container').text()).not.toContain('没有符合条件的日志')
    expect(wrapper.text()).not.toContain('审计日志加载失败')
    expect(wrapper.text()).not.toContain('重试')
    expect(pagination(wrapper).exists()).toBe(false)
    if (status === 403) expect(wrapper.get('[role="alert"]').text()).toContain('权限不足')
    else expect(wrapper.get('.log-table-container [role="status"]').text()).toBe('登录已失效，正在跳转登录')
  })

  it('从链接加载第 2 页，分页沿用已应用筛选且切换条数只查询第一页一次', async () => {
    const { wrapper, router } = await mountPage('/audit?page=2&search=已提交&dateRange=2026-12-01,2026-12-07')
    expect(requests).toHaveLength(1)
    expect(requests[0].params).toMatchObject({ page: 2, pageSize: 50, search: '已提交' })
    expect(router.currentRoute.value.query.page).toBe('2')
    expectLoading(wrapper)
    requests[0].resolve(listResponse('第2页记录'))
    await flushPromises()

    await searchInput(wrapper).setValue('尚未提交')
    await dateInput(wrapper, 'start').setValue('2026-12-02')
    pagination(wrapper).vm.$emit('change', 3, 50)
    await flushPromises()
    expect(requests).toHaveLength(2)
    expect(requests[1].params).toMatchObject({ page: 3, pageSize: 50, search: '已提交' })
    requests[1].resolve(listResponse('第3页记录', 350))
    await flushPromises()

    pagination(wrapper).vm.$emit('change', 6, 50)
    await flushPromises()
    expect(requests).toHaveLength(3)
    expect(requests[2].params).toMatchObject({ page: 6, pageSize: 50, search: '已提交' })
    requests[2].resolve(listResponse('第6页记录', 350))
    await flushPromises()

    const pager = pagination(wrapper)
    pager.vm.$emit('change', 1, 20)
    pager.vm.$emit('change', 6, 20)
    await flushPromises()
    expect(requests).toHaveLength(4)
    expect(requests[3].params).toMatchObject({
      page: 1,
      pageSize: 20,
      search: '已提交',
      start_date: '2026-12-01',
      end_date: '2026-12-07',
    })
    expect(router.currentRoute.value.query).toEqual({
      pageSize: '20',
      search: '已提交',
      dateRange: '2026-12-01,2026-12-07',
    })
    expect(searchInput(wrapper).element.value).toBe('尚未提交')
    expect(dateInput(wrapper, 'start').element.value).toBe('2026-12-02')
    requests[3].resolve(listResponse('调整后第1页记录'))
    await flushPromises()
    expect(pagination(wrapper).props()).toMatchObject({ currentPage: 1, pageSize: 20 })
  })

  it.each(['新筛选', '重置'])('第 2 页提交%s时只查询第一页，并保留每页条数', async (operation) => {
    const { wrapper, router } = await mountPage('/audit?action=create&search=原条件&page=2&pageSize=20')
    requests[0].resolve(listResponse('第2页记录'))
    await flushPromises()
    const defaults = createDefaultAuditLogFilters()

    await searchInput(wrapper).setValue('新关键词')
    if (operation === '重置') {
      await dateInput(wrapper, 'start').setValue('2026-12-01')
      await dateInput(wrapper, 'end').setValue('')
      await submitFilters(wrapper)
      expect(wrapper.find('form [role="alert"]').exists()).toBe(false)
      expect(document.body.querySelector('.el-message__content')?.textContent).toContain('请选择结束日期')
      await wrapper.get('.reset-btn').trigger('click')
      expect(wrapper.find('form [role="alert"]').exists()).toBe(false)
      expect(dateInput(wrapper, 'start').element.value).toBe(defaults.startDate)
      expect(dateInput(wrapper, 'end').element.value).toBe(defaults.endDate)
      expect(searchInput(wrapper).element.value).toBe('')
    } else {
      await submitFilters(wrapper)
    }

    await flushPromises()
    expect(requests).toHaveLength(2)
    expect(requests[1].params).toMatchObject({ page: 1, pageSize: 20 })
    expect(requests[1].params?.action).toBe(operation === '重置' ? undefined : 'create')
    expect(requests[1].params?.search).toBe(operation === '重置' ? undefined : '新关键词')
    expect(router.currentRoute.value.query).toEqual(withDefaultDateRange(operation === '重置'
      ? { pageSize: '20' }
      : { action: 'create', search: '新关键词', pageSize: '20' }))
  })

  it('已确认越界时保留筛选和每页条数，补查第一页一次', async () => {
    const { wrapper, router } = await mountPage('/audit?search=已提交&isSuccess=0&page=3&pageSize=20')
    await searchInput(wrapper).setValue('越界补查时未提交')

    requests[0].reject(httpError(404, 'page_out_of_range'))
    await flushPromises()
    expect(requests).toHaveLength(2)
    expect(requests[1].params).toEqual({ ...requests[0].params, page: 1 })
    expect(router.currentRoute.value.query).toEqual(withDefaultDateRange({ search: '已提交', isSuccess: '0', pageSize: '20' }))
    expect(searchInput(wrapper).element.value).toBe('越界补查时未提交')
    expectLoading(wrapper)
    requests[1].resolve(listResponse('补查第一页'))
    await flushPromises()

    expect(wrapper.get('.log-table tbody').text()).toContain('补查第一页')
    expect(pagination(wrapper).props()).toMatchObject({ currentPage: 1, pageSize: 20 })
  })

  it('第一页补查失败时显示错误，同一查询不会再触发自动补查', async () => {
    const { wrapper } = await mountPage('/audit?page=3&search=原筛选')
    requests[0].reject(httpError(404, 'page_out_of_range'))
    await flushPromises()
    expect(requests).toHaveLength(2)
    expect(requests[1].params).toEqual({ ...requests[0].params, page: 1 })

    requests[1].reject(httpError(404, 'page_out_of_range'))
    await flushPromises()
    expect(requests).toHaveLength(2)
    expect(wrapper.get('[role="alert"]').text()).toContain('审计日志加载失败')
  })

  it('普通 404 仍保留失败页，不自动回到第一页', async () => {
    const { wrapper, router } = await mountPage('/audit?page=3')
    requests[0].reject(httpError(404))
    await flushPromises()

    expect(requests).toHaveLength(1)
    expect(router.currentRoute.value.query.page).toBe('3')
    expect(wrapper.get('[role="alert"]').text()).toContain('审计日志加载失败')
  })

  it('忽略已过时的越界响应，不改变新查询的页码和结果', async () => {
    const { wrapper, router } = await mountPage('/audit?page=3')
    await submitAction(wrapper, 'delete')
    requests[1].resolve(listResponse('新筛选结果'))
    await flushPromises()
    requests[0].reject(httpError(404, 'page_out_of_range'))
    await flushPromises()

    expect(requests).toHaveLength(2)
    expect(router.currentRoute.value.query).toEqual(withDefaultDateRange({ action: 'delete' }))
    expect(wrapper.get('.log-table tbody').text()).toContain('新筛选结果')
  })
})
