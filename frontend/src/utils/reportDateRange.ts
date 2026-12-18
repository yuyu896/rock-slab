export interface ReportDateRange {
  start: string
  end: string
  query: string
  dayCount: number
}

function calendarDateParts(value: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) return null

  return [year, month, day]
}

function calendarDateFromUtc(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function getShanghaiDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function addCalendarDays(value: string, amount: number): string {
  const parts = calendarDateParts(value)
  if (!parts) return value
  const [year, month, day] = parts
  const date = new Date(Date.UTC(year, month - 1, day + amount))
  return calendarDateFromUtc(date)
}

function calendarDayNumber(value: string): number | null {
  const parts = calendarDateParts(value)
  if (!parts) return null
  const [year, month, day] = parts
  return Date.UTC(year, month - 1, day) / 86_400_000
}

export function getReportDateRange(
  start: string,
  end: string,
): ReportDateRange | null {
  const startDay = calendarDayNumber(start)
  const endDay = calendarDayNumber(end)
  if (startDay === null || endDay === null || startDay > endDay) return null

  return {
    start,
    end,
    query: `${start},${end}`,
    dayCount: endDay - startDay + 1,
  }
}
