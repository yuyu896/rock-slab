<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useUserStore } from '@/store/user'
import { ElMessage, ElMessageBox } from 'element-plus'
import { getSystemAvatarSvg } from '@/utils/avatar'
import SidebarNav from '@/components/layout/SidebarNav.vue'
import UserPanel from '@/components/layout/UserPanel.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import { ROLE_LABELS } from '@/constants'

const router = useRouter()
const userStore = useUserStore()

const narrowViewport = window.matchMedia('(max-width: 768px)')
const isNarrow = ref(narrowViewport.matches)
const isCollapsed = ref(false)
const isDesktopCollapsed = computed(() => !isNarrow.value && isCollapsed.value)
const isMobileNavOpen = ref(false)
const mobileNav = ref<HTMLDialogElement | null>(null)
const mobileNavButton = ref<HTMLButtonElement | null>(null)
const collapseButton = ref<HTMLButtonElement | null>(null)
const showUserPanel = ref(false)
const userPanelRef = ref<InstanceType<typeof UserPanel> | null>(null)

const roleLabels: Record<string, string> = { ...ROLE_LABELS }

const userInfo = computed(() => ({
  name: userStore.profile?.name || '用户',
  phone: userStore.profile?.phone || '',
  role: userStore.profile?.role || 'staff',
  branch: userStore.profile?.branch || '',
  branchName: userStore.profile?.branchName || '',
  avatar: userStore.profile?.avatar || '',
  systemAvatar: userStore.profile?.systemAvatar || ''
}))

function toggleSidebar() {
  isCollapsed.value = !isCollapsed.value
}

function openMobileNav() {
  if (!isNarrow.value || !mobileNav.value || mobileNav.value.open) return
  mobileNav.value.showModal()
  isMobileNavOpen.value = true
}

function closeMobileNav() {
  if (!mobileNav.value?.open) return
  mobileNav.value.close()
  isMobileNavOpen.value = false
  nextTick(() => {
    const button = isNarrow.value ? mobileNavButton.value : collapseButton.value
    button?.focus({ preventScroll: true })
  })
}

function wrapMobileNavFocus(event: KeyboardEvent) {
  if (event.defaultPrevented) return
  const controls = mobileNav.value?.querySelectorAll<HTMLElement>(
    'a[href], button',
  )
  if (!controls) return

  const focusable = Array.from(controls).filter(control =>
    control.tabIndex >= 0 && !control.matches(':disabled') &&
    !control.closest('[inert]') && control.getClientRects().length > 0,
  )
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (event.shiftKey && first === document.activeElement) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && last === document.activeElement) {
    event.preventDefault()
    first?.focus()
  }
}

function handleViewportChange(event: MediaQueryListEvent) {
  isNarrow.value = event.matches
  closeMobileNav()
  closeUserPanel()
}

onMounted(() => narrowViewport.addEventListener('change', handleViewportChange))
onUnmounted(() => narrowViewport.removeEventListener('change', handleViewportChange))

watch(() => router.currentRoute.value.path, closeMobileNav)

function openUserPanel() {
  if (isDesktopCollapsed.value) return
  closeMobileNav()
  showUserPanel.value = true
  nextTick(() => {
    userPanelRef.value?.initPanel()
  })
}

function closeUserPanel() {
  showUserPanel.value = false
}

async function handleLogout() {
  try {
    await ElMessageBox.confirm('确定要退出登录吗？', '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    })
    await userStore.logout()
    ElMessage.success('已退出登录')
    router.push('/login')
  } catch {
    // 用户取消
  }
}
</script>

<template>
  <div class="layout" :class="{ collapsed: isDesktopCollapsed }">
    <dialog
      id="mobile-navigation"
      ref="mobileNav"
      class="mobile-navigation"
      aria-label="导航菜单"
      @cancel.prevent="closeMobileNav"
      @click.self="closeMobileNav"
      @keydown.tab="wrapMobileNavFocus"
    ></dialog>

    <Teleport defer to="#mobile-navigation" :disabled="!isNarrow">
      <aside class="sidebar">
        <div class="sidebar-header">
          <div class="logo">
            <BrandLogo :size="28" variant="mono" :hide-text="isDesktopCollapsed" />
          </div>
          <button
            v-if="isNarrow"
            type="button"
            class="collapse-btn mobile-close-btn"
            aria-label="关闭导航菜单"
            autofocus
            @click="closeMobileNav"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke-linecap="round" />
            </svg>
          </button>
          <button
            v-else
            ref="collapseButton"
            type="button"
            class="collapse-btn"
            :aria-label="isDesktopCollapsed ? '展开侧栏' : '收起侧栏'"
            @click="toggleSidebar"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M11 19l-7-7 7-7M18 19l-7-7 7-7" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
        </div>

        <SidebarNav :is-collapsed="isDesktopCollapsed" @navigate="closeMobileNav" />

        <div class="sidebar-footer">
          <button type="button" class="user-card" :disabled="isDesktopCollapsed" aria-label="个人中心" @click="openUserPanel">
            <span class="user-avatar" :class="{ 'has-avatar': !!userInfo.avatar || !!userInfo.systemAvatar }" aria-hidden="true">
              <img v-if="userInfo.avatar" :src="userInfo.avatar" class="avatar-img" alt="" />
              <span v-else-if="userInfo.systemAvatar" class="avatar-svg" v-html="getSystemAvatarSvg(userInfo.systemAvatar, 36)" />
              <span v-else class="avatar-initial">{{ userInfo.name.charAt(0) }}</span>
            </span>
            <transition name="fade">
              <span v-if="!isDesktopCollapsed" class="user-info">
                <span class="user-name">{{ userInfo.name }}</span>
                <span class="user-role">{{ roleLabels[userInfo.role] || userInfo.role }}</span>
              </span>
            </transition>
          </button>

          <Teleport to="body" :disabled="!isNarrow">
            <Transition name="panel">
              <UserPanel
                v-if="showUserPanel"
                ref="userPanelRef"
                :class="{ 'mobile-user-panel': isNarrow }"
                :user-info="userInfo"
                :role-labels="roleLabels"
                @close="closeUserPanel"
                @logout="handleLogout"
              />
            </Transition>
          </Teleport>
        </div>
      </aside>
    </Teleport>

    <div class="main">
      <header v-if="isNarrow" class="mobile-header">
        <button
          ref="mobileNavButton"
          type="button"
          class="mobile-nav-button"
          aria-label="打开导航菜单"
          aria-controls="mobile-navigation"
          :aria-expanded="isMobileNavOpen"
          @click="openMobileNav"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M4 6h16M4 12h16M4 18h16" stroke-linecap="round" />
          </svg>
        </button>
        <BrandLogo :size="28" variant="mono" :hide-text="false" />
      </header>
      <main class="content">
        <router-view />
      </main>
    </div>
  </div>
</template>

<style scoped>
.layout {
  display: flex;
  min-height: 100vh;
  background: var(--color-bg-page);
}

.sidebar {
  width: var(--sidebar-width);
  background: var(--color-bg-sidebar);
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  transition: width var(--transition-base);
  position: fixed;
  left: 0;
  top: 0;
  bottom: 0;
  z-index: 100;
}

.layout.collapsed .sidebar {
  width: var(--sidebar-collapsed-width);
}

.sidebar-header {
  height: var(--header-height);
  padding: 0 var(--space-4);
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--color-border);
}

.logo {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  color: rgba(255, 255, 255, 0.95);
}

.collapse-btn {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: rgba(255, 255, 255, 0.6);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--transition-fast);
}

.collapse-btn:hover {
  background: rgba(255, 255, 255, 0.15);
  color: rgba(255, 255, 255, 0.95);
}

.collapse-btn:focus-visible {
  outline: 2px solid var(--color-primary-500);
  outline-offset: 2px;
}

.layout.collapsed .collapse-btn svg {
  transform: rotate(180deg);
}

.collapse-btn svg {
  width: 18px;
  height: 18px;
  transition: transform var(--transition-base);
}

/* sidebar-footer */
.sidebar-footer {
  padding: var(--space-4);
  border-top: 1px solid var(--color-border);
  position: relative;
}

.user-card {
  display: flex;
  align-items: center;
  width: 100%;
  gap: var(--space-3);
  padding: var(--space-2);
  border-radius: 8px;
  text-align: left;
  cursor: pointer;
  transition: background var(--transition-fast);
}

.user-card:hover {
  background: rgba(255, 255, 255, 0.1);
}

.user-card:focus-visible {
  outline: 2px solid var(--color-primary-300);
}

.user-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--color-primary-400), var(--color-primary-600));
  color: white;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: var(--text-sm);
  flex-shrink: 0;
  cursor: pointer;
  overflow: hidden;
  position: relative;
  transition: box-shadow var(--transition-fast);
}

.user-avatar:hover {
  box-shadow: 0 0 0 2px var(--color-primary-200);
}

.user-avatar .avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.user-avatar .avatar-svg {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.user-avatar .avatar-initial {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.user-name {
  display: block;
  font-size: var(--text-sm);
  font-weight: 600;
  color: rgba(255, 255, 255, 0.95);
}

.user-role {
  display: block;
  font-size: var(--text-xs);
  color: rgba(255, 255, 255, 0.65);
}

/* 面板过渡动画 */
.panel-enter-active {
  transition: opacity 0.2s ease;
}
.panel-leave-active {
  transition: opacity 0.15s ease;
}
.panel-enter-from {
  opacity: 0;
}
.panel-leave-to {
  opacity: 0;
}

.main {
  flex: 1;
  min-width: 0;
  margin-left: var(--sidebar-width);
  display: flex;
  flex-direction: column;
  height: 100vh;
  transition: margin-left var(--transition-base);
}

.layout.collapsed .main {
  margin-left: var(--sidebar-collapsed-width);
}

.content {
  flex: 1;
  min-height: 0;
  padding: var(--space-6);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity var(--transition-fast);
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.mobile-navigation {
  position: fixed;
  inset: 0 auto 0 0;
  width: min(var(--sidebar-width), 100%);
  height: 100%;
  max-width: none;
  max-height: none;
  border: none;
  background: var(--color-bg-sidebar);
}

.mobile-navigation::backdrop {
  background: rgb(0 0 0 / 45%);
}

.mobile-navigation .sidebar {
  position: static;
  width: 100%;
  height: 100%;
  transition: none;
}

.mobile-user-panel :deep(.user-panel) {
  left: var(--space-4);
  max-width: calc(100vw - 2 * var(--space-4));
}

@media (max-width: 768px) {
  .layout {
    min-height: 100dvh;
  }

  .main,
  .layout.collapsed .main {
    margin-left: 0;
    height: 100dvh;
    transition: none;
  }

  .content {
    padding: var(--space-3);
  }

  .mobile-header {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    background: var(--color-bg-sidebar);
    color: var(--color-text-inverse);
  }

  .mobile-nav-button,
  .mobile-close-btn {
    width: 44px;
    height: 44px;
  }

  .mobile-nav-button {
    display: grid;
    place-items: center;
    border-radius: 6px;
    color: var(--color-text-inverse);
  }

  .mobile-nav-button svg {
    width: 24px;
    height: 24px;
  }

  .mobile-nav-button:focus-visible,
  .mobile-close-btn:focus-visible {
    outline: 2px solid var(--color-primary-300);
  }
}
</style>
