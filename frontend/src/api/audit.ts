import request from '@/utils/request'
import type { PaginatedResponse } from '@/types'

export interface AuditLogSummary {
  id: string
  userName: string
  action: string
  actionDisplay: string
  resourceType: string
  resourceName: string
  isSuccess: boolean
  createdAt: string
}

export interface AuditSnapshotField {
  key: string
  label: string
  beforePresent: boolean
  beforeValue: string | number | boolean | null
  afterPresent: boolean
  afterValue: string | number | boolean | null
}

export interface AuditSnapshotProjection {
  state: 'comparable' | 'before_only' | 'after_only' | 'unavailable'
  message: string | null
  fields: AuditSnapshotField[]
  maskedFields: Array<{
    key: string
    label: string
    value: '***'
  }>
}

export interface AuditLogDetail extends AuditLogSummary {
  resourceId?: string | null
  description: string
  ipAddress?: string | null
  requestMethod?: string | null
  requestPath?: string | null
  userAgent?: string | null
  failureSummary: string | null
  snapshot: AuditSnapshotProjection
}

/** @deprecated Use AuditLogSummary or AuditLogDetail for new callers. */
export type AuditLog = AuditLogDetail

export interface AuditLogStats {
  date: string
  total: number
  success: number
  failed: number
}

export interface ActionStats {
  action: string
  count: number
}

export interface ResourceStats {
  resourceType: string
  count: number
}

export interface AuditFilterOption {
  value: string
  label: string
}

export interface AuditFilterOptions {
  actions: AuditFilterOption[]
  resources: AuditFilterOption[]
}

export interface AuditLogListParams {
  page: number
  pageSize: number
  action?: string
  resource_type?: string
  user_id?: string
  is_success?: boolean
  start_date?: string
  end_date?: string
  search?: string
}

// 获取审计日志列表
export function getAuditLogs(params?: Partial<AuditLogListParams>, signal?: AbortSignal) {
  return request.get<PaginatedResponse<AuditLogSummary>>('/api/audit/', { params, signal })
}

// 获取审计日志筛选目录
export function getAuditFilterOptions(signal?: AbortSignal) {
  return request.get<AuditFilterOptions>('/api/audit/filter_options/', { signal })
}

// 获取单条审计日志详情
export function getAuditLogDetail(id: string) {
  return request.get<AuditLogDetail>(`/api/audit/${id}/`)
}

// 获取操作统计（最近7天）
export function getAuditStatistics(signal?: AbortSignal) {
  return request.get<AuditLogStats[]>('/api/audit/statistics/', { signal })
}

// 按操作类型统计
export function getAuditByAction(signal?: AbortSignal) {
  return request.get<ActionStats[]>('/api/audit/by_action/', { signal })
}

// 按资源类型统计
export function getAuditByResource(signal?: AbortSignal) {
  return request.get<ResourceStats[]>('/api/audit/by_resource/', { signal })
}

// 用户活跃度统计
export function getAuditUserActivity() {
  return request.get<any[]>('/api/audit/user_activity/')
}

// 获取当前用户的操作日志
export function getMyAuditLogs() {
  return request.get<AuditLogSummary[]>('/api/audit/my_logs/')
}
