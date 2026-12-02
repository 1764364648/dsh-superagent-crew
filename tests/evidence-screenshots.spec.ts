/** Test resources travel from the dispatch to the worker, and real screenshots become approval evidence the panel serves. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { androidWork, screenshotRequirement } from '../src/app/evidence.ts'
import { KV } from '../src/kv.ts'
import { pngOf } from './fixtures/image.ts'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'

let h: Host | undefined
afterEach(async () => { await h?.stop(); h = undefined })

const RESOURCES = ['Android 真机 Pixel 7，USB 连接，无线调试已开', 'Android 模拟器 API 34']
/** A ready report now needs a typed handoff before any other gate is judged. */
const READY = { to: 'person', artifacts: ['src/app/settings.ts'], evidence: ['tests passed'], open: [], risks: [] }

/** Accept a trigger with declared test resources and return its ticket and worker session. */
async function dispatched(host: Host, resources: string[] = RESOURCES) {
  const trigger = feishu('1', '@bot 改设置页图标位置')
  host.runtime.receive(trigger)
  await host.runtime.idle()
  const result = await host.route({ kind: 'accept', trigger_id: trigger.id, title: '改设置页图标位置', worktree_name: 'move-settings-icon',
    acknowledgement: '收到，改设置页图标位置。', test_resources: resources })
  await host.runtime.idle()
  const ticket = host.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  return { ticket, sessionId: `worker-${ticket.id}` }
}

/** A real 64×64 PNG with varied pixels; it clears the 8 KB floor on its own. */
const REAL_PNG = pngOf()

/** Write a file the size of a real screenshot into the ticket worktree. */
function screenshot(host: Host, ticketId: string, name: string, bytes = 9_000): string {
  const directory = join(host.runtime.store.tickets.get(ticketId)!.execution!.directory!, 'shots')
  mkdirSync(directory, { recursive: true })
  const path = join(directory, name)
  const body = bytes === 9_000 ? REAL_PNG : REAL_PNG.subarray(0, Math.max(0, bytes))
  writeFileSync(path, body)
  return `shots/${name}`
}

it('carries declared test resources into the ticket and tells the worker to test on exactly those', async () => {
  h = await startRuntime()
  const { ticket } = await dispatched(h)
  expect(ticket.execution?.testResources).toEqual(RESOURCES)
  const assignment = ticket.execution?.assignment ?? ''
  expect(assignment).toContain('Test resources declared by the requester')
  expect(assignment).toContain('Pixel 7')
  expect(assignment).toContain('orchestrator_evidence')
})

it('refuses a screenshot outside the worktree or too small to be a real capture, then records a valid one', async () => {
  h = await startRuntime()
  const { ticket, sessionId } = await dispatched(h)
  await expect(h.runTool(sessionId, 'orchestrator_evidence', { screenshots: [{ path: '../escape.png' }] }))
    .rejects.toThrow(/outside this ticket's workspace/)
  const tiny = screenshot(h, ticket.id, 'tiny.png', 100)
  await expect(h.runTool(sessionId, 'orchestrator_evidence', { screenshots: [{ path: tiny }] }))
    .rejects.toThrow(/not a real screenshot/)

  const shot = screenshot(h, ticket.id, 'settings.png')
  const saved = await h.runTool(sessionId, 'orchestrator_evidence', {
    screenshots: [{ path: shot, caption: '设置页：图标已移到标题右侧' }] })
  expect(saved).toMatchObject({ saved: 1, total: 1 })
  const record = h.runtime.governance.screenshots(ticket.id)!
  expect(record.images).toHaveLength(1)
  expect(record.images[0]!.caption).toContain('设置页')
  // The copy lives outside the worktree, so a merge or prune cannot lose the evidence.
  expect(record.images[0]!.path).not.toContain(join(ticket.execution!.directory!, 'shots'))
})

it('blocks the merge gate without screenshots and attaches them to a checkpoint already waiting', async () => {
  h = await startRuntime()
  const { ticket, sessionId } = await dispatched(h)
  // The worker really changed a file, so the merge hold exists; the screenshot is still missing.
  h.runtime.store.set(KV.chat.review(ticket.id), { at: '2026-11-30T00:00:00Z', stat: ' src/client/settings.tsx | 2 +-',
    patch: ['diff --git a/src/client/settings.tsx b/src/client/settings.tsx', '--- a/src/client/settings.tsx',
      '+++ b/src/client/settings.tsx', '@@ -1 +1 @@', '<SettingsIcon slot="title" />', '<SettingsIcon slot="header" />'].join('\n'),
    files: [{ path: 'src/client/settings.tsx', additions: 1, deletions: 1 }], truncated: false })
  const before = h.runtime.mergeCheck(ticket.id).checks.find(check => check.key === 'screenshots')!
  expect(before.ok).toBe(false)
  expect(before.detail).toContain('缺少')
  const pending = h.runtime.governance.approvals()
    .find(item => item.ticket === ticket.id && item.subject === 'merge' && item.state === 'pending')
  expect(pending).toBeDefined()
  expect(pending!.screenshots ?? []).toHaveLength(0)

  const shot = screenshot(h, ticket.id, 'settings.png')
  await h.runTool(sessionId, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页：图标已移到标题右侧' }] })
  const after = h.runtime.mergeCheck(ticket.id).checks.find(check => check.key === 'screenshots')!
  expect(after.ok).toBe(true)
  const patched = h.runtime.governance.approvals().find(item => item.id === pending!.id)!
  expect(patched.screenshots).toHaveLength(1)
  expect(patched.screenshots![0]!.caption).toContain('设置页')
})

it('serves the stored screenshot over the read-only evidence route, and 404s for an unknown ticket', async () => {
  h = await startRuntime()
  const { ticket, sessionId } = await dispatched(h)
  const shot = screenshot(h, ticket.id, 'settings.png')
  await h.runTool(sessionId, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页' }] })

  const served = await h.evidence(`/orchestrator/evidence/${ticket.id}/0`)
  expect(served.status).toBe(200)
  expect(served.headers['content-type']).toBe('image/png')
  expect(served.body.length).toBe(REAL_PNG.length)
  expect((await h.evidence(`/orchestrator/evidence/${ticket.id}/7`)).status).toBe(404)
  expect((await h.evidence('/orchestrator/evidence/unknown-ticket/0')).status).toBe(404)
  // A pre-UUID approval card still points at `1-settings.png`; after a rework replaces the current record, the file
  // name must still resolve from the ticket directory instead of 404ing.
  const oldDir = join(h.runtime.machine.stateDir, 'screenshots', ticket.id.replace(/[^A-Za-z0-9_.-]/g, '_'))
  mkdirSync(oldDir, { recursive: true })
  writeFileSync(join(oldDir, '1-settings.png'), Buffer.concat([REAL_PNG, Buffer.alloc(8_500, 0)]))
  h.runtime.store.delete(KV.governance.screenshots(ticket.id))
  const old = await h.evidence(`/orchestrator/evidence/${ticket.id}/1-settings.png`)
  expect(old.status).toBe(200)
  expect(old.body.length).toBeGreaterThan(8_000)
})

it('refuses a ready report from a ticket with a declared device until a screenshot is recorded', async () => {
  h = await startRuntime()
  const { ticket, sessionId } = await dispatched(h)
  await expect(h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/Ready needs a screenshot/)
  const shot = screenshot(h, ticket.id, 'settings.png')
  await h.runTool(sessionId, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页' }] })
  expect(await h.runTool(sessionId, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY })).toMatchObject({ reported: true })
  expect(h.runtime.store.tickets.get(ticket.id)!.ended).toBeDefined()
})

it('demands a screenshot for a UI-only ticket even when the requester declared no device', async () => {
  h = await startRuntime()
  const trigger = feishu('2', '@bot 把审批页按钮改成圆角')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '审批页按钮圆角', worktree_name: 'round-buttons',
    acknowledgement: '收到，改审批页按钮。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  expect(ticket.execution?.testResources).toBeUndefined()
  // Only a ticket-level review carries the UI file here; the screenshots rule must use the same fallback as the
  // checkpoint, otherwise a UI-only change without a final attempt file would escape the evidence requirement.
  h.runtime.store.set(KV.chat.review(ticket.id), { at: '2026-11-30T00:00:00Z', stat: ' src/client/settings.tsx | 2 +-',
    patch: ['diff --git a/src/client/settings.tsx b/src/client/settings.tsx', '--- a/src/client/settings.tsx',
      '+++ b/src/client/settings.tsx', '@@ -1 +1 @@', '<button />', '<button className="rounded" />'].join('\n'),
    files: [{ path: 'src/client/settings.tsx', additions: 1, deletions: 1 }], truncated: false })
  // The ready report must already demand the screenshot, not defer the check until merge.
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/Ready needs a screenshot/)
  const check = h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'screenshots')!
  expect(check.ok).toBe(false)
  expect(check.detail).toContain('缺少')
  const shot = screenshot(h, ticket.id, 'settings.png')
  await h.runTool(`worker-${ticket.id}`, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页' }] })
  expect(h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'screenshots')!.ok).toBe(true)
  // A new diff inside the same assignment starts a fresh screenshot set: the old screen cannot cover changed code.
  expect(h.runtime.governance.screenshots(ticket.id)?.binding).toBeTruthy()
  h.runtime.store.set(KV.chat.review(ticket.id), { at: '2026-11-30T00:00:00Z', stat: ' src/client/settings.tsx | 4 +-',
    patch: ['diff --git a/src/client/settings.tsx b/src/client/settings.tsx', '--- a/src/client/settings.tsx',
      '+++ b/src/client/settings.tsx', '@@ -1 +1 @@', '<button />', '<button className="rounded-xl" />'].join('\n'),
    files: [{ path: 'src/client/settings.tsx', additions: 2, deletions: 2 }], truncated: false })
  expect(h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'screenshots')!.ok).toBe(false)
})

it('accepts the ticket review as the diff check when the attempt captured no files', async () => {
  h = await startRuntime()
  const { ticket } = await dispatched(h)
  h.runtime.store.set(KV.chat.review(ticket.id), { at: '2026-11-30T00:00:00Z',
    stat: ' src/client/settings.tsx | 2 +-',
    patch: 'diff --git a/src/client/settings.tsx b/src/client/settings.tsx\n--- a/src/client/settings.tsx\n+++ b/src/client/settings.tsx\n@@ -1 +1 @@\n-<SettingsIcon />\n+<SettingsIcon slot="header" />\n',
    files: [{ path: 'src/client/settings.tsx', additions: 1, deletions: 1 }], truncated: false })
  const check = h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'diff')!
  expect(check.ok).toBe(true)
  expect(check.detail).toContain('review 兜底')
})

it('does not let a review captured from an older tree satisfy the diff or evidence check', async () => {
  h = await startRuntime()
  const { ticket } = await dispatched(h)
  const last = ticket.assignments.at(-1)!
  h.runtime.governance.saveAttempt({ ticket: ticket.id, assignmentId: last.id, index: 1,
    at: '2026-11-30T00:00:00Z', base: 'abc1234', head: 'def9999', tree: 'def9999', dirtyAtStart: false,
    untracked: [], stat: '', patch: '', files: [], truncated: false })
  h.runtime.store.set(KV.chat.review(ticket.id), { at: '2026-11-30T00:00:00Z', tree: 'def5678',
    stat: ' src/client/settings.tsx | 2 +-',
    patch: 'diff --git a/src/client/settings.tsx b/src/client/settings.tsx\n--- a/src/client/settings.tsx\n+++ b/src/client/settings.tsx\n@@ -1 +1 @@\n-<SettingsIcon />\n+<SettingsIcon slot="header" />\n',
    files: [{ path: 'src/client/settings.tsx', additions: 1, deletions: 1 }], truncated: false })
  const checks = h.runtime.mergeCheck(ticket.id, { raise: false }).checks
  expect(checks.find(item => item.key === 'diff')!.ok).toBe(false)
  expect(checks.find(item => item.key === 'evidence')!.ok).toBe(false)
})

it('reviews tracked edits that were already dirty when the attempt started instead of hiding them from merge', async () => {
  h = await startRuntime()
  const { ticket } = await dispatched(h)
  const last = ticket.assignments.at(-1)!
  h.runtime.store.delete(KV.governance.attempt(ticket.id, last.id))
  const baseSpawn = h.subprocess.spawn.getMockImplementation()!
  const text = (value: string) => ({ readFrom: () => ({ text: value, nextOffset: value.length, lossy: false }) })
  const done = Promise.resolve({ exitCode: 0, signal: null })
  const patch = 'diff --git a/src/client/settings.tsx b/src/client/settings.tsx\n--- a/src/client/settings.tsx\n+++ b/src/client/settings.tsx\n@@ -1 +1 @@\n-<SettingsIcon />\n+<SettingsIcon slot="header" />\n'
  h.subprocess.spawn.mockImplementation(spec => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    if (argv[0] !== 'git') return baseSpawn(spec)
    const command = argv.slice(1).join(' ')
    if (command === 'status --porcelain') return { done, collected: { stdout: text(' M src/client/settings.tsx'), stderr: text('') } }
    if (command === 'rev-parse HEAD') return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse --git-path index') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command === 'read-tree abc1234' || command === 'add -A') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command === 'write-tree') return { done, collected: { stdout: text('def5678'), stderr: text('') } }
    if (command.includes('diff --numstat')) return { done, collected: { stdout: text('1\t1\tsrc/client/settings.tsx'), stderr: text('') } }
    if (command.includes('diff --stat')) return { done, collected: { stdout: text(' src/client/settings.tsx | 2 +-'), stderr: text('') } }
    if (command.includes('diff --find-renames')) return { done, collected: { stdout: text(patch), stderr: text('') } }
    return baseSpawn(spec)
  })
  const capture = (h.runtime as unknown as { captureAttempt(ticket: string, assignment: string, phase: 'start' | 'end'): Promise<void> })
    .captureAttempt.bind(h.runtime)
  await capture(ticket.id, last.id, 'start')
  await capture(ticket.id, last.id, 'end')
  const evidence = h.runtime.governance.attempt(ticket.id, last.id)!
  expect(evidence.base).toBe('abc1234')
  expect(evidence.dirtyAtStart).toBe(true)
  expect(evidence.files.map(file => file.path)).toEqual(['src/client/settings.tsx'])
  expect(evidence.patch).toContain('SettingsIcon slot="header"')
})

it('does not count a legacy screenshot record without an assignment id as evidence for the current hand-in', async () => {
  h = await startRuntime()
  const { ticket } = await dispatched(h)
  h.runtime.store.set(KV.chat.review(ticket.id), { at: '2026-11-30T00:00:00Z', stat: ' src/client/settings.tsx | 2 +-',
    patch: ['diff --git a/src/client/settings.tsx b/src/client/settings.tsx', '--- a/src/client/settings.tsx',
      '+++ b/src/client/settings.tsx', '@@ -1 +1 @@', '<button />', '<button className="rounded" />'].join('\n'),
    files: [{ path: 'src/client/settings.tsx', additions: 1, deletions: 1 }], truncated: false })
  // A pre-assignment record has no id; it cannot speak for the newest attempt even though it has an image path.
  h.runtime.store.set(KV.governance.screenshots(ticket.id), { ticket: ticket.id, at: '2026-11-30T00:00:00Z',
    images: [{ path: 'shots/legacy.png', caption: '旧截图', bytes: 0 }] })
  const check = h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'screenshots')!
  expect(check.ok).toBe(false)
})

it('refuses an old screenshot when an untracked file appeared after submission', async () => {
  h = await startRuntime()
  const trigger = feishu('6', '@bot 把审批页按钮改成圆角')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '审批页按钮圆角', worktree_name: 'untracked-after-shot',
    acknowledgement: '收到，改审批页按钮。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  const directory = ticket.execution!.directory!
  mkdirSync(join(directory, 'src/client'), { recursive: true })
  writeFileSync(join(directory, 'src/client/governance.tsx'), 'export const rounded = true\n')
  const baseSpawn = h.subprocess.spawn.getMockImplementation()!
  const text = (value: string) => ({ readFrom: () => ({ text: value, nextOffset: value.length, lossy: false }) })
  const done = Promise.resolve({ exitCode: 0, signal: null })
  const patch = 'diff --git a/src/client/governance.tsx b/src/client/governance.tsx\nindex 1111111..2222222 100644\n--- a/src/client/governance.tsx\n+++ b/src/client/governance.tsx\n@@ -1 +1,2 @@\n export const rounded = true\n+// rounded button evidence\n'
  let tree = 'def5678'
  h.subprocess.spawn.mockImplementation(spec => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    if (argv[0] !== 'git') return baseSpawn(spec)
    const command = argv.slice(1).join(' ')
    if (command === 'config --get dsh.base') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.startsWith('merge-base ')) return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse HEAD') return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse abc1234^{tree}') return { done, collected: { stdout: text('base-tree'), stderr: text('') } }
    if (command === 'read-tree abc1234' || command === 'add -A') return { done, collected: { stdout: text(''), stderr: text('') } }
    // The throwaway index includes the untracked file; the real HEAD tree does not.
    if (command === 'write-tree') return { done, collected: { stdout: text(tree), stderr: text('') } }
    if (command === 'status --porcelain') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.includes('diff --numstat')) return { done, collected: { stdout: text('2\t0\tsrc/client/governance.tsx'), stderr: text('') } }
    if (command.includes('diff --stat')) return { done, collected: { stdout: text(' src/client/governance.tsx | 2 ++'), stderr: text('') } }
    if (command.includes('diff --find-renames')) return { done, collected: { stdout: text(patch), stderr: text('') } }
    return baseSpawn(spec)
  })
  const shot = screenshot(h, ticket.id, 'settings-before-untracked.png')
  await h.runTool(`worker-${ticket.id}`, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页' }] })
  // A new untracked UI file changes the tree that merge's git add -A would commit, but not HEAD or the tracked patch.
  writeFileSync(join(directory, 'src/client/evil.tsx'), 'export const evil = true\n')
  tree = 'def9999'
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/Ready needs a screenshot/)
  expect(h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'screenshots')!.ok).toBe(false)
})

it('uses the ticket review fallback when the attempt itself captured no files', async () => {
  h = await startRuntime()
  const trigger = feishu('5', '@bot 把提交控件改圆润')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '把提交控件改圆润', worktree_name: 'review-fallback',
    acknowledgement: '收到，改提交控件。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  const last = ticket.assignments.at(-1)!
  // The attempt starts from a valid-looking base that no longer resolves, so the attempt-level capture cannot get files.
  h.runtime.governance.saveAttempt({ ticket: ticket.id, assignmentId: last.id, index: 1, at: '2026-11-30T00:00:00Z',
    base: 'abc1234', head: 'abc1234', dirtyAtStart: false, untracked: [], stat: '', patch: '', files: [], truncated: false })
  const baseSpawn = h.subprocess.spawn.getMockImplementation()!
  const text = (value: string) => ({ readFrom: () => ({ text: value, nextOffset: value.length, lossy: false }) })
  const ok = Promise.resolve({ exitCode: 0, signal: null })
  const bad = Promise.resolve({ exitCode: 1, signal: null })
  const patch = 'diff --git a/src/client/governance.tsx b/src/client/governance.tsx\nindex 1111111..2222222 100644\n--- a/src/client/governance.tsx\n+++ b/src/client/governance.tsx\n@@ -1 +1,2 @@\n export const rounded = true\n+// rounded control evidence\n'
  h.subprocess.spawn.mockImplementation(spec => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    if (argv[0] !== 'git') return baseSpawn(spec)
    const command = argv.slice(1).join(' ')
    if (command === 'config --get dsh.base') return { done: bad, collected: { stdout: text(''), stderr: text('no base') } }
    if (command.startsWith('merge-base ')) return { done: bad, collected: { stdout: text(''), stderr: text('no merge base') } }
    if (command === 'rev-parse HEAD') return { done: ok, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse abc1234^{tree}') return { done: ok, collected: { stdout: text('def5678'), stderr: text('') } }
    if (command === 'status --porcelain') return { done: ok, collected: { stdout: text(''), stderr: text('') } }
    // The stale attempt base cannot describe the change, but the ticket review against HEAD can.
    if (command.includes('diff') && command.includes('abc1234')) return { done: bad, collected: { stdout: text(''), stderr: text('bad revision') } }
    if (command.includes('diff --numstat') && command.includes('HEAD')) return { done: ok, collected: { stdout: text('2\t0\tsrc/client/governance.tsx'), stderr: text('') } }
    if (command.includes('diff --stat') && command.includes('HEAD')) return { done: ok, collected: { stdout: text(' src/client/governance.tsx | 2 ++'), stderr: text('') } }
    if (command.includes('diff --find-renames') && command.includes('HEAD')) return { done: ok, collected: { stdout: text(patch), stderr: text('') } }
    return baseSpawn(spec)
  })
  expect(h.runtime.store.get(KV.chat.review(ticket.id))).toBeUndefined()
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/Ready needs a screenshot/)
  // The fallback review is the record the merge gate will read, and it carries the UI file.
  expect(h.runtime.store.get(KV.chat.review(ticket.id))?.files).toEqual([{ path: 'src/client/governance.tsx', additions: 2, deletions: 0 }])
})

it('accepts a screenshot submitted before ready, with no edit in between', async () => {
  h = await startRuntime()
  const trigger = feishu('4', '@bot 把审批页按钮改成圆角')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '审批页按钮圆角', worktree_name: 'submit-before-ready',
    acknowledgement: '收到，改审批页按钮。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  const directory = ticket.execution!.directory!
  mkdirSync(join(directory, 'src/client'), { recursive: true })
  writeFileSync(join(directory, 'src/client/governance.tsx'), 'export const rounded = true\n')
  const baseSpawn = h.subprocess.spawn.getMockImplementation()!
  const text = (value: string) => ({ readFrom: () => ({ text: value, nextOffset: value.length, lossy: false }) })
  const done = Promise.resolve({ exitCode: 0, signal: null })
  const patch = 'diff --git a/src/client/governance.tsx b/src/client/governance.tsx\nindex 1111111..2222222 100644\n--- a/src/client/governance.tsx\n+++ b/src/client/governance.tsx\n@@ -1 +1,2 @@\n export const rounded = true\n+// rounded button evidence\n'
  h.subprocess.spawn.mockImplementation(spec => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    if (argv[0] !== 'git') return baseSpawn(spec)
    const command = argv.slice(1).join(' ')
    if (command === 'config --get dsh.base') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.startsWith('merge-base ')) return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse HEAD') return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse abc1234^{tree}') return { done, collected: { stdout: text('def5678'), stderr: text('') } }
    if (command === 'read-tree abc1234' || command === 'add -A') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command === 'write-tree') return { done, collected: { stdout: text('def5678'), stderr: text('') } }
    if (command === 'status --porcelain') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.includes('diff --numstat')) return { done, collected: { stdout: text('2\t0\tsrc/client/governance.tsx'), stderr: text('') } }
    if (command.includes('diff --stat')) return { done, collected: { stdout: text(' src/client/governance.tsx | 2 ++'), stderr: text('') } }
    if (command.includes('diff --find-renames')) return { done, collected: { stdout: text(patch), stderr: text('') } }
    return baseSpawn(spec)
  })
  // Submit first, before any ready: this screenshot must be bound to the real diff by the submit path itself.
  const shot = screenshot(h, ticket.id, 'settings-early.png')
  await h.runTool(`worker-${ticket.id}`, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页' }] })
  // No edit after submit; ready and merge must accept it. Removing the submit freeze makes this fail.
  expect(await h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY })).toMatchObject({ reported: true })
  await h.runtime.idle()
  expect(h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'screenshots')!.ok).toBe(true)
})

it('keeps a screenshot valid through the real submit→ready→merge sequence for UI-only work', async () => {
  h = await startRuntime()
  const trigger = feishu('9', '@bot 把审批页按钮改成圆角')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '审批页按钮圆角', worktree_name: 'round-buttons-real',
    acknowledgement: '收到，改审批页按钮。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  const directory = ticket.execution!.directory!
  mkdirSync(join(directory, 'src/client'), { recursive: true })
  writeFileSync(join(directory, 'src/client/governance.tsx'), 'export const rounded = true\n')
  // The fixture's git is a stub; here it reports the real worktree edit so the ready path captures the review itself.
  const baseSpawn = h.subprocess.spawn.getMockImplementation()!
  const text = (value: string) => ({ readFrom: () => ({ text: value, nextOffset: value.length, lossy: false }) })
  const done = Promise.resolve({ exitCode: 0, signal: null })
  const patch = 'diff --git a/src/client/governance.tsx b/src/client/governance.tsx\nindex 1111111..2222222 100644\n--- a/src/client/governance.tsx\n+++ b/src/client/governance.tsx\n@@ -1 +1,2 @@\n export const rounded = true\n+// rounded button evidence\n'
  let tree = 'def5678'
  h.subprocess.spawn.mockImplementation(spec => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    if (argv[0] !== 'git') return baseSpawn(spec)
    const command = argv.slice(1).join(' ')
    if (command === 'config --get dsh.base') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.startsWith('merge-base ')) return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse HEAD') return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse abc1234^{tree}') return { done, collected: { stdout: text(tree), stderr: text('') } }
    if (command === 'read-tree abc1234' || command === 'add -A') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command === 'write-tree') return { done, collected: { stdout: text(tree), stderr: text('') } }
    if (command === 'status --porcelain') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.includes('diff --numstat')) return { done, collected: { stdout: text('2\t0\tsrc/client/governance.tsx'), stderr: text('') } }
    if (command.includes('diff --stat')) return { done, collected: { stdout: text(' src/client/governance.tsx | 2 ++'), stderr: text('') } }
    if (command.includes('diff --find-renames')) return { done, collected: { stdout: text(patch), stderr: text('') } }
    return baseSpawn(spec)
  })
  // No pre-written review: ready must capture the real UI file itself and demand a screenshot.
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/Ready needs a screenshot/)
  const shot = screenshot(h, ticket.id, 'settings-real.png')
  await h.runTool(`worker-${ticket.id}`, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页' }] })
  // Editing after the screenshot changes the tree; ready must refuse the now-stale screen before the ticket ends.
  writeFileSync(join(directory, 'src/client/governance.tsx'), 'export const rounded = true\n// extra edit after the screen\n')
  tree = 'def9999'
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/Ready needs a screenshot/)
  // Submitting a fresh screen for the final tree lets the report through.
  const shot2 = screenshot(h, ticket.id, 'settings-real-2.png')
  await h.runTool(`worker-${ticket.id}`, 'orchestrator_evidence', { screenshots: [{ path: shot2, caption: '设置页最终版' }] })
  expect(await h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY })).toMatchObject({ reported: true })
  await h.runtime.idle()
  // The screenshot was submitted before the report; the report/finalize recapture must not change the tree binding.
  const check = h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'screenshots')!
  expect(check.ok).toBe(true)
  expect(h.runtime.governance.screenshots(ticket.id)?.binding).toBeTruthy()
})

it('refuses a UI ready report when no diff could be captured, instead of deferring the failure to merge', async () => {
  h = await startRuntime()
  const trigger = feishu('3', '@bot 把审批页按钮改成圆角')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '审批页按钮圆角', worktree_name: 'round-no-diff',
    acknowledgement: '收到，改审批页按钮。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  expect(h.runtime.store.get(KV.chat.review(ticket.id))).toBeUndefined()
  // No UI file and no captured diff: the ticket's own words still make the screen mandatory.
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/Ready needs a screenshot/)
  // A screenshot alone must not turn the same empty diff into a ready report: there is still nothing to merge.
  const shot = screenshot(h, ticket.id, 'no-diff.png')
  await h.runTool(`worker-${ticket.id}`, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '按钮' }] })
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'Done', handoff: READY }))
    .rejects.toThrow(/还没有可审的代码改动/)
  expect(h.runtime.mergeCheck(ticket.id, { raise: false }).checks.find(item => item.key === 'diff')!.ok).toBe(false)
})

it('a failed diff capture after the tree moved drops the old patch instead of reusing it', async () => {
  h = await startRuntime()
  const trigger = feishu('9', '@bot 审批页按钮圆角')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '审批页按钮圆角', worktree_name: 'diff-timeout-after-tree',
    acknowledgement: '收到，改审批页按钮。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  const directory = ticket.execution!.directory!
  mkdirSync(join(directory, 'src/client'), { recursive: true })
  writeFileSync(join(directory, 'src/client/governance.tsx'), 'export const rounded = true\n')
  const baseSpawn = h.subprocess.spawn.getMockImplementation()!
  const text = (value: string) => ({ readFrom: () => ({ text: value, nextOffset: value.length, lossy: false }) })
  const done = Promise.resolve({ exitCode: 0, signal: null })
  const bad = Promise.resolve({ exitCode: 1, signal: null })
  const patch = 'diff --git a/src/client/governance.tsx b/src/client/governance.tsx\n--- a/src/client/governance.tsx\n+++ b/src/client/governance.tsx\n@@ -1 +1,2 @@\n export const rounded = true\n+// rounded\n'
  let tree = 'def5678'
  let diffFails = false
  h.subprocess.spawn.mockImplementation(spec => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    if (argv[0] !== 'git') return baseSpawn(spec)
    const command = argv.slice(1).join(' ')
    if (command === 'config --get dsh.base') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.startsWith('merge-base ')) return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'rev-parse HEAD') return { done, collected: { stdout: text('abc1234'), stderr: text('') } }
    if (command === 'read-tree abc1234' || command === 'add -A') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command === 'write-tree') return { done, collected: { stdout: text(tree), stderr: text('') } }
    if (command === 'status --porcelain') return { done, collected: { stdout: text(''), stderr: text('') } }
    if (command.includes('diff --numstat') || command.includes('diff --stat') || command.includes('diff --find-renames')) {
      if (diffFails) return { done: bad, collected: { stdout: text(''), stderr: text('timed out') } }
      if (command.includes('diff --numstat')) return { done, collected: { stdout: text('2\t0\tsrc/client/governance.tsx'), stderr: text('') } }
      if (command.includes('diff --stat')) return { done, collected: { stdout: text(' src/client/governance.tsx | 2 ++'), stderr: text('') } }
      return { done, collected: { stdout: text(patch), stderr: text('') } }
    }
    return baseSpawn(spec)
  })
  const shot = screenshot(h, ticket.id, 'settings-before-timeout.png')
  await h.runTool(`worker-${ticket.id}`, 'orchestrator_evidence', { screenshots: [{ path: shot, caption: '设置页' }] })
  expect(h.runtime.governance.attempt(ticket.id, ticket.assignments.at(-1)!.id)?.patch).toContain('rounded')
  // The worktree moved (a new tree) and the diff capture now fails. Keeping the old patch would show the approver a
  // small diff while merge commits the new tree; the attempt must be cleared and the hand-in refused.
  tree = 'def9999'
  diffFails = true
  const requirement = await h.runtime.requiredScreenshot(ticket.id)
  expect(requirement).toBeTruthy()
  const attempt = h.runtime.governance.attempt(ticket.id, ticket.assignments.at(-1)!.id)!
  expect(attempt.tree).toBe('def9999')
  expect(attempt.patch).toBe('')
  expect(attempt.files).toEqual([])
})


it('lets an Android-only UI ticket report ready without a diff when no device was declared', async () => {
  h = await startRuntime()
  const trigger = feishu('10', '@bot 安卓设置页图标换位置')
  h.runtime.receive(trigger)
  await h.runtime.idle()
  const result = await h.route({ kind: 'accept', trigger_id: trigger.id, title: '安卓设置页图标换位置', worktree_name: 'android-no-device',
    acknowledgement: '收到，改安卓设置页图标。' })
  await h.runtime.idle()
  const ticket = h.runtime.store.tickets.get((result.ticket as { ticket_id: string }).ticket_id)!
  // No captured diff and no declared device: Android cannot be rendered here, so ready must not be blocked by the
  // desktop UI-only guard. The same wording with desktop work is rejected in the earlier test.
  await expect(h.runtime.requiredScreenshot(ticket.id)).resolves.toBeUndefined()
  await expect(h.runTool(`worker-${ticket.id}`, 'orchestrator_report',
    { state: 'ready', summary: '图标已换', handoff: READY })).resolves.toBeTruthy()
})

it('asks no interface screenshot of an Android app nobody declared a device for, but still asks it of desktop work', () => {
  const android = [{ path: 'app/src/main/java/com/sample/ui/SettingsScreen.kt' }]
  const desktop = [{ path: 'src/client/settings.tsx' }]
  expect(androidWork(android, '安卓设置页图标换位置')).toBe(true)
  expect(screenshotRequirement({ title: '安卓设置页图标换位置', execution: undefined }, android)).toBeUndefined()
  // A desktop or web change can be run by the agent itself, so the rendered screen stays required.
  expect(screenshotRequirement({ title: 'Windows 设置页图标换位置', execution: undefined }, desktop)).toMatch(/rendered interface/)
  // Words alone are enough even when the diff looks like web work.
  expect(screenshotRequirement({ title: '修复 Android APK 的启动页', execution: undefined }, desktop)).toBeUndefined()
  // A captured backend file keeps its own rule even when the title contains a UI word like 分页.
  expect(screenshotRequirement({ title: '修复分页接口超时', execution: undefined },
    [{ path: 'src/server/page.ts' }])).toBeUndefined()
  // A UI ticket whose diff could not be captured must not drop the screenshot rule.
  expect(screenshotRequirement({ title: '审批页按钮圆角', execution: undefined }, [])).toMatch(/describes interface work/)
})
