import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import jsQR from 'jsqr'

vi.mock('jsqr', () => ({ default: vi.fn() }))

import { shouldAcceptCode, useBarcodeScanner } from '@/composables/useBarcodeScanner'

describe('shouldAcceptCode 同码冷却', () => {
  it('同码在冷却窗口内拒绝', () => {
    expect(shouldAcceptCode('A-1', 'A-1', 1000, 1500, 1000)).toBe(false)
  })

  it('同码超出冷却窗口放行', () => {
    expect(shouldAcceptCode('A-1', 'A-1', 1000, 2100, 1000)).toBe(true)
  })

  it('不同码立即放行', () => {
    expect(shouldAcceptCode('A-2', 'A-1', 1000, 1100, 1000)).toBe(true)
  })
})

describe('useBarcodeScanner 引擎选择与生命周期', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('无 BarcodeDetector 时引擎为 jsqr', () => {
    const scanner = useBarcodeScanner(ref(null), { onDetect: vi.fn() })
    expect(scanner.engine).toBe('jsqr')
  })

  it('无 BarcodeDetector 时通过 jsQR 解码并回调识别内容', async () => {
    vi.useFakeTimers()
    const video = createReadyVideo()
    mockCanvasFrames()
    vi.mocked(jsQR).mockReturnValue({ data: 'AS-001' } as any)
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    })
    const onDetect = vi.fn()
    const scanner = useBarcodeScanner(ref(video), { onDetect, intervalMs: 100 })

    await scanner.start()
    await vi.advanceTimersByTimeAsync(100)

    expect(jsQR).toHaveBeenCalledOnce()
    expect(onDetect).toHaveBeenCalledWith('AS-001')
    scanner.stop()
  })

  it('原生检测器构造失败时使用 jsQR 回退', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('BarcodeDetector', class {
      constructor() { throw new Error('unsupported format') }
    })
    const video = createReadyVideo()
    mockCanvasFrames()
    vi.mocked(jsQR).mockReturnValue({ data: 'AS-002' } as any)
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    })
    const onDetect = vi.fn()
    const scanner = useBarcodeScanner(ref(video), { onDetect, intervalMs: 100 })

    await scanner.start()
    await vi.advanceTimersByTimeAsync(100)

    expect(jsQR).toHaveBeenCalledOnce()
    expect(onDetect).toHaveBeenCalledWith('AS-002')
    expect(scanner.active.value).toBe(true)
    scanner.stop()
  })

  it('原生逐帧检测失败后回退到 jsQR 且后续帧仍会检测', async () => {
    vi.useFakeTimers()
    const detect = vi.fn().mockRejectedValue(new Error('decode failed'))
    vi.stubGlobal('BarcodeDetector', class {
      detect = detect
    })
    const video = createReadyVideo()
    mockCanvasFrames()
    vi.mocked(jsQR)
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValue({ data: 'AS-003' } as any)
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    })
    const onDetect = vi.fn()
    const scanner = useBarcodeScanner(ref(video), { onDetect, intervalMs: 100 })

    await scanner.start()
    await vi.advanceTimersByTimeAsync(100)
    expect(onDetect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)

    expect(detect).toHaveBeenCalledTimes(2)
    expect(onDetect).toHaveBeenCalledWith('AS-003')
    scanner.stop()
  })

  it('用户拒绝摄像头权限时保留可读错误且不进入会话', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')) },
    })
    const scanner = useBarcodeScanner(ref(null), { onDetect: vi.fn() })
    await scanner.start()
    expect(scanner.active.value).toBe(false)
    expect(scanner.error.value).toContain('NotAllowedError')
    expect(scanner.error.value).toContain('手动输入')
  })

  it('start 建立会话、stop 停流清理', async () => {
    const track = { stop: vi.fn() }
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) },
    })
    const video = document.createElement('video')
    video.play = vi.fn().mockResolvedValue(undefined)
    // happy-dom 校验 srcObject 类型，覆写为普通属性以便断言赋值/清理
    Object.defineProperty(video, 'srcObject', { value: null, writable: true, configurable: true })
    const scanner = useBarcodeScanner(ref(video), { onDetect: vi.fn() })
    await scanner.start()
    expect(scanner.active.value).toBe(true)
    expect(video.srcObject).toBeTruthy()
    scanner.stop()
    expect(scanner.active.value).toBe(false)
    expect(track.stop).toHaveBeenCalled()
    expect(video.srcObject).toBeNull()
  })

  it('停止扫码会清理定时器，进行中的识别结果也不会再交给调用方', async () => {
    vi.useFakeTimers()
    let resolveDetection!: (value: Array<{ rawValue: string }>) => void
    const detect = vi.fn(() => new Promise<Array<{ rawValue: string }>>(resolve => {
      resolveDetection = resolve
    }))
    vi.stubGlobal('BarcodeDetector', class {
      detect = detect
    })
    const track = { stop: vi.fn() }
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) },
    })
    const video = document.createElement('video')
    video.play = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(video, 'srcObject', { value: null, writable: true, configurable: true })
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true })
    Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true })
    const onDetect = vi.fn()

    const scanner = useBarcodeScanner(ref(video), { onDetect, intervalMs: 100 })
    await scanner.start()
    await vi.advanceTimersByTimeAsync(100)
    expect(detect).toHaveBeenCalledTimes(1)

    scanner.stop()
    resolveDetection([{ rawValue: 'A-1' }])
    await Promise.resolve()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(500)

    expect(onDetect).not.toHaveBeenCalled()
    expect(detect).toHaveBeenCalledTimes(1)
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('连续识别同一编号时按冷却窗口抑制重复回调', async () => {
    vi.useFakeTimers()
    const detect = vi.fn().mockResolvedValue([{ rawValue: 'A-1' }])
    vi.stubGlobal('BarcodeDetector', class {
      detect = detect
    })
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
    })
    const video = document.createElement('video')
    video.play = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(video, 'srcObject', { value: null, writable: true, configurable: true })
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true })
    Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true })
    const onDetect = vi.fn()
    const scanner = useBarcodeScanner(ref(video), { onDetect, intervalMs: 100, cooldownMs: 1000 })

    await scanner.start()
    await vi.advanceTimersByTimeAsync(300)
    expect(detect).toHaveBeenCalledTimes(3)
    expect(onDetect).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(800)
    expect(onDetect).toHaveBeenCalledTimes(2)
    scanner.stop()
  })

  it('权限请求未完成时停止，后续返回的媒体流会立即释放', async () => {
    let resolveStream!: (value: { getTracks: () => Array<{ stop: ReturnType<typeof vi.fn> }> }) => void
    const getUserMedia = vi.fn(() => new Promise<{ getTracks: () => Array<{ stop: ReturnType<typeof vi.fn> }> }>(resolve => {
      resolveStream = resolve
    }))
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    const video = document.createElement('video')
    video.play = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(video, 'srcObject', { value: null, writable: true, configurable: true })
    const scanner = useBarcodeScanner(ref(video), { onDetect: vi.fn() })

    const starting = scanner.start()
    scanner.stop()
    const track = { stop: vi.fn() }
    resolveStream({ getTracks: () => [track] })
    await starting

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(scanner.active.value).toBe(false)
    expect(video.srcObject).toBeNull()
  })

  it('慢帧识别期间不会并发处理下一帧', async () => {
    vi.useFakeTimers()
    let resolveDetection!: (value: Array<{ rawValue: string }>) => void
    const detect = vi.fn(() => new Promise<Array<{ rawValue: string }>>(resolve => {
      resolveDetection = resolve
    }))
    vi.stubGlobal('BarcodeDetector', class {
      detect = detect
    })
    const track = { stop: vi.fn() }
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) },
    })
    const video = document.createElement('video')
    video.play = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(video, 'srcObject', { value: null, writable: true, configurable: true })
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true })
    Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true })

    const scanner = useBarcodeScanner(ref(video), { onDetect: vi.fn(), intervalMs: 100 })
    await scanner.start()
    await vi.advanceTimersByTimeAsync(100)
    await vi.advanceTimersByTimeAsync(500)
    expect(detect).toHaveBeenCalledTimes(1)

    resolveDetection([])
    await Promise.resolve()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(100)
    expect(detect).toHaveBeenCalledTimes(2)
    scanner.stop()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
})

function createReadyVideo() {
  const video = document.createElement('video')
  video.play = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(video, 'srcObject', { value: null, writable: true, configurable: true })
  Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
  Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true })
  Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true })
  return video
}

function mockCanvasFrames() {
  const context = { drawImage: vi.fn(), getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })) }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as any)
  return context
}
