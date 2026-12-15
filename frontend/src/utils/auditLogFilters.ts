import type { LocationQuery, LocationQueryRaw } from 'vue-router'
import type { AuditLogListParams } from '@/api/audit'

export interface AuditLogFilters {
  action: string
  resourceType: string
  isSuccess: boolean | undefined
  startDate: string | null
  endDate: string | null
  search: string
}

export interface AuditLogQuery {
  filters: AuditLogFilters
  page: number
  pageSize: number
}

export const defaultAuditLogFilters: AuditLogFilters = {
  action: '',
  resourceType: '',
  isSuccess: undefined,
  startDate: null,
  endDate: null,
  search: '',
}

const auditDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function createDefaultAuditLogFilters(now = new Date()): AuditLogFilters {
  const dateParts = Object.fromEntries(
    auditDateFormatter.formatToParts(now).map(({ type, value }) => [type, value]),
  )
  const endDate = `${dateParts.year}-${dateParts.month}-${dateParts.day}`
  const todayUtc = Date.UTC(Number(dateParts.year), Number(dateParts.month) - 1, Number(dateParts.day))
  const startDate = new Date(todayUtc - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

  return { ...defaultAuditLogFilters, startDate, endDate }
}

const defaultPage = 1
const defaultPageSize = 50
const allowedPageSizes = ['10', '20', '50', '100']

function isCalendarDate(value: string): boolean {
  if (value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false

  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  if (year === 0 || month < 1 || month > 12 || day < 1) return false

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= daysInMonth[month - 1]
}

export function validateAuditLogDates(startDate: string | null, endDate: string | null): string {
  if (!startDate && !endDate) return ''
  if (startDate && !isCalendarDate(startDate)) return '请输入有效的开始日期（YYYY-MM-DD）'
  if (endDate && !isCalendarDate(endDate)) return '请输入有效的结束日期（YYYY-MM-DD）'
  if (!startDate) return '请选择开始日期'
  if (!endDate) return '请选择结束日期'
  if (startDate > endDate) return '开始日期不能晚于结束日期'
  return ''
}

function validDateRange(startDate: string | null, endDate: string | null): [string, string] | undefined {
  if (startDate && endDate && !validateAuditLogDates(startDate, endDate)) return [startDate, endDate]
}

function firstQueryValue(query: LocationQuery, key: string): string {
  const value = query[key]
  const first = Array.isArray(value) ? value[0] : value
  return typeof first === 'string' ? first : ''
}

function parsePage(value: string): number {
  if (!value || /[^0-9]/.test(value)) return defaultPage
  const page = Number(value)
  return Number.isSafeInteger(page) && page > 0 ? page : defaultPage
}

export function parseAuditLogQuery(
  query: LocationQuery,
  fallbackFilters: AuditLogFilters = defaultAuditLogFilters,
): AuditLogQuery {
  const rawDateRange = firstQueryValue(query, 'dateRange')
  const dateParts = rawDateRange.split(',')
  const dateRange = dateParts.length === 2 ? validDateRange(dateParts[0], dateParts[1]) : undefined
  const isSuccess = firstQueryValue(query, 'isSuccess')
  const pageSize = firstQueryValue(query, 'pageSize')

  return {
    filters: {
      action: firstQueryValue(query, 'action'),
      resourceType: firstQueryValue(query, 'resourceType'),
      isSuccess: isSuccess === '1' || isSuccess === '0' ? isSuccess === '1' : undefined,
      startDate: rawDateRange === 'all' ? null : dateRange?.[0] ?? fallbackFilters.startDate,
      endDate: rawDateRange === 'all' ? null : dateRange?.[1] ?? fallbackFilters.endDate,
      search: firstQueryValue(query, 'search').trim(),
    },
    page: parsePage(firstQueryValue(query, 'page')),
    pageSize: allowedPageSizes.includes(pageSize) ? Number(pageSize) : defaultPageSize,
  }
}

export function encodeAuditLogQuery({ filters, page, pageSize }: AuditLogQuery): LocationQueryRaw {
  const query: LocationQueryRaw = {}
  const dateRange = validDateRange(filters.startDate, filters.endDate)
  const search = filters.search.trim()

  if (filters.action) query.action = filters.action
  if (filters.resourceType) query.resourceType = filters.resourceType
  if (filters.isSuccess !== undefined) query.isSuccess = filters.isSuccess ? '1' : '0'
  if (dateRange) query.dateRange = dateRange.join(',')
  else if (!filters.startDate && !filters.endDate) query.dateRange = 'all'
  if (search) query.search = search
  if (page !== defaultPage) query.page = String(page)
  if (pageSize !== defaultPageSize) query.pageSize = String(pageSize)
  return query
}

export function auditLogListParams({ filters, page, pageSize }: AuditLogQuery): AuditLogListParams {
  const params: AuditLogListParams = { page, pageSize }
  const dateRange = validDateRange(filters.startDate, filters.endDate)
  const search = filters.search.trim()

  if (filters.action) params.action = filters.action
  if (filters.resourceType) params.resource_type = filters.resourceType
  if (filters.isSuccess !== undefined) params.is_success = filters.isSuccess
  if (dateRange) [params.start_date, params.end_date] = dateRange
  if (search) params.search = search
  return params
}
