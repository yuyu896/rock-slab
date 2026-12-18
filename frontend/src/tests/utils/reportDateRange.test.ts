import { describe, expect, it } from 'vitest'
import { getReportDateRange } from '@/utils/reportDateRange'

describe('report date range', () => {
  it('accepts the latest seven Shanghai calendar days as explicit dates', () => {
    expect(getReportDateRange('2026-12-11', '2026-12-17')).toEqual({
      start: '2026-12-11',
      end: '2026-12-17',
      query: '2026-12-11,2026-12-17',
      dayCount: 7,
    })
  })

  it('rejects incomplete, invalid, and reversed custom ranges', () => {
    expect(getReportDateRange('', '')).toBeNull()
    expect(getReportDateRange('2026-02-30', '2026-03-01')).toBeNull()
    expect(getReportDateRange('2026-12-18', '2026-12-17')).toBeNull()
  })

  it('returns the inclusive day count for a selected range', () => {
    expect(getReportDateRange('2026-12-01', '2026-12-17')).toMatchObject({
      query: '2026-12-01,2026-12-17',
      dayCount: 17,
    })
  })
})
