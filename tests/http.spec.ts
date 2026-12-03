import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { registerHttp } from '../src/app/http.ts'
import { PromptConflict } from '../src/app/prompts.ts'
import { SettingsConflict } from '../src/app/settings.ts'
import type { HttpHost } from '../src/app/http.ts'
import { Store } from '../src/app/store.ts'
import { SettingsSchema } from '../src/policy.ts'
import { SetupError } from '../src/setup.ts'

type Handler = (req: unknown, res: unknown) => Promise<void>
type Headers = Record<string, string | undefined>
/** Mount management HTTP routes on a fake web server and return a request helper that includes default panel headers. */
function serve(runtime: Partial<Record<keyof HttpHost, unknown>>, host = '127.0.0.1') {
  let handler: Handler = async () => {}
  const ctx = { webServer: { host, port: 3082, register: (route: { handler: Handler }) => { handler = route.handler; return () => {} } } }
  registerHttp(ctx as never, { ready: Promise.resolve(), ...runtime } as unknown as HttpHost)
  // A response that can also record a header, so the panel cookie the handler hands out can be replayed by this helper.
  const setCookies: string[] = []
  const call = async (method: string, path: string, body?: unknown, headers: Headers = {}) => {
    let status = 0, text = ''
    const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
    const sent = Object.fromEntries(Object.entries({ host: '127.0.0.1:3082', 'x-orchestrator-request': '1', ...headers }).filter(([,
      value]) => value !== undefined))
    const req = { method, url: `/orchestrator/api/${path}`, headers: sent, async *[Symbol.asyncIterator]() { yield* chunks } }
    await handler(req, { writeHead: (code: number) => { status = code }, end: (data: string) => { text = data },
      setHeader: (name: string, value: string) => { if (name === 'set-cookie') setCookies.push(value) } })
    return { status, body: JSON.parse(text) as Record<string, unknown> }
  }
  return Object.assign(call, { setCookies })
}

it('accepts the verification block the panel sends when creating a project', async () => {
  const seen: unknown[] = []
  const call = serve({ createProject: (input: unknown) => {
    seen.push(input)
    return { id: 'p1', title: 't', repository: '' }
  } })
  const result = await call('POST', 'governance/projects', { requirement: '给 示例项目 增加崩溃日志一键导出，导出前脱敏。',
    staffing: { source: 'model', roles: ['implementer'], assignments: [{ role: 'implementer', wakerId: 'w-1' }] },
    verification: { enforced: true, mode: 'auto', minReviewerModels: 1, maxDiffLines: 200, maxReviewDiffLines: 400,
      mutationThreshold: 80, maxContextFiles: 6, maxContextChars: 48_000, sastBaseline: '.dsh/sast-baseline.json',
      confidenceThreshold: 0, maxReviewTokens: 250_000, maxReviewMinutes: 30, allowRiskAcceptance: true }, maxParallel: 1 })
  expect(result.status).toBe(200)
  expect(seen[0]).toMatchObject({ maxParallel: 1, verification: { maxContextFiles: 6 } })
  const parallel = await call('POST', 'governance/projects', { requirement: '并行请求应被拒绝', maxParallel: 2 })
  expect(parallel.status).toBe(400)
})

it('answers each kind of failure with its own status', async () => {
  const saves: unknown[] = []
  const call = serve({
    store: { tickets: { get: () => undefined }, blockRevision: () => 0 },
    sources: { instances: () => [{ id: 'github' }] },
    settings: { save: async (...args: unknown[]) => {
      saves.push(args)
      if (args[1] === 'stale') throw new SettingsConflict('Settings changed. Reload before saving.')
      if (args[1] === 'invalid') z.object({ maxWorkers: z.number() }).parse({})
      if (args[1] === 'refused') throw new SetupError('agentCliUnset')
      if (args[1] === 'broken') throw new Error('disk full')
      return { saved: true, revision: 1, restarting: false }
    } },
  })
  expect(await call('PUT', 'settings/executor', { value: 'stale', revision: 0 })).toMatchObject({ status: 409 })
  expect(await call('PUT', 'settings/executor', { value: 'invalid', revision: 0 })).toMatchObject({ status: 400, body: { issues: [{ path: 'maxWorkers' }] } })
  expect(await call('PUT', 'settings/source:github', { value: 'refused', revision: 0 })).toMatchObject({ status: 400, body: { setup: { code: 'agentCliUnset', place: 'github' } } })
  expect(await call('PUT', 'settings/executor', { value: 'broken', revision: 0 })).toEqual({ status: 500, body: { error: 'disk full' } })
  // Block names are validated before calling settings.save: reject unknown blocks or non-existent Sources.
  expect(await call('PUT', 'settings/pause', { value: {}, revision: 0 })).toMatchObject({ status: 400 })
  expect(await call('PUT', 'settings/source:feishu', { value: {}, revision: 0 })).toEqual({ status: 404, body: { error: 'Source not found' } })
  expect(saves).toHaveLength(4)
  expect(await call('POST', 'tickets/t9/retry')).toEqual({ status: 404, body: { error: 'Ticket not found' } })
  expect(await call('GET', 'nothing/here')).toEqual({ status: 404, body: { error: 'Unknown operation' } })
  expect(await call('POST', 'executor/pause', 'not json')).toEqual({ status: 400, body: { error: 'The request body is not JSON' } })
})

it('imports a skill folder through the workforce endpoint and reports a conflict without overwriting', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'skill-route-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = directory
  try {
    const call = serve({
      governance: { snapshot: () => {}, audit: () => {} },
      skillCatalog: async () => ({ skills: [{ name: 'route-skill', description: 'Imported route skill', source: 'user-dsh',
        modelInvocable: true, userInvocable: true }] }),
    })
    const content = Buffer.from('---\nname: route-skill\ndescription: Imported route skill\n---\n# Route\n').toString('base64')
    const first = await call('POST', 'skills/import', { folder: 'route-skill', files: [{ path: 'SKILL.md', content }] })
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ imported: { name: 'route-skill', files: 1, overwritten: false },
      catalog: { skills: [{ name: 'route-skill' }] } })
    const second = await call('POST', 'skills/import', { folder: 'route-skill', files: [{ path: 'SKILL.md', content }] })
    expect(second).toEqual({ status: 409, body: { error: 'Skill "route-skill" is already installed' } })
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(directory, { recursive: true, force: true })
  }
})

it('decodes path parameters and parses each route\'s query', async () => {
  const seen: unknown[] = []
  const call = serve({
    store: { settings: () => SettingsSchema.parse({}),
      read: { decisions: (filter: unknown, offset: number, limit: number) => { seen.push({ filter, offset, limit }); return { items: [], more: false } } } },
    links: () => () => ({ url: '', label: { zh: '', en: '' } }),
    engine: { unsubscribe: (key: string) => { seen.push(key); return true } },
    sessions: { delivery: async () => 'injected' },
  })
  expect(await call('POST', `threads/${encodeURIComponent('feishu:oc_1:om/root')}/unsubscribe`)).toMatchObject({ status: 200, body: { context_delivery: 'injected' } })
  // Invalid offsets default to 0, and limits above the route maximum are clamped.
  expect(await call('GET', 'decisions?kind=accept%2Creopen&limit=500&offset=x&window=24h')).toEqual({ status: 200, body: { items: [], next_offset: null } })
  expect(seen).toEqual(['feishu:oc_1:om/root', { filter: { kinds: ['accept', 'reopen'], since: expect.any(String) }, offset: 0, limit: 200 }])
})

it('answers only a same-origin request from the panel on the loopback address', async () => {
  const call = serve({ sessions: { delivery: async () => 'injected' }, engine: { unsubscribe: () => true } })
  const post = (headers: Headers) => call('POST', 'threads/github%3A1/unsubscribe', undefined, headers)
  for (const headers of [{ 'x-orchestrator-request': undefined }, { host: 'evil.example:3082' }, { host: '127.0.0.1:9999' },
    { origin: 'http://evil.example' }, { host: 'localhost:3082', origin: 'http://127.0.0.1:3082' }]) {
    expect(await post(headers), JSON.stringify(headers)).toEqual({ status: 403,
      body: { error: 'Same-origin management request required' } })
  }
  expect(await post({ host: 'localhost:3082', origin: 'http://localhost:3082' })).toMatchObject({ status: 200 })
  // Management routes require a loopback Web server.
  expect(() => serve({}, '0.0.0.0')).toThrow('Orchestrator management requires a loopback Web server')
})

it('answers a prompt save that lost a race with 409, and a settings body over 128 KiB with 400', async () => {
  const saves: unknown[] = []
  const call = serve({
    machine: { promptMaxChars: { get: () => 100_000 } },
    store: { atomic: (work: () => unknown) => work(), blockRevision: () => 0 },
    prompts: { save: () => { throw new PromptConflict('Prompt version changed to 3; compare the latest version before saving') } },
    sessions: { notify: () => {}, delivery: async () => 'injected' },
    settings: { save: async (...args: unknown[]) => { saves.push(args); return { saved: true, revision: 1, restarting: false } } },
  })
  expect(await call('PUT', 'prompts', { config: {}, baseRevision: 2 }))
    .toEqual({ status: 409, body: { error: 'Prompt version changed to 3; compare the latest version before saving' } })
  const value = { prepare: 'x'.repeat(128 * 1024) }
  expect(await call('PUT', 'settings/executor', { value, revision: 0 })).toEqual({ status: 400,
    body: { error: `Request exceeds ${128 * 1024} bytes` } })
  expect(saves).toEqual([])
})

it('creates, refuses duplicate names and deletes permission presets over HTTP with an audit trail', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'permission-route-'))
  const store = new Store(join(directory, 'db.sqlite'))
  const snapshots: string[] = []
  const audits: unknown[] = []
  try {
    const call = serve({ store, teamAvailable: () => false,
      governance: { snapshot: (_actor: string, why: string) => { snapshots.push(why) }, audit: (entry: unknown) => { audits.push(entry) } } })
    const created = await call('POST', 'workforce/permissions', { draft: { name: '只读巡检', description: '看代码和日志',
      tools: ['read', 'grep', 'read'] } })
    expect(created.status).toBe(200)
    expect(created.body).toMatchObject({ preset: { id: expect.stringMatching(/^pm-/), name: '只读巡检', tools: ['read', 'grep'] },
      presets: [{ name: '只读巡检', tools: ['read', 'grep'] }] })
    const id = (created.body.preset as { id: string }).id
    const duplicate = await call('POST', 'workforce/permissions', { draft: { name: '只读巡检', tools: ['read'] } })
    expect(duplicate.status).toBe(409)
    const unknownField = await call('POST', 'workforce/permissions', { draft: { name: 'x', tools: ['read'] }, label: 'extra' })
    expect(unknownField.status).toBe(400)
    const renamed = await call('POST', 'workforce/permissions', { id, draft: { name: '只读巡检 2', tools: ['read'] } })
    expect(renamed.status).toBe(200)
    expect(renamed.body).toMatchObject({ preset: { id, name: '只读巡检 2', tools: ['read'] } })
    const deleted = await call('DELETE', `workforce/permissions/${id}`)
    expect(deleted).toEqual({ status: 200, body: { deleted: id, presets: [] } })
    expect(await call('DELETE', `workforce/permissions/${id}`)).toEqual({ status: 404,
      body: { error: 'Permission preset not found' } })
    expect(snapshots.length).toBeGreaterThan(0)
    expect(audits).toEqual([expect.objectContaining({ action: 'save-permission-preset' }),
      expect.objectContaining({ action: 'save-permission-preset' }),
      expect.objectContaining({ action: 'delete-permission-preset' })])
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }) }
})

it('refuses an approval sent without the panel cookie, and takes one that carries it', async () => {
  const audits: { action?: string }[] = []
  const decisions: unknown[][] = []
  const call = serve({ governance: {
    audit: (event: { action: string }) => { audits.push(event); return event },
    decideApproval: (...args: unknown[]) => { decisions.push(args); return { id: args[0], state: args[1] } },
  } })
  const anonymous = await call('POST', 'governance/approvals/ap-1', { state: 'approved', challenge: 'AAAAAAAAAA' })
  expect(anonymous.status).toBe(403)
  expect(decisions).toHaveLength(0)
  expect(audits.map(item => item.action)).toEqual(['endpoint-refused'])
  // The panel page's first request gets the cookie; a later request from the same browser carries it and may sign.
  await call('GET', 'state')
  const cookie = call.setCookies.at(-1)!.split(';')[0]!
  expect(cookie).toMatch(/^dsh_panel=[0-9a-f]{32}$/)
  const signed = await call('POST', 'governance/approvals/ap-1', { state: 'approved', challenge: 'ABCDEF1234' }, { cookie })
  expect(signed.status).toBe(200)
  expect(decisions).toEqual([['ap-1', 'approved', 'panel', undefined, 'ABCDEF1234']])
  // A decision without a code is a bad request before any bookkeeping runs.
  expect((await call('POST', 'governance/approvals/ap-1', { state: 'approved' }, { cookie })).status).toBe(400)
})

it('refuses a gate, a release and the brake without the panel cookie, while a machine review still writes', async () => {
  const audits: { action?: string; detail?: string }[] = []
  const gates: unknown[][] = []
  const reviews: unknown[][] = []
  const brakes: unknown[][] = []
  const call = serve({
    governance: { audit: (event: { action: string; detail?: string }) => { audits.push(event); return event },
      setKillSwitch: (...args: unknown[]) => { brakes.push(args); return { active: args[0] } } },
    decideProjectGate: (...args: unknown[]) => { gates.push(args); return { id: args[0] } },
    recordReview: (...args: unknown[]) => { reviews.push(args); return { id: args[0] } },
  })
  // A worker holds the shared token and the two management headers; it never holds this run's HttpOnly cookie.
  for (const [path, body] of [['governance/projects/p1/gates/release', { state: 'approved', evidence: 'looks fine' }],
    ['governance/projects/p1/release', { state: 'approved' }], ['governance/kill-switch', { active: true, reason: 'x' }]] as const) {
    expect(await call('POST', path, body), path).toEqual({ status: 403,
      body: { error: '这项决定必须由人在本机面板上确认：这次请求没有面板会话，程序不能代替人批准' } })
  }
  expect(gates).toHaveLength(0)
  expect(brakes).toHaveLength(0)
  // The refusal names the route, so an alert says which verdict a program tried to sign.
  expect(audits.map(item => item.action)).toEqual(['endpoint-refused', 'endpoint-refused', 'endpoint-refused'])
  expect(audits[0]!.detail).toContain('governance/projects/:id/gates/:gateId')
  // A machine review is not a person's verdict: a reviewer model submits it through the same header, so it stays open.
  expect((await call('POST', 'governance/projects/p1/reviews/1', { verdict: 'passed', summary: 'ok' })).status).toBe(200)
  expect(reviews).toHaveLength(1)
  // The panel page's first request gets the cookie; the browser replays it and may actually sign.
  await call('GET', 'state')
  const cookie = call.setCookies.at(-1)!.split(';')[0]!
  const signed = await call('POST', 'governance/projects/p1/gates/release', { state: 'approved', evidence: 'looks fine' }, { cookie })
  expect(signed.status).toBe(200)
  expect(gates).toEqual([['p1', 'release', 'approved', 'looks fine', 'panel']])
})
