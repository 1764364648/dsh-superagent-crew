/**
 * Outbound network 收口：worker 只能访问公网目标，访问本机回环、内网私有段、链路本地或云元数据地址的请求一律拒绝。
 *
 * 这里是判定器而不是防火墙：DSH 的 worker 子进程与宿主同一个 OS 用户，真正的边界在
 * {@link ./environment.ts} 的命令 shim、{@link ../app/role-policy.ts} 的 shell 命令检查，以及
 * {@link ../app/governance.ts} 的工具网关。三处共用同一份判定，才不会出现"换个入口就漏"。
 * 判定是纯函数，不解析 DNS：一个域名解析到内网的情况无法在这里看穿，所以域名白名单仍然必须显式给出。
 */
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

/** The reason a host literal stays inside the machine or the private network, or `undefined` when it is public. */
export function privateHostReason(host: string): string | undefined {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!clean) return undefined
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean === 'localdomain' || clean.endsWith('.localdomain')) return 'loopback'
  if (clean === '::1' || clean === '::' || clean === '0:0:0:0:0:0:0:1') return 'loopback'
  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10) are the IPv6 equivalents of 10/8 and 169.254/16.
  if (/^f[cd][0-9a-f]{2}:/.test(clean)) return 'private (IPv6 ULA)'
  if (/^fe[89ab][0-9a-f]:/.test(clean)) return 'link-local (IPv6)'
  const mapped = clean.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (mapped) return privateHostReason(mapped[1]!)
  const quad = clean.match(IPV4)
  if (!quad) return undefined
  const octets = quad.slice(1).map(part => Number(part))
  if (octets.some(part => part > 255)) return 'invalid address'
  const [a, b] = octets as [number, number, number, number]
  if (a === 0) return 'this-network (0.0.0.0/8)'
  if (a === 127) return 'loopback (127.0.0.0/8)'
  if (a === 10) return 'private (10.0.0.0/8)'
  if (a === 172 && b >= 16 && b <= 31) return 'private (172.16.0.0/12)'
  if (a === 192 && b === 168) return 'private (192.168.0.0/16)'
  if (a === 100 && b >= 64 && b <= 127) return 'carrier-grade NAT (100.64.0.0/10)'
  if (a === 169 && b === 254) return 'link-local / cloud metadata (169.254.0.0/16)'
  if (a === 198 && (b === 18 || b === 19)) return 'benchmark (198.18.0.0/15)'
  if (a >= 224) return 'multicast or reserved'
  return undefined
}

/** `host` of one absolute URL, or `undefined` when the value is not one. */
export function urlHost(raw: string): string | undefined {
  try { return new URL(raw).hostname.toLowerCase() } catch { return undefined }
}

/** The role's domain whitelist, `undefined` for a legacy profile that declares none; an empty list denies every host. */
export function domainRefusal(allow: readonly string[] | undefined, host: string): string | undefined {
  if (allow === undefined) return undefined
  if (allow.length === 0) return 'this role has no network domain whitelist'
  if (allow.includes('*')) return undefined
  const ok = allow.some(item => {
    const domain = item.toLowerCase()
    return domain === host || (domain.startsWith('*.') && host.endsWith(domain.slice(1)))
  })
  return ok ? undefined : `host "${host}" is not in this role's domain whitelist`
}

/**
 * Why a URL may not be dialled from a worker, or `undefined` when it may.
 * Private targets are refused before the whitelist so `allowDomains: ['*']` cannot reach the orchestrator.
 */
export function outboundRefusal(raw: string, allow?: readonly string[]): string | undefined {
  const host = urlHost(raw)
  if (!host) return 'web_fetch needs a valid absolute URL'
  const privateReason = privateHostReason(host)
  if (privateReason) return `host "${host}" is ${privateReason}; workers may not reach the machine or its private network`
  return domainRefusal(allow, host)
}

/** Programs whose arguments name a network target; only these are scanned, so an ordinary command keeps its words. */
const NETWORK_PROGRAMS = ['curl', 'wget', 'nc', 'ncat', 'netcat', 'telnet', 'ssh', 'scp', 'sftp', 'ftp', 'rsync',
  'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'test-netconnection', 'ping', 'tracert', 'curl.exe']

/** Strip a URL down to its host, or `undefined` for a bare word such as a local file name. */
function hostOfToken(token: string): string | undefined {
  const url = token.match(/^[a-z][a-z0-9+.-]*:\/\/([^/\s'"`]+)/i)
  if (url) {
    const authority = url[1]!
    const withoutUser = authority.slice(authority.lastIndexOf('@') + 1)
    if (withoutUser.startsWith('[')) return withoutUser.slice(0, withoutUser.indexOf(']') + 1)
    return withoutUser.split(':')[0]
  }
  const authority = token.match(/^([a-z0-9._~-]+):(\d{1,5})(?:[/?#].*)?$/i)
  if (authority) return authority[1]
  // scp, ssh and rsync spell a target as `user@host:path`.
  const userHost = token.match(/^[^\s@]+@([a-z0-9._~-]+)(?::.*)?$/i)
  if (userHost) return userHost[1]
  const hostOnly = token.match(/^([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/?#].*)?$/i)
  return hostOnly?.[1]
}

/** Flags whose next word is a value that never names the target: an output file, a header, a body, a cookie, a timeout. */
const VALUE_FLAGS = new Set(['-o', '--output', '-H', '--header', '-d', '--data', '--data-raw', '--data-binary',
  '-b', '--cookie', '-A', '--user-agent', '-e', '--referer', '-T', '--upload-file', '-w', '--write-out', '-x', '--proxy',
  '-c', '--cookie-jar', '-K', '--config', '--cacert', '--cert', '--key', '-u', '--user', '-F', '--form', '-m',
  '--max-time', '--retry', '--retry-delay', '--connect-timeout', '--out-file', '-outfile', '-uri', '-method'])

/** Every host named by one shell segment, ignoring flags, their plain values and redirections. */
export function segmentHosts(segment: string): string[] {
  const words = segment.trim().split(/\s+/).map(word => word.replace(/^["']|["']$/g, ''))
  const program = words[0]?.replace(/\\/g, '/').split('/').pop()?.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase()
  if (!program || !NETWORK_PROGRAMS.includes(program)) return []
  const hosts: string[] = []
  let skipValue = false
  for (const word of words.slice(1)) {
    if (skipValue) { skipValue = false; continue }
    if (!word || word.startsWith('>')) continue
    if (word.startsWith('-')) {
      // PowerShell writes `-Uri https://…` and `-OutFile x`; the value after such a flag is never the target.
      if (VALUE_FLAGS.has(word)) skipValue = true
      continue
    }
    const host = hostOfToken(word)
    if (host) hosts.push(host)
  }
  return hosts
}

/**
 * Why one shell segment may not reach its network target, or `undefined` when it may. Private targets are refused
 * even without a domain whitelist: a worker has no reason to dial the orchestrator, another local service, or a cloud
 * metadata endpoint. A domain whitelist, when the role declares one, still applies on top.
 */
export function segmentRefusal(segment: string, allow?: readonly string[]): string | undefined {
  for (const host of segmentHosts(segment)) {
    const privateReason = privateHostReason(host)
    if (privateReason) return `"${host}" is ${privateReason}; workers may not reach the machine or its private network`
    const domainReason = domainRefusal(allow, host)
    if (domainReason) return domainReason
  }
  return undefined
}
