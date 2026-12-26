/**
 * Windows 剪贴板序列号：user32!GetClipboardSequenceNumber()
 *
 * 剪贴板内容每变更一次，系统就把序列号加一。读取它只需要非常便宜的一次系统调用，
 * 比每 250ms 调 clipboard.readImage() / getBitmap() / readText() 拷贝整份内容轻得多。
 *
 * 说明：Electron 没有暴露该 API，这里用 koffi（Node-API FFI）直接调用 user32。
 * 加载失败（例如非 Windows 环境 / 原生依赖缺失）返回 null，由监听模块降级回旧的内容签名轮询。
 */

type SequenceFn = () => number
type KoffiModule = {
  load(path: string): { func(definition: string): (...args: unknown[]) => unknown }
}

let sequenceFn: SequenceFn | null | undefined

function loadSequenceFn(): SequenceFn | null {
  if (process.platform !== 'win32') return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as KoffiModule
    const user32 = koffi.load('user32.dll')
    const fn = user32.func('uint32_t __stdcall GetClipboardSequenceNumber()')
    const probe = fn()
    if (typeof probe !== 'number') return null
    return () => Number(fn())
  } catch (err) {
    console.warn('[clipboard] Windows 剪贴板序列号不可用，降级为内容签名轮询：', err)
    return null
  }
}

/** 返回当前剪贴板序列号；不可用时返回 null（调用方应降级） */
export function getClipboardSequenceNumber(): number | null {
  if (sequenceFn === undefined) sequenceFn = loadSequenceFn()
  if (!sequenceFn) return null
  try {
    return sequenceFn()
  } catch (err) {
    console.warn('[clipboard] 读取剪贴板序列号失败，降级为内容签名轮询：', err)
    sequenceFn = null
    return null
  }
}
