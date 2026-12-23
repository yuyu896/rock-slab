import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// Mock the API module
vi.mock('@/api/auth', () => ({
  login: vi.fn(),
  logout: vi.fn(),
  getProfile: vi.fn(),
}))

// login() 内部会拉取权限摘要，需一并 mock 以免真实 axios 请求污染测试状态
vi.mock('@/api/permissions', () => ({
  getMyPermissions: vi.fn().mockResolvedValue({ data: {
    operations: ['view_dashboard', 'view_recovery_ledger'],
    operation_prerequisites: {
      edit_inventory: ['view_inventory'],
    },
    pageOperations: {
      dashboard: ['view_dashboard'],
      recovery: ['view_recovery'],
      recovery_ledger: ['view_recovery_ledger'],
    },
  } }),
}))

import { useUserStore } from '@/store/user'
import * as authApi from '@/api/auth'

describe('User Store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.clearAllMocks()
  })

  describe('login', () => {
    it('stores token and sets profile on successful login', async () => {
      const mockUser = { id: '1', phone: '13900000000', name: 'Test', role: 'admin', status: 'active' }
      vi.mocked(authApi.login).mockResolvedValue({
        data: { token: 'test-token-123', user: mockUser },
      } as any)

      const store = useUserStore()
      await store.login('13900000000', 'test123456', 'mobile')

      expect(authApi.login).toHaveBeenCalledWith({
        phone: '13900000000',
        password: 'test123456',
        client_type: 'mobile',
        confirm_replace: false,
      })
      expect(localStorage.getItem('rock_slab_token')).toBe('test-token-123')
      expect(store.profile).toEqual(mockUser)
      expect(store.isLoggedIn).toBe(true)
    })

    it('clears state on login failure', async () => {
      vi.mocked(authApi.login).mockRejectedValue(new Error('Invalid credentials'))

      const store = useUserStore()
      await expect(store.login('13900000000', 'wrong', 'desktop')).rejects.toThrow()

      expect(localStorage.getItem('rock_slab_token')).toBeNull()
      expect(store.profile).toBeNull()
      expect(store.isLoggedIn).toBe(false)
    })
  })

  describe('logout', () => {
    it('clears token and profile on logout', async () => {
      localStorage.setItem('rock_slab_token', 'test-token')
      vi.mocked(authApi.logout).mockResolvedValue({} as any)

      const store = useUserStore()
      store.profile = { id: '1', phone: '13900000000', name: 'Test', role: 'admin', status: 'active' } as any

      await store.logout()

      expect(localStorage.getItem('rock_slab_token')).toBeNull()
      expect(store.profile).toBeNull()
    })

    it('clears state even if API call fails', async () => {
      localStorage.setItem('rock_slab_token', 'test-token')
      vi.mocked(authApi.logout).mockRejectedValue(new Error('Network error'))

      const store = useUserStore()
      // logout has try/finally so state clears even on error, but error propagates
      await expect(store.logout()).rejects.toThrow('Network error')

      expect(localStorage.getItem('rock_slab_token')).toBeNull()
    })
  })

  describe('role checks', () => {
    it('hasRole returns true for matching role', () => {
      const store = useUserStore()
      store.profile = { role: 'admin' } as any
      expect(store.hasRole('admin')).toBe(true)
      expect(store.hasRole('staff')).toBe(false)
    })

    it('hasRole returns false when no profile', () => {
      const store = useUserStore()
      expect(store.hasRole('admin')).toBe(false)
    })
  })

  it('uses page relationships supplied by the permission directory', async () => {
    const store = useUserStore()
    store.profile = { role: 'manager' } as any
    await store.fetchMyPermissions()

    expect(store.canAccessPage('dashboard')).toBe(true)
    expect(store.canAccessPage('recovery')).toBe(false)
    expect(store.canAccessPage('recovery_ledger')).toBe(true)
    expect(store.canAccessPage('unknown_page')).toBe(false)
  })

  it('uses operation prerequisites supplied by the permission directory', async () => {
    const store = useUserStore()
    store.profile = { role: 'manager' } as any
    store.operations = ['edit_inventory']
    await store.fetchMyPermissions()

    expect(store.can('edit_inventory')).toBe(false)
    store.operations = ['edit_inventory', 'view_inventory']
    expect(store.can('edit_inventory')).toBe(true)
  })
})
