<script setup lang="ts">
import { computed, ref, onMounted, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { getInventoryTasks } from '@/api/inventories'
import { getFixedAssets } from '@/api/assets'
import { useUserStore } from '@/store/user'

interface NavItem {
  icon: string
  label: string
  path: string
  badge?: number
  permissionPage?: string
  operation?: string
  operationAny?: string[]
  children?: NavItem[]
}

const props = defineProps<{
  isCollapsed: boolean
}>()
const emit = defineEmits<{ navigate: [] }>()

const route = useRoute()
const userStore = useUserStore()

const activeMenu = computed(() => route.path)
const expandedMenus = ref(new Set<string>())

watch(() => props.isCollapsed, (collapsed) => {
  if (collapsed) expandedMenus.value = new Set()
})
const inventoryCount = ref(0)
const pendingSerialCount = ref(0)

onMounted(async () => {
  if (hasPermission('view_inventory')) {
    try {
      const res = await getInventoryTasks({ status: 'pending,in_progress', pageSize: 1 })
      inventoryCount.value = res.data?.count || 0
    } catch {
      inventoryCount.value = 0
    }
  }
  if (hasPermission('view_instances')) {
    try {
      const res = await getFixedAssets({ pending_serial: '1', pageSize: 1 })
      pendingSerialCount.value = res.data?.count || 0
    } catch {
      pendingSerialCount.value = 0
    }
  }
})

function hasPermission(code: string) {
  return userStore.isAdmin || userStore.can?.(code) === true
}

function canSeeItem(item: NavItem) {
  if (item.permissionPage && !userStore.canAccessPage(item.permissionPage)) return false
  if (item.operation && !hasPermission(item.operation)) return false
  if (item.operationAny?.length && !item.operationAny.some(hasPermission)) return false
  return true
}

const navItems = computed<NavItem[]>(() => {
  const items: NavItem[] = [
    { icon: 'dashboard', label: '工作台', path: '/dashboard', permissionPage: 'dashboard' },
    { icon: 'chart', label: '统计报表', path: '/reports', permissionPage: 'reports' },
    {
      icon: 'category', label: '品目', path: '/categories', children: [
        { icon: '', label: '品目列表', path: '/categories', operation: 'view_categories' },
      ],
    },
    {
      icon: 'box', label: '库存', path: '/inventory-group', children: [
        { icon: '', label: '资产台账', path: '/assets/summary', permissionPage: 'asset_ledger' },
        {
          icon: '', label: '实例档案', path: '/fixed-assets', permissionPage: 'instances',
          ...(pendingSerialCount.value > 0 ? { badge: pendingSerialCount.value } : {}),
        },
      ],
    },
    {
      icon: 'transfer', label: '资产流转', path: '/transfers', children: [
        { icon: '', label: '采购入库', path: '/transfers/purchase', permissionPage: 'purchase' },
        { icon: '', label: '领用出库', path: '/transfers/assign', permissionPage: 'assignment' },
        { icon: '', label: '调拨', path: '/transfers/transfer', permissionPage: 'transfer' },
      ],
    },
    {
      icon: 'recovery', label: '回收', path: '/transfers/recovery', children: [
        { icon: '', label: '回收单', path: '/transfers/recovery', permissionPage: 'recovery' },
        { icon: '', label: '物资处置台账', path: '/transfers/recovery/ledger', permissionPage: 'recovery_ledger' },
      ],
    },
    { icon: 'scan', label: '资产盘点', path: '/inventory', permissionPage: 'inventory', ...(inventoryCount.value > 0 ? { badge: inventoryCount.value } : {}) },
    {
      icon: 'reconcile', label: '对账', path: '/reconciliation', children: [
        { icon: '', label: '供应商订单', path: '/reconciliation/orders', permissionPage: 'reconciliation' },
        { icon: '', label: '序列号差异', path: '/reconciliation/differences', permissionPage: 'reconciliation' },
        { icon: '', label: '待付金额', path: '/reconciliation/payment', permissionPage: 'reconciliation' },
      ],
    },
    {
      icon: 'organization', label: '组织架构', path: '/organization', children: [
        { icon: '', label: '员工与组织', path: '/organization', permissionPage: 'personnel' },
        { icon: '', label: '部门字典', path: '/departments', operation: 'view_departments' },
        { icon: '', label: '供应商字典', path: '/suppliers', operation: 'view_suppliers' },
      ],
    },
    ...(userStore.isAdmin ? [{ icon: 'category', label: '权限分配', path: '/admin/permissions' }] : []),
    { icon: 'category', label: '权限矩阵', path: '/admin/permission-matrix', permissionPage: 'permission_matrix' },
    ...(userStore.isAdmin ? [{ icon: 'category', label: '审计日志', path: '/audit' }] : []),
  ]

  return items.flatMap(item => {
    if (item.children) {
      const children = item.children.filter(canSeeItem)
      return children.length ? [{ ...item, children }] : []
    }
    return canSeeItem(item) ? [item] : []
  })
})

function notifyNavigation(event: MouseEvent) {
  if (event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
    emit('navigate')
  }
}

/** 全部导航叶子路径（判断本路径是否被更深的兄弟导航项承接） */
const navLeafPaths = computed(() => {
  const paths: string[] = []
  for (const item of navItems.value) {
    if (item.path) paths.push(item.path)
    for (const child of item.children || []) paths.push(child.path)
  }
  return paths
})

const isActive = (path: string) => {
  if (activeMenu.value === path) return true
  // 前缀匹配仅当无更深导航项承接（如物资处置台账是回收单子路径时，回收单不随台账亮）
  const hasDeeperNav = navLeafPaths.value.some(p => p !== path && p.startsWith(path + '/'))
  if (hasDeeperNav) return false
  return activeMenu.value.startsWith(path + '/')
}

const isChildActive = (item: NavItem) => {
  if (!item.children) return false
  return item.children.some(child => activeMenu.value === child.path || activeMenu.value.startsWith(child.path + '/'))
}

const toggleDropdown = (path: string) => {
  const next = new Set(expandedMenus.value)
  if (next.has(path)) {
    next.delete(path)
  } else {
    next.add(path)
  }
  expandedMenus.value = next
}

const getIcon = (name: string) => {
  const icons: Record<string, string> = {
    dashboard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>`,
    category: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h16"/></svg>`,
    box: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>`,
    scan: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/></svg>`,
    organization: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    chart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`,
    transfer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
    reconcile: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15l2 2 4-4"/></svg>`
  }
  return icons[name] || icons.dashboard
}
</script>

<template>
  <nav class="sidebar-nav" aria-label="主导航">
    <ul class="nav-list">
      <li v-for="item in navItems" :key="item.path" class="nav-item">
        <RouterLink
          v-if="!item.children"
          class="nav-link"
          :class="{ active: isActive(item.path) }"
          :to="item.path"
          :aria-label="isCollapsed ? item.label : undefined"
          @click="notifyNavigation"
        >
          <span class="nav-icon" aria-hidden="true" v-html="getIcon(item.icon)" />
          <transition name="fade">
            <span v-if="!isCollapsed" class="nav-label">{{ item.label }}</span>
          </transition>
          <span v-if="item.badge && !isCollapsed" class="nav-badge">{{ item.badge }}</span>
        </RouterLink>

        <template v-else>
          <button
            type="button"
            class="nav-link nav-group-toggle"
            :class="{ active: isActive(item.path) || isChildActive(item) }"
            :aria-expanded="!isCollapsed && expandedMenus.has(item.path)"
            :aria-label="isCollapsed ? item.label : undefined"
            @click="toggleDropdown(item.path)"
          >
            <span class="nav-icon" aria-hidden="true" v-html="getIcon(item.icon)" />
            <transition name="fade">
              <span v-if="!isCollapsed" class="nav-label">{{ item.label }}</span>
            </transition>
            <svg v-if="!isCollapsed" class="nav-arrow" :class="{ rotated: expandedMenus.has(item.path) }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M9 18l6-6-6-6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <div
            v-if="!isCollapsed"
            class="nav-submenu"
            :class="{ expanded: expandedMenus.has(item.path) }"
            :inert="!expandedMenus.has(item.path)"
          >
            <RouterLink
              v-for="child in item.children"
              :key="child.path"
              class="nav-submenu-item"
              :class="{ active: isActive(child.path) }"
              :to="child.path"
              @click="notifyNavigation"
            >
              {{ child.label }}
              <span v-if="child.badge" class="nav-badge">{{ child.badge }}</span>
            </RouterLink>
          </div>
        </template>
      </li>
    </ul>
  </nav>
</template>

<style scoped>
.sidebar-nav {
  flex: 1;
  padding: var(--space-4) var(--space-3);
  overflow-y: auto;
}

.nav-list {
  list-style: none;
  padding: 0;
  margin: 0;
}

.nav-item {
  margin-bottom: var(--space-1);
}

.nav-link {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-3);
  border-radius: 8px;
  color: rgba(255, 255, 255, 0.85);
  text-decoration: none;
  cursor: pointer;
  transition: all var(--transition-fast);
}

.nav-link:hover {
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 1);
}

.nav-link:focus-visible,
.nav-submenu-item:focus-visible {
  outline: 2px solid var(--color-primary-300);
  outline-offset: -2px;
}

.nav-group-toggle {
  width: 100%;
  text-align: left;
}

.nav-link.active {
  background: rgba(255, 255, 255, 0.15);
  color: rgba(255, 255, 255, 1);
}

.nav-icon {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.nav-icon :deep(svg) {
  width: 100%;
  height: 100%;
}

.nav-label {
  flex: 1;
  font-size: var(--text-sm);
  font-weight: 500;
  white-space: nowrap;
}

.nav-badge {
  background: var(--color-danger);
  color: white;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 10px;
  min-width: 18px;
  text-align: center;
  margin-left: var(--space-2);
}

.nav-arrow {
  width: 16px;
  height: 16px;
  margin-left: auto;
  transition: transform var(--transition-fast);
}

.nav-arrow.rotated {
  transform: rotate(90deg);
}

/* 内联折叠子菜单 */
.nav-submenu {
  max-height: 0;
  overflow: hidden;
  transition: max-height 0.2s ease;
}

.nav-submenu.expanded {
  max-height: 400px;
}

.nav-submenu-item {
  display: block;
  padding: var(--space-2) var(--space-3) var(--space-2) var(--space-10);
  font-size: var(--text-sm);
  color: rgba(255, 255, 255, 0.7);
  text-decoration: none;
  border-radius: 6px;
  cursor: pointer;
  transition: all var(--transition-fast);
}

.nav-submenu-item:hover {
  color: rgba(255, 255, 255, 1);
  background: rgba(255, 255, 255, 0.1);
}

.nav-submenu-item.active {
  color: rgba(255, 255, 255, 1);
  background: rgba(255, 255, 255, 0.15);
  font-weight: 500;
}

@media (max-width: 768px) {
  .nav-link {
    min-height: 44px;
    padding: var(--space-3) var(--space-4);
  }

  .nav-submenu-item {
    display: flex;
    align-items: center;
    min-height: 44px;
  }
}
</style>
