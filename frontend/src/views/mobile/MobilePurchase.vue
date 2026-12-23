<script setup lang="ts">
import { ref, onMounted, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getTransfer, purchaseAsset, resubmitTransfer, submitTransfer, updateTransfer } from '@/api/transfers'
import { lookupCategoryByCode } from '@/api/categories'
import { getCategories } from '@/api/categories'
import { getBranches } from '@/api/branches'
import { useUserStore } from '@/store/user'
import { handleApiError } from '@/utils/request'
import { ElMessage } from 'element-plus/es/components/message/index.mjs'
import type { Category, Branch } from '@/types'
import { canManageTransfer } from '@/utils/permissionGroups'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()

const form = ref({
  资产编号: '',
  资产名称: '',
  资产类目: '',
  物品分类: '',
  数量: 1,
  分公司: '',
  备注: '',
})

const categories = ref<Category[]>([])
const branches = ref<Branch[]>([])
const loading = ref(false)
const submitting = ref(false)
const editingId = ref<string | null>(null)
const editingStatus = ref<'草稿' | '已驳回' | null>(null)
const requestedEditId = typeof route.query.id === 'string' ? route.query.id : ''
const documentDate = ref(new Date().toISOString().slice(0, 10))
const canCreate = computed(() => canManageTransfer('purchase', code => userStore.can(code)))
const canSaveDraft = computed(() => requestedEditId
  ? Boolean(editingId.value) && canManageTransfer('purchase', code => userStore.can(code))
  : canCreate.value)
const canSubmitDocument = computed(() => canManageTransfer('purchase', code => userStore.can(code))
  && (requestedEditId ? Boolean(editingId.value) : canCreate.value))

async function fetchOptions() {
  loading.value = true
  try {
    const [catRes, branchRes] = await Promise.all([
      getCategories().catch(() => ({ data: [] as Category[] })),
      getBranches({ scope: 'write' }).catch(() => ({ data: [] as Branch[] })),
    ])
    const catData: any = catRes.data
    categories.value = Array.isArray(catData) ? catData : (catData?.results ?? [])
    branches.value = Array.isArray(branchRes.data) ? branchRes.data : []
  } catch {
    // options loading failure is non-fatal
  } finally {
    loading.value = false
  }
}

async function loadExisting() {
  const id = requestedEditId
  if (!id) return
  try {
    const { data } = await getTransfer(id)
    if (!data.canEditDraft || !['草稿', '已驳回'].includes(data.审批状态)) {
      ElMessage.warning('当前账号无权编辑此单据，或单据状态已变化')
      return
    }
    const line = data.lines?.[0]
    editingId.value = id
    editingStatus.value = data.审批状态 as '草稿' | '已驳回'
    documentDate.value = data.调拨日期 || documentDate.value
    form.value = {
      资产编号: line?.itemCode || '',
      资产名称: line?.itemName || '',
      资产类目: line?.assetCategory || '',
      物品分类: line?.itemCategory || '',
      数量: line?.数量 || 1,
      分公司: data.调出分公司 || data.调入分公司 || '',
      备注: data.备注 || '',
    }
  } catch (error) {
    ElMessage.error(handleApiError(error))
  }
}

async function handleSubmit(asDraft = false) {
  if (requestedEditId && editingId.value !== requestedEditId) {
    ElMessage.warning('单据未能加载或无权编辑，未执行提交')
    return
  }
  if (asDraft && editingStatus.value === '已驳回') {
    ElMessage.warning('已驳回单据需要修改后重新提交')
    return
  }
  const code = form.value.资产编号.trim()
  if (!code) {
    ElMessage.warning('请输入资产编号')
    return
  }
  if (!form.value.数量 || form.value.数量 < 1) {
    ElMessage.warning('请输入有效数量')
    return
  }

  submitting.value = true
  try {
    // 编号户籍：反查字典品目，未登记拒绝（P1 契约）
    const { data: category } = await lookupCategoryByCode(code)
    const payload = {
      调拨日期: documentDate.value,
      调出分公司: form.value.分公司,
      备注: form.value.备注,
      items: [{ item: category.id, 数量: form.value.数量 }],
    }
    if (editingId.value) {
      await updateTransfer(editingId.value, payload)
      if (!asDraft) {
        await (editingStatus.value === '已驳回' ? resubmitTransfer(editingId.value) : submitTransfer(editingId.value))
      }
    } else {
      await purchaseAsset({ ...payload, draft: asDraft || undefined })
    }
    ElMessage.success(asDraft && editingStatus.value !== '已驳回' ? '已保存为草稿' : editingStatus.value === '已驳回' ? '已修改并重新提交' : '采购单已提交，待审批后入库')
    router.back()
  } catch (error) {
    ElMessage.error(handleApiError(error))
  } finally {
    submitting.value = false
  }
}

function goBack() {
  router.back()
}

onMounted(() => {
  fetchOptions()
  loadExisting()
})
</script>

<template>
  <div class="purchase-page">
    <!-- 头部 -->
    <div class="page-header">
      <button type="button" class="back-btn" aria-label="返回上一页" @click="goBack">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="15 18 9 12 15 6"/>
        </svg>
      </button>
      <h1>{{ editingId ? '编辑入库' : '提交入库' }}</h1>
      <span class="header-spacer"></span>
    </div>

    <!-- 表单 -->
    <div class="form-section">
      <div class="form-group">
        <label class="form-label" for="purchase-asset-code">资产编号 <span class="required">*</span></label>
        <input
          v-model="form.资产编号"
          id="purchase-asset-code"
          type="text"
          class="form-input"
          aria-required="true"
          placeholder="须在品目字典登记"
        />
      </div>

      <div class="form-group">
        <label class="form-label" for="purchase-asset-name">资产名称 <span class="required">*</span></label>
        <input
          v-model="form.资产名称"
          id="purchase-asset-name"
          type="text"
          class="form-input"
          aria-required="true"
          placeholder="请输入资产名称"
        />
      </div>

      <div class="form-group">
        <label class="form-label" for="purchase-asset-category">资产类目</label>
        <select id="purchase-asset-category" v-model="form.资产类目" class="form-select">
          <option value="">请选择类目</option>
          <option v-for="cat in categories" :key="cat.id" :value="cat.资产类目">
            {{ cat.资产类目 }}
          </option>
        </select>
      </div>

      <div class="form-group">
        <label class="form-label" for="purchase-item-category">物品分类</label>
        <input
          v-model="form.物品分类"
          id="purchase-item-category"
          type="text"
          class="form-input"
          placeholder="请输入物品分类"
        />
      </div>

      <div class="form-group">
        <label class="form-label" for="purchase-quantity">数量 <span class="required">*</span></label>
        <div class="qty-input-group">
          <button type="button" class="qty-btn" aria-label="减少数量" @click="form.数量 = Math.max(1, form.数量 - 1)">-</button>
          <input id="purchase-quantity" v-model.number="form.数量" type="number" class="form-input qty-input" min="1" aria-required="true" />
          <button type="button" class="qty-btn" aria-label="增加数量" @click="form.数量++">+</button>
        </div>
      </div>

      <div class="form-group">
        <label class="form-label" for="purchase-branch">所属分公司</label>
        <select id="purchase-branch" v-model="form.分公司" class="form-select">
          <option value="">请选择分公司</option>
          <option v-for="branch in branches" :key="branch.id" :value="branch.name">
            {{ branch.name }}
          </option>
        </select>
      </div>

      <div class="form-group">
        <label class="form-label" for="purchase-note">备注</label>
        <textarea
          v-model="form.备注"
          id="purchase-note"
          class="form-textarea"
          placeholder="请输入备注信息"
          rows="3"
        ></textarea>
      </div>
    </div>

    <!-- 提交按钮 -->
    <div class="submit-section">
      <div class="submit-actions">
        <button v-if="canSaveDraft" class="draft-btn" @click="handleSubmit(true)" :disabled="submitting || editingStatus === '已驳回'">保存草稿</button>
        <button v-if="canSubmitDocument" class="submit-btn" @click="handleSubmit(false)" :disabled="submitting">
          {{ submitting ? '提交中...' : editingStatus === '已驳回' ? '保存并重新提交' : '提交入库' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.purchase-page {
  min-height: 100vh;
  background: var(--color-bg-page);
  padding-bottom: calc(180px + env(safe-area-inset-bottom));
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-4);
  background: var(--color-bg-card);
  border-bottom: 1px solid var(--color-border);
  position: sticky;
  top: 0;
  z-index: 10;
}

.page-header h1 {
  font-size: 18px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin: 0;
}

.header-spacer {
  width: 36px;
}

.back-btn {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-elevated);
  border: none;
  border-radius: 50%;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.back-btn svg {
  width: 20px;
  height: 20px;
}

.form-section {
  padding: var(--space-4);
  padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom));
}

.form-group {
  margin-bottom: var(--space-4);
}

.form-label {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text-primary);
  margin-bottom: var(--space-2);
}

.required {
  color: var(--color-danger);
}

.form-input,
.form-select,
.form-textarea {
  width: 100%;
  height: 44px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-bg-card);
  font-size: 15px;
  color: var(--color-text-primary);
  box-sizing: border-box;
}

.form-input:focus,
.form-select:focus,
.form-textarea:focus {
  outline: none;
  border-color: var(--color-primary-500);
}

.form-select {
  appearance: none;
  -webkit-appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg width='12' height='8' viewBox='0 0 12 8' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M1 1L6 6L11 1' stroke='%23999' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  padding-right: 36px;
}

.form-textarea {
  height: auto;
  padding: var(--space-3);
  resize: vertical;
  line-height: 1.5;
}

.qty-input-group {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.qty-btn {
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-elevated);
  border: 1px solid var(--color-border);
  border-radius: 10px;
  font-size: 20px;
  font-weight: 500;
  color: var(--color-text-primary);
  cursor: pointer;
  flex-shrink: 0;
}

.qty-input {
  text-align: center;
  flex: 1;
}

.submit-section {
  position: fixed;
  bottom: calc(64px + env(safe-area-inset-bottom));
  left: 0;
  right: 0;
  padding: var(--space-4);
  padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom));
  background: var(--color-bg-card);
  border-top: 1px solid var(--color-border);
  max-width: 480px;
  width: 100%;
  box-sizing: border-box;
  margin: 0 auto;
}

.submit-btn {
  width: 100%;
  height: 48px;
  border: none;
  border-radius: 12px;
  background: var(--color-primary-500);
  color: white;
  font-size: 16px;
  font-weight: 500;
  cursor: pointer;
}

.submit-actions { display: flex; gap: var(--space-3); }
.draft-btn { flex: 1; min-width: 0; height: 48px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-bg-card); color: var(--color-text-primary); font-size: 15px; cursor: pointer; overflow-wrap: anywhere; }
.submit-btn { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.draft-btn:disabled { opacity: .5; }

.submit-btn:disabled {
  opacity: 0.5;
}
</style>
