<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { isAxiosError } from 'axios'
import { ElMessage } from 'element-plus'
import { stringifyQuery, useRoute, useRouter } from 'vue-router'
import * as auditApi from '@/api/audit'
import type {
  ActionStats, AuditFilterOption, AuditFilterOptions, AuditLogListParams, AuditLogStats, AuditLogSummary,
  ResourceStats,
} from '@/api/audit'
import type { PaginatedResponse } from '@/types'
import {
  auditLogListParams, createDefaultAuditLogFilters, encodeAuditLogQuery, parseAuditLogQuery, validateAuditLogDates,
} from '@/utils/auditLogFilters'
import type { AuditLogFilters, AuditLogQuery } from '@/utils/auditLogFilters'
import BasePagination from '@/components/BasePagination.vue'
import AuditLogDetailDrawer from '@/components/AuditLogDetailDrawer.vue'

type ListStatus = 'loading' | 'ready' | 'error' | 'forbidden' | 'unauthorized'

const listStatus = ref<ListStatus>('loading')
const listResult = shallowRef<PaginatedResponse<AuditLogSummary> | null>(null)
const requestedQuery = shallowRef<AuditLogListParams | null>(null)
let requestSequence = 0
let listRequest: AbortController | null = null
type StatisticStatus = 'loading' | 'ready' | 'error'

const trendStats = ref<AuditLogStats[]>([])
const trendStatus = ref<StatisticStatus>('loading')
const actionStats = ref<ActionStats[]>([])
const actionStatsStatus = ref<StatisticStatus>('loading')
const resourceStats = ref<ResourceStats[]>([])
const resourceStatsStatus = ref<StatisticStatus>('loading')
const filterOptions = shallowRef<AuditFilterOptions>({ actions: [], resources: [] })
const filterOptionsStatus = ref<'loading' | 'ready' | 'error'>('loading')
const selectedLog = ref<AuditLogSummary | null>(null)
const detailVisible = ref(false)
const pageRoot = ref<HTMLElement | null>(null)
const logTable = ref<HTMLElement | null>(null)
const pagination = ref<InstanceType<typeof BasePagination> | null>(null)
const listRetry = ref<HTMLButtonElement | null>(null)
const compactPagination = ref(false)
let layoutObserver: ResizeObserver | undefined
let detailOrigin: { button: HTMLElement; scrollPositions: { element: HTMLElement; left: number; top: number }[] } | null = null
let pendingPaginationFocus: ReturnType<InstanceType<typeof BasePagination>['focusedControl']>

const route = useRoute()
const router = useRouter()
const auditRoute = route.matched.at(-1)
const appliedQuery = shallowRef(parseAuditLogQuery(route.query, createDefaultAuditLogFilters()))
const filters = ref({ ...appliedQuery.value.filters })
const invalidDateFields = ref<DateField[]>([])
const dateControlsVersion = ref(0)
const dateFields = [
  { key: 'startDate', id: 'audit-start-date', label: '开始日期' },
  { key: 'endDate', id: 'audit-end-date', label: '结束日期' },
] as const
type DateField = typeof dateFields[number]['key']
type DatePicker = { handleOpen: () => void; handleClose: () => void }
const datePickers: Partial<Record<DateField, DatePicker>> = {}
const typedDates: Partial<Record<DateField, string>> = {}
const committingTypedDates = new Set<DateField>()
const datePopperOptions = {
  strategy: 'fixed' as const,
  modifiers: [{ name: 'preventOverflow', options: { rootBoundary: 'viewport', padding: 8, altAxis: true, tether: false } }],
}
// The picker forwards its label to the input, but applies other attributes to the tooltip.
const vDateError = {
  mounted: setDateErrorAttributes,
  updated: setDateErrorAttributes,
}
let filterOptionsSequence = 0
let filterOptionsRequest: AbortController | null = null
let trendSequence = 0
let actionStatsSequence = 0
let resourceStatsSequence = 0
let trendRequest: AbortController | null = null
let actionStatsRequest: AbortController | null = null
let resourceStatsRequest: AbortController | null = null

const hasAppliedFilters = computed(() => {
  const query = requestedQuery.value
  return !!query && Object.entries(query).some(
    ([key, value]) => key !== 'page' && key !== 'pageSize' && value !== undefined,
  )
})
const listAnnouncement = computed(() => {
  if (listStatus.value === 'loading') return '正在加载审计日志'
  if (listStatus.value === 'unauthorized') return '登录已失效，正在跳转登录'
  if (!listResult.value) return ''
  const { count } = listResult.value
  if (count === 0) return hasAppliedFilters.value ? '没有符合条件的日志' : '暂无审计日志'
  const { page, pageSize } = appliedQuery.value
  return `共 ${count} 条审计日志，第 ${page} 页，共 ${Math.ceil(count / pageSize)} 页`
})
const showListAnnouncement = computed(() => !!listAnnouncement.value && !listResult.value?.count)

function includeSelectedOptions(options: AuditFilterOption[], selectedValues: string[]) {
  const merged = new Map(options.map(option => [option.value, option]))
  for (const value of selectedValues) {
    if (value && !merged.has(value)) merged.set(value, { value, label: value })
  }
  return [...merged.values()]
}

const actionOptions = computed(() => includeSelectedOptions(filterOptions.value.actions, [
  appliedQuery.value.filters.action,
  filters.value.action,
]))
const resourceOptions = computed(() => includeSelectedOptions(filterOptions.value.resources, [
  appliedQuery.value.filters.resourceType,
  filters.value.resourceType,
]))
const actionLabels = computed(() => new Map(filterOptions.value.actions.map(({ value, label }) => [value, label])))
const resourceLabels = computed(() => new Map(filterOptions.value.resources.map(({ value, label }) => [value, label])))
const trendMax = computed(() => Math.max(0, ...trendStats.value.map(stat => stat.total)))
const trendAxisMaximum = computed(() => Math.max(1, trendMax.value))
const hasRecentAuditLogs = computed(() => trendStats.value.some(stat => stat.total > 0))

const actionTones: Record<string, string> = {
  login: 'accent',
  create: 'accent',
  update: 'warning',
  delete: 'danger',
  approve: 'accent',
  reject: 'danger',
  export: 'accent',
  import: 'accent',
}

const auditTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function openDetail(log: AuditLogSummary, event: MouseEvent) {
  const button = event.currentTarget as HTMLElement
  const scrollPositions = [pageRoot.value?.closest<HTMLElement>('.content'), logTable.value]
    .filter((element): element is HTMLElement => !!element)
    .map(element => ({ element, left: element.scrollLeft, top: element.scrollTop }))
  detailOrigin = { button, scrollPositions }
  selectedLog.value = log
  detailVisible.value = true
}

async function handleDetailClosed() {
  const origin = detailOrigin
  detailOrigin = null
  selectedLog.value = null
  await nextTick()
  if (!origin) return
  const target = origin.button.isConnected ? origin.button : document.getElementById(origin.button.id)
  const focusTarget = target ?? logTable.value
  focusTarget?.focus({ preventScroll: true })
  for (const { element, left, top } of origin.scrollPositions) {
    element.scrollLeft = left
    element.scrollTop = top
  }
}

function updatePaginationLayout(width: number) {
  if (width <= 0) return
  const compact = width < 760
  if (compact === compactPagination.value) return
  const control = pagination.value?.focusedControl()
  compactPagination.value = compact
  if (control) {
    void nextTick(() => {
      if (document.activeElement === document.body && !pagination.value?.restoreFocus(control)) {
        logTable.value?.focus()
      }
    })
  }
}

async function settleListFocus(sequence: number) {
  await nextTick()
  if (sequence !== requestSequence) return
  if (document.activeElement !== logTable.value || detailVisible.value) {
    pendingPaginationFocus = undefined
    return
  }
  if (listRetry.value) {
    listRetry.value.focus({ preventScroll: true })
    return
  }
  if (pendingPaginationFocus) pagination.value?.restoreFocus(pendingPaginationFocus)
  pendingPaginationFocus = undefined
}

function applyQuery(query: AuditLogQuery, syncUrl: boolean) {
  appliedQuery.value = query
  if (syncUrl) {
    // Even a duplicate replace cancels an older, still pending navigation.
    void router.replace({ query: encodeAuditLogQuery(query) })
  }
  void fetchLogs(auditLogListParams(query))
}

watch(() => route.query, query => {
  if (route.matched.at(-1) !== auditRoute) return
  const restored = parseAuditLogQuery(query, createDefaultAuditLogFilters())
  if (stringifyQuery(encodeAuditLogQuery(restored)) === stringifyQuery(encodeAuditLogQuery(appliedQuery.value))) return
  pendingPaginationFocus = undefined
  restoreFilters(restored.filters)
  applyQuery(restored, false)
}, { flush: 'sync' })

async function fetchLogs(query: AuditLogListParams) {
  const currentRequest = ++requestSequence
  listRequest?.abort()
  const controller = new AbortController()
  listRequest = controller
  requestedQuery.value = query
  listResult.value = null
  listStatus.value = 'loading'

  try {
    const { data } = await auditApi.getAuditLogs(query, controller.signal)
    if (currentRequest !== requestSequence) return
    listResult.value = data
    listStatus.value = 'ready'
  } catch (error) {
    if (currentRequest !== requestSequence) return

    const response = isAxiosError<{ code?: string }>(error) ? error.response : undefined
    if (response?.status === 404 && response.data?.code === 'page_out_of_range' && query.page > 1) {
      applyQuery({ ...appliedQuery.value, page: 1 }, true)
      return
    }

    if (response?.status === 403) listStatus.value = 'forbidden'
    else if (response?.status === 401) listStatus.value = 'unauthorized'
    else listStatus.value = 'error'
  } finally {
    if (currentRequest === requestSequence) {
      listRequest = null
      if (pendingPaginationFocus) void settleListFocus(currentRequest)
    }
  }
}

async function fetchTrendStats() {
  const currentRequest = ++trendSequence
  trendRequest?.abort()
  const controller = new AbortController()
  trendRequest = controller
  trendStatus.value = 'loading'

  try {
    const { data } = await auditApi.getAuditStatistics(controller.signal)
    if (currentRequest !== trendSequence) return
    trendStats.value = data
    trendStatus.value = 'ready'
  } catch {
    if (currentRequest === trendSequence) trendStatus.value = 'error'
  } finally {
    if (currentRequest === trendSequence) trendRequest = null
  }
}

async function fetchActionStats() {
  const currentRequest = ++actionStatsSequence
  actionStatsRequest?.abort()
  const controller = new AbortController()
  actionStatsRequest = controller
  actionStatsStatus.value = 'loading'

  try {
    const { data } = await auditApi.getAuditByAction(controller.signal)
    if (currentRequest !== actionStatsSequence) return
    actionStats.value = data
    actionStatsStatus.value = 'ready'
  } catch {
    if (currentRequest === actionStatsSequence) actionStatsStatus.value = 'error'
  } finally {
    if (currentRequest === actionStatsSequence) actionStatsRequest = null
  }
}

async function fetchResourceStats() {
  const currentRequest = ++resourceStatsSequence
  resourceStatsRequest?.abort()
  const controller = new AbortController()
  resourceStatsRequest = controller
  resourceStatsStatus.value = 'loading'

  try {
    const { data } = await auditApi.getAuditByResource(controller.signal)
    if (currentRequest !== resourceStatsSequence) return
    resourceStats.value = data
    resourceStatsStatus.value = 'ready'
  } catch {
    if (currentRequest === resourceStatsSequence) resourceStatsStatus.value = 'error'
  } finally {
    if (currentRequest === resourceStatsSequence) resourceStatsRequest = null
  }
}

function trendBarHeight(total: number): number {
  if (trendMax.value === 0 || total === 0) return 0
  return total / trendMax.value * 100
}

async function fetchFilterOptions() {
  const currentRequest = ++filterOptionsSequence
  filterOptionsRequest?.abort()
  const controller = new AbortController()
  filterOptionsRequest = controller
  filterOptionsStatus.value = 'loading'

  try {
    const { data } = await auditApi.getAuditFilterOptions(controller.signal)
    if (currentRequest !== filterOptionsSequence) return
    filterOptions.value = data
    filterOptionsStatus.value = 'ready'
  } catch {
    if (currentRequest !== filterOptionsSequence) return
    filterOptionsStatus.value = 'error'
  } finally {
    if (currentRequest === filterOptionsSequence) filterOptionsRequest = null
  }
}

function captureDateInput(field: DateField, event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return
  typedDates[field] = event.target.value
  invalidDateFields.value = []
}

function datePopup(input: HTMLInputElement | null) {
  const id = input?.getAttribute('aria-controls')
  return id ? document.getElementById(id) : null
}

async function focusDateCalendar(field: DateField, event: KeyboardEvent) {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  event.preventDefault()
  event.stopPropagation()
  datePickers[field]?.handleOpen()
  await nextTick()
  if (document.activeElement === input) datePopup(input)?.querySelector<HTMLElement>('.el-date-table td[tabindex="0"]')?.focus()
}

function dismissDateCalendar(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !(event.target instanceof HTMLElement)) return
  for (const { key, id } of dateFields) {
    const input = pageRoot.value?.querySelector<HTMLInputElement>(`#${id}`) ?? null
    const popup = datePopup(input)
    if (!input || !popup || popup.getAttribute('aria-hidden') === 'true') continue
    if (event.target !== input && !popup.contains(event.target)) continue

    event.preventDefault()
    event.stopPropagation()
    datePickers[key]?.handleClose()
    input.focus({ preventScroll: true })
    return
  }
}

function setDateErrorAttributes(element: HTMLElement, { value }: { value: boolean }) {
  const input = element.querySelector('input')
  if (!input) return
  if (value) {
    input.setAttribute('aria-invalid', 'true')
  } else {
    input.removeAttribute('aria-invalid')
  }
}

function committingDateText(field: DateField) {
  committingTypedDates.add(field)
  queueMicrotask(() => committingTypedDates.delete(field))
}

function updateDate(field: DateField, value: string | null) {
  const typed = typedDates[field]
  // The date picker can normalize invalid text on blur. Keep the entered value for validation.
  if (committingTypedDates.has(field) && typed !== undefined) {
    if (validateAuditLogDates(typed, typed)) return
    value = typed
  }
  filters.value[field] = value || null
  delete typedDates[field]
  invalidDateFields.value = []
}

function clearDateValidation() {
  delete typedDates.startDate
  delete typedDates.endDate
  invalidDateFields.value = []
}

function restoreFilters(restored: AuditLogFilters) {
  filters.value = { ...restored }
  clearDateValidation()
  // Reset any text the date picker still holds in an open editor.
  dateControlsVersion.value += 1
}

function handleSearch() {
  const startDate = (typedDates.startDate ?? filters.value.startDate) || null
  const endDate = (typedDates.endDate ?? filters.value.endDate) || null
  const dateError = validateAuditLogDates(startDate, endDate)
  if (dateError) {
    if (validateAuditLogDates(startDate, startDate)) invalidDateFields.value = ['startDate']
    else if (validateAuditLogDates(endDate, endDate)) invalidDateFields.value = ['endDate']
    else if (!startDate) invalidDateFields.value = ['startDate']
    else if (!endDate) invalidDateFields.value = ['endDate']
    else invalidDateFields.value = ['startDate', 'endDate']
    ElMessage.warning(dateError)
    return
  }

  const submitted = { ...filters.value, startDate, endDate, search: filters.value.search.trim() }
  filters.value = { ...submitted }
  clearDateValidation()
  pendingPaginationFocus = undefined
  applyQuery({ filters: submitted, page: 1, pageSize: appliedQuery.value.pageSize }, true)
}

function handleReset() {
  const defaults = createDefaultAuditLogFilters()
  restoreFilters(defaults)
  pendingPaginationFocus = undefined
  applyQuery({ filters: defaults, page: 1, pageSize: appliedQuery.value.pageSize }, true)
}

function handlePageChange(newPage: number, newPageSize: number) {
  // A size change can also emit a page change. The first event starts the request synchronously.
  if (listStatus.value !== 'ready') return
  const query = appliedQuery.value
  const nextPage = newPageSize === query.pageSize ? newPage : 1
  if (nextPage === query.page && newPageSize === query.pageSize) return
  pendingPaginationFocus = pagination.value?.focusedControl?.()
  if (pendingPaginationFocus) logTable.value?.focus({ preventScroll: true })
  applyQuery({ ...query, page: nextPage, pageSize: newPageSize }, true)
}

async function retryLogs() {
  if (!requestedQuery.value) return
  if (document.activeElement === listRetry.value) logTable.value?.focus({ preventScroll: true })
  const request = fetchLogs(requestedQuery.value)
  const sequence = requestSequence
  await request
  if (sequence === requestSequence && document.activeElement === logTable.value && listRetry.value) {
    listRetry.value.focus({ preventScroll: true })
  }
}

function getActionLabel(action: string): string {
  return actionLabels.value.get(action) || action || '—'
}

function getResourceLabel(resourceType: string): string {
  return resourceLabels.value.get(resourceType) || resourceType || '—'
}

function pairStats<T>(stats: T[], limit: number): Array<[T, T | null]> {
  const items = stats.slice(0, limit)
  return Array.from({ length: Math.ceil(items.length / 2) }, (_, index) => [
    items[index * 2],
    items[index * 2 + 1] ?? null,
  ])
}

function formatTime(timestamp?: string | null): string {
  if (typeof timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(timestamp)) return '—'

  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== timestamp.slice(0, 19)) return '—'

  const { year, month, day, hour, minute, second } = Object.fromEntries(
    auditTimeFormatter.formatToParts(date).map(({ type, value }) => [type, value]),
  )
  return `${year.padStart(4, '0')}-${month}-${day} ${hour}:${minute}:${second}`
}

onMounted(() => {
  document.addEventListener('keydown', dismissDateCalendar, true)
  const page = pageRoot.value
  if (page && typeof ResizeObserver !== 'undefined') {
    updatePaginationLayout(page.clientWidth)
    layoutObserver = new ResizeObserver(([entry]) => updatePaginationLayout(entry.contentRect.width))
    layoutObserver.observe(page)
  }
  const canonicalQuery = encodeAuditLogQuery(appliedQuery.value)
  if (stringifyQuery(canonicalQuery) !== stringifyQuery(route.query)) {
    void router.replace({ query: canonicalQuery })
  }
  void fetchLogs(auditLogListParams(appliedQuery.value))
  void fetchTrendStats()
  void fetchActionStats()
  void fetchResourceStats()
  void fetchFilterOptions()
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', dismissDateCalendar, true)
  layoutObserver?.disconnect()
  requestSequence += 1
  listRequest?.abort()
  trendSequence += 1
  trendRequest?.abort()
  actionStatsSequence += 1
  actionStatsRequest?.abort()
  resourceStatsSequence += 1
  resourceStatsRequest?.abort()
  filterOptionsSequence += 1
  filterOptionsRequest?.abort()
})
</script>

<template>
  <div ref="pageRoot" class="audit-log-page page-fill">
    <!-- 统计卡片 -->
    <div class="stats-section">
      <section class="stats-card trend-card" aria-labelledby="audit-trend-title">
        <h4 id="audit-trend-title">操作趋势（北京时间近 7 天）</h4>
        <p v-if="trendStatus === 'loading'" class="stats-feedback" role="status">正在加载操作趋势</p>
        <div v-else-if="trendStatus === 'error'" class="stats-feedback" role="alert">
          <span>操作趋势暂时无法加载。</span>
          <button type="button" class="stats-retry" @click="fetchTrendStats">重试趋势</button>
        </div>
        <div v-else class="trend-results">
          <p v-if="!hasRecentAuditLogs" class="stats-empty" role="status">近 7 天暂无审计日志</p>
          <div class="chart-days">
            <div class="chart-y-axis" aria-hidden="true">
              <span class="chart-axis-maximum">{{ trendAxisMaximum }}</span>
              <div class="chart-y-line">
                <span class="chart-axis-zero">0</span>
              </div>
              <span class="chart-y-label-spacer"></span>
            </div>
            <div class="chart-columns">
              <div
                v-for="stat in trendStats"
                :key="stat.date"
                class="chart-day"
                role="img"
                :aria-label="`${stat.date}，总计 ${stat.total}，成功 ${stat.success}，失败 ${stat.failed}`"
              >
                <span class="chart-total">{{ stat.total }}</span>
                <div class="chart-plot">
                  <div
                    class="chart-bar"
                    :style="{ height: `${trendBarHeight(stat.total)}%` }"
                    :aria-hidden="stat.total === 0"
                  ></div>
                </div>
                <span class="chart-day-label">{{ stat.date.slice(5) }}</span>
                <span class="chart-day-breakdown">成功 {{ stat.success }}<br />失败 {{ stat.failed }}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="stats-card distribution-card" aria-labelledby="audit-action-stats-title">
        <h4 id="audit-action-stats-title">操作类型分布（近 7 天）</h4>
        <p v-if="actionStatsStatus === 'loading'" class="stats-feedback" role="status">正在加载操作类型分布</p>
        <div v-else-if="actionStatsStatus === 'error'" class="stats-feedback" role="alert">
          <span>操作类型分布暂时无法加载。</span>
          <button type="button" class="stats-retry" @click="fetchActionStats">重试操作类型分布</button>
        </div>
        <div v-else-if="actionStats.length === 0" class="stats-empty" role="status">近 7 天暂无操作类型统计</div>
        <div v-else class="distribution-tables">
          <table class="distribution-table distribution-table-paired" aria-label="操作类型及次数（宽屏）">
            <thead>
              <tr>
                <th scope="col">操作类型</th>
                <th scope="col">次数</th>
                <th scope="col">操作类型</th>
                <th scope="col">次数</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in pairStats(actionStats, 8)" :key="index">
                <td>{{ getActionLabel(row[0].action) }}</td>
                <td>{{ row[0].count }}</td>
                <td>{{ row[1] ? getActionLabel(row[1].action) : '' }}</td>
                <td>{{ row[1]?.count ?? '' }}</td>
              </tr>
            </tbody>
          </table>
          <table class="distribution-table distribution-table-stacked" aria-label="操作类型及次数（窄屏）">
            <thead>
              <tr>
                <th scope="col">操作类型</th>
                <th scope="col">次数</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="stat in actionStats.slice(0, 8)" :key="stat.action">
                <td>{{ getActionLabel(stat.action) }}</td>
                <td>{{ stat.count }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="stats-card distribution-card" aria-labelledby="audit-resource-stats-title">
        <h4 id="audit-resource-stats-title">资源类型分布（近 7 天）</h4>
        <p v-if="resourceStatsStatus === 'loading'" class="stats-feedback" role="status">正在加载资源类型分布</p>
        <div v-else-if="resourceStatsStatus === 'error'" class="stats-feedback" role="alert">
          <span>资源类型分布暂时无法加载。</span>
          <button type="button" class="stats-retry" @click="fetchResourceStats">重试资源类型分布</button>
        </div>
        <div v-else-if="resourceStats.length === 0" class="stats-empty" role="status">近 7 天暂无资源类型统计</div>
        <div v-else class="distribution-tables">
          <table class="distribution-table distribution-table-paired" aria-label="资源类型及数量（宽屏）">
            <thead>
              <tr>
                <th scope="col">资源类型</th>
                <th scope="col">数量</th>
                <th scope="col">资源类型</th>
                <th scope="col">数量</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, index) in pairStats(resourceStats, 6)" :key="index">
                <td>{{ getResourceLabel(row[0].resourceType) }}</td>
                <td>{{ row[0].count }}</td>
                <td>{{ row[1] ? getResourceLabel(row[1].resourceType) : '' }}</td>
                <td>{{ row[1]?.count ?? '' }}</td>
              </tr>
            </tbody>
          </table>
          <table class="distribution-table distribution-table-stacked" aria-label="资源类型及数量（窄屏）">
            <thead>
              <tr>
                <th scope="col">资源类型</th>
                <th scope="col">数量</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="stat in resourceStats.slice(0, 6)" :key="stat.resourceType">
                <td>{{ getResourceLabel(stat.resourceType) }}</td>
                <td>{{ stat.count }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- 筛选区 -->
    <form class="filter-section" @submit.prevent="handleSearch">
      <div class="filter-row">
        <div class="filter-item">
          <label for="audit-action">操作类型</label>
          <select id="audit-action" v-model="filters.action">
            <option value="">全部</option>
            <option v-for="option in actionOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </div>

        <div class="filter-item">
          <label for="audit-resource-type">资源类型</label>
          <select id="audit-resource-type" v-model="filters.resourceType">
            <option value="">全部</option>
            <option v-for="option in resourceOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </div>

        <div class="filter-item">
          <label for="audit-is-success">执行结果</label>
          <select id="audit-is-success" v-model="filters.isSuccess">
            <option :value="undefined">全部</option>
            <option :value="true">成功</option>
            <option :value="false">失败</option>
          </select>
        </div>

        <div class="filter-item">
          <label for="audit-search">关键词</label>
          <input id="audit-search" v-model="filters.search" placeholder="操作人、资源名称或描述" />
        </div>

        <div
          :key="dateControlsVersion"
          class="filter-dates"
        >
          <div
            v-for="field in dateFields"
            :key="field.key"
            v-date-error="invalidDateFields.includes(field.key)"
            class="filter-item"
            @input.capture="captureDateInput(field.key, $event)"
            @change.capture="committingDateText(field.key)"
            @blur.capture="committingDateText(field.key)"
            @keydown.enter.capture.prevent="committingDateText(field.key)"
            @keydown.down.capture="focusDateCalendar(field.key, $event)"
          >
            <label :for="field.id">{{ field.label }}</label>
            <el-date-picker
              :id="field.id"
              :ref="(picker: unknown) => { datePickers[field.key] = (picker as DatePicker | null) ?? undefined }"
              :model-value="filters[field.key]"
              type="date"
              placeholder="YYYY-MM-DD"
              format="YYYY-MM-DD"
              value-format="YYYY-MM-DD"
              :value-on-clear="null"
              :automatic-dropdown="false"
              popper-class="audit-date-popper"
              :popper-options="datePopperOptions"
              @update:model-value="updateDate(field.key, $event)"
              @clear="updateDate(field.key, null)"
            />
          </div>
        </div>

        <div class="filter-actions">
          <button type="submit" class="query-btn">查询</button>
          <button type="button" class="reset-btn" @click="handleReset">重置</button>
        </div>
      </div>
      <div v-if="filterOptionsStatus === 'error'" class="filter-options-feedback" role="alert">
        <span>筛选选项暂时无法加载，仍可按代码筛选。</span>
        <button type="button" @click="fetchFilterOptions">重试筛选选项</button>
      </div>
      <p v-else-if="filterOptionsStatus === 'loading'" class="filter-options-feedback" role="status">
        正在加载操作和资源选项
      </p>
    </form>

    <!-- 日志列表 -->
    <div ref="logTable" class="log-table-container" role="region" aria-label="审计日志列表" tabindex="0">
      <table class="log-table" :aria-busy="listStatus === 'loading'">
        <thead>
          <tr>
            <th scope="col">时间（北京时间）</th>
            <th scope="col">操作人</th>
            <th scope="col">操作类型</th>
            <th scope="col">资源</th>
            <th scope="col">状态</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="log in listResult?.results" :key="log.id">
            <td class="time-cell">{{ formatTime(log.createdAt) }}</td>
            <td class="user-cell">
              <div class="user-info">
                <span class="user-name">{{ log.userName || '未记录' }}</span>
              </div>
            </td>
            <td>
              <span class="action-tag" :class="actionTones[log.action]">
                {{ getActionLabel(log.action) }}
              </span>
            </td>
            <td>
              <div class="resource-info">
                <span class="resource-type">{{ getResourceLabel(log.resourceType) }}</span>
                <span class="resource-name">{{ log.resourceName || '—' }}</span>
              </div>
            </td>
            <td>
              <span class="status-tag" :class="{ success: log.isSuccess, failed: !log.isSuccess }">
                {{ log.isSuccess ? '成功' : '失败' }}
              </span>
            </td>
            <td>
              <button
                :id="`audit-log-detail-action-${log.id}`"
                type="button"
                class="detail-button"
                :aria-label="`查看${getActionLabel(log.action)} ${log.resourceName || getResourceLabel(log.resourceType)} 的审计详情`"
                @click="openDetail(log, $event)"
              >
                查看详情
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <p class="list-feedback" :class="{ 'visually-hidden': !showListAnnouncement }" role="status" aria-atomic="true">
        {{ listAnnouncement }}
      </p>
      <div v-if="listStatus === 'error'" class="list-feedback">
        <p role="alert">审计日志加载失败</p>
        <button ref="listRetry" type="button" class="detail-button" @click="retryLogs">重试</button>
      </div>
      <p v-else-if="listStatus === 'forbidden'" class="list-feedback" role="alert">权限不足，无法查看审计日志</p>
      <div v-else-if="listResult?.count === 0 && hasAppliedFilters" class="list-empty-actions">
        <button type="button" class="detail-button" @click="handleReset">清除筛选</button>
      </div>
    </div>

    <!-- 分页 -->
    <BasePagination
      v-if="listResult && listResult.count > 0"
      ref="pagination"
      :total="listResult.count"
      :current-page="appliedQuery.page"
      :page-size="appliedQuery.pageSize"
      :compact="compactPagination"
      popper-class="audit-page-size-popper"
      @change="handlePageChange"
    />

    <AuditLogDetailDrawer
      v-if="selectedLog"
      v-model="detailVisible"
      :log="selectedLog"
      :formatted-time="formatTime(selectedLog.createdAt)"
      :action-label="getActionLabel(selectedLog.action)"
      :resource-type-label="getResourceLabel(selectedLog.resourceType)"
      @closed="handleDetailClosed"
    />
  </div>
</template>

<style scoped>
.audit-log-page {
  min-width: 0;
  container-type: inline-size;
  --audit-accent: var(--color-primary-700);
  --audit-danger: var(--color-approval-rejected-text);
  --audit-focus: var(--color-primary-500);
}

.stats-section {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4);
  margin-bottom: var(--space-6);
  flex-shrink: 0;
}

.stats-card {
  min-width: 0;
  min-height: 240px;
  display: flex;
  flex-direction: column;
  background: var(--color-bg-card);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: var(--space-4);
}

.stats-card h4 {
  font-size: var(--text-sm);
  font-weight: 600;
  margin: 0 0 var(--space-3);
  color: var(--color-text-secondary);
}

.stats-feedback,
.stats-empty {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.stats-feedback[role='alert'] {
  color: var(--audit-danger);
}

.stats-retry {
  display: block;
  min-height: 36px;
  margin-top: var(--space-3);
  padding: 4px 10px;
  color: var(--audit-danger);
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 6px;
  cursor: pointer;
  font: inherit;
}

.trend-results {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
}

.trend-results .stats-empty {
  margin-bottom: var(--space-2);
}

.chart-days {
  display: flex;
  flex: 1;
  align-items: stretch;
  min-width: 0;
}

.chart-y-axis {
  display: flex;
  flex: 0 0 30px;
  flex-direction: column;
  align-items: flex-end;
  color: var(--color-text-secondary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.chart-axis-maximum {
  min-height: 1.5em;
}

.chart-y-line {
  position: relative;
  flex: 1;
  min-height: 88px;
  border-right: 1px solid var(--color-border);
  border-bottom: 1px solid var(--color-border);
}

.chart-axis-zero {
  position: absolute;
  right: -4px;
  bottom: -0.75em;
  padding-inline: 2px;
  background: var(--color-bg-card);
}

.chart-y-label-spacer {
  height: calc(4px + 4.05em);
  flex: 0 0 auto;
}

.chart-columns {
  display: flex;
  flex: 1;
  min-width: 0;
}

.chart-day {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: 1;
  min-width: 0;
  text-align: center;
}

.chart-total {
  min-height: 1.25em;
  color: var(--color-text-primary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.chart-plot {
  display: flex;
  flex: 1;
  width: 100%;
  min-height: 88px;
  align-items: flex-end;
  justify-content: center;
  border-bottom: 1px solid var(--color-border);
}

.chart-bar {
  width: min(70%, 24px);
  background: var(--color-primary-500);
  border-radius: 4px 4px 0 0;
  transition: height 160ms ease;
}

.chart-day-label {
  margin-top: var(--space-1);
  color: var(--color-text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.chart-day-breakdown {
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  .chart-bar {
    transition: none;
  }
}

@container (max-width: 960px) {
  .stats-section {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container (max-width: 620px) {
  .stats-section {
    grid-template-columns: minmax(0, 1fr);
  }
}

.distribution-card {
  container: audit-distribution / inline-size;
}

.distribution-table-stacked {
  display: none;
}

.distribution-table {
  width: 100%;
  border: 1px solid var(--color-border);
  border-collapse: separate;
  border-spacing: 0;
  border-radius: 8px;
  table-layout: auto;
  overflow: hidden;
  font-size: var(--text-sm);
}

.distribution-table th,
.distribution-table td {
  padding: var(--space-2) var(--space-3);
  border-right: 1px solid var(--color-border);
  border-bottom: 1px solid var(--color-border);
  overflow-wrap: anywhere;
  text-align: center;
}

.distribution-table th {
  background: var(--color-bg-elevated);
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
  font-weight: 600;
}

.distribution-table :is(th, td):nth-child(1),
.distribution-table :is(th, td):nth-child(3) {
  width: 50%;
}

.distribution-table :is(th, td):nth-child(2),
.distribution-table :is(th, td):nth-child(4) {
  width: 1%;
  min-width: calc(7ch + var(--space-3) * 2);
  white-space: nowrap;
  overflow-wrap: normal;
  font-variant-numeric: tabular-nums;
}

@container audit-distribution (max-width: 420px) {
  .distribution-table-paired {
    display: none;
  }

  .distribution-table-stacked {
    display: table;
  }

  .distribution-table-stacked :is(th, td):first-child {
    width: auto;
    overflow-wrap: anywhere;
    text-align: left;
  }

  .distribution-table-stacked :is(th, td):last-child {
    width: 1%;
    min-width: calc(7ch + var(--space-3) * 2);
    border-right: 0;
    white-space: nowrap;
    overflow-wrap: normal;
  }
}

.distribution-table td:nth-child(even) {
  color: var(--audit-accent);
  font-weight: 600;
}

.distribution-table tr > :last-child {
  border-right: 0;
}

.distribution-table-paired tbody tr:last-child td,
.distribution-table-stacked tbody tr:last-child td {
  border-bottom: 0;
}

.filter-section {
  background: var(--color-bg-card);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: var(--space-4);
  margin-bottom: var(--space-4);
  flex-shrink: 0;
}

.filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  align-items: flex-end;
}

.filter-item {
  display: flex;
  min-width: 0;
  max-width: 100%;
  flex-direction: column;
  gap: var(--space-1);
}

.filter-item label {
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}

.filter-dates {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  border: 0;
  min-inline-size: 0;
  max-inline-size: 100%;
}

.filter-dates :deep(.el-date-editor) {
  width: 145px;
  max-width: 100%;
  --el-input-height: 36px;
  --el-input-bg-color: var(--color-bg-page);
  --el-input-border-color: var(--color-border);
  --el-input-text-color: var(--color-text-primary);
  --el-input-placeholder-color: var(--color-text-secondary);
  --el-input-icon-color: var(--color-text-secondary);
  --el-input-focus-border-color: var(--audit-focus);
}

.filter-dates :deep(.el-input__wrapper:has(input:focus-visible)) {
  outline: 2px solid var(--audit-focus);
  outline-offset: 2px;
}

.filter-dates :deep(.el-input__wrapper:has(input[aria-invalid='true'])) {
  box-shadow: 0 0 0 1px var(--audit-danger) inset;
}

.filter-options-feedback {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-3);
  font-size: var(--text-sm);
  color: var(--color-text-secondary);
}

.filter-options-feedback[role='alert'] {
  color: var(--audit-danger);
}

.filter-options-feedback button {
  min-height: 36px;
  padding: 4px 10px;
  color: inherit;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 6px;
  cursor: pointer;
  font: inherit;
}

.filter-item input,
.filter-item select {
  height: 36px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg-page);
  font-size: var(--text-sm);
  width: 160px;
  max-width: 100%;
}

#audit-search {
  width: 205px;
}

.filter-item input::placeholder {
  color: var(--color-text-secondary);
}

.filter-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.query-btn,
.reset-btn {
  height: 36px;
  padding: 0 var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font-size: var(--text-sm);
  cursor: pointer;
}

.query-btn {
  color: var(--color-primary-50);
  background: var(--color-primary-700);
  border-color: transparent;
}

.reset-btn {
  background: var(--color-bg-elevated);
}

.reset-btn:hover {
  background: var(--color-bg-page);
}

.log-table-container {
  background: var(--color-bg-card);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  overflow: auto;
  position: relative;
  flex: 1;
  min-height: 200px;
}

.log-table-container:focus-visible {
  outline: 2px solid var(--audit-focus);
  outline-offset: -2px;
}

.log-table {
  width: 100%;
  min-width: 700px;
  table-layout: fixed;
  border-collapse: collapse;
}

.log-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
}

.log-table th {
  background: var(--color-bg-table-header);
  padding: var(--space-3) var(--space-4);
  text-align: left;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border);
}

.log-table th:first-child { width: 192px; }
.log-table th:nth-child(2) { width: 100px; }
.log-table th:nth-child(3) { width: 128px; }
.log-table th:nth-child(5) { width: 68px; }
.log-table th:last-child { width: 108px; }

.log-table td {
  padding: var(--space-3) var(--space-4);
  font-size: var(--text-sm);
  border-bottom: 1px solid var(--color-border);
  vertical-align: middle;
  overflow-wrap: anywhere;
}

.time-cell {
  font-family: var(--font-mono);
  color: var(--color-text-secondary);
}

.user-cell .user-info {
  display: flex;
  flex-direction: column;
}

.user-name {
  font-weight: 500;
  color: var(--color-text-primary);
}

.action-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: var(--text-xs);
  background: var(--color-bg-table-header);
  color: var(--color-text-primary);
}

.action-tag.accent,
.status-tag.success {
  background: var(--color-primary-100);
  color: var(--color-primary-800);
}

.action-tag.warning {
  background: var(--color-approval-pending-bg);
  color: var(--color-approval-pending-text);
}

.action-tag.danger,
.status-tag.failed {
  background: var(--color-approval-rejected-bg);
  color: var(--color-approval-rejected-text);
}

.resource-info {
  display: flex;
  flex-direction: column;
}

.resource-type {
  font-size: var(--text-xs);
  color: var(--color-text-secondary);
}

.resource-name {
  font-weight: 500;
}

.detail-button {
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-card);
  color: var(--audit-accent);
  cursor: pointer;
  font: inherit;
  font-size: var(--text-sm);
  white-space: nowrap;
}

.detail-button:hover {
  background: var(--color-bg-elevated);
}

.status-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: var(--text-xs);
  white-space: nowrap;
}

.list-feedback {
  margin: 0;
  padding: var(--space-8);
  text-align: center;
  color: var(--color-text-secondary);
}

.list-feedback button {
  margin-top: var(--space-3);
}

.list-empty-actions {
  margin: calc(-1 * var(--space-4)) 0 var(--space-4);
  text-align: center;
}

.list-feedback.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  clip-path: inset(50%);
  overflow: hidden;
  white-space: nowrap;
}

.audit-log-page :is(button, input, select):focus-visible,
.audit-log-page :deep(.el-pagination :is(button, input, li):focus-visible),
.audit-log-page :deep(.el-select__wrapper:has(input:focus-visible)) {
  outline: 2px solid var(--audit-focus);
  outline-offset: 2px;
}

@container (max-width: 759px) {
  .filter-row { gap: var(--space-3); }

  .filter-row > .filter-item { flex: 1 1 145px; }

  .filter-dates { flex: 0 1 auto; }

  .filter-dates .filter-item { flex: 1 1 125px; }

  .filter-item :is(input, select),
  #audit-search,
  .filter-dates :deep(.el-date-editor) { width: 100%; }

  .filter-item :is(input, select),
  .filter-dates :deep(.el-input__wrapper),
  .filter-actions button,
  .filter-options-feedback button,
  .stats-retry {
    min-width: 44px;
    min-height: 44px;
  }

  .filter-dates :deep(.el-date-editor) { --el-input-height: 44px; }

  .filter-dates :deep(.clear-icon) {
    min-width: 44px;
    min-height: 44px;
    margin-inline: 0 -8px;
  }
}

@media (prefers-color-scheme: dark) {
  .audit-log-page {
    color-scheme: dark;
    --audit-accent: var(--color-primary-300);
    --audit-danger: oklch(0.79 0.13 25);
    --audit-focus: var(--color-primary-300);
    --el-bg-color: var(--color-bg-card);
    --el-bg-color-overlay: var(--color-bg-card);
    --el-fill-color-blank: var(--color-bg-page);
    --el-fill-color: var(--color-bg-elevated);
    --el-fill-color-light: var(--color-bg-elevated);
    --el-border-color: var(--color-border);
    --el-text-color-primary: var(--color-text-primary);
    --el-text-color-regular: var(--color-text-secondary);
    --el-text-color-placeholder: var(--color-text-secondary);
  }

  .audit-log-page :deep(.el-pagination) {
    --el-pagination-hover-color: var(--audit-focus);
  }
}
</style>

<style>
.el-popper.audit-date-popper {
  --el-bg-color-overlay: var(--color-bg-card);
  --el-fill-color-light: var(--color-bg-elevated);
  --el-border-color-light: var(--color-border);
  --el-border-color-lighter: var(--color-border);
  --el-text-color-primary: var(--color-text-primary);
  --el-text-color-regular: var(--color-text-secondary);
  --el-text-color-placeholder: var(--color-text-secondary);
  --el-text-color-disabled: var(--color-text-tertiary);
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  overflow: auto;
}

.audit-date-popper .el-date-picker {
  width: min(324px, calc(100vw - 18px));
  --el-datepicker-hover-text-color: var(--color-primary-700);
}

.audit-date-popper .el-date-picker .el-picker-panel__content {
  width: auto;
  margin-inline: 7px;
}

.audit-date-popper .el-date-picker :is(button, td):focus-visible {
  outline: 2px solid var(--color-primary-500);
  outline-offset: -2px;
}

@media (max-width: 880px), (pointer: coarse) {
  .audit-date-popper .el-date-table td,
  .audit-date-popper .el-picker-panel button { min-height: 44px; height: 44px; }

  .audit-date-popper .el-picker-panel__icon-btn {
    min-width: min(44px, 12vw);
    margin-top: 0;
  }

  .audit-date-popper .el-date-picker__header { padding-inline: 4px; }

  .audit-date-popper .el-date-picker__header-label { padding-inline: 2px; }
}

@media (prefers-color-scheme: dark) {
  .el-popper.audit-page-size-popper {
    --el-bg-color-overlay: var(--color-bg-card);
    --el-border-color-light: var(--color-border);
    --el-border-color-lighter: var(--color-border);
    --el-fill-color-light: var(--color-bg-elevated);
    --el-text-color-regular: var(--color-text-primary);
    --el-color-primary: var(--color-primary-300);
  }

  .audit-date-popper .el-date-picker {
    --el-color-primary: var(--color-primary-300);
    --el-datepicker-hover-text-color: var(--color-primary-300);
    --el-datepicker-active-color: var(--color-primary-600);
  }

  .audit-date-popper .el-date-picker :is(button, td):focus-visible {
    outline-color: var(--color-primary-300);
  }
}
</style>
