/**
 * Outbound HTTP through an optional proxy: Node's fetch ignores the Windows system proxy and HTTPS_PROXY, so channels
 * that must reach a blocked host (Telegram's Bot API) dial the tunnel themselves instead of failing with `fetch failed`.
 */
import { execFile } from 'node:child_process'
import http from 'node:http'
import tls from 'node:tls'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** `reg.exe` lives in System32, which some shells here do not have on PATH. */
async function regQuery(key: string): Promise<string> {
  const binaries = ['reg.exe', 'C:\\Windows\\System32\\reg.exe', 'C:\\Windows\\Sysnative\\reg.exe']
  for (const binary of binaries) {
    try { return (await run(binary, ['query', key])).stdout } catch { /* try the next location */ }
  }
  return ''
}

/** `scheme://host:port` — a bare `host:port` is read as HTTP, which is what a local Clash/V2Ray listener speaks. */
export function proxyUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  return /^[a-z0-9+.-]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

/** The Windows system proxy, when the user has one switched on; blank when the setting is off or unreadable. */
async function windowsProxy(): Promise<string> {
  if (process.platform !== 'win32') return ''
  const stdout = await regQuery('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings')
  if (!stdout) return ''
  const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(stdout)
  const server = stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/)?.[1]?.trim() ?? ''
  return enabled ? proxyUrl(server.split(';')[0] ?? '') : ''
}

/**
 * The proxy to dial: the Source's own setting first, then HTTPS_PROXY / ALL_PROXY, then the Windows system proxy.
 * An empty string means a direct connection.
 */
export async function resolveProxy(explicit?: string): Promise<string> {
  const configured = proxyUrl(explicit ?? '')
  if (configured) return configured
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
    const value = proxyUrl(process.env[name] ?? '')
    if (value) return value
  }
  return await windowsProxy()
}

interface Answer { status: number; text: string }

/** POSTs a JSON body and returns the raw answer, either directly or through a CONNECT tunnel. */
export async function postJson(url: string, body: unknown, options: { proxy?: string; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Answer> {
  return postRaw(url, 'application/json', Buffer.from(JSON.stringify(body)), options)
}

/** POSTs a prepared body (JSON or multipart) and returns the raw answer, either directly or through a CONNECT tunnel. */
export async function postRaw(url: string, contentType: string, payload: Buffer, options: { proxy?: string; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<Answer> {
  const target = new URL(url)
  const proxy = proxyUrl(options.proxy ?? '')
  if (!proxy) {
    const response = await globalThis.fetch(url, { method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(payload),
      signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 15000) })
    return { status: response.status, text: await response.text() }
  }
  return await new Promise<Answer>((resolve, reject) => {
    const tunnel = new URL(proxy)
    const timeout = setTimeout(() => { tunnelRequest.destroy(); reject(new Error(`代理 ${tunnel.host} 在 ${options.timeoutMs ?? 15000} 毫秒内没有回应`)) }, options.timeoutMs ?? 15000)
    const finish = (error: Error | null, answer?: Answer): void => { clearTimeout(timeout); if (error) reject(error); else resolve(answer!) }
    const tunnelRequest = http.request({ host: tunnel.hostname, port: Number(tunnel.port) || 80, method: 'CONNECT',
      path: `${target.hostname}:${target.port || 443}`, headers: { host: `${target.hostname}:${target.port || 443}` } })
    tunnelRequest.once('error', error => finish(new Error(`连不上代理 ${tunnel.host}：${error.message}`)))
    tunnelRequest.once('connect', (reply, socket) => {
      if (reply.statusCode !== 200) { socket.destroy(); finish(new Error(`代理拒绝建立隧道：HTTP ${reply.statusCode}`)); return }
      if (target.protocol !== 'https:') { socket.destroy(); finish(new Error('代理只用于 https 请求')); return }
      // The request is written by hand: a fresh Agent refuses a pre-dialled socket, and this needs the tunnel socket.
      const secure = tls.connect({ socket, servername: target.hostname })
      const head = [`POST ${target.pathname}${target.search} HTTP/1.1`, `Host: ${target.host}`, `Content-Type: ${contentType}`,
        `Content-Length: ${payload.byteLength}`, 'Connection: close', '', ''].join('\r\n')
      const chunks: Buffer[] = []
      secure.once('secureConnect', () => { secure.write(head); secure.write(payload) })
      secure.on('data', (chunk: Buffer) => chunks.push(chunk))
      secure.once('error', error => { socket.destroy(); finish(new Error(`经代理连接 ${target.host} 失败：${error.message}`)) })
      secure.once('close', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const split = raw.indexOf('\r\n\r\n')
        if (split < 0) { finish(new Error(`代理转发回来的是空响应（${raw.slice(0, 60)}）`)); return }
        const lines = raw.slice(0, split).split('\r\n')
        const status = Number(lines[0]?.split(' ')[1] ?? 0)
        const headers = new Map(lines.slice(1).map(line => {
          const at = line.indexOf(':')
          return [line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()]
        }))
        const body = /chunked/i.test(headers.get('transfer-encoding') ?? '') ? dechunk(raw.slice(split + 4)) : raw.slice(split + 4)
        finish(null, { status, text: body })
      })
    })
    tunnelRequest.end()
  })
}

/** Joins a chunked body, which Telegram answers getUpdates with. */
function dechunk(raw: string): string {
  let rest = raw
  let text = ''
  while (rest.length > 0) {
    const eol = rest.indexOf('\r\n')
    if (eol < 0) break
    const size = Number.parseInt(rest.slice(0, eol).split(';')[0]?.trim() ?? '', 16)
    if (!Number.isFinite(size) || size <= 0) break
    text += rest.slice(eol + 2, eol + 2 + size)
    rest = rest.slice(eol + 2 + size + 2)
  }
  return text
}
