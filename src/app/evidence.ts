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
/** Paths that belong to an Android app, and the words that name one in a ticket. */
const ANDROID_PATH = /(?:^|[\\/])android[\\/]|AndroidManifest\.xml$|(?:^|[\\/])app[\\/]+src[\\/]+main[\\/]|\.(?:kt|kts|gradle)$/i
const ANDROID_WORD = /android|安卓|apk|kotlin|jetpack|\badb\b|android studio|模拟器/i
/** Formats accepted as screenshot evidence; a document or log is not a screenshot. */
const IMAGE_FILE = /\.(?:png|jpg|jpeg|webp)$/i

/** Whether `path` is an image a person can look at, not a text file or a diff. */
export const isScreenshotPath = (path: string): boolean => IMAGE_FILE.test(path.trim())

/** Largest screenshot we will copy as evidence; a 20 MB PNG at a normal window size is already unusually large. */
export const MAX_SCREENSHOT_BYTES = 20_000_000

/**
 * Whether the bytes are a decodable image of the declared type and size. A signature alone is not enough: a text file
 * with a PNG magic number plus filler used to pass. This reads the PNG IHDR, the WebP canvas/frame dimensions, or the
 * JPEG SOF marker, so a truncated or renamed blob is refused. Returns why it is not usable, or undefined when it is.
 */
export function screenshotImageOk(path: string, file: Buffer): string | undefined {
  const ext = path.trim().toLowerCase().split('.').at(-1)
  if (file.length < 16) return '文件太小，不是一张完整图片'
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
    // A real PNG carries chunk-length/type/CRC records and compressed pixel data. Requiring a non-empty, inflatable
    // IDAT stream rejects a signature+header followed by filler or a zero-length IDAT that used to pass as a screenshot.
    let offset = 8
    const idat: Buffer[] = []
    let sawIend = false
    let sawPlte = false
    while (offset + 12 <= file.length) {
      const length = file.readUInt32BE(offset)
      const type = file.toString('ascii', offset + 4, offset + 8)
      if (offset + 12 + length > file.length) return `PNG 的 ${type || '未知'} 块被截断`
      // The CRC covers the chunk type and data. A header with internally inconsistent CRC is corruption, not evidence.
      const storedCrc = file.readUInt32BE(offset + 8 + length)
      const actualCrc = crc32(file.subarray(offset + 4, offset + 8 + length)) >>> 0
      if (storedCrc !== actualCrc) return `PNG 的 ${type || '未知'} 块 CRC 校验失败`
      if (type === 'PLTE') sawPlte = true
      if (type === 'IDAT' && length > 0) idat.push(file.subarray(offset + 8, offset + 8 + length))
      if (type === 'IEND') { sawIend = true; break }
      offset += 12 + length
    }
    if (!sawIend) return 'PNG 缺少 IEND，不是完整图片'
    if (!idat.length) return 'PNG 没有 IDAT 图像数据'
    if (colorType === 3 && !sawPlte) return 'PNG 调色板图缺少 PLTE，不是一张可读截图'
    let raw: Buffer
    const bitsPerPixel = channels * bitDepth
    const rowBytes = (pixels: number) => Math.ceil(pixels * bitsPerPixel / 8)
    const rowStarts: number[] = []
    let expected = 0
    if (interlace === 0) {
      for (let y = 0; y < height; y += 1) { rowStarts.push(expected); expected += 1 + rowBytes(width) }
    } else {
      // Adam7: seven passes, each with its own filtered rows. A pass with no pixels contributes nothing.
      const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const
      for (const [x, y, dx, dy] of passes) {
        const passWidth = Math.ceil((width - x) / dx)
        const passHeight = Math.ceil((height - y) / dy)
        if (passWidth <= 0 || passHeight <= 0) continue
        for (let row = 0; row < passHeight; row += 1) { rowStarts.push(expected); expected += 1 + rowBytes(passWidth) }
      }
    }
    if (expected > 64 * 1024 * 1024) return `PNG 解压后过大（${expected} 字节），不是一张截图`
    try { raw = inflateSync(Buffer.concat(idat), { maxOutputLength: Math.max(1, expected) }) }
    catch { return 'PNG 图像数据无法解压或长度超出声明尺寸，不是一张可读截图' }
    if (raw.length !== expected) return `PNG 图像数据长度不对（${raw.length} != ${expected}），不是一张完整截图`
    // Every PNG row starts with a filter type 0-4. A row starting with 5-255 is not decodable; an image whose only
    // decompressed content is an impossible filter used to pass a length-only check.
    for (const start of rowStarts) {
      if (raw[start]! > 4) return `PNG 第 ${rowStarts.indexOf(start) + 1} 行 filter 非法：${raw[start]}`
    }
    return undefined
  }
  if (ext === 'webp') {
    if (file.toString('ascii', 0, 4) !== 'RIFF' || file.toString('ascii', 8, 12) !== 'WEBP') return 'WebP 文件头不对'
    if (file.length < 20 || file.readUInt32LE(4) + 8 > file.length) return 'WebP RIFF 长度不对，文件被截断'
    const chunk = file.toString('ascii', 12, 16)
    const chunkSize = file.readUInt32LE(16)
    if (chunk === 'VP8X' && chunkSize >= 10 && file.length >= 30) {
      const width = file.readUIntLE(24, 3) + 1
      const height = file.readUIntLE(27, 3) + 1
      if (!width || !height) return 'WebP 尺寸非法'
      return undefined
    }
    if (chunk === 'VP8L' && chunkSize >= 5 && file.length >= 25 && file[20] === 0x2f) {
      const bits = file.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (!width || !height) return 'WebP 尺寸非法'
      return undefined
    }
    if (chunk === 'VP8 ' && chunkSize >= 10 && file.length >= 30 && file[23] === 0x9d && file[24] === 0x01 && file[25] === 0x2a) {
      const width = file.readUInt16LE(26) & 0x3fff
      const height = file.readUInt16LE(28) & 0x3fff
      if (!width || !height) return 'WebP 尺寸非法'
      return undefined
    }
    return 'WebP 缺少可解码的帧尺寸'
  }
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
      const height = file.readUInt16BE(offset + 5)
      const width = file.readUInt16BE(offset + 7)
      if (!width || !height) return 'JPEG 尺寸非法'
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
  return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg'
}

/** The changed paths that make a ticket interface work, so an approver must see the real screen. */
export const uiChanges = (files: readonly { path: string }[]): string[] =>
  files.map(file => file.path).filter(path => UI_FILE.test(path) || UI_DIRECTORY.test(path))

/** Whether this ticket works on an Android app, judged by its changed paths and by what the ticket says it is. */
export const androidWork = (files: readonly { path: string }[], text: string): boolean =>
  files.some(file => ANDROID_PATH.test(file.path)) || ANDROID_WORD.test(text)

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
  const changed = uiChanges(files)
  if (!changed.length) return undefined
  if (androidWork(files, `${ticket.title} ${ticket.execution?.assignment ?? ''}`)) return undefined
  return `This ticket changes interface files (${changed.slice(0, 3).join(', ')}); a real screenshot of the rendered interface is required evidence`
}
