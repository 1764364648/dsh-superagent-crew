/**
 * Renders one approval as a single tall PNG — "改动详情" — so a chat can show the change the way a screenshot does:
 * the meta block, the counts, then every file's diff with added and removed lines coloured. Chrome's own headless
 * screenshot does the rasterising, so nothing is drawn twice and the layout stays a plain HTML page.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { ApprovalDetail } from '../sources/host.ts'

const run = promisify(execFile)
const here = (): string => dirname(fileURLToPath(import.meta.url))
/** Pillow draws the page: a browser started from the elevated service never lands a screenshot, so it cannot be relied on. */
const PYTHON_SCRIPT = ['../tools/change-image.py', '../../tools/change-image.py']
  .map(relative => join(here(), relative)).find(candidate => existsSync(candidate)) ?? ''
const PYTHON_CANDIDATES = [
  process.env.DSH_PYTHON,
  'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
  'C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Python313\\python.exe',
  'C:\\Windows\\py.exe',
  'python',
].filter((item): item is string => !!item)

/** One line per attempt under the service's own logs, so a failure that never reaches the chat can still be read. */
const trace = async (text: string): Promise<void> => {
  const home = process.env.DSH_HOME
  const dir = home ? join(home, 'logs') : tmpdir()
  try {
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'change-image.log'), `${new Date().toISOString()} ${text}\n`, 'utf8')
  } catch { /* logging must never fail the image */ }
}
const WIDTH = 760
/** Chrome's biggest usable screenshot height; a diff longer than this is cut with a note instead of failing. */
const MAX_HEIGHT = 12000
const MAX_DIFF_LINES = 260

const CHROME_CANDIDATES = [
  process.env.DSH_CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((item): item is string => !!item)

const esc = (text: string): string => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const clip = (text: string, max: number): string => text.length > max ? `${text.slice(0, max)}…` : text

/** One file's own hunks: the stored diff may be a full `git diff` or only hunks, so both shapes come out grouped. */
interface DiffFile { path: string; added: number; removed: number; hunks: string[][] }

const splitDiff = (diff: string): DiffFile[] => {
  const files: DiffFile[] = []
  let current: DiffFile | undefined
  for (const line of diff.split('\n')) {
    if (/^diff --git/.test(line)) {
      const path = /b\/(.+)$/.exec(line)?.[1] ?? line.replace(/^diff --git\s+/, '')
      current = { path, added: 0, removed: 0, hunks: [] }
      files.push(current)
      continue
    }
    if (/^(---|\+\+\+)\s/.test(line)) continue
    if (/^@@/.test(line)) {
      current ??= { path: '本次改动', added: 0, removed: 0, hunks: [] }
      if (!files.includes(current)) files.push(current)
      current.hunks.push([line])
      continue
    }
    if (!current) { current = { path: '本次改动', added: 0, removed: 0, hunks: [] }; files.push(current) }
    if (!current.hunks.length) current.hunks.push([])
    const hunk = current.hunks[current.hunks.length - 1]!
    hunk.push(line)
    if (line.startsWith('+')) current.added += 1
    else if (line.startsWith('-')) current.removed += 1
  }
  return files.filter(file => file.hunks.length)
}

const lineClass = (line: string): string => line.startsWith('@@') ? 'hunk'
  : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx'

/** The page and the exact height it needs, so one screenshot pass has no blank tail and no clipped bottom. */
export const changePage = (detail: ApprovalDetail): { html: string; height: number } => {
  let height = 0
  const rows: string[] = []
  const title = (text: string, sub: string): void => {
    rows.push(`<div class="h1">${esc(text)}</div>`, `<div class="h2">${esc(clip(sub, 120))}</div>`)
    height += 44 + 26
  }
  const line = (text: string, cls = '', size = 14): void => {
    rows.push(`<div class="ln ${cls}">${esc(text) || '&nbsp;'}</div>`)
    height += size === 14 ? 22 : size
  }

  title('改动详情', `${detail.ticket} · ${detail.id}`)
  line('')
  const state = detail.state === 'pending' ? '待审批' : detail.state === 'approved' ? '已批准' : '已拒绝'
  for (const text of [
    `审批单：${detail.id}`,
    `工单：${detail.ticket}`,
    `类型：${detail.subject}`,
    `状态：${state}${detail.expiresAt ? ` · 截止 ${detail.expiresAt}` : ' · 没有截止时间'}`,
  ]) line(text, 'meta', 26)
  if (detail.detail) { line(''); for (const text of detail.detail.split('\n')) line(text, 'body', 24) }

  const files = detail.diff ? splitDiff(clip(detail.diff, 40000).slice(0, 40000)) : []
  const totalAdded = files.reduce((sum, file) => sum + file.added, 0)
  const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0)
  const countText = detail.paths?.length || files.length
    ? `本次改动：${detail.paths?.length ?? files.length} 个文件，+${totalAdded} −${totalRemoved}`
    : ''

  if (detail.evidence) {
    line('')
    line('证据：', 'head', 24)
    for (const text of detail.evidence.split('\n').slice(0, 8)) line(text, 'body', 24)
  }
  if (countText) { line(''); line(countText, 'head', 26) }
  if (detail.paths?.length) for (const path of detail.paths.slice(0, 12)) line(`- ${path}`, 'body', 24)

  let drawn = 0
  for (const file of files) {
    if (drawn >= MAX_DIFF_LINES) break
    line('')
    line(`====== ${file.path} (+${file.added} −${file.removed}) ======`, 'file', 28)
    height += 0
    for (const hunk of file.hunks) {
      for (const text of hunk) {
        if (drawn >= MAX_DIFF_LINES) break
        line(text || ' ', lineClass(text), 20)
        drawn += 1
      }
      line('', 'gap', 12)
      if (drawn >= MAX_DIFF_LINES) break
    }
  }
  if (drawn >= MAX_DIFF_LINES) line('…… 改动太长，完整 diff 在面板的审批页。', 'note', 24)

  const truncated = height > MAX_HEIGHT - 80
  // The footer, the per-block padding and the page margins add up on top of the counted rows; the tail is padded so the
  // screenshot never clips the last line.
  const finalHeight = Math.min(MAX_HEIGHT, Math.max(320, height + 150))
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>改动详情</title><style>
  *{box-sizing:border-box}body{margin:0;background:#fff;color:#1b1b1b;font-family:"Microsoft YaHei UI","PingFang SC","Noto Sans SC",system-ui,sans-serif;width:${WIDTH}px}
  .page{padding:28px 32px 32px}
  .h1{font-size:28px;font-weight:700;letter-spacing:.4px;line-height:44px}
  .h2{font-size:14px;color:#6b7280;line-height:26px}
  .ln{white-space:pre-wrap;word-break:break-all}
  .meta{font-size:15px;line-height:26px}
  .body{font-size:14px;line-height:24px}
  .head{font-size:15px;font-weight:600;line-height:26px}
  .file{font-size:13px;font-weight:600;color:#374151;background:#f3f4f6;border-left:3px solid #9ca3af;padding:6px 10px;line-height:22px;margin:6px 0 0}
  .hunk{font-family:ui-monospace,Consolas,"Cascadia Mono",monospace;font-size:12.5px;line-height:20px;color:#1d4ed8;background:#eaf2ff;padding:2px 10px}
  .add{font-family:ui-monospace,Consolas,"Cascadia Mono",monospace;font-size:12.5px;line-height:20px;color:#0a6b2d;background:#e8f8ec;padding:0 10px}
  .del{font-family:ui-monospace,Consolas,"Cascadia Mono",monospace;font-size:12.5px;line-height:20px;color:#a4161a;background:#fdecec;padding:0 10px}
  .ctx{font-family:ui-monospace,Consolas,"Cascadia Mono",monospace;font-size:12.5px;line-height:20px;color:#374151;padding:0 10px}
  .gap{line-height:12px}.note{font-size:13px;color:#6b7280;line-height:24px;margin-top:8px}
  .foot{margin-top:18px;padding-top:10px;border-top:1px solid #e5e7eb;font-size:12.5px;color:#6b7280;line-height:22px}
  </style></head><body><div class="page">${rows.join('')}
  <div class="foot">${truncated ? '这一版只画了前段；' : ''}由审批库里的同一份 diff 生成，完整改动见面板里的审批页。</div>
  </div></body></html>`
  return { html, height: finalHeight }
}

/** Renders the page to a PNG under the OS temp directory and returns its absolute path. */
export async function renderChangeImage(detail: ApprovalDetail): Promise<string> {
  const dir = join(tmpdir(), 'dsh-change-images')
  await mkdir(dir, { recursive: true })
  const stem = `change-${detail.id.replace(/[^A-Za-z0-9_.-]/g, '_')}-${Date.now()}`
  const htmlPath = join(dir, `${stem}.html`)
  const jsonPath = join(dir, `${stem}.json`)
  const pngPath = join(dir, `${stem}.png`)
  const page = changePage(detail)
  await writeFile(htmlPath, page.html, 'utf8')
  await writeFile(jsonPath, JSON.stringify(detail), 'utf8')
  const failures: string[] = []

  // Pillow first: it draws with a loaded font, so it does not depend on a browser being allowed to start in this session.
  for (const python of PYTHON_CANDIDATES) {
    if (existsSync(pngPath)) break
    try {
      await run(python, [PYTHON_SCRIPT, jsonPath, pngPath], { timeout: 30000, windowsHide: true })
      const size = existsSync(pngPath) ? (await stat(pngPath)).size : 0
      if (size > 0) { await trace(`python ${python} ok ${pngPath} ${size}`); return pngPath }
      failures.push(`${python.split(/[\\/]/).pop()}: no picture written`)
      await trace(`python ${python} no picture ${pngPath}`)
    } catch (error) {
      const message = String((error as { stderr?: string })?.stderr ?? (error as Error)?.message ?? error)
        .split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300)
      failures.push(`${python.split(/[\\/]/).pop()}: ${message}`)
      await trace(`python ${python} failed ${message}`)
    }
  }

  // Every browser start gets its own profile: a running Chrome or Edge locks the default one and the screenshot never lands.
  const url = `file:///${htmlPath.replace(/\\/g, '/').replace(/ /g, '%20')}`
  const profile = join(dir, 'profile')
  const browsers = CHROME_CANDIDATES.filter(candidate => existsSync(candidate))
  if (!browsers.length && !failures.length) throw new Error('No Python or Chrome found to render the change image')
  for (const browser of browsers) {
    if (existsSync(pngPath)) return pngPath
    try {
      await run(browser, [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-sandbox', '--no-first-run',
        '--disable-extensions', '--force-device-scale-factor=2',
        `--user-data-dir=${profile}`, `--disk-cache-dir=${join(dir, 'cache')}`,
        `--window-size=${WIDTH},${page.height}`, `--screenshot=${pngPath}`, url,
      ], { timeout: 40000, windowsHide: true })
    } catch (error) {
      const stderr = String((error as { stderr?: string })?.stderr ?? (error as Error)?.message ?? error)
      failures.push(`${browser.split(/[\\/]/).pop()}: ${stderr.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300)}`)
      continue
    }
    if (existsSync(pngPath)) { await trace(`browser ${browser} ok ${pngPath}`); return pngPath }
    failures.push(`${browser.split(/[\\/]/).pop()}: no screenshot written`)
    await trace(`browser ${browser} no screenshot ${pngPath}`)
  }
  await trace(`render failed ${failures.join(' | ')}`)
  throw new Error(failures.join(' | ') || 'The change image could not be rendered')
}
