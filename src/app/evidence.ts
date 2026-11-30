/**
 * Screenshot-evidence rules: which tickets must hand over real screenshots instead of file names or diffs, and which
 * files count as a screenshot. UI work and any run on a declared test device are evidence-bearing by definition.
 */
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

/**
 * Whether the first bytes are the real signature of the declared image type. An extension and a file size can both be
 * faked by any 9 KB blob; PNG, JPEG and WebP each start with a signature a text file does not.
 */
export const screenshotHeadOk = (path: string, head: readonly number[]): boolean => {
  const ext = path.trim().toLowerCase().split('.').at(-1)
  if (head.length < 12) return false
  if (ext === 'png') {
    return head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
      && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a
  }
  if (ext === 'webp') {
    return String.fromCharCode(...head.slice(0, 4)) === 'RIFF' && String.fromCharCode(...head.slice(8, 12)) === 'WEBP'
  }
  return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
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
