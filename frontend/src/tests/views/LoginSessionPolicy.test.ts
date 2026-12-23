import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const state = vi.hoisted(() => ({
  query: {} as Record<string, unknown>,
  push: vi.fn(),
  login: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: state.query }),
  useRouter: () => ({ push: state.push }),
}))
vi.mock('@/store/user', () => ({ useUserStore: () => ({ login: state.login }) }))
vi.mock('@/utils/request', () => ({
  TOKEN_KEY: 'rock_slab_token',
  handleApiError: (error: unknown) => {
    const detail = (error as { response?: { data?: { detail?: string } } })?.response?.data?.detail
    return detail || '账号或密码错误，请重新输入'
  },
}))
vi.mock('@/components/BrandLogo.vue', () => ({ default: { template: '<div />' } }))
vi.mock('element-plus', () => ({ ElMessageBox: { confirm: vi.fn() } }))

import Login from '@/views/Login.vue'
import { ElMessageBox } from 'element-plus'

async function submitLogin(redirect?: string) {
  state.query = redirect ? { redirect } : {}
  const wrapper = mount(Login)
  await wrapper.find('#login-phone').setValue('13900000000')
  await wrapper.find('#login-password').setValue('test123456')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  return wrapper
}

describe('登录客户端会话策略', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.query = {}
    localStorage.clear()
    sessionStorage.clear()
  })

  it('从移动端目标路由进入登录时传递 mobile 并保留目标路由', async () => {
    state.login.mockResolvedValue(undefined)

    const wrapper = await submitLogin('/mobile/inventory')

    expect(state.login).toHaveBeenCalledWith('13900000000', 'test123456', 'mobile')
    expect(state.push).toHaveBeenCalledWith('/mobile/inventory')
    wrapper.unmount()
  })

  it('没有移动端目标时默认使用 desktop 类型', async () => {
    state.login.mockResolvedValue(undefined)

    const wrapper = await submitLogin()

    expect(state.login).toHaveBeenCalledWith('13900000000', 'test123456', 'desktop')
    expect(state.push).toHaveBeenCalledWith('/dashboard')
    wrapper.unmount()
  })

  it('同类型会话替换需确认后重试登录', async () => {
    state.login
      .mockRejectedValueOnce({
        response: {
          status: 409,
          data: { code: 'SESSION_REPLACEMENT_REQUIRED', detail: '已有移动端会话' },
        },
      })
      .mockResolvedValueOnce(undefined)
    vi.mocked(ElMessageBox.confirm).mockResolvedValue('confirm' as any)

    const wrapper = await submitLogin('/mobile/profile')

    expect(ElMessageBox.confirm).toHaveBeenCalledWith(
      expect.stringContaining('原移动端会话退出'),
      '确认替换同端会话',
      expect.objectContaining({ confirmButtonText: '继续登录' }),
    )
    expect(state.login.mock.calls).toEqual([
      ['13900000000', 'test123456', 'mobile'],
      ['13900000000', 'test123456', 'mobile', true],
    ])
    expect(state.push).toHaveBeenCalledWith('/mobile/profile')
    wrapper.unmount()
  })

  it('取消替换时不重试登录也不离开登录页', async () => {
    localStorage.setItem('rock_slab_token', 'still-valid-old-session')
    localStorage.setItem('rock_slab_token_expires_at', '2027-01-01T00:00:00Z')
    state.login.mockRejectedValueOnce({
      response: {
        status: 409,
        data: { code: 'SESSION_REPLACEMENT_REQUIRED', detail: '已有移动端会话' },
      },
    })
    vi.mocked(ElMessageBox.confirm).mockRejectedValue('cancel')

    const wrapper = await submitLogin('/mobile/inventory')

    expect(state.login).toHaveBeenCalledTimes(1)
    expect(state.push).not.toHaveBeenCalled()
    expect(localStorage.getItem('rock_slab_token')).toBe('still-valid-old-session')
    expect(localStorage.getItem('rock_slab_token_expires_at')).toBe('2027-01-01T00:00:00Z')
    wrapper.unmount()
  })
})
