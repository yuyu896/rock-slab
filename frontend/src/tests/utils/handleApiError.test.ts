import { describe, it, expect } from 'vitest'
import { AxiosError } from 'axios'
import { handleApiError } from '@/utils/request'

function makeErr(status: number, data: unknown): AxiosError {
  return new AxiosError(
    'err', String(status), undefined, undefined,
    { status, statusText: '', data, headers: {}, config: {} as any } as any,
  )
}

describe('handleApiError', () => {
  it('非 JSON（HTML 错误页）响应返回可读提示，不逐字符乱码', () => {
    const msg = handleApiError(makeErr(500, '<html><body>Server Error</body></html>'))
    expect(msg).toBe('服务器错误（HTTP 500），请稍后重试或联系管理员')
    expect(msg).not.toContain('<')
  })

  it('DRF 字段错误正常提取（不回归）', () => {
    const msg = handleApiError(makeErr(400, { code: ['分公司编码 SH001 已存在'] }))
    expect(msg).toBe('code: 分公司编码 SH001 已存在')
  })

  it('detail 字段直接返回', () => {
    const msg = handleApiError(makeErr(403, { detail: '无权操作' }))
    expect(msg).toBe('无权操作')
  })

  it('网络断开时提示刷新确认提交状态后重试', () => {
    const error = new AxiosError('Network Error', 'ERR_NETWORK')
    expect(handleApiError(error)).toBe('网络连接失败，提交结果可能未确认，请检查网络并刷新确认后再重试')
  })

  it('请求超时时提示提交结果尚未确认', () => {
    const error = new AxiosError('timeout', 'ECONNABORTED')
    expect(handleApiError(error)).toBe('请求超时，提交结果可能未确认，请刷新确认后再重试')
  })
})
