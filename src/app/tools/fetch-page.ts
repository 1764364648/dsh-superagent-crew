/**
 * Reads one web page for a worker, with the connection dialled by the platform's `curl` through `runAsWorker`.
 *
 * The upstream `web_fetch` tool runs in the orchestrator's own process, so it reaches the network with the operator's
 * token: the policy gate judges the host it was given, and nothing in that path resolves a name. A domain that resolves
 * to loopback or to the LAN therefore passes the gate. Here the name is resolved and the TCP connection is made inside the
 * worker sandbox, where the AppContainer token refuses every private address at the kernel, whatever the name resolved to.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
/** Methods the tool exposes; `HEAD` is handled with `-I`, the rest with `-X`. */
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const
export type FetchMethod = typeof METHODS[number]
/** A request body is small by design: this is for reading an API, not for uploading files. */
const MAX_REQUEST_BYTES = 64 * 1024

export interface FetchPagePlan {
  readonly url: string
  readonly method: FetchMethod
  readonly headers: Readonly<Record<string, string>>
  /** The path of a request body already on disk, or nothing for a bodyless request. */
  readonly requestBody?: string
  /** Where curl writes the response head, and where it writes the response body. */
  readonly responseHead: string
  readonly responseBody: string
  readonly maxBytes: number
}

/** The command line that dials `plan.url` from inside the sandbox, writing the response head and body to two files. */
export function fetchPageArgv(plan: FetchPagePlan): string[] {
  const argv = [CURL, '-sSL', '--compressed', '--max-time', '30', '--max-filesize', String(plan.maxBytes)]
  if (plan.method === 'HEAD') argv.push('-I')
  else if (plan.method !== 'GET') argv.push('-X', plan.method)
  for (const [name, value] of Object.entries(plan.headers)) argv.push('-H', `${name}: ${value}`)
  if (plan.requestBody) argv.push('--data-binary', `@${plan.requestBody}`)
  argv.push('--dump-header', plan.responseHead, '--output', plan.responseBody,
    '--write-out', '<<dsh:status:%{http_code}>>', plan.url)
  return argv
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

/** Last resort when the DOM cannot be built: tags, comments and entities reduced to plain text. */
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

/** Elements whose text is never part of the page a reader asked for. */
const NOISE: Array<keyof HTMLElementTagNameMap> = ['script', 'style', 'noscript', 'template', 'iframe']
/** Below this much article text Readability has picked a fragment, not the page, so the whole page is kept instead. */
const MIN_ARTICLE = 500

/**
 * The page's article when Readability finds one long enough to be the page rather than a fragment, or nothing. A copy
 * of Firefox's reader mode: it drops the navigation, the footer and the sidebars and resolves relative links against
 * `baseUrl`, so a research seat reads the page's own content instead of the site's chrome around it.
 */
function readableArticle(markup: string, baseUrl: string | undefined, jsdom: typeof import('jsdom'),
  readability: typeof import('@mozilla/readability')): string | undefined {
  try {
    const dom = new jsdom.JSDOM(markup, baseUrl ? { url: baseUrl } : undefined)
    const article = new readability.Readability(dom.window.document).parse()
    if (!article || !article.content) return undefined
    return (article.textContent ?? '').length >= MIN_ARTICLE ? article.content : undefined
  } catch { return undefined }
}

/**
 * One page as Markdown, which is the shape the upstream `web_fetch` handed a worker: headings keep their level, lists
 * keep their items, tables keep their cells and links keep their targets, so a research seat reads the same page
 * rather than a flattened copy of it. The article is extracted first so the site's navigation does not spend the
 * reader's context; a page whose article is too short, or does not parse, is converted whole.
 *
 * The DOM, the extractor and the converter are imported here rather than at the top of the module: `jsdom` pulls in
 * a few hundred modules, and a process that only wires the tool up should not pay for them until it reads a page.
 */
export async function htmlToMarkdown(markup: string, baseUrl?: string): Promise<string> {
  try {
    const [jsdom, readability, turndown, plugin] = await Promise.all([import('jsdom'),
      import('@mozilla/readability'), import('turndown'), import('turndown-plugin-gfm')])
    const service = new turndown.default({ headingStyle: 'atx', hr: '---', bulletListMarker: '-',
      codeBlockStyle: 'fenced', emDelimiter: '*', strongDelimiter: '**', linkStyle: 'inlined' })
    service.use(plugin.gfm)
    service.remove(NOISE)
    return service.turndown(readableArticle(markup, baseUrl, jsdom, readability) ?? markup)
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  } catch { return htmlToText(markup) }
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

export interface FetchPageRequest {
  readonly url: string
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

/** Header names are HTTP tokens; a value with a line break would let a caller add headers curl never meant to send. */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/

/**
 * The method this request resolves to and the reason it may not be dialled, or only the reason. A body implies POST
 * unless the caller names another method; GET and HEAD cannot carry one because curl would silently turn them into POST.
 */
export function fetchPageRequest(request: FetchPageRequest): { method: FetchMethod } | { refusal: string } {
  const urlRefusal = fetchPageRefusal(request.url)
  if (urlRefusal) return { refusal: urlRefusal }
  const method = (request.method?.trim() || (request.body === undefined ? 'GET' : 'POST')).toUpperCase()
  if (!(METHODS as readonly string[]).includes(method)) return { refusal: `fetch_page cannot use ${method}; it allows ${METHODS.join(', ')}` }
  if (request.body !== undefined) {
    if (method === 'GET' || method === 'HEAD') return { refusal: `fetch_page cannot send a body with ${method}; use POST, PUT or PATCH` }
    if (Buffer.byteLength(request.body) > MAX_REQUEST_BYTES) {
      return { refusal: `fetch_page bodies are capped at ${MAX_REQUEST_BYTES} bytes; this one is ${Buffer.byteLength(request.body)}` }
    }
  }
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    if (!HEADER_NAME.test(name)) return { refusal: `"${name}" is not a valid HTTP header name` }
    if (/[\r\n]/.test(value)) return { refusal: `header "${name}" contains a line break; fetch_page will not send it` }
  }
  return { method: method as FetchMethod }
}

export interface FetchPageHost {
  readonly stateDir: string
  readonly subprocess: SubprocessRuntime
}

/** The `fetch_page` tool: same shape as the upstream tool a worker knows, but the request leaves from inside the sandbox. */
export function fetchPageTool(host: FetchPageHost): Tool {
  return tool({
    name: 'fetch_page',
    description: 'Read one URL as Markdown; GET by default, a body implies POST. The request leaves from the worker '
      + 'sandbox, so loopback, the LAN and cloud metadata stay out of reach. Use `web_search` to find pages and '
      + 'this to read them.',
    schema: z.object({
      url: z.string().trim().min(1).describe('An absolute http(s) URL.'),
      method: z.enum(METHODS).optional().describe('Defaults to GET; POST when a body is given.'),
      headers: z.record(z.string(), z.string()).optional().describe('Extra request headers.'),
      body: z.string().max(MAX_REQUEST_BYTES).optional().describe('Sent as-is; implies POST.'),
    }).strict(),
    execute: async ({ url, method, headers: sent, body: payload }, signal) => {
      const planned = fetchPageRequest({ url, method, headers: sent, body: payload })
      if ('refusal' in planned) throw new Error(planned.refusal)
      const maxBytes = DEFAULT_MAX_BYTES
      const scratch = pageScratchDir(host.stateDir)
      mkdirSync(scratch, { recursive: true })
      const stamp = randomUUID()
      const headers = join(scratch, `${stamp}.head`)
      const body = join(scratch, `${stamp}.body`)
      const request = join(scratch, `${stamp}.req`)
      try {
        let requestBody: string | undefined
        if (payload !== undefined) {
          writeFileSync(request, payload)
          requestBody = request
        }
        let output: string
        try {
          output = await runAsWorker(host.subprocess, fetchPageArgv({ url, method: planned.method,
            headers: sent ?? {}, ...requestBody ? { requestBody } : {}, responseHead: headers, responseBody: body,
            maxBytes }), scratch, signal)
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
        if (isMarkup) text = await htmlToMarkdown(text, url)
        const truncated = text.length > TEXT_LIMIT
        return { url, status, bytes: raw.length, chars: text.length, truncated, text: truncated ? text.slice(0, TEXT_LIMIT) : text }
      } finally {
        rmSync(headers, { force: true })
        rmSync(body, { force: true })
        rmSync(request, { force: true })
      }
    },
  })
}
