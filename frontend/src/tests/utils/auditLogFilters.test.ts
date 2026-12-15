import { describe, expect, it } from 'vitest'
import { parseQuery, stringifyQuery } from 'vue-router'
import {
  auditLogListParams,
  createDefaultAuditLogFilters,
  defaultAuditLogFilters,
  encodeAuditLogQuery,
  parseAuditLogQuery,
  validateAuditLogDates,
} from '@/utils/auditLogFilters'

describe('审计日志日期范围', () => {
  it('接受空范围、同日和有效闰日', () => {
    expect(validateAuditLogDates(null, null)).toBe('')
    expect(validateAuditLogDates('2024-02-29', '2024-02-29')).toBe('')
    expect(validateAuditLogDates('2000-02-29', '2000-03-01')).toBe('')
  })

  it('提示缺失、反向和无效日期', () => {
    expect(validateAuditLogDates(null, '2024-02-29')).toBe('请选择开始日期')
    expect(validateAuditLogDates('2024-02-29', null)).toBe('请选择结束日期')
    expect(validateAuditLogDates('2024-03-01', '2024-02-29')).toContain('不能晚于')
    expect(validateAuditLogDates('1900-02-29', '2024-02-29')).toContain('有效的开始日期')
    expect(validateAuditLogDates('2024-04-30', '2024-04-31')).toContain('有效的结束日期')
    expect(validateAuditLogDates('0000-01-01', '2024-02-29')).toContain('有效的开始日期')
    expect(validateAuditLogDates('2024-02-29\n', '2024-02-29')).toContain('有效的开始日期')
  })
})

describe('审计日志查询参数', () => {
  it('使用北京时间计算默认七日范围，并与显式全部日期区分', () => {
    const beforeShanghaiMidnight = createDefaultAuditLogFilters(new Date('2026-12-15T15:59:59Z'))
    const afterShanghaiMidnight = createDefaultAuditLogFilters(new Date('2026-12-15T16:00:00Z'))

    expect(beforeShanghaiMidnight).toMatchObject({ startDate: '2026-12-09', endDate: '2026-12-15' })
    expect(afterShanghaiMidnight).toMatchObject({ startDate: '2026-12-10', endDate: '2026-12-16' })
    expect(parseAuditLogQuery({}, beforeShanghaiMidnight).filters).toEqual(beforeShanghaiMidnight)
    expect(parseAuditLogQuery({ dateRange: 'all' }, beforeShanghaiMidnight).filters)
      .toMatchObject({ startDate: null, endDate: null })

    const allDatesQuery = {
      filters: { ...defaultAuditLogFilters },
      page: 1,
      pageSize: 50,
    }
    expect(encodeAuditLogQuery(allDatesQuery)).toEqual({ dateRange: 'all' })
    expect(parseAuditLogQuery(
      parseQuery(stringifyQuery(encodeAuditLogQuery(allDatesQuery))),
      beforeShanghaiMidnight,
    ).filters)
      .toMatchObject({ startDate: null, endDate: null })
    expect(auditLogListParams(allDatesQuery)).not.toHaveProperty('start_date')
    expect(auditLogListParams(allDatesQuery)).not.toHaveProperty('end_date')
  })

  it('在 URL 中往返失败状态、历史代码、日期与非默认分页，并保留 API 契约', () => {
    const restored = parseAuditLogQuery({
      action: ['legacy_action', 'create'],
      resourceType: ' LegacyResource ',
      isSuccess: ['0', '1'],
      dateRange: '2024-02-29,2024-02-29',
      search: '  盘点 记录  ',
      page: '2',
      pageSize: '20',
    })

    expect(encodeAuditLogQuery(restored)).toEqual({
      action: 'legacy_action',
      resourceType: ' LegacyResource ',
      isSuccess: '0',
      dateRange: '2024-02-29,2024-02-29',
      search: '盘点 记录',
      page: '2',
      pageSize: '20',
    })
    expect(parseAuditLogQuery(parseQuery(stringifyQuery(encodeAuditLogQuery(restored))))).toEqual(restored)
    expect(auditLogListParams(restored)).toEqual({
      action: 'legacy_action',
      resource_type: ' LegacyResource ',
      is_success: false,
      start_date: '2024-02-29',
      end_date: '2024-02-29',
      search: '盘点 记录',
      page: 2,
      pageSize: 20,
    })
  })

  it('按首值逐字段恢复，忽略未定义、非法和未知字段', () => {
    const restored = parseAuditLogQuery({
      action: 'legacy_action',
      resourceType: [null, 'LegacyResource'],
      isSuccess: 'false',
      dateRange: '2023-02-29,2023-03-01',
      search: '  ',
      page: ['2x', '2'],
      pageSize: '25',
      unknown: 'ignored',
    })

    expect(restored).toEqual({
      filters: { ...defaultAuditLogFilters, action: 'legacy_action' },
      page: 1,
      pageSize: 50,
    })
    expect(encodeAuditLogQuery(restored)).toEqual({ action: 'legacy_action', dateRange: 'all' })
    expect(auditLogListParams(restored)).toEqual({ action: 'legacy_action', page: 1, pageSize: 50 })
  })

  it.each(['0', '-2', '2.0', '2e1', '2\n', '9007199254740992'])('非法页码 %j 恢复为第 1 页', (page) => {
    expect(parseAuditLogQuery({ page }).page).toBe(1)
  })

  it('接受最大安全页码和成功状态，省略默认每页条数', () => {
    const restored = parseAuditLogQuery({ page: String(Number.MAX_SAFE_INTEGER), isSuccess: '1' })
    expect(restored.page).toBe(Number.MAX_SAFE_INTEGER)
    expect(auditLogListParams(restored).is_success).toBe(true)
    expect(encodeAuditLogQuery(restored)).toEqual({
      page: String(Number.MAX_SAFE_INTEGER),
      isSuccess: '1',
      dateRange: 'all',
    })
  })
})
