## 1. Date range contract

- [x] 1.1 Add shared backend parsing and validation for report `dateRange` values, preserving full-period behavior when the parameter is omitted.
- [x] 1.2 Apply validated date ranges to the changes-by-item, transfer-details, and consumables report endpoints, and return a clear 400 response for invalid ranges.
- [x] 1.3 Add backend tests for inclusive start/end dates, invalid formats, reversed ranges, and omitted-range compatibility.

## 2. Report period controls and data display

- [x] 2.1 Always show explicit start/end date fields, prefilled with the latest seven Beijing calendar days.
- [x] 2.2 Let users edit either date directly with client-side range validation and visible request errors.
- [x] 2.3 Pass one normalized date range to all period-based report requests and prevent stale results from appearing as results for a new invalid range.
- [x] 2.4 Aggregate short-range trends by day with zero-value dates, and retain monthly aggregation for ranges longer than 31 calendar days.
- [x] 2.5 Label current-ledger snapshots, lifetime purchase totals, and month-over-month growth so their periods are clear.
- [x] 2.6 Ensure Excel and CSV exports use the same filtered dataset shown in the selected report tab.
- [x] 2.7 Use one aligned date-range control whose calendar remains open after the start date is selected and completes after the end date is selected.

## 3. Verification

- [x] 3.1 Add frontend tests for the latest-seven-day default, editable date ranges, calendar selection behavior, daily trend buckets, and filtered exports.
- [x] 3.2 Run focused backend report tests, frontend report tests, frontend build, and strict OpenSpec validation.
