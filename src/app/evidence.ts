/**
 * Screenshot-evidence rules: which tickets must hand over real screenshots instead of file names or diffs, and which
 * files count as a screenshot. UI work and any run on a declared test device are evidence-bearing by definition.
 */
import { crc32, inflateSync } from 'node:zlib'
import { decode as decodeJpeg } from 'jpeg-js'
import type { Ticket } from '../core/index.ts'

/** Paths that put a ticket on the interface side: front-end source trees and UI file types. */
const UI_DIRECTORY = /(?:^|[\\/])(?:src[\\/]+client|client|web|ui|views|pages|components|public|static)[\\/]/i
const UI_FILE = /\.(?:tsx|jsx|vue|svelte|css|scss|sass|less|html?|astro)$/i
/** Words that say the ticket is interface work even before a diff exists; used to fail closed when no files were captured. */
const UI_WORD = /界面|页面|前端|样式|布局|视觉|看板|面板|仪表盘|交互|截图|页|屏|按钮|弹窗|对话框|导航|图标|字体|间距|圆角|主题|动画|\bui\b|\bux\b|front[- ]?end|dashboard/i
/** Paths that belong to an Android app, and the words that name one in a ticket. */
const ANDROID_PATH = /(?:^|[\\/])android[\\/]|AndroidManifest\.xml$|(?:^|[\\/])app[\\/]+src[\\/]+main[\\/]|\.(?:kt|kts|gradle)$/i
const ANDROID_WORD = /android|安卓|apk|kotlin|jetpack|\badb\b|android studio|模拟器/i
/** Formats accepted as screenshot evidence; a document or log is not a screenshot. */
const IMAGE_FILE = /\.(?:png|jpg|jpeg)$/i

/** Whether `path` is an image a person can look at, not a text file or a diff. */
export const isScreenshotPath = (path: string): boolean => IMAGE_FILE.test(path.trim())

/** Largest screenshot we will copy as evidence; a 20 MB PNG at a normal window size is already unusually large. */
export const MAX_SCREENSHOT_BYTES = 20_000_000

/**
 * Whether the bytes are a decodable image of the declared type and size. A signature alone is not enough: a text file
 * with a PNG magic number plus filler used to pass. This reads the PNG IHDR, decodes its filtered pixels and checks
 * that the content varies, or decodes the JPEG scan, so a truncated, solid or renamed blob is refused. Returns why it is not usable, or undefined when it is.
 */
export function screenshotImageOk(path: string, file: Buffer): string | undefined {
  const ext = path.trim().toLowerCase().split('.').at(-1)
  if (file.length < 16) return '文件太小，不是一张完整图片'
  if (file.length < 8_000) return '截图太小，不是一张真实截图'
  if (file.length > MAX_SCREENSHOT_BYTES) return `截图 ${file.length} 字节，超过 ${MAX_SCREENSHOT_BYTES} 字节上限`
  if (ext === 'png') {
    const signature = file[0] === 0x89 && file[1] === 0x50 && file[2] === 0x4e && file[3] === 0x47
      && file[4] === 0x0d && file[5] === 0x0a && file[6] === 0x1a && file[7] === 0x0a
    if (!signature) return 'PNG 文件头不对'
    if (file.length < 33 || file.toString('ascii', 12, 16) !== 'IHDR') return 'PNG 缺少 IHDR，无法读出尺寸'
    if (file.readUInt32BE(8) !== 13) return 'PNG 的 IHDR 长度不对，不是一张完整截图'
    const width = file.readUInt32BE(16)
    const height = file.readUInt32BE(20)
    const bitDepth = file[24]!
    const colorType = file[25]!
    const interlace = file[28]!
    if (![1, 2, 4, 8, 16].includes(bitDepth)) return `PNG 位深非法：${bitDepth}`
    if (colorType === 3 ? ![1, 2, 4, 8].includes(bitDepth) : ![8, 16].includes(bitDepth)) return `PNG 位深与颜色类型不匹配：${bitDepth}/${colorType}`
    if (interlace !== 0 && interlace !== 1) return `PNG 的 interlacing 非法：${interlace}`
    const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0
    if (!channels) return `PNG 颜色类型非法：${colorType}`
    if (!width || !height || width > 20_000 || height > 20_000) return `PNG 尺寸非法：${width}×${height}`
    if (width < 64 || height < 64) return `PNG 尺寸 ${width}×${height} 太小，不像一张界面截图`
    if (interlace !== 0) return 'PNG 是隔行扫描图，请另存为非隔行截图再提交'
    // A real PNG carries chunk-length/type/CRC records and compressed pixel data. Requiring a non-empty, inflatable
    // IDAT stream rejects a signature+header followed by filler or a zero-length IDAT that used to pass as a screenshot.
    let offset = 8
    const idat: Buffer[] = []
    let sawIend = false
    let plteEntries = 0
    while (offset + 12 <= file.length) {
      const length = file.readUInt32BE(offset)
      const type = file.toString('ascii', offset + 4, offset + 8)
      if (offset + 12 + length > file.length) return `PNG 的 ${type || '未知'} 块被截断`
      // The CRC covers the chunk type and data. A header with internally inconsistent CRC is corruption, not evidence.
      const storedCrc = file.readUInt32BE(offset + 8 + length)
      const actualCrc = crc32(file.subarray(offset + 4, offset + 8 + length)) >>> 0
      if (storedCrc !== actualCrc) return `PNG 的 ${type || '未知'} 块 CRC 校验失败`
      if (type === 'PLTE') {
        if (length === 0 || length % 3 !== 0 || length / 3 > 256) return `PNG 的 PLTE 长度非法：${length} 字节`
        plteEntries = length / 3
      }
      if (type === 'IDAT' && length > 0) idat.push(file.subarray(offset + 8, offset + 8 + length))
      if (type === 'IEND') { sawIend = true; break }
      offset += 12 + length
    }
    if (!sawIend) return 'PNG 缺少 IEND，不是完整图片'
    if (!idat.length) return 'PNG 没有 IDAT 图像数据'
    if (colorType === 3 && !plteEntries) return 'PNG 调色板图缺少有效的 PLTE，不是一张可读截图'
    let raw: Buffer
    const bitsPerPixel = channels * bitDepth
    const strideBytes = Math.ceil(width * bitsPerPixel / 8)
    const expected = height * (1 + strideBytes)
    if (expected > 64 * 1024 * 1024) return `PNG 解压后过大（${expected} 字节），不是一张截图`
    try { raw = inflateSync(Buffer.concat(idat), { maxOutputLength: Math.max(1, expected) }) }
    catch { return 'PNG 图像数据无法解压或长度超出声明尺寸，不是一张可读截图' }
    if (raw.length !== expected) return `PNG 图像数据长度不对（${raw.length} != ${expected}），不是一张完整截图`
    // Every PNG row starts with a filter type 0-4. A row starting with 5-255 is not decodable; an image whose only
    // decompressed content is an impossible filter used to pass a length-only check.
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (1 + strideBytes)]!
      if (filter > 4) return `PNG 第 ${y + 1} 行 filter 非法：${filter}`
    }
    // Decode every row's filter, then require the picture to actually vary. A solid or 1×1 image padded to 8 KB is not
    // a screenshot of an interface; a real capture always has more than a handful of byte values.
    const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
    const pixels = Buffer.alloc(strideBytes * height)
    let previous = Buffer.alloc(strideBytes)
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (1 + strideBytes)]!
      const src = raw.subarray(y * (1 + strideBytes) + 1, (y + 1) * (1 + strideBytes))
      const row = Buffer.alloc(strideBytes)
      for (let i = 0; i < strideBytes; i += 1) {
        const left = i >= bpp ? row[i - bpp]! : 0
        const up = previous[i]!
        const upLeft = i >= bpp ? previous[i - bpp]! : 0
        const value = src[i]!
        row[i] = filter === 0 ? value
          : filter === 1 ? (value + left) & 0xff
          : filter === 2 ? (value + up) & 0xff
          : filter === 3 ? (value + Math.floor((left + up) / 2)) & 0xff
          : (() => {
            const p = left + up - upLeft
            const pa = Math.abs(p - left)
            const pb = Math.abs(p - up)
            const pc = Math.abs(p - upLeft)
            const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
            return (value + predictor) & 0xff
          })()
      }
      row.copy(pixels, y * strideBytes)
      previous = row
    }
    if (colorType === 3) {
      const max = (1 << bitDepth) - 1
      for (let y = 0; y < height; y += 1) {
        const row = pixels.subarray(y * strideBytes, (y + 1) * strideBytes)
        if (bitDepth === 8) {
          for (const index of row) if (index >= plteEntries) return `PNG 调色板索引 ${index} 超出 PLTE 条目`
        } else {
          for (let x = 0; x < width; x += 1) {
            const bit = x * bitDepth
            const index = (row[Math.floor(bit / 8)]! >> (8 - bitDepth - bit % 8)) & max
            if (index >= plteEntries) return `PNG 调色板索引 ${index} 超出 PLTE 条目`
          }
        }
      }
    }
    // A solid or 1×1 image padded to 8 KB is not a screenshot of an interface. For a packed low-bit image the bytes
    // are not pixel values (a valid two-colour 1-bit UI can contain only 0x55/0xAA), so sample the decoded samples.
    const distinct = new Set<number>()
    const total = width * height
    const step = Math.max(1, Math.floor(total / 4096))
    if (bitDepth < 8) {
      const max = (1 << bitDepth) - 1
      for (let pixel = 0; pixel < total; pixel += step) {
        const y = Math.floor(pixel / width)
        const bit = (pixel % width) * bitDepth
        const value = (pixels[y * strideBytes + Math.floor(bit / 8)]! >> (8 - bitDepth - bit % 8)) & max
        distinct.add(value)
      }
      if (distinct.size < 2) return `PNG 内容过于单一（只有 ${distinct.size} 种像素值），不像一张界面截图`
    } else {
      for (let i = 0; i < pixels.length; i += Math.max(1, Math.floor(pixels.length / 4096))) distinct.add(pixels[i]!)
      const floor = colorType === 3 ? 2 : 8
      if (distinct.size < floor) return `PNG 内容过于单一（只有 ${distinct.size} 种字节值），不像一张界面截图`
    }
    return undefined
  }
  if (ext !== 'jpg' && ext !== 'jpeg') return '截图只接受 PNG/JPEG；WebP 不再作为证据格式'
  if (file[0] !== 0xff || file[1] !== 0xd8 || file[2] !== 0xff) return 'JPEG 文件头不对'
  // Walk the JPEG segments until SOS. A frame header alone is not a readable screenshot: the scan must actually carry
  // entropy-coded data and end with EOI, otherwise a fake SOF-only blob would pass.
  let offset = 2
  let sawSof = false
  let jpegWidth = 0
  let jpegHeight = 0
  while (offset + 4 <= file.length) {
    if (file[offset] !== 0xff) { offset += 1; continue }
    let marker = file[offset + 1]!
    if (marker === 0xff) { offset += 1; continue }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const length = file.readUInt16BE(offset + 2)
    if (length < 2 || offset + 2 + length > file.length) break
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8) return `JPEG SOF 段过短：${length} 字节，不是一张完整截图`
      const height = file.readUInt16BE(offset + 5)
      const width = file.readUInt16BE(offset + 7)
      if (!width || !height) return 'JPEG 尺寸非法'
      if (width < 64 || height < 64) return `JPEG 尺寸 ${width}×${height} 太小，不像一张界面截图`
      jpegWidth = width
      jpegHeight = height
      sawSof = true
      offset += 2 + length
      continue
    }
    if (marker === 0xda) {
      if (!sawSof) return 'JPEG 没有 SOF 帧尺寸'
      const scanStart = offset + 2 + length
      const eoi = file.indexOf(Buffer.from([0xff, 0xd9]), scanStart)
      if (eoi <= scanStart) return 'JPEG 没有扫描数据，不是一张完整截图'
      // Marker walking alone cannot tell a real scan from arbitrary bytes. Decode the entropy-coded data so a fake
      // SOF+SOS+filler+EOI file is rejected instead of being counted as screenshot evidence.
      if (jpegWidth * jpegHeight > 64_000_000) return `JPEG 像素过多：${jpegWidth}×${jpegHeight}`
      try {
        const decoded = decodeJpeg(file, { useTArray: true, formatAsRGBA: true })
        if (!decoded.width || !decoded.height || decoded.data.length < decoded.width * decoded.height * 4) {
          return 'JPEG 解码结果为空，不是一张可读截图'
        }
        // Decoding only proves the scan is syntactically valid; a solid 64×64 fill is still not a UI capture. Sample the
        // pixels and require at least a few percent to differ materially from the first pixel, so JPEG ringing on a
        // solid fill does not sneak through as "content".
        const first = [decoded.data[0]!, decoded.data[1]!, decoded.data[2]!, decoded.data[3]!]
        let sampled = 0
        let changed = 0
        for (let at = 0; at < decoded.data.length; at += 64) {
          sampled += 1
          if (Math.abs(decoded.data[at]! - first[0]!) > 8 || Math.abs(decoded.data[at + 1]! - first[1]!) > 8
            || Math.abs(decoded.data[at + 2]! - first[2]!) > 8) changed += 1
        }
        if (changed < Math.max(4, Math.floor(sampled * 0.02))) return 'JPEG 内容单一，不像一张真实界面截图'
      } catch { return 'JPEG 扫描数据无法解码，不是一张可读截图' }
      return undefined
    }
    offset += 2 + length
  }
  return 'JPEG 没有可解码的 SOF/SOS 数据'
}

/** The MIME type to serve a screenshot with, or undefined when the extension is not one. */
export const screenshotMime = (path: string): string | undefined => {
  if (!isScreenshotPath(path)) return undefined
  const ext = path.trim().toLowerCase().split('.').at(-1)
  return ext === 'png' ? 'image/png' : 'image/jpeg'
}

/** The changed paths that make a ticket interface work, so an approver must see the real screen. */
export const uiChanges = (files: readonly { path: string }[]): string[] =>
  files.map(file => file.path).filter(path => UI_FILE.test(path) || UI_DIRECTORY.test(path))

/** Whether this ticket works on an Android app, judged by its changed paths and by what the ticket says it is. */
export const androidWork = (files: readonly { path: string }[], text: string): boolean =>
  files.some(file => ANDROID_PATH.test(file.path)) || ANDROID_WORD.test(text)

/** Whether the ticket's own wording describes interface work (used to fail closed when no diff could be captured). */
export const describesUiWork = (ticket: Pick<Ticket, 'title' | 'execution'>): boolean =>
  UI_WORD.test(`${ticket.title} ${ticket.execution?.assignment ?? ''}`)

/**
 * Why this ticket must submit screenshots, or undefined when it need not. A declared test resource always requires one,
 * because the requester handed over a device specifically so the work would be tested on it; changed UI files require one
 * because a diff cannot show what a person will actually see. The exception is an Android app with no device declared:
 * nobody can render it, so an interface screenshot is not demanded and must not be faked; desktop and web work, which the
 * agent can run itself, still owes the rendered screen.
 */
export function screenshotRequirement(ticket: Pick<Ticket, 'execution' | 'title'>, files: readonly { path: string }[] = []): string | undefined {
  const declared = (ticket.execution?.testResources ?? []).map(item => item.trim()).filter(Boolean)
  if (declared.length) {
    return `The requester declared test resources (${declared.join('; ')}); a real screenshot of the run on that resource is required evidence`
  }
  const text = `${ticket.title} ${ticket.execution?.assignment ?? ''}`
  const changed = uiChanges(files)
  if (!changed.length) {
    // A UI ticket with no captured files is indistinguishable from a failed capture. Passing it would let the
    // hand-in through and only fail at merge, after the worker can no longer submit a screen, so fail closed.
    if (!files.length && UI_WORD.test(text) && !androidWork(files, text)) {
      return 'This ticket describes interface work, but no changed files were captured; a real screenshot of the rendered interface is required evidence'
    }
    return undefined
  }
  if (androidWork(files, text)) return undefined
  return `This ticket changes interface files (${changed.slice(0, 3).join(', ')}); a real screenshot of the rendered interface is required evidence`
}
