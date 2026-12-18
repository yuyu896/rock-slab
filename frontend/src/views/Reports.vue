<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { getOverview, getByBranch, getByStatus, getByCategory, getTransferReport, getConsumptionReport, getReportBranches, getChangesByItem } from '@/api/reports'
import { handleApiError } from '@/utils/request'
import { formatMoney } from '@/utils/format'
import { ElMessage } from 'element-plus'
import { TRANSFER_TYPES } from '@/constants'
import type { ReportOverview, BranchStat, StatusStat, CategoryStat, TransferReportRow, ConsumptionReport } from '@/types'
import {
  addCalendarDays,
  getReportDateRange,
  getShanghaiDate,
} from '@/utils/reportDateRange'

const router = useRouter()

const actionLabel = (type: string) =>
  (TRANSFER_TYPES as Record<string, { label: string }>)[type]?.label ?? type

// 分公司筛选（多选，仅含当前用户数据范围内的分公司）
const branchOptions = ref<{ id: string; name: string }[]>([])
const selectedBranches = ref<string[]>([])

// 报表类型
const reportType = ref<'overview' | 'branch' | 'category' | 'changeDetails' | 'consumables'>('overview')

// 期间类报表使用明确日期区间，台账指标仍为当前快照
const initialToday = getShanghaiDate()
const selectedDateRange = ref<[string, string] | null>([
  addCalendarDays(initialToday, -6),
  initialToday,
])
const activeDateRange = computed(() => getReportDateRange(
  selectedDateRange.value?.[0] ?? '',
  selectedDateRange.value?.[1] ?? '',
))
const dateRangeError = computed(() => !activeDateRange.value
  ? '请选择有效的开始日期和结束日期，且开始日期不能晚于结束日期。'
  : '')
const reportError = ref('')

// 加载状态
const loading = ref(false)

// 总览数据
const overviewData = ref<ReportOverview | null>(null)

// 分公司资产统计 + 排行口径（数量 / 价值=采购金额）
const branchStats = ref<BranchStat[]>([])
const branchMetric = ref<'qty' | 'amount'>('qty')

// 分类统计（环形图，台账数量口径）
const categoryStats = ref<CategoryStat[]>([])

// 状态统计
const statusStats = ref<StatusStat[]>([])

// 短区间按日、长区间按月展示趋势
const trendUnit = ref<'day' | 'month'>('day')
const monthlyTrend = ref<{ period: string; inbound: number; outbound: number; transfer: number }[]>([])

// 变动明细数据
const transferDetails = ref<TransferReportRow[]>([])
const changesByItem = ref<{ columns: string[]; results: { itemId: string; code: string; name: string; unit: string; cols: Record<string, number> }[] } | null>(null)
const changesHeaders = computed(() => ['序号', '品目编号', '品目名称', '单位', ...(changesByItem.value?.columns ?? [])])

// 消耗统计（部门×品目，按月展开）
const consumptionData = ref<ConsumptionReport | null>(null)
const consumptionHeaders = computed(() => [
  '部门', '品目编号', '品目名称', '单位',
  ...(consumptionData.value?.months ?? []),
  '合计',
])

// 拉取当前用户数据范围内的分公司列表（下拉选项）
async function fetchBranches() {
  try {
    const res = await getReportBranches()
    branchOptions.value = res.data ?? []
  } catch {
    branchOptions.value = []
  }
}

// 获取报表数据
let requestSequence = 0

function clearReportData() {
  overviewData.value = null
  branchStats.value = []
  categoryStats.value = []
  statusStats.value = []
  transferDetails.value = []
  changesByItem.value = null
  consumptionData.value = null
  monthlyTrend.value = []
}

async function fetchReportData() {
  const currentRequest = ++requestSequence
  const range = activeDateRange.value
  if (!range) {
    clearReportData()
    loading.value = false
    reportError.value = ''
    return
  }

  loading.value = true
  reportError.value = ''
  clearReportData()
  try {
    const params: Record<string, string> = { dateRange: range.query }
    if (selectedBranches.value.length) {
      params.branches = selectedBranches.value.join(',')
    }
    const [overviewRes, branchRes, statusRes, transferRes, categoryRes, consumptionRes, changesRes] = await Promise.all([
      getOverview(params),
      getByBranch(params),
      getByStatus(params),
      getTransferReport(params),
      getByCategory(params),
      getConsumptionReport(params),
      getChangesByItem(params),
    ])
    if (currentRequest !== requestSequence) return
    overviewData.value = overviewRes.data
    branchStats.value = branchRes.data
    categoryStats.value = categoryRes.data.filter(c => c.count > 0)
    statusStats.value = statusRes.data
    transferDetails.value = transferRes.data ?? []
    changesByItem.value = changesRes.data
    consumptionData.value = consumptionRes.data
    buildMonthlyTrend(transferDetails.value, range)
  } catch (error) {
    if (currentRequest !== requestSequence) return
    clearReportData()
    reportError.value = handleApiError(error)
  } finally {
    if (currentRequest === requestSequence) loading.value = false
  }
}

// 从流水明细聚合日期趋势（按数量求和）：
// 入库 = 采购 + 归还（在库 +）；出库 = 领用 + 回收（在库/在用 −）；调拨 = 位移
function buildMonthlyTrend(
  details: TransferReportRow[],
  range: { start: string; end: string; dayCount: number },
) {
  const useDailyBuckets = range.dayCount <= 31
  const periodMap: Record<string, { period: string; inbound: number; outbound: number; transfer: number }> = {}
  if (useDailyBuckets) {
    for (let day = range.start; day <= range.end; day = addCalendarDays(day, 1)) {
      periodMap[day] = { period: day, inbound: 0, outbound: 0, transfer: 0 }
    }
  }

  for (const d of details) {
    const date = d.date || ''
    if (!date || date < range.start || date > range.end) continue
    const period = useDailyBuckets ? date : date.slice(0, 7)
    if (!period) continue
    if (!periodMap[period]) {
      periodMap[period] = { period, inbound: 0, outbound: 0, transfer: 0 }
    }
    const qty = d.quantity || 0
    if (d.actionType === 'purchase' || d.actionType === 'return') {
      periodMap[period].inbound += qty
    } else if (d.actionType === 'assign' || d.actionType === 'recovery') {
      periodMap[period].outbound += qty
    } else if (d.actionType === 'transfer') {
      periodMap[period].transfer += qty
    }
  }
  trendUnit.value = useDailyBuckets ? 'day' : 'month'
  monthlyTrend.value = Object.values(periodMap).sort((a, b) => a.period.localeCompare(b.period))
}

function trendLabel(period: string) {
  if (trendUnit.value === 'day') return period.slice(5).replace('-', '/')
  return `${Number(period.slice(5, 7))}月`
}

// 8.5: 导出报表为 Excel（列与页面表格一致）
const exportReport = async () => {
  if (loading.value || !activeDateRange.value || dateRangeError.value || reportError.value) {
    return
  }

  try {
    // 动态导入 xlsx 以避免影响打包体积
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()

    if (reportType.value === 'consumables' && (consumptionData.value?.rows.length ?? 0) > 0) {
      // 导出消耗统计（列与页面表格一致：部门/品目/各月/合计 + 总计行）
      const months = consumptionData.value!.months
      const rows: Record<string, string | number>[] = consumptionData.value!.rows.map((r, i) => {
        const rec: Record<string, string | number> = {
          '序号': i + 1, '部门': r.department, '品目编号': r.code,
          '品目名称': r.name, '单位': r.unit,
        }
        months.forEach(m => { rec[m] = r.quantities[m] ?? 0 })
        rec['合计'] = r.total
        return rec
      })
      const grand: Record<string, string | number> = {
        '序号': '', '部门': '总计', '品目编号': '', '品目名称': '', '单位': '',
      }
      months.forEach(m => { grand[m] = consumptionData.value!.grandTotal[m] ?? 0 })
      grand['合计'] = consumptionData.value!.grandTotal.total ?? 0
      rows.push(grand)
      const ws = XLSX.utils.json_to_sheet(rows)
      XLSX.utils.book_append_sheet(wb, ws, '消耗统计')
    } else if (reportType.value === 'changeDetails' && (changesByItem.value?.results.length ?? 0) > 0) {
      // 导出变动汇总（品目聚合口径）
      const cols = changesByItem.value!.columns
      const rows = changesByItem.value!.results.map((r, i) => ({
        '序号': i + 1,
        '品目编号': r.code,
        '品目名称': r.name || '',
        '单位': r.unit || '',
        ...Object.fromEntries(cols.map(c => [c, r.cols[c] || 0])),
      }))
      const ws = XLSX.utils.json_to_sheet(rows)
      XLSX.utils.book_append_sheet(wb, ws, '变动汇总')
    } else {
      // 导出分公司报表
      const rows = branchStats.value.map((b, i) => ({
        '序号': i + 1,
        '分公司': b.name,
        '在库': b.stock,
        '在用': b.inUse,
        '回收库': b.recycle,
        '总量': b.value,
        '采购金额': b.amount,
        '数量占比(%)': b.percentage,
      }))
      const ws = XLSX.utils.json_to_sheet(rows)
      XLSX.utils.book_append_sheet(wb, ws, '分公司报表')
    }

    XLSX.writeFile(wb, `报表_${new Date().toISOString().slice(0, 10)}.xlsx`)
    ElMessage.success('报表导出成功')
  } catch {
    // 如果 xlsx 不可用，则回退到 CSV
    const BOM = '\uFEFF'
    let csv = ''
    if (reportType.value === 'consumables' && (consumptionData.value?.rows.length ?? 0) > 0) {
      const months = consumptionData.value!.months
      csv = `\u5E8F\u53F7,\u90E8\u95E8,\u54C1\u76EE\u7F16\u53F7,\u54C1\u76EE\u540D\u79F0,\u5355\u4F4D,${months.join(',')},\u5408\u8BA1\n`
      consumptionData.value!.rows.forEach((r, i) => {
        csv += `${i + 1},${r.department},${r.code},${r.name},${r.unit},${months.map(m => r.quantities[m] ?? 0).join(',')},${r.total}\n`
      })
      csv += `,\u603B\u8BA1,,,,${months.map(m => consumptionData.value!.grandTotal[m] ?? 0).join(',')},${consumptionData.value!.grandTotal.total ?? 0}\n`
    } else if (reportType.value === 'changeDetails' && (changesByItem.value?.results.length ?? 0) > 0) {
      const cols = changesByItem.value!.columns
      csv = `序号,品目编号,品目名称,单位,${cols.join(',')}
`
      changesByItem.value!.results.forEach((r, i) => {
        csv += `${i + 1},${r.code},${r.name || ''},${r.unit || ''},${cols.map(c => r.cols[c] || 0).join(',')}
`
      })
    } else {
      csv = '序号,分公司,在库,在用,回收库,总量,采购金额,数量占比\n'
      branchStats.value.forEach((b, i) => {
        csv += `${i + 1},${b.name},${b.stock},${b.inUse},${b.recycle},${b.value},${b.amount},${b.percentage}%\n`
      })
    }
    const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `报表_${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
    ElMessage.success('报表导出成功')
  }
}

// 状态颜色映射（台账三态）
const statusColors: Record<string, string> = {
  '在库': 'var(--color-primary-500)',
  '在用': 'var(--color-success)',
  '回收库': 'var(--color-warning)',
}

// 分公司排行当前口径的数值（数量=总量 / 价值=采购金额）
const branchMetricValue = (b: BranchStat) =>
  branchMetric.value === 'amount' ? b.amount : b.value
const formatBranchMetric = (b: BranchStat) =>
  branchMetric.value === 'amount' ? formatMoney(b.amount) : b.value.toLocaleString()

// 计算最大值用于柱状图（随口径切换）
/** 排行按当前指标降序（数量/价值切换即时重排名次） */
const sortedBranchStats = computed(() =>
  [...branchStats.value].sort((a, b) => branchMetricValue(b) - branchMetricValue(a)),
)

const maxBranchValue = computed(() => {
  if (branchStats.value.length === 0) return 1
  return Math.max(...branchStats.value.map(branchMetricValue), 1)
})

// 月度趋势最大值（取三桶最大值并向上取整到整百）
const maxTrendValue = computed(() => {
  let max = 0
  for (const item of monthlyTrend.value) {
    max = Math.max(max, item.inbound || 0, item.outbound || 0, item.transfer || 0)
  }
  return max > 0 ? Math.ceil(max / 100) * 100 : 100
})

const trendHasActivity = computed(() => monthlyTrend.value.some(
  item => item.inbound > 0 || item.outbound > 0 || item.transfer > 0,
))

// 库存不足下钻：台账页仅不足筛选
function goLowStock() {
  router.push('/assets/summary?sufficient=0')
}

// 监听期间、自定义日期 / 分公司筛选变化
watch([selectedDateRange, selectedBranches], () => {
  fetchReportData()
}, { deep: true })

// 初始化
onMounted(() => {
  fetchBranches()
  fetchReportData()
})
</script>

<template>
  <div class="reports-page">
    <!-- 页面头部 -->
    <div class="page-header">
      <div class="header-info">
        <h1 class="page-title">统计报表</h1>
        <p class="page-desc">资产数据统计分析与可视化</p>
      </div>
      <div class="header-actions">
        <label class="filter-field date-field">
          <span>日期范围</span>
          <el-date-picker
            v-model="selectedDateRange"
            type="daterange"
            range-separator="至"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            :automatic-dropdown="true"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            aria-label="开始日期和结束日期"
            class="date-input"
          />
        </label>
        <div class="filter-field branch-filter">
          <span>分公司</span>
          <el-select
            v-model="selectedBranches"
            multiple
            collapse-tags
            collapse-tags-tooltip
            filterable
            clearable
            placeholder="全部分公司"
            aria-label="分公司"
            class="branch-select"
          >
            <el-option
              v-for="b in branchOptions"
              :key="b.id"
              :label="b.name"
              :value="b.id"
            />
          </el-select>
        </div>
        <button class="btn-export" :disabled="loading || !!dateRangeError || !!reportError" @click="exportReport">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          导出报表
        </button>
      </div>
    </div>
    <div v-if="dateRangeError || reportError" role="alert" class="report-error">
      {{ dateRangeError || reportError }}
    </div>

    <!-- 核心指标卡片 -->
    <div class="metrics-grid">
      <div class="metric-card primary">
        <div class="metric-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
          </svg>
        </div>
        <div class="metric-content">
          <span class="metric-value">{{ overviewData?.totalAssets.toLocaleString() }}</span>
          <span class="metric-label">资产总数</span>
          <span class="metric-period">当前台账</span>
        </div>
        <div class="metric-trend-column" title="本月与上月的采购数量比较">
          <span class="metric-period">本月较上月</span>
          <div class="metric-trend up">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/>
          </svg>
          +{{ overviewData?.growthRate ?? 0 }}%
          </div>
        </div>
      </div>

      <div class="metric-card success">
        <div class="metric-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="12" y1="1" x2="12" y2="23"/>
            <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>
          </svg>
        </div>
        <div class="metric-content">
          <span class="metric-value">{{ formatMoney(overviewData?.totalValue ?? 0) }}</span>
          <span class="metric-label">资产总值</span>
          <span class="metric-period">全部已生效采购累计</span>
        </div>
        <div class="metric-trend-column" title="本月与上月的采购金额比较">
          <span class="metric-period">本月较上月</span>
          <div class="metric-trend" :class="(overviewData?.valueGrowthRate ?? 0) >= 0 ? 'up' : 'down'">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/>
          </svg>
          {{ (overviewData?.valueGrowthRate ?? 0) >= 0 ? '+' : '' }}{{ overviewData?.valueGrowthRate ?? 0 }}%
          </div>
        </div>
      </div>

      <div class="metric-card info">
        <div class="metric-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
            <polyline points="22 4 12 14.01 9 11.01"/>
          </svg>
        </div>
        <div class="metric-content">
          <span class="metric-value">{{ overviewData?.activeRate ?? 0 }}%</span>
          <span class="metric-label">使用率</span>
          <span class="metric-period">当前台账</span>
        </div>
      </div>

      <div class="metric-card warning">
        <div class="metric-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
            <line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
        </div>
        <div class="metric-content">
          <span class="metric-value">{{ overviewData?.lowStockCount ?? 0 }}</span>
          <span class="metric-label">库存不足</span>
          <span class="metric-period">当前台账</span>
        </div>
        <div class="metric-action">
          <button class="action-link" @click="goLowStock">立即查看</button>
        </div>
      </div>
    </div>

    <!-- 图表区域 -->
    <div class="charts-grid">
      <!-- 分公司资产排行 -->
      <div class="chart-card">
        <div class="chart-header">
          <div>
            <h3 class="chart-title">分公司资产排行</h3>
            <span class="chart-period">数量为当前台账，价值为累计采购金额</span>
          </div>
          <div class="chart-tabs">
            <button class="chart-tab" :class="{ active: branchMetric === 'qty' }" @click="branchMetric = 'qty'">数量</button>
            <button class="chart-tab" :class="{ active: branchMetric === 'amount' }" @click="branchMetric = 'amount'">价值</button>
          </div>
        </div>
        <div class="chart-body">
          <div class="bar-chart">
            <div
              v-for="(branch, index) in sortedBranchStats"
              :key="branch.name"
              class="bar-item"
            >
              <div class="bar-info">
                <span class="bar-rank" :class="{ top: index < 3 }">{{ index + 1 }}</span>
                <span class="bar-name">{{ branch.name }}</span>
                <span class="bar-value">{{ formatBranchMetric(branch) }}</span>
              </div>
              <div class="bar-track">
                <div
                  class="bar-fill"
                  :style="{ width: (branchMetricValue(branch) / maxBranchValue * 100) + '%' }"
                />
              </div>
            </div>
            <div v-if="branchStats.length === 0" class="chart-empty">暂无台账数据</div>
          </div>
        </div>
      </div>

      <!-- 资产分类分布 -->
      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">资产分类分布 <span class="chart-period">当前台账</span></h3>
        </div>
        <div class="chart-body">
          <div class="distribution-chart">
            <div class="donut-container">
              <svg viewBox="0 0 200 200" class="donut-chart">
                <circle
                  cx="100"
                  cy="100"
                  r="70"
                  fill="none"
                  stroke="var(--color-bg-elevated)"
                  stroke-width="30"
                />
                <!-- 动态生成扇形 -->
                <circle
                  v-for="(cat, index) in categoryStats"
                  :key="cat.category"
                  cx="100"
                  cy="100"
                  r="70"
                  fill="none"
                  :stroke="`var(--color-primary-${500 - index * 100})`"
                  stroke-width="30"
                  :stroke-dasharray="`${cat.percentage * 4.4} 440`"
                  :stroke-dashoffset="-categoryStats.slice(0, index).reduce((sum, c) => sum + c.percentage * 4.4, 0)"
                />
              </svg>
              <div class="donut-center">
                <span class="donut-value">{{ overviewData?.totalAssets.toLocaleString() }}</span>
                <span class="donut-label">资产总数</span>
              </div>
            </div>
            <div class="distribution-legend">
              <div
                v-for="(cat, idx) in categoryStats"
                :key="cat.category"
                class="legend-item"
              >
                <span class="legend-color" :style="{ background: `var(--color-primary-${500 - idx * 100})` }" />
                <span class="legend-name">{{ cat.category || '未分类' }}</span>
                <span class="legend-value">{{ cat.count.toLocaleString() }}</span>
                <span class="legend-percent">{{ cat.percentage }}%</span>
              </div>
              <div v-if="categoryStats.length === 0" class="chart-empty">暂无台账数据</div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 状态分布 & 趋势 -->
    <div class="charts-grid">
      <!-- 资产状态分布 -->
      <div class="chart-card">
        <div class="chart-header">
          <h3 class="chart-title">资产状态分布 <span class="chart-period">当前台账</span></h3>
        </div>
        <div class="chart-body">
          <div class="status-grid">
            <div
              v-for="item in statusStats"
              :key="item.status"
              class="status-item"
            >
              <div class="status-indicator" :style="{ background: statusColors[item.status] || 'var(--color-primary-500)' }" />
              <div class="status-info">
                <span class="status-name">{{ item.status }}</span>
                <div class="status-bar">
                  <div
                    class="status-fill"
                    :style="{ width: item.percentage + '%', background: statusColors[item.status] || 'var(--color-primary-500)' }"
                  />
                </div>
              </div>
              <div class="status-stats">
                <span class="status-count">{{ item.count.toLocaleString() }}</span>
                <span class="status-percent">{{ item.percentage }}%</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 期间趋势 -->
      <div class="chart-card">
        <div class="chart-header">
          <div>
            <h3 class="chart-title">资产变动趋势</h3>
            <span v-if="activeDateRange" class="chart-period">
              {{ activeDateRange.start }} 至 {{ activeDateRange.end }} · {{ trendUnit === 'day' ? '按日' : '按月' }}
            </span>
          </div>
          <div class="chart-legend">
            <span class="legend-dot inbound" />入库
            <span class="legend-dot outbound" />出库
            <span class="legend-dot transfer" />调拨
          </div>
        </div>
        <div class="chart-body">
          <div class="trend-chart">
            <div class="trend-y-axis">
              <span>{{ maxTrendValue }}</span>
              <span>{{ Math.round(maxTrendValue * 2 / 3) }}</span>
              <span>{{ Math.round(maxTrendValue / 3) }}</span>
              <span>0</span>
            </div>
            <div class="trend-bars">
              <div v-if="!trendHasActivity && monthlyTrend.length" class="chart-empty trend-empty">暂无流水数据</div>
              <div v-if="monthlyTrend.length === 0" class="chart-empty">暂无流水数据</div>
              <div v-for="item in monthlyTrend" :key="item.period" class="trend-group">
                <div class="trend-bar-container">
                  <div class="trend-bar inbound" :style="{ height: ((item.inbound || 0) / maxTrendValue * 100) + '%' }" />
                  <div class="trend-bar outbound" :style="{ height: ((item.outbound || 0) / maxTrendValue * 100) + '%' }" />
                  <div class="trend-bar transfer" :style="{ height: ((item.transfer || 0) / maxTrendValue * 100) + '%' }" />
                </div>
                <span class="trend-label">{{ trendLabel(item.period) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 详细报表标签页 -->
    <div class="detail-section">
      <div class="tabs-nav">
        <button
          class="tab-btn"
          :class="{ active: reportType === 'overview' }"
          @click="reportType = 'overview'"
        >
          资产总览
        </button>
        <button
          class="tab-btn"
          :class="{ active: reportType === 'branch' }"
          @click="reportType = 'branch'"
        >
          分公司报表
        </button>
        <button
          class="tab-btn"
          :class="{ active: reportType === 'category' }"
          @click="reportType = 'category'"
        >
          分类报表
        </button>
        <button
          class="tab-btn"
          :class="{ active: reportType === 'changeDetails' }"
          @click="reportType = 'changeDetails'"
        >
          变动明细
        </button>
        <button
          class="tab-btn"
          :class="{ active: reportType === 'consumables' }"
          @click="reportType = 'consumables'"
        >
          消耗统计
        </button>
      </div>

      <!-- 变动明细（按品目聚合；单据级明细走单据列表） -->
      <div v-if="reportType === 'changeDetails'" class="table-container branch-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th v-for="header in changesHeaders" :key="header">{{ header }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!changesByItem || changesByItem.results.length === 0">
              <td :colspan="changesHeaders.length" class="empty-cell">暂无变动数据</td>
            </tr>
            <tr v-for="(row, index) in changesByItem?.results ?? []" :key="row.itemId">
              <td>{{ index + 1 }}</td>
              <td>{{ row.code }}</td>
              <td>{{ row.name || '-' }}</td>
              <td>{{ row.unit || '-' }}</td>
              <td v-for="col in changesByItem!.columns" :key="col">{{ row.cols[col] || 0 }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 消耗统计表格（部门×品目，按月展开；Excel 式朴素表） -->
      <div v-else-if="reportType === 'consumables'" class="table-container">
        <table class="data-table">
          <thead>
            <tr>
              <th v-for="header in consumptionHeaders" :key="header">{{ header }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!consumptionData || consumptionData.rows.length === 0">
              <td :colspan="consumptionHeaders.length" class="empty-cell">暂无消耗品发放流水</td>
            </tr>
            <tr v-for="row in consumptionData?.rows ?? []" :key="`${row.department}-${row.itemId}`">
              <td>{{ row.department }}</td>
              <td>{{ row.code }}</td>
              <td>{{ row.name }}</td>
              <td>{{ row.unit }}</td>
              <td v-for="m in consumptionData?.months ?? []" :key="m">{{ row.quantities[m] ?? 0 }}</td>
              <td>{{ row.total }}</td>
            </tr>
          </tbody>
          <tfoot v-if="consumptionData && consumptionData.rows.length > 0">
            <tr>
              <td>总计</td>
              <td v-for="i in 3" :key="i"></td>
              <td v-for="m in consumptionData.months" :key="m">{{ consumptionData.grandTotal[m] ?? 0 }}</td>
              <td>{{ consumptionData.grandTotal.total ?? 0 }}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <!-- 分类报表表格 -->
      <div v-else-if="reportType === 'category'" class="table-container">
        <table class="data-table">
          <thead>
            <tr>
              <th v-for="header in ['序号', '资产类目', '数量', '占比']" :key="header">
                {{ header }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="categoryStats.length === 0">
              <td colspan="4" style="text-align: center; color: var(--color-text-tertiary);">暂无台账数据</td>
            </tr>
            <tr v-for="(cat, index) in categoryStats" :key="cat.category">
              <td>{{ index + 1 }}</td>
              <td>{{ cat.category || '未分类' }}</td>
              <td>{{ cat.count.toLocaleString() }}</td>
              <td>
                <div class="percent-bar">
                  <div class="percent-fill" :style="{ width: cat.percentage + '%' }" />
                  <span>{{ cat.percentage }}%</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 分公司报表表格 -->
      <!-- 资产总览：状态汇总表（总览专属报表） -->
      <div v-if="reportType === 'overview'" class="table-container branch-table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>序号</th><th>资产状态</th><th class="col-num">数量</th><th>占比</th></tr>
          </thead>
          <tbody>
            <tr v-for="(s, i) in statusStats" :key="s.status">
              <td>{{ i + 1 }}</td>
              <td>{{ s.status }}</td>
              <td class="col-num">{{ s.count.toLocaleString() }}</td>
              <td>
                <div class="percent-bar">
                  <div class="percent-fill" :style="{ width: s.percentage + '%' }" />
                  <span>{{ s.percentage }}%</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else-if="reportType === 'branch'" class="table-container branch-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th v-for="header in ['序号', '分公司', '在库', '在用', '回收库', '总量', '采购金额', '数量占比']" :key="header">
                {{ header }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="branchStats.length === 0">
              <td colspan="8" style="text-align: center; color: var(--color-text-tertiary);">暂无台账数据</td>
            </tr>
            <tr v-for="(branch, index) in branchStats" :key="branch.name">
              <td>{{ index + 1 }}</td>
              <td>{{ branch.name }}</td>
              <td>{{ branch.stock.toLocaleString() }}</td>
              <td>{{ branch.inUse.toLocaleString() }}</td>
              <td>{{ branch.recycle.toLocaleString() }}</td>
              <td>{{ branch.value.toLocaleString() }}</td>
              <td>{{ formatMoney(branch.amount) }}</td>
              <td>
                <div class="percent-bar">
                  <div class="percent-fill" :style="{ width: branch.percentage + '%' }" />
                  <span>{{ branch.percentage }}%</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 分公司报表表格定高滚动（总览去重复后唯一表格承载 tab） */
.branch-table-wrap { max-height: 560px; overflow-y: auto; }
.branch-table-wrap thead th { position: sticky; top: 0; z-index: 1; background: var(--color-bg-table-header); }

.reports-page {
  width: 100%;
  max-width: 1600px;
  margin: 0 auto;
}

/* 页面头部 */
.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-6);
}

.header-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.page-title {
  font-size: var(--text-xl);
  font-weight: 600;
  margin: 0;
}

.page-desc {
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
  margin: 0;
}

.header-actions {
  display: flex;
  max-width: 100%;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: var(--space-4);
}

.filter-field {
  display: flex;
  min-width: 0;
  max-width: 100%;
  flex-direction: column;
  gap: var(--space-1);
}

.filter-field > span {
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
}

.date-input {
  width: 286px;
  max-width: 100%;
  --el-date-editor-daterange-width: 286px;
  --el-input-height: 36px;
  --el-color-primary: var(--color-primary);
}

.date-input.el-input__wrapper,
.branch-select :deep(.el-select__wrapper) {
  box-sizing: border-box;
  height: 36px;
  min-height: 36px;
  border-radius: 6px;
  background: var(--color-bg-page);
  box-shadow: 0 0 0 1px var(--color-border) inset;
  transition: box-shadow 0.2s;
}

.date-input.el-input__wrapper:hover,
.date-input.el-input__wrapper.is-active,
.branch-select :deep(.el-select__wrapper:hover),
.branch-select :deep(.el-select__wrapper.is-focused) {
  box-shadow: 0 0 0 1px var(--color-primary) inset;
}

.date-input.el-input__wrapper {
  padding: 0 var(--space-3);
}

.date-input :deep(.el-range-input) {
  color: var(--color-text-primary);
  font-size: var(--text-sm);
}

.date-input :deep(.el-range-separator) {
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.report-error {
  margin: calc(-1 * var(--space-3)) 0 var(--space-4);
  color: var(--color-danger);
  font-size: var(--text-sm);
}

.branch-select {
  width: 220px;
  max-width: 100%;
  --el-color-primary: var(--color-primary);
}
.branch-select :deep(.el-select__wrapper) {
  font-size: var(--text-sm);
}

.btn-export {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 36px;
  padding: 0 var(--space-5);
  background: var(--color-bg-page);
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font-size: var(--text-sm);
  cursor: pointer;
}

.btn-export svg {
  width: 18px;
  height: 18px;
}

.btn-export:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

/* 指标卡片 */
.metrics-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: var(--space-4);
  margin-bottom: var(--space-6);
}

.metric-card {
  background: var(--color-bg-card);
  border-radius: 12px;
  padding: var(--space-5);
  border: 1px solid var(--color-border);
  display: flex;
  align-items: flex-start;
  gap: var(--space-4);
}

.metric-card.primary {
  border-left: 4px solid var(--color-primary-500);
}

.metric-card.success {
  border-left: 4px solid var(--color-success);
}

.metric-card.info {
  border-left: 4px solid var(--color-info);
}

.metric-card.warning {
  border-left: 4px solid var(--color-warning);
}

.metric-icon {
  width: 48px;
  height: 48px;
  border-radius: 12px;
  background: var(--color-primary-50);
  color: var(--color-primary-500);
  display: flex;
  align-items: center;
  justify-content: center;
}

.metric-icon svg {
  width: 24px;
  height: 24px;
}

.metric-content {
  flex: 1;
  display: flex;
  flex-direction: column;
}

.metric-value {
  font-size: var(--text-2xl);
  font-weight: 700;
  color: var(--color-text-primary);
}

.metric-label {
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
  margin-top: var(--space-1);
}

.metric-period {
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
  line-height: 1.35;
}

.metric-trend-column {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-1);
}

.metric-trend {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-sm);
  font-weight: 500;
}

.metric-trend.up {
  color: var(--color-success);
}

.metric-trend.down {
  color: var(--color-danger);
}

.chart-empty {
  width: 100%;
  text-align: center;
  padding: var(--space-8) 0;
  color: var(--color-text-tertiary);
  font-size: var(--text-sm);
}

.metric-trend svg {
  width: 16px;
  height: 16px;
}

.action-link {
  background: none;
  border: none;
  color: var(--color-primary-500);
  font-size: var(--text-sm);
  cursor: pointer;
  text-decoration: underline;
}

/* 图表网格 */
.charts-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: var(--space-4);
  margin-bottom: var(--space-5);
}

.chart-card {
  background: var(--color-bg-card);
  border-radius: 12px;
  border: 1px solid var(--color-border);
  overflow: hidden;
  max-height: 480px;
  display: flex;
  flex-direction: column;
}

.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-4) var(--space-5);
  border-bottom: 1px solid var(--color-border-light);
  flex-shrink: 0;
}

.chart-title {
  font-size: var(--text-base);
  font-weight: 600;
  margin: 0;
}

.chart-period {
  display: block;
  margin-top: var(--space-1);
  color: var(--color-text-tertiary);
  font-size: var(--text-xs);
  font-weight: 400;
}

.chart-tabs {
  display: flex;
  gap: var(--space-1);
}

.chart-tab {
  padding: var(--space-1) var(--space-3);
  background: transparent;
  border: none;
  border-radius: 6px;
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
  cursor: pointer;
}

.chart-tab.active {
  background: var(--color-primary-50);
  color: var(--color-primary-600);
}

.chart-legend {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: var(--space-1);
}

.legend-dot.inbound {
  background: var(--color-success);
}

.legend-dot.outbound {
  background: var(--color-warning);
}

.legend-dot.transfer {
  background: var(--color-primary-500);
}

.chart-body {
  padding: var(--space-5);
  overflow-y: auto;
  min-height: 0;
}

/* 柱状图 */
.bar-chart {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.bar-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.bar-info {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.bar-rank {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: var(--color-bg-elevated);
  color: var(--color-text-tertiary);
  font-size: var(--text-sm);
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
}

.bar-rank.top {
  background: var(--color-primary-500);
  color: white;
}

.bar-name {
  flex: 1;
  font-size: var(--text-sm);
}

.bar-value {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-text-primary);
}

.bar-track {
  height: 8px;
  background: var(--color-bg-elevated);
  border-radius: 4px;
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--color-primary-400), var(--color-primary-500));
  border-radius: 4px;
  transition: width var(--transition-base);
}

/* 分布图 */
.distribution-chart {
  display: flex;
  gap: var(--space-6);
}

.donut-container {
  position: relative;
  width: 200px;
  height: 200px;
  flex-shrink: 0;
}

.donut-chart {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.donut-center {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  text-align: center;
}

.donut-value {
  display: block;
  font-size: var(--text-xl);
  font-weight: 700;
  color: var(--color-text-primary);
}

.donut-label {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.distribution-legend {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.legend-item {
  display: grid;
  grid-template-columns: 12px 1fr auto auto;
  gap: var(--space-3);
  align-items: center;
}

.legend-color {
  width: 12px;
  height: 12px;
  border-radius: 3px;
}

.legend-name {
  font-size: var(--text-sm);
}

.legend-value {
  font-size: var(--text-sm);
  font-weight: 500;
}

.legend-percent {
  font-size: var(--text-sm);
  color: var(--color-text-tertiary);
  width: 50px;
  text-align: right;
}

/* 状态图 */
.status-grid {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.status-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.status-indicator {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-info {
  flex: 1;
}

.status-name {
  display: block;
  font-size: var(--text-sm);
  margin-bottom: var(--space-2);
}

.status-bar {
  height: 8px;
  background: var(--color-bg-elevated);
  border-radius: 4px;
  overflow: hidden;
}

.status-fill {
  height: 100%;
  border-radius: 4px;
  transition: width var(--transition-base);
}

.status-stats {
  text-align: right;
}

.status-count {
  display: block;
  font-size: var(--text-base);
  font-weight: 600;
}

.status-percent {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

/* 趋势图 */
.trend-chart {
  display: flex;
  gap: var(--space-3);
  height: 200px;
}

.trend-y-axis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

.trend-bars {
  flex: 1;
  display: flex;
  justify-content: space-around;
  align-items: flex-end;
  border-bottom: 1px solid var(--color-border);
  position: relative;
}

.trend-empty {
  position: absolute;
  top: 35%;
  left: 0;
  z-index: 1;
  padding: 0;
  pointer-events: none;
}

.trend-group {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
}

.trend-bar-container {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 160px;
}

.trend-bar {
  width: 16px;
  border-radius: 4px 4px 0 0;
}

.trend-bar.inbound {
  background: var(--color-success);
}

.trend-bar.outbound {
  background: var(--color-warning);
}

.trend-bar.transfer {
  background: var(--color-primary-500);
}

.trend-label {
  font-size: var(--text-xs);
  color: var(--color-text-tertiary);
}

/* 详细报表 */
.detail-section {
  background: var(--color-bg-card);
  border-radius: 12px;
  border: 1px solid var(--color-border);
  overflow: hidden;
}

.tabs-nav {
  display: flex;
  gap: var(--space-1);
  padding: var(--space-3) var(--space-4);
  background: var(--color-bg-elevated);
  border-bottom: 1px solid var(--color-border);
}

.tab-btn {
  padding: var(--space-2) var(--space-4);
  background: transparent;
  border: none;
  border-radius: 8px;
  font-size: var(--text-sm);
  color: var(--color-text-secondary);
  cursor: pointer;
}

.tab-btn:hover {
  color: var(--color-text-primary);
}

.tab-btn.active {
  background: var(--color-bg-card);
  color: var(--color-primary-600);
  font-weight: 500;
}

/* 表格 */
.table-container {
  overflow-x: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
}

.data-table th {
  background: var(--color-bg-table-header);
  padding: var(--space-3) var(--space-4);
  text-align: left;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--color-border);
}

.data-table td {
  padding: var(--space-3) var(--space-4);
  font-size: var(--text-sm);
  color: var(--color-text-primary);
  border-bottom: 1px solid var(--color-border-light);
}

.data-table tbody tr:hover {
  background: var(--color-bg-elevated);
}

.data-table tfoot td {
  font-weight: 600;
  background: var(--color-bg-elevated);
  border-top: 1px solid var(--color-border);
}

.data-table td.empty-cell {
  text-align: center;
  color: var(--color-text-tertiary);
}

.percent-bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 120px;
  height: 20px;
  background: var(--color-bg-elevated);
  border-radius: 4px;
  overflow: hidden;
  position: relative;
}

.percent-fill {
  height: 100%;
  background: var(--color-primary-400);
}

.percent-bar span {
  position: absolute;
  right: var(--space-2);
  font-size: var(--text-xs);
  font-weight: 500;
}

/* 响应式 */
@media (max-width: 1200px) {
  .metrics-grid {
    grid-template-columns: repeat(2, 1fr);
  }

  .charts-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 768px) {
  .page-header {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-4);
  }

  .metrics-grid {
    grid-template-columns: 1fr;
  }

  .distribution-chart {
    flex-direction: column;
    align-items: center;
  }
}
</style>
