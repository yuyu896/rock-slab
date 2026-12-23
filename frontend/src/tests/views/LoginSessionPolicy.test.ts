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

import Login from '@/views/Login.vue'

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

  it('同端登录直接替换旧会话并保留目标路径', async () => {
    state.login.mockResolvedValue(undefined)

    const wrapper = await submitLogin('/mobile/profile')

    expect(state.login).toHaveBeenCalledOnce()
    expect(state.login).toHaveBeenCalledWith('13900000000', 'test123456', 'mobile')
    expect(state.push).toHaveBeenCalledWith('/mobile/profile')
    wrapper.unmount()
  })
  it('同端登录失败时显示错误并保持登录页', async () => {
    state.login.mockRejectedValueOnce({ response: { data: { detail: '网络错误' } } })

    const wrapper = await submitLogin('/mobile/inventory')

    expect(state.login).toHaveBeenCalledOnce()
    expect(state.push).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('网络错误')
    wrapper.unmount()
  })
})
