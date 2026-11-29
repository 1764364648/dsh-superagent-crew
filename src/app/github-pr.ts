/** Read a GitHub pull request and its check rollup through the authenticated `gh` CLI. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { ProjectPullRequest, ProjectPullRequestCheck } from './projects.ts'

export type GhRunner = (args: string[]) => Promise<string>

interface GhCheckRun {
  __typename?: string
  name?: string
  context?: string
  status?: string
  conclusion?: string | null
  state?: string
  detailsUrl?: string
  targetUrl?: string
}

interface GhPullRequest {
  number: number
  url: string
  state: string
  mergeable?: string
  headRefName?: string
  headRefOid?: string
  baseRefName?: string
  mergedAt?: string | null
  statusCheckRollup?: GhCheckRun[] | null
}

const CHECK_FIELDS = 'number,url,state,mergeable,headRefName,headRefOid,baseRefName,mergedAt,statusCheckRollup'

/** Parse `https://github.com/<owner>/<repo>/pull/<number>` without accepting arbitrary hosts or paths. */
export function parseGitHubPullRequestUrl(value: string): { repository: string; number: number } {
  let parsed: URL
  try { parsed = new URL(value.trim()) } catch { throw new Error('PR 链接不合法') }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') throw new Error('只支持 https://github.com 的 PR 链接')
  const parts = parsed.pathname.split('/').filter(Boolean)
  const number = parts[3]
  if (parts.length !== 4 || parts[2] !== 'pull' || !number || !/^\d+$/.test(number)) throw new Error('PR 链接格式应为 https://github.com/owner/repo/pull/123')
  return { repository: `${parts[0]}/${parts[1]}`, number: Number(number) }
}

const checkStatus = (check: GhCheckRun): ProjectPullRequestCheck['status'] => {
  const conclusion = (check.conclusion ?? '').toUpperCase()
  const state = (check.state ?? '').toUpperCase()
  const status = (check.status ?? '').toUpperCase()
  if (conclusion === 'SUCCESS' || state === 'SUCCESS') return 'passed'
  if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(conclusion)
    || ['FAILURE', 'ERROR'].includes(state)) return 'failed'
  if (status && status !== 'COMPLETED') return 'pending'
  if (conclusion || state) return 'pending'
  return 'pending'
}

const normalizeCheck = (check: GhCheckRun): ProjectPullRequestCheck => {
  const status = checkStatus(check)
  const raw = (check.conclusion ?? check.state ?? check.status ?? 'unknown').toUpperCase()
  return {
    name: check.name ?? check.context ?? 'check',
    status,
    detail: raw,
    ...(check.detailsUrl ?? check.targetUrl ? { url: check.detailsUrl ?? check.targetUrl } : {}),
  }
}

/** All checks must be green. No checks at all is pending, never passed. */
export function checksState(checks: ProjectPullRequestCheck[]): ProjectPullRequest['checksStatus'] {
  if (checks.some(check => check.status === 'failed')) return 'failed'
  if (checks.length === 0 || checks.some(check => check.status === 'pending')) return 'pending'
  return 'passed'
}

/** Built-in runner: try the configured path, PATH, then the standard Windows install location. */
export const defaultGhRunner: GhRunner = async args => {
  const candidates = [process.env.DSH_GH_PATH, 'gh', 'C:\\Program Files\\GitHub CLI\\gh.exe']
    .filter((candidate): candidate is string => !!candidate)
  let lastError: unknown
  for (const candidate of candidates) {
    try {
      return await new Promise<string>((resolve, reject) => {
        execFile(candidate, args, { windowsHide: true, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
          if (error) { reject(new Error(stderr.trim() || error.message)); return }
          resolve(stdout)
        })
      })
    } catch (error) { lastError = error }
  }
  throw new Error(`无法执行 gh：${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

export async function inspectGitHubPullRequest(url: string, runGh: GhRunner = defaultGhRunner): Promise<ProjectPullRequest> {
  const { repository, number } = parseGitHubPullRequestUrl(url)
  const output = await runGh(['pr', 'view', String(number), '--repo', repository, '--json', CHECK_FIELDS])
  let raw: GhPullRequest
  try { raw = JSON.parse(output) as GhPullRequest } catch { throw new Error('gh 返回的 PR 数据不是合法 JSON') }
  if (!raw || typeof raw.number !== 'number' || typeof raw.state !== 'string') throw new Error('gh 返回的 PR 数据缺少 number/state')
  const checks = (raw.statusCheckRollup ?? []).map(normalizeCheck)
  const state = raw.state.toLowerCase()
  if (state !== 'open' && state !== 'merged' && state !== 'closed') throw new Error(`未知 PR 状态：${raw.state}`)
  return {
    provider: 'github',
    repository,
    number: raw.number,
    url: raw.url,
    state,
    checksStatus: checksState(checks),
    checks,
    checkedAt: new Date().toISOString(),
    ...(raw.mergeable ? { mergeable: raw.mergeable } : {}),
    ...(raw.headRefName ? { headRefName: raw.headRefName } : {}),
    ...(raw.headRefOid ? { headSha: raw.headRefOid } : {}),
    ...(raw.baseRefName ? { baseRefName: raw.baseRefName } : {}),
    ...(raw.mergedAt ? { mergedAt: raw.mergedAt } : {}),
  }
}

/** Parse `https://github.com/<owner>/<repo>/issues/<number>` without accepting arbitrary hosts or paths. */
export function parseGitHubIssueUrl(value: string): { repository: string; number: number } {
  let parsed: URL
  try { parsed = new URL(value.trim()) } catch { throw new Error('Issue 链接不合法') }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') throw new Error('只支持 https://github.com 的 Issue 链接')
  const parts = parsed.pathname.split('/').filter(Boolean)
  const number = parts[3]
  if (parts.length !== 4 || parts[2] !== 'issues' || !number || !/^\d+$/.test(number)) throw new Error('Issue 链接格式应为 https://github.com/owner/repo/issues/123')
  return { repository: `${parts[0]}/${parts[1]}`, number: Number(number) }
}

/** Stable, short digest of the issue text a project was planned from; used to detect requirement drift. */
export function issueFingerprint(title: string, body: string): string {
  return createHash('sha256').update(`${title.trim()}\u0000${body.trim()}`).digest('hex').slice(0, 24)
}

/** Read a GitHub issue's real title/body so a project requirement is not retyped by hand. */
export async function inspectGitHubIssue(url: string, runGh: GhRunner = defaultGhRunner): Promise<{ repository: string; number: number; title: string; body: string; url: string; state: string }> {
  const { repository, number } = parseGitHubIssueUrl(url)
  const output = await runGh(['issue', 'view', String(number), '--repo', repository, '--json', 'title,body,url,number,state'])
  let raw: { title?: string; body?: string; url?: string; number?: number; state?: string }
  try { raw = JSON.parse(output) as typeof raw } catch { throw new Error('gh 返回的 Issue 数据不是合法 JSON') }
  if (!raw.title || typeof raw.number !== 'number') throw new Error('gh 返回的 Issue 数据缺少 title/number')
  return { repository, number: raw.number, title: raw.title, body: raw.body ?? '', url: raw.url ?? url, state: raw.state ?? 'OPEN' }
}


export function parseGitHubRemote(value: string): string | undefined {
  const remote = value.trim()
  let match = remote.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  if (!match) match = remote.match(/^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  if (!match) match = remote.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  if (!match) match = remote.match(/^(?:https?:\/\/|ssh:\/\/)git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  return match ? `${match[1]}/${match[2]}` : undefined
}

/** Read the repository's default branch through `gh`; falls back to main when the CLI cannot answer. */
export async function defaultGitHubBranch(repository: string, runGh: GhRunner = defaultGhRunner): Promise<string> {
  try {
    const output = await runGh(['repo', 'view', repository, '--json', 'defaultBranchRef'])
    const raw = JSON.parse(output) as { defaultBranchRef?: { name?: string } }
    if (raw.defaultBranchRef?.name) return raw.defaultBranchRef.name
  } catch { /* fall through to the conventional branch */ }
  return 'main'
}

/** Find an open PR for a head branch, creating one when none exists, and return its inspected rollup. */
export async function ensureGitHubPullRequest(input: {
  repository: string; head: string; base: string; title: string; body: string; runGh?: GhRunner
}): Promise<ProjectPullRequest> {
  const runGh = input.runGh ?? defaultGhRunner
  let url: string | undefined
  try {
    const listed = await runGh(['pr', 'list', '--repo', input.repository, '--head', input.head, '--state', 'open', '--json', 'url', '--limit', '5'])
    const rows = JSON.parse(listed) as { url?: string }[]
    url = rows.find(row => typeof row.url === 'string')?.url
  } catch { /* no list match: create below */ }
  if (!url) {
    const created = await runGh(['pr', 'create', '--repo', input.repository, '--head', input.head, '--base', input.base,
      '--title', input.title.slice(0, 240), '--body', input.body.slice(0, 8000)])
    url = created.split(/\s+/).find(part => /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(part))
    if (!url) {
      const listed = await runGh(['pr', 'list', '--repo', input.repository, '--head', input.head, '--state', 'open', '--json', 'url', '--limit', '5'])
      url = (JSON.parse(listed) as { url?: string }[]).find(row => typeof row.url === 'string')?.url
    }
  }
  if (!url) throw new Error('gh 没有返回 PR 链接，可能是权限或分支尚未推送')
  return inspectGitHubPullRequest(url, runGh)
}
