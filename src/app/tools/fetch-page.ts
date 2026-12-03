/**
 * Reads one web page for a worker, with the connection dialled by the platform's `curl` through `runAsWorker`.
 *
 * The upstream `web_fetch` tool runs in the orchestrator's own process, so it reaches the network with the operator's
 * token: the policy gate judges the host it was given, and nothing in that path resolves a name. A domain that resolves
 * to loopback or to the LAN therefore passes the gate. Here the name is resolved and the TCP connection is made inside the
 * worker sandbox, where the AppContainer token refuses every private address at the kernel, whatever the name resolved to.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { pageScratchDir } from '../../infra/appcontainer.ts'
import { runAsWorker } from '../../infra/environment.ts'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { privateHostReason, urlHost } from '../../infra/outbound.ts'
import { tool, type Tool } from './tool.ts'

const CURL = process.platform === 'win32' ? 'curl.exe' : 'curl'
/** What `curl -w` prints once the body is on disk; `fetchPageStatus` reads it back out of the run's stdout. */
export const FETCH_STATUS = /^<<dsh:status:(\d{3})>>$/m
const DEFAULT_MAX_BYTES = 3 * 1024 * 1024
const TEXT_LIMIT = 200_000

/** The command line that dials `url` from inside the sandbox, writing the response head and body to two files. */
export function fetchPageArgv(url: string, headers: string, body: string, maxBytes: number): string[] {
  return [CURL, '-sSL', '--compressed', '--max-time', '30', '--max-filesize', String(maxBytes),
    '--dump-header', headers, '--output', body, '--write-out', '<<dsh:status:%{http_code}>>', url]
}

/** The status `curl` printed, or `undefined` when the run printed none (a transport failure). */
export function fetchPageStatus(output: string): number | undefined {
  const match = FETCH_STATUS.exec(output.trim())
  return match ? Number(match[1]) : undefined
}

/** The charset a response declares, in its header first and an early `<meta>` second, normalised to a decoder label. */
export function charsetOf(headers: string, head: string): string {
  const declared = /content-type:[^\r\n]*?charset=["']?([a-z0-9_-]+)/i.exec(headers)?.[1]
    ?? /<meta[^>]+charset=["']?([a-z0-9_-]+)/i.exec(head)?.[1]
  const label = (declared ?? 'utf-8').toLowerCase()
  if (['gb2312', 'gbk', 'gb18030', 'x-gbk'].includes(label)) return 'gb18030'
  if (['iso-8859-1', 'latin1', 'us-ascii'].includes(label)) return 'windows-1252'
  return label
}

/** One HTML or plain-text page as text: scripts, styles, comments and tags dropped, entities decoded, runs of blank lines collapsed. */
export function htmlToText(markup: string): string {
  return markup
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/h[1-6]>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/gi, '&')
    .split('\n').map(line => line.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n')
}

/** The reason this URL may not be dialled even before the sandbox sees it, or `undefined` when it may. */
export function fetchPageRefusal(url: string): string | undefined {
  let parsed: URL
  try { parsed = new URL(url) } catch { return 'fetch_page needs an absolute http(s) URL' }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `fetch_page cannot dial ${parsed.protocol}//`
  const host = urlHost(url)
  if (!host) return 'fetch_page needs an absolute http(s) URL'
  const reason = privateHostReason(host)
  return reason ? `host "${host}" is ${reason}; workers may not reach the machine or its private network` : undefined
}

export interface FetchPageHost {
  readonly stateDir: string
  readonly subprocess: SubprocessRuntime
}

/** The `fetch_page` tool: same shape as the upstream tool a worker knows, but the request leaves from inside the sandbox. */
export function fetchPageTool(host: FetchPageHost): Tool {
  return tool({
    name: 'fetch_page',
    description: 'Fetch one web page as text. The request leaves from inside the worker sandbox, so loopback, the local '
      + 'network and cloud metadata stay out of reach whatever a name resolves to. Use `web_search` to find pages and '
      + 'this to read them.',
    schema: z.object({ url: z.string().trim().min(1).describe('An absolute http(s) URL.') }).strict(),
    execute: async ({ url }, signal) => {
      const refusal = fetchPageRefusal(url)
      if (refusal) throw new Error(refusal)
      const maxBytes = DEFAULT_MAX_BYTES
      const scratch = pageScratchDir(host.stateDir)
      mkdirSync(scratch, { recursive: true })
      const stamp = randomUUID()
      const headers = join(scratch, `${stamp}.head`)
      const body = join(scratch, `${stamp}.body`)
      try {
        let output: string
        try {
          output = await runAsWorker(host.subprocess, fetchPageArgv(url, headers, body, maxBytes), scratch, signal)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new Error(`fetch_page could not reach ${url}: ${message}`)
        }
        const status = fetchPageStatus(output)
        if (status === undefined) throw new Error(`fetch_page got no HTTP status from ${url}: ${output.slice(0, 300)}`)
        const raw = readFileSync(body)
        const head = readFileSync(headers, 'latin1')
        const charset = charsetOf(head, raw.subarray(0, 2048).toString('latin1'))
        let text: string
        try { text = new TextDecoder(charset).decode(raw) } catch { text = raw.toString('utf8') }
        const isMarkup = /<html|<body|<!doctype|<head/i.test(text.slice(0, 2048)) || /text\/html/i.test(head)
        if (isMarkup) text = htmlToText(text)
        const truncated = text.length > TEXT_LIMIT
        return { url, status, bytes: raw.length, chars: text.length, truncated, text: truncated ? text.slice(0, TEXT_LIMIT) : text }
      } finally {
        rmSync(headers, { force: true })
        rmSync(body, { force: true })
      }
    },
  })
}
