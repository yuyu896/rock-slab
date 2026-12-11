<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  total: number
  currentPage: number
  pageSize?: number
  pageSizes?: number[]
  compact?: boolean
  popperClass?: string
}>(), {
  pageSize: 50,
  pageSizes: () => [10, 20, 50, 100],
})

const emit = defineEmits<{
  (e: 'change', page: number, pageSize: number): void
}>()

const internalPage = ref(props.currentPage)
const internalPageSize = ref(props.pageSize)
const root = ref<HTMLElement | null>(null)
const pageCount = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))

const controlSelectors = {
  previous: '.compact-prev, .btn-prev',
  next: '.compact-next, .btn-next',
  size: '.compact-size select, .el-pagination__sizes input',
  page: '.el-pager [aria-current="true"]',
  jump: '.el-pagination__jump input',
  status: '.page-status, .el-pager [aria-current="true"]',
} as const
type PaginationControl = keyof typeof controlSelectors

function focusedControl(): PaginationControl | undefined {
  const active = document.activeElement
  if (!root.value?.contains(active)) return
  return (Object.keys(controlSelectors) as PaginationControl[]).find(control =>
    active?.matches(controlSelectors[control]) || (control === 'page' && active?.matches('.el-pager li')),
  )
}

function restoreFocus(control: PaginationControl) {
  const element = root.value?.querySelector<HTMLElement>(controlSelectors[control])
  const target = element && !element.matches(':disabled, [aria-disabled="true"]')
    ? element
    : root.value?.querySelector<HTMLElement>('.page-status')
  target?.focus({ preventScroll: true })
  return document.activeElement === target
}

defineExpose({ focusedControl, restoreFocus })

watch(() => props.currentPage, v => internalPage.value = v)
watch(() => props.pageSize, v => internalPageSize.value = v)

function handleCurrentChange(page: number) {
  emit('change', page, internalPageSize.value)
}

function handleSizeChange(size: number) {
  emit('change', 1, size)
}
</script>

<template>
  <div ref="root" class="base-pagination" :class="{ 'is-compact': compact }">
    <nav v-if="compact" class="compact-pagination" aria-label="日志分页">
      <div class="compact-pages">
        <button type="button" class="compact-prev" :disabled="currentPage <= 1" @click="emit('change', currentPage - 1, pageSize)">
          上一页
        </button>
        <span class="page-status" role="status" tabindex="-1">第 {{ currentPage }} 页，共 {{ pageCount }} 页</span>
        <button type="button" class="compact-next" :disabled="currentPage >= pageCount" @click="emit('change', currentPage + 1, pageSize)">
          下一页
        </button>
      </div>
      <label class="compact-size">
        每页条数
        <select :value="pageSize" @change="handleSizeChange(Number(($event.target as HTMLSelectElement).value))">
          <option v-for="size in pageSizes" :key="size" :value="size">{{ size }}</option>
        </select>
      </label>
    </nav>
    <el-pagination
      v-else
      v-model:current-page="internalPage"
      v-model:page-size="internalPageSize"
      :page-sizes="pageSizes"
      :total="total"
      :popper-class="popperClass"
      layout="total, sizes, prev, pager, next, jumper"
      background
      @current-change="handleCurrentChange"
      @size-change="handleSizeChange"
    />
  </div>
</template>

<style scoped>
.base-pagination {
  display: flex;
  justify-content: flex-end;
  padding: 16px 0;
  flex-shrink: 0;
}

.is-compact {
  justify-content: flex-start;
}

.compact-pagination,
.compact-pages,
.compact-size {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.compact-pagination {
  width: 100%;
  justify-content: space-between;
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.compact-pages,
.compact-size {
  min-width: 0;
}

.compact-pages button,
.compact-size select {
  min-width: 44px;
  min-height: 44px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg-card);
  color: var(--color-text-primary);
}

.compact-pages button:disabled {
  color: var(--color-text-secondary);
  background: var(--color-bg-page);
  opacity: .65;
  cursor: default;
}

.compact-pages button:enabled:hover {
  background: var(--color-bg-elevated);
}

.page-status:focus-visible,
.compact-pages button:focus-visible,
.compact-size select:focus-visible {
  outline: 2px solid var(--color-primary-400);
  outline-offset: 2px;
}
</style>
