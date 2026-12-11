<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { getAuditLogDetail } from '@/api/audit'
import type { AuditLogDetail, AuditLogSummary, AuditSnapshotField } from '@/api/audit'

const props = defineProps<{
  modelValue: boolean
  log: AuditLogSummary | null
  formattedTime: string
  actionLabel: string
  resourceTypeLabel: string
}>()

const emit = defineEmits<{
  (event: 'update:modelValue', value: boolean): void
  (event: 'closed'): void
}>()

type DetailError = 'forbidden' | 'not-found' | 'retryable'

const heading = ref<HTMLElement | null>(null)
const detail = ref<AuditLogDetail | null>(null)
const loading = ref(false)
const error = ref<DetailError | null>(null)
let requestSequence = 0

const drawerTitle = computed(() => {
  if (!props.log) return '审计记录详情'
  return `${props.actionLabel} · ${props.log.resourceName || props.resourceTypeLabel || '审计记录'}`
})

function formatSnapshotValue(field: AuditSnapshotField, side: 'before' | 'after'): string {
  const present = side === 'before' ? field.beforePresent : field.afterPresent
  if (!present) return '未记录'

  const value = side === 'before' ? field.beforeValue : field.afterValue
  if (value === null || value === '') return '—'
  return String(value)
}

function errorStatus(reason: unknown): DetailError {
  const status = (reason as { response?: { status?: number } })?.response?.status
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  return 'retryable'
}

async function loadDetail(logId: string) {
  const currentRequest = ++requestSequence
  detail.value = null
  error.value = null
  loading.value = true

  try {
    const response = await getAuditLogDetail(logId)
    if (currentRequest !== requestSequence || props.log?.id !== logId || !props.modelValue) return
    detail.value = response.data
  } catch (reason) {
    if (currentRequest !== requestSequence || props.log?.id !== logId || !props.modelValue) return
    error.value = errorStatus(reason)
  } finally {
    if (currentRequest === requestSequence) loading.value = false
  }
}

function retry() {
  if (!props.log) return
  heading.value?.focus({ preventScroll: true })
  void loadDetail(props.log.id)
}

function requestClose() {
  emit('update:modelValue', false)
}

function handleClosed() {
  emit('closed')
}

function focusHeading() {
  if (props.modelValue) heading.value?.focus({ preventScroll: true })
}

function handleOpened() {
  const active = document.activeElement
  if (active?.classList.contains('el-drawer__sr-focus')) focusHeading()
}

function revealFocusedContent(event: FocusEvent) {
  const target = event.target
  if (target instanceof HTMLElement && target !== event.currentTarget) {
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

function wrapDrawerTab(event: KeyboardEvent) {
  const drawer = event.currentTarget
  if (!(drawer instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey) return

  const controls = drawer.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"], summary')
  const first = controls[0]
  const last = controls[controls.length - 1]
  const boundary = event.shiftKey ? first : last
  if (event.target !== boundary) return

  // The drawer checks the previous pointer event before the first Tab reaches document.
  event.preventDefault()
  event.stopPropagation()
  const next = event.shiftKey ? last : first
  next?.focus({ preventScroll: true })
}

watch(
  [() => props.modelValue, () => props.log?.id],
  async ([isOpen, logId]) => {
    if (!isOpen || !logId) {
      requestSequence += 1
      detail.value = null
      loading.value = false
      error.value = null
      return
    }

    await nextTick()
    if (props.modelValue && props.log?.id === logId) {
      focusHeading()
      await loadDetail(logId)
    }
  },
  { immediate: true },
)
</script>

<template>
  <el-drawer
    :model-value="modelValue"
    :title="drawerTitle"
    size="min(620px, 100%)"
    append-to-body
    :close-on-click-modal="false"
    :close-on-press-escape="true"
    :destroy-on-close="false"
    :show-close="false"
    class="audit-log-detail-drawer"
    aria-labelledby="audit-log-detail-title"
    :aria-describedby="undefined"
    @update:model-value="emit('update:modelValue', $event)"
    @open-auto-focus="focusHeading"
    @opened="handleOpened"
    @closed="handleClosed"
    @keydown.tab.capture="wrapDrawerTab"
  >
    <template #header>
      <div class="drawer-heading">
        <div class="drawer-label">审计日志</div>
        <button
          type="button"
          class="drawer-close-button"
          aria-label="关闭审计记录详情"
          @click="requestClose"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </template>

    <section class="detail-content" @focusin="revealFocusedContent">
      <h2 id="audit-log-detail-title" ref="heading" tabindex="0" class="drawer-title">{{ drawerTitle }}</h2>
      <div role="status" class="detail-feedback"><p v-if="loading">正在读取审计详情…</p></div>

      <div v-if="error" class="detail-error" role="alert">
        <p v-if="error === 'forbidden'">当前账号无权查看这条审计详情。</p>
        <p v-else-if="error === 'not-found'">这条审计记录已不存在，或已被移除。</p>
        <template v-else>
          <p>审计详情暂时无法读取。</p>
          <button type="button" class="detail-retry-button" @click="retry">重试</button>
        </template>
      </div>

      <template v-else-if="detail">
        <section class="detail-section" aria-labelledby="audit-detail-overview-title">
          <h3 id="audit-detail-overview-title" class="section-title">操作概况</h3>
          <dl class="overview-grid">
            <div class="overview-item">
              <dt>记录时间</dt>
              <dd>{{ formattedTime }}</dd>
            </div>
            <div class="overview-item">
              <dt>操作人</dt>
              <dd>{{ detail.userName || '未记录' }}</dd>
            </div>
            <div class="overview-item">
              <dt>操作类型</dt>
              <dd>{{ actionLabel || '—' }}</dd>
            </div>
            <div class="overview-item">
              <dt>资源</dt>
              <dd>{{ resourceTypeLabel || '—' }}<template v-if="detail.resourceName"> · {{ detail.resourceName }}</template></dd>
            </div>
            <div class="overview-item">
              <dt>处理结果</dt>
              <dd>
                <span class="detail-status" :class="detail.isSuccess ? 'is-success' : 'is-failed'">
                  {{ detail.isSuccess ? '成功' : '失败' }}
                </span>
              </dd>
            </div>
            <div v-if="detail.resourceId" class="overview-item">
              <dt>资源 ID</dt>
              <dd class="detail-code">{{ detail.resourceId }}</dd>
            </div>
            <div class="overview-item overview-item--wide">
              <dt>审计记录 ID</dt>
              <dd class="detail-code">{{ detail.id }}</dd>
            </div>
          </dl>
        </section>

        <section class="detail-section" aria-labelledby="audit-detail-description-title">
          <h3 id="audit-detail-description-title" class="section-title">操作说明</h3>
          <p class="detail-copy">{{ detail.description || '未记录操作说明' }}</p>
          <div v-if="!detail.isSuccess" class="failure-summary">
            <h4>失败原因</h4>
            <p>{{ detail.failureSummary || '未记录可展示的失败原因' }}</p>
          </div>
        </section>

        <section class="detail-section" aria-labelledby="audit-detail-snapshot-title">
          <h3 id="audit-detail-snapshot-title" class="section-title">变更内容</h3>
          <div v-if="detail.snapshot.state === 'unavailable'" class="snapshot-state" role="status">
            {{ detail.snapshot.message || '此记录的字段快照无法比较' }}
          </div>
          <p v-else-if="detail.snapshot.state === 'before_only'" class="snapshot-state" role="status">
            仅有变更前快照。{{ detail.snapshot.message || '' }}
          </p>
          <p v-else-if="detail.snapshot.state === 'after_only'" class="snapshot-state" role="status">
            仅有变更后快照。{{ detail.snapshot.message || '' }}
          </p>
          <p v-if="detail.snapshot.state === 'comparable' && detail.snapshot.message" class="snapshot-state">
            {{ detail.snapshot.message }}
          </p>
          <div
            v-if="detail.snapshot.state !== 'unavailable' && detail.snapshot.fields.length"
            class="snapshot-table-container"
            role="region"
            aria-labelledby="audit-detail-snapshot-title"
            tabindex="0"
          >
            <table class="snapshot-table">
              <thead>
                <tr>
                  <th scope="col">字段</th>
                  <th scope="col">变更前</th>
                  <th scope="col">变更后</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="field in detail.snapshot.fields" :key="field.key">
                  <th scope="row">{{ field.label }}</th>
                  <td>{{ formatSnapshotValue(field, 'before') }}</td>
                  <td>{{ formatSnapshotValue(field, 'after') }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div
            v-else-if="detail.snapshot.state === 'comparable' && !detail.snapshot.maskedFields.length"
            class="snapshot-state"
            role="status"
          >
            没有可确认的字段变化。
          </div>
          <div v-if="detail.snapshot.maskedFields.length" class="masked-fields-note" role="status">
            <p>以下字段已脱敏，不能据此判断字段是否发生变化。</p>
            <ul>
              <li v-for="field in detail.snapshot.maskedFields" :key="field.key">
                {{ field.label }}：{{ field.value }}
              </li>
            </ul>
          </div>
        </section>

        <section class="detail-section" aria-labelledby="audit-detail-request-title">
          <h3 id="audit-detail-request-title" class="section-title">请求信息</h3>
          <dl class="request-grid">
            <div v-if="detail.ipAddress" class="overview-item">
              <dt>记录 IP</dt>
              <dd class="detail-code">{{ detail.ipAddress }}</dd>
            </div>
            <div v-if="detail.requestMethod" class="overview-item">
              <dt>请求方法</dt>
              <dd class="detail-code">{{ detail.requestMethod }}</dd>
            </div>
            <div v-if="detail.requestPath" class="overview-item overview-item--wide">
              <dt>请求路径</dt>
              <dd class="detail-code request-path">{{ detail.requestPath }}</dd>
            </div>
          </dl>
          <details v-if="detail.userAgent" class="user-agent-details">
            <summary>浏览器信息</summary>
            <p>{{ detail.userAgent }}</p>
          </details>
          <p v-if="!detail.ipAddress && !detail.requestMethod && !detail.requestPath && !detail.userAgent" class="snapshot-state">
            此记录未保存请求信息。
          </p>
        </section>
      </template>
    </section>
  </el-drawer>
</template>

<style scoped>
.drawer-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  width: 100%;
}

.drawer-label {
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.drawer-title {
  margin: 0;
  color: var(--color-text-primary);
  font-size: var(--text-lg);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.drawer-title:focus-visible {
  outline: 2px solid var(--color-primary-500);
  outline-offset: -2px;
}

.drawer-close-button {
  display: inline-grid;
  width: 44px;
  height: 44px;
  flex: 0 0 auto;
  place-items: center;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-card);
  color: var(--color-text-secondary);
  cursor: pointer;
  font-size: 24px;
  line-height: 1;
}

.drawer-close-button:hover {
  background: var(--color-bg-elevated);
}

.drawer-close-button:focus-visible,
.detail-retry-button:focus-visible {
  outline: 2px solid var(--color-primary-500);
  outline-offset: 2px;
}

.detail-content {
  display: flex;
  flex-direction: column;
  gap: 24px;
  color: var(--color-text-primary);
  overflow-wrap: anywhere;
}

.detail-content :focus-visible {
  scroll-margin-block: var(--space-2);
}

.detail-feedback:empty {
  position: absolute;
}

.detail-feedback p,
.snapshot-state,
.detail-error p {
  margin: 0;
  color: var(--color-text-secondary);
  line-height: 1.6;
}

.masked-fields-note {
  display: grid;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-elevated);
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
  line-height: 1.5;
}

.masked-fields-note p,
.masked-fields-note ul {
  margin: 0;
}

.masked-fields-note ul {
  padding-left: 20px;
}

.detail-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.section-title {
  margin: 0;
  color: var(--color-text-primary);
  font-size: var(--text-base);
  font-weight: 650;
}

.overview-grid,
.request-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 18px;
  margin: 0;
}

.overview-item {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-elevated);
}

.overview-item dt {
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
}

.overview-item dd {
  margin: 0;
  color: var(--color-text-primary);
  font-size: var(--text-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.overview-item--wide {
  grid-column: 1 / -1;
}

.detail-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs) !important;
}

.detail-status {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: var(--text-xs);
  font-weight: 600;
}

.detail-status.is-success {
  background: var(--color-primary-100);
  color: var(--color-primary-700);
}

.detail-status.is-failed {
  background: var(--color-approval-rejected-bg);
  color: var(--color-approval-rejected-text);
}

.detail-copy,
.failure-summary p,
.user-agent-details p {
  margin: 0;
  color: var(--color-text-secondary);
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.failure-summary {
  display: grid;
  gap: 6px;
  padding: 12px 14px;
  border-inline-start: 3px solid var(--color-danger);
  border-radius: 4px;
  background: var(--color-approval-rejected-bg);
  color: var(--color-approval-rejected-text);
}

.failure-summary h4,
.failure-summary p {
  margin: 0;
  color: inherit;
  font-size: var(--text-sm);
}

.snapshot-table-container {
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: 8px;
}

.snapshot-table-container:focus-visible {
  outline-offset: -2px;
}

.snapshot-table {
  width: 100%;
  border-collapse: collapse;
}

.snapshot-table th,
.snapshot-table td {
  min-width: 110px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-border);
  text-align: left;
  vertical-align: top;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.snapshot-table th {
  background: var(--color-bg-table-header);
  color: var(--color-text-secondary);
  font-size: var(--text-xs);
  font-weight: 600;
}

.snapshot-table td {
  color: var(--color-text-primary);
  font-size: var(--text-sm);
}

.snapshot-table tbody tr:last-child th,
.snapshot-table tbody tr:last-child td {
  border-bottom: 0;
}

.request-path {
  overflow-wrap: anywhere;
}

.user-agent-details {
  color: var(--color-text-secondary);
  font-size: var(--text-sm);
}

.user-agent-details summary {
  min-height: 44px;
  align-content: center;
  cursor: pointer;
}

.user-agent-details p {
  padding: 8px 0 12px;
  font-size: var(--text-xs);
}

.detail-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-bg-elevated);
}

.detail-retry-button {
  min-height: 44px;
  min-width: 44px;
  padding: 8px 14px;
  border: 1px solid var(--color-primary-500);
  border-radius: 8px;
  background: var(--color-primary-500);
  color: var(--color-primary-50);
  cursor: pointer;
  font: inherit;
}

@media (max-width: 600px) {
  .overview-grid,
  .request-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .overview-item--wide {
    grid-column: auto;
  }

  .snapshot-table th,
  .snapshot-table td {
    min-width: 94px;
    padding-inline: 8px;
  }
}
</style>

<style>
.el-drawer.audit-log-detail-drawer {
  --el-drawer-bg-color: var(--color-bg-card);
  --el-dialog-padding-primary: clamp(12px, 4vw, 20px);
  max-width: 100%;
  color-scheme: light dark;
}

.audit-log-detail-drawer .el-drawer__header {
  flex: 0 0 auto;
  margin-bottom: 0;
  padding-bottom: 8px;
}

.audit-log-detail-drawer .el-drawer__body {
  overscroll-behavior: contain;
}
</style>
