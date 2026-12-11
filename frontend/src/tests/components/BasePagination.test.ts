import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import BasePagination from '@/components/BasePagination.vue'

const ElPaginationStub = {
  name: 'ElPagination',
  props: ['total', 'currentPage', 'pageSize', 'pageSizes', 'layout', 'background'],
  emits: ['current-change', 'size-change'],
  template: '<div class="el-pagination-stub" />',
}

function mountPagination(props: Record<string, unknown> = {}) {
  return mount(BasePagination, {
    props: { total: 120, currentPage: 1, ...props },
    global: { stubs: { ElPagination: ElPaginationStub } },
  })
}

describe('BasePagination 共享分页组件', () => {
  it('未显式传入 pageSize 时默认每页 50 条', () => {
    const wrapper = mountPagination()
    const el = wrapper.findComponent(ElPaginationStub)
    expect(el.props('pageSize')).toBe(50)
    expect(el.props('pageSizes')).toEqual([10, 20, 50, 100])
  })

  it('显式传入 pageSize 时以传入值为准', () => {
    const wrapper = mountPagination({ pageSize: 20 })
    expect(wrapper.findComponent(ElPaginationStub).props('pageSize')).toBe(20)
  })

  it('默认保留桌面分页布局及现有事件', () => {
    const wrapper = mountPagination({ currentPage: 2 })
    const desktop = wrapper.getComponent(ElPaginationStub)
    expect(desktop.props('layout')).toBe('total, sizes, prev, pager, next, jumper')
    desktop.vm.$emit('current-change', 3)
    desktop.vm.$emit('size-change', 20)
    expect(wrapper.emitted('change')).toEqual([[3, 50], [1, 20]])
  })

  it('紧凑模式保留页数及条数选择，并禁用首末页对应按钮', async () => {
    const wrapper = mountPagination({ compact: true })
    expect(wrapper.findComponent(ElPaginationStub).exists()).toBe(false)
    const previous = wrapper.get<HTMLButtonElement>('.compact-prev')
    const next = wrapper.get<HTMLButtonElement>('.compact-next')
    expect(previous.element.disabled).toBe(true)
    expect(next.element.disabled).toBe(false)
    expect(wrapper.get('[role="status"]').text()).toBe('第 1 页，共 3 页')
    const size = wrapper.get<HTMLSelectElement>('.compact-size select')
    expect([...size.element.options].map(option => option.value)).toEqual(['10', '20', '50', '100'])
    expect(size.element.value).toBe('50')

    await next.trigger('click')
    await wrapper.setProps({ currentPage: 3 })
    expect(previous.element.disabled).toBe(false)
    expect(next.element.disabled).toBe(true)
    await previous.trigger('click')
    await size.setValue('20')
    expect(wrapper.emitted('change')).toEqual([[2, 50], [2, 50], [1, 20]])

    await wrapper.setProps({ compact: false })
    expect(wrapper.find('.compact-pagination').exists()).toBe(false)
    expect(wrapper.findComponent(ElPaginationStub).exists()).toBe(true)
    expect(wrapper.emitted('change')).toHaveLength(3)
  })
})
