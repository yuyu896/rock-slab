import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/mobile/scan', query: {}, params: { id: 'transfer-1' } }),
  useRouter: () => ({ back: vi.fn(), push: vi.fn() }),
}))
vi.mock('element-plus', () => ({ ElMessage: { error: vi.fn(), warning: vi.fn(), success: vi.fn() } }))
vi.mock('@/store/user', () => ({
  useUserStore: () => ({ profile: { branch: 'branch-1' }, can: () => true, canAccessPage: () => true }),
}))
vi.mock('@/utils/permissionGroups', () => ({
  canManageTransfer: () => true,
  TRANSFER_PERMISSION_OPERATIONS: { transfer: { approve: 'approve_internal_transfer' } },
}))
vi.mock('@/api/transfers', () => ({
  getTransfer: vi.fn(), purchaseAsset: vi.fn(), assignAsset: vi.fn(), transferAsset: vi.fn(),
  resubmitTransfer: vi.fn(), submitTransfer: vi.fn(), updateTransfer: vi.fn(),
}))
vi.mock('@/api/categories', () => ({ getCategories: vi.fn().mockResolvedValue({ data: [] }), lookupCategoryByCode: vi.fn() }))
vi.mock('@/api/branches', () => ({ getBranches: vi.fn().mockResolvedValue({ data: [] }) }))
vi.mock('@/store/notification', () => ({ useNotificationStore: () => ({ unreadCount: 0, fetchUnreadCount: vi.fn() }) }))
vi.mock('@/api/auth', () => ({ updatePassword: vi.fn() }))
vi.mock('@/utils/request', () => ({ TOKEN_KEY: 'test-token', handleApiError: vi.fn() }))

import { getTransfer } from '@/api/transfers'
import MobilePurchase from '@/views/mobile/MobilePurchase.vue'
import MobileTransfer from '@/views/mobile/MobileTransfer.vue'
import MobileAssign from '@/views/mobile/MobileAssign.vue'
import ApprovalDetail from '@/views/mobile/ApprovalDetail.vue'
import MobileProfile from '@/views/mobile/Profile.vue'
import MobileLayout from '@/layouts/MobileLayout.vue'

describe('mobile transaction form labels', () => {
  it.each([
    ['purchase', MobilePurchase],
    ['transfer', MobileTransfer],
    ['assignment', MobileAssign],
  ])('%s labels point to their controls and required inputs are exposed', async (_name, Component) => {
    const wrapper = mount(Component, { attachTo: document.body })
    await flushPromises()

    const labels = wrapper.findAll('label[for]')
    expect(labels.length).toBeGreaterThan(0)
    for (const label of labels) {
      const control = document.getElementById(label.attributes('for')!)
      expect(control).not.toBeNull()
      expect(['INPUT', 'SELECT', 'TEXTAREA']).toContain(control?.tagName)
      expect((label.element as HTMLLabelElement).control).toBe(control)
      expect((control as HTMLInputElement).labels).toContain(label.element)
    }
    const requiredControls = wrapper.findAll('[aria-required="true"]')
    expect(requiredControls.length).toBeGreaterThan(0)
    for (const control of requiredControls) {
      expect((control.element as HTMLInputElement).labels?.length).toBeGreaterThan(0)
    }
    wrapper.unmount()
  })
})

describe('mobile approval and password accessibility', () => {
  it('labels the rejection textarea and exposes it after the reject action starts', async () => {
    vi.mocked(getTransfer).mockResolvedValue({
      data: {
        id: 'transfer-1',
        单据编号: 'TR-1',
        调拨日期: '2026-12-01',
        审批状态: '待审批',
        创建人: '测试员工',
        actionType: 'transfer',
        lines: [{ id: 'line-1', itemName: '测试资产', itemCode: 'A-1', 数量: 1 }],
      },
    } as Awaited<ReturnType<typeof getTransfer>>)
    const wrapper = mount(ApprovalDetail, { attachTo: document.body })
    await flushPromises()

    await wrapper.find('.reject-btn').trigger('click')
    const label = wrapper.get('label[for="mobile-reject-reason"]')
    const textarea = wrapper.get('#mobile-reject-reason')
    expect((textarea.element as HTMLTextAreaElement).labels).toContain(label.element)
    expect(textarea.attributes('aria-required')).toBe('true')
    expect((label.element as HTMLLabelElement).control).toBe(textarea.element)
    wrapper.unmount()
  })

  it('moves focus into the password dialog, contains Tab, and restores focus on Escape', async () => {
    const wrapper = mount(MobileProfile, { attachTo: document.body })
    const trigger = wrapper.get('.change-password-btn').element as HTMLButtonElement
    trigger.focus()
    await wrapper.find('.change-password-btn').trigger('click')
    await flushPromises()

    const dialog = wrapper.get('[role="dialog"][aria-modal="true"]')
    expect(dialog.attributes('aria-labelledby')).toBe('mobile-password-dialog-title')
    expect(document.activeElement).toBe(wrapper.get('#mobile-old-password').element)
    const first = wrapper.get('.dialog-close').element as HTMLButtonElement
    const last = wrapper.get('.btn-confirm').element as HTMLButtonElement
    last.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(document.activeElement).toBe(first)
    first.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))
    expect(document.activeElement).toBe(last)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger)
    wrapper.unmount()
  })
})

describe('mobile layout navigation', () => {
  it('names the navigation landmark and marks the current tab', () => {
    const wrapper = mount(MobileLayout, {
      attachTo: document.body,
      global: { stubs: { RouterView: true } },
    })
    const nav = wrapper.get('nav[aria-label="移动端主导航"]')
    expect(nav.findAll('button[aria-label]').length).toBeGreaterThan(0)
    expect(nav.findAll('button[aria-current="page"]')).toHaveLength(1)
    wrapper.unmount()
  })
})
