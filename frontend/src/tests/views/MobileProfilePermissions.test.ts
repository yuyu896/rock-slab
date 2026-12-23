import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({
  isAdmin: false,
  permissions: [] as string[],
  push: vi.fn(),
  replace: vi.fn(),
  logout: vi.fn(),
  unreadCount: 0,
  fetchUnreadCount: vi.fn(),
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: state.push, replace: state.replace }) }))
vi.mock('@/store/user', () => ({
  useUserStore: () => ({
    isAdmin: state.isAdmin,
    profile: { name: '测试员工', phone: '13800000000', role: 'staff' },
    can: (code: string) => state.isAdmin || state.permissions.includes(code),
    logout: state.logout,
    canAccessPage: (page: string) => state.isAdmin || ({
      mobile_assets: ['view_asset_ledger'],
      mobile_my_documents: ['create_purchase', 'create_assignment'],
      mobile_approvals: ['approve_recovery', 'review_inventory'],
      mobile_inventory: ['view_inventory', 'manage_inventory', 'review_inventory'],
      mobile_notifications: ['view_notifications', 'view_approval_reports'],
    }[page] || []).some(code => state.permissions.includes(code)),
  }),
}))
vi.mock('@/store/notification', () => ({
  useNotificationStore: () => ({ unreadCount: state.unreadCount, fetchUnreadCount: state.fetchUnreadCount }),
}))
vi.mock('@/api/auth', () => ({ updatePassword: vi.fn() }))
vi.mock('@/utils/request', () => ({ TOKEN_KEY: 'test-token', handleApiError: vi.fn() }))
vi.mock('element-plus', () => ({
  ElMessageBox: { confirm: vi.fn() },
  ElMessage: { error: vi.fn(), success: vi.fn() },
}))
vi.mock('element-plus/es/components/message-box/index.mjs', () => ({
  ElMessageBox: { confirm: vi.fn() },
}))
vi.mock('element-plus/es/components/message/index.mjs', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn() },
}))

import MobileProfile from '@/views/mobile/Profile.vue'
import { ElMessageBox } from 'element-plus/es/components/message-box/index.mjs'
import { updatePassword } from '@/api/auth'

describe('MobileProfile permission visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.isAdmin = false
    state.permissions = []
    state.unreadCount = 0
  })

  it('没有资产台账查看权限时隐藏资产查询入口', async () => {
    const wrapper = mount(MobileProfile)
    await flushPromises()

    expect(wrapper.findAll('.menu-item').some(item => item.text().includes('资产查询'))).toBe(false)
    wrapper.unmount()
  })

  it('有资产台账查看权限时显示入口并导航到已注册页面', async () => {
    state.permissions = ['view_asset_ledger']
    const wrapper = mount(MobileProfile)
    await flushPromises()

    const assets = wrapper.findAll('.menu-item').find(item => item.text().includes('资产查询'))
    expect(assets).toBeDefined()
    await assets!.trigger('click')
    expect(state.push).toHaveBeenCalledWith('/mobile/assets')
    wrapper.unmount()
  })

  it('只有审批报告权限时仍显示消息中心入口且不请求普通通知未读数', async () => {
    state.permissions = ['view_approval_reports']
    const wrapper = mount(MobileProfile)
    await flushPromises()

    const notifications = wrapper.findAll('.menu-item').find(item => item.text().includes('审批报告'))
    expect(notifications).toBeDefined()
    await notifications!.trigger('click')
    expect(state.push).toHaveBeenCalledWith('/mobile/notifications')
    expect(state.fetchUnreadCount).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each(['import_inventory', 'rescan_inventory', 'view_inventory_report'])(
    '仅有 %s 时不显示移动端盘点入口', async (permission) => {
      state.permissions = [permission]
      const wrapper = mount(MobileProfile)
      await flushPromises()

      expect(wrapper.findAll('.menu-item').some(item => item.text().includes('盘点任务'))).toBe(false)
      wrapper.unmount()
    },
  )

  it('password dialog associates labels, traps keyboard focus, closes on Escape, and restores focus', async () => {
    const wrapper = mount(MobileProfile, { attachTo: document.body })
    await wrapper.find('.change-password-btn').trigger('click')
    await flushPromises()

    const dialog = wrapper.find('[role="dialog"][aria-modal="true"]')
    expect(dialog.exists()).toBe(true)
    for (const label of dialog.findAll('label[for]')) {
      expect(dialog.find(`#${label.attributes('for')}`).exists()).toBe(true)
    }

    const input = dialog.find('#mobile-old-password').element as HTMLInputElement
    const first = dialog.find('.dialog-close').element as HTMLButtonElement
    const last = dialog.find('.btn-confirm').element as HTMLButtonElement
    expect(document.activeElement).toBe(input)
    first.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))
    expect(document.activeElement).toBe(last)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.find('.change-password-btn').element)
    wrapper.unmount()
  })

  it('退出移动端后带回移动端登录目标', async () => {
    state.logout.mockResolvedValue(undefined)
    vi.mocked(ElMessageBox.confirm).mockResolvedValue('confirm' as any)
    const wrapper = mount(MobileProfile)

    await wrapper.find('.logout-btn').trigger('click')
    await flushPromises()

    expect(state.logout).toHaveBeenCalledOnce()
    expect(state.replace).toHaveBeenCalledWith({
      path: '/login',
      query: { redirect: '/mobile/profile' },
    })
    wrapper.unmount()
  })

  it('修改密码后同步当前移动端新令牌及过期时间', async () => {
    vi.mocked(updatePassword).mockResolvedValue({
      data: {
        detail: '密码修改成功',
        token: 'rotated-mobile-token',
        expiresAt: '2027-01-02T00:00:00Z',
        clientType: 'mobile',
      },
    } as any)
    localStorage.setItem('rock_slab_token_expires_at', '2026-12-25T00:00:00Z')
    const wrapper = mount(MobileProfile)
    await wrapper.find('.change-password-btn').trigger('click')
    await wrapper.find('#mobile-old-password').setValue('oldpassword123')
    await wrapper.find('#mobile-new-password').setValue('newpassword123')
    await wrapper.find('#mobile-confirm-password').setValue('newpassword123')
    await wrapper.find('.btn-confirm').trigger('click')
    await flushPromises()

    expect(updatePassword).toHaveBeenCalledOnce()
    expect(localStorage.getItem('test-token')).toBe('rotated-mobile-token')
    expect(localStorage.getItem('rock_slab_token_expires_at')).toBe('2027-01-02T00:00:00Z')
    wrapper.unmount()
  })
})
