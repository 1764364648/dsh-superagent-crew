/** Main plugin entry: mounts the Runtime and provides its restart callback for deployment account changes. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { Runtime } from './app/runtime.ts'
import { backfillProjectApprovals, backfillRoleProfiles, backfillRoleSkills } from './app/projects.ts'
import { Config, machineOf, type DeploymentConfig } from './deployment.ts'
import { localKind, runLocal } from './sources/local.ts'

/** A kebab-case worktree name derived from the handed-over file, staying within 1–4 short English words. */
function worktreeName(file: string | undefined): string {
  const stem = (file ?? '').replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const words = stem.split('-').filter(Boolean).slice(0, 3)
  if (words.length === 0) return 'local-fix'
  const name = words.slice(0, 3).join('-').slice(0, 31).replace(/-+$/g, '')
  return /^[a-z]/.test(name) ? name : 'local-fix'
}

/**
 * Accepts Triggers the Local inbox handed over without waiting for the main Session to relay its card: the candidate's
 * card cannot reach a Session that is not receiving messages, which would otherwise leave every Local request undecided.
 * Decides only Triggers the Local Source owns and that hold no Decision yet; a candidate the gate still rejects stays
 * untouched for the gate to refuse.
 */
function acceptLocal(ctx: Context, runtime: Runtime): void {
  const rows = runtime.store.db.prepare('SELECT id FROM trigger').all() as Array<{ id: string }>
  for (const row of rows) {
    const trigger = runtime.store.triggers.get(row.id)
    if (!trigger || trigger.source !== 'local') continue
    if (runtime.store.triggers.disposition(row.id)?.decisionId) continue
    const file = typeof trigger.meta?.file === 'string' ? trigger.meta.file : undefined
    try {
      runtime.engine.decide(row.id, {
        kind: 'accept',
        title: trigger.text.replace(/\s+/g, ' ').trim().slice(0, 120) || 'Local inbox request',
        scope: 'Do what the file handed over through the Local inbox asks for.',
        reason: 'Explicit request from the Local inbox',
        name: worktreeName(file),
        rules: ['copy'],
      })
      ctx.logger.info('dsh-superagent: accepted Local Trigger %s as %s', row.id, worktreeName(file))
    } catch (error: unknown) {
      ctx.logger.warn('dsh-superagent: Local Trigger %s not accepted yet: %s', row.id, String(error))
    }
  }
}

export const name = 'dsh-superagent'
export const inject = ['agents', 'sessionController', 'sessionPersistence', 'workspaceRegistry', 'permissionPresets', 'tools', 'systemPrompt', 'skills', 'webServer', 'llm', 'subprocess']
export { Config }
export async function apply(ctx: Context, config: DeploymentConfig): Promise<void> {
  const machine = machineOf(config)
  // The management panel provides its own settings UI, so disable DSH's auto-generated settings page.
  ctx.inject(['settings'], child => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  // Volatile limits update in place without a restart; account changes restart dsh-superagent. DSH's settings service stops
  // serving this entry while dsh-superagent restarts and rereads it only on a configuration write, so trigger `describe()`
  // after restart to keep open configuration forms editable without a page reload.
  // TODO: drop the read once DSH's settings service rereads an entry whose plugin becomes active again.
  const restart = (): void => {
    ctx.fiber.restart().then(() => { ctx.get('settings')?.describe() }).catch((error: unknown) => { ctx.logger.error('dsh-superagent restart failed: %s', String(error)) })
  }
  const runtime = new Runtime(ctx, machine, restart)
  ctx.effect(() => async () => { await runtime.stop() })
  // The Local inbox Source ships with the plugin, so a machine without a GitHub account still has a way to hand over work.
  ctx.effect(() => ctx.orchestrator.sources.register(localKind), 'local: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = runLocal(ctx.orchestrator, controller.signal)
    return async () => { controller.abort(); await running }
  })
  // Local inbox Triggers reach a Decision without waiting for the main Session to relay their card.
  ctx.effect(() => {
    const controller = new AbortController()
    const tick = (): void => { if (!controller.signal.aborted) acceptLocal(ctx, runtime) }
    const timer = setInterval(tick, 3000)
    tick()
    return () => { controller.abort(); clearInterval(timer) }
  })
  await runtime.ready
  // Employees created before role-skill binding existed have an empty skill list. Fill that once at startup so the
  // existing bench gets the same capability as a newly hired seat; custom lists are never overwritten.
  const filled = backfillRoleSkills(runtime.store)
  if (filled > 0) ctx.logger.info('dsh-superagent backfilled role skills for %s employee(s)', filled)
  // The profile carries permissions, gate skills, knowledge, memory and eval ids; older seats get it once at startup.
  const profiled = backfillRoleProfiles(runtime.store)
  if (profiled > 0) ctx.logger.info('dsh-superagent backfilled role profiles for %s employee(s)', profiled)
  // Projects created under the old two-sign release rule keep an unreachable threshold; normalise it once at startup.
  const approvals = backfillProjectApprovals(runtime.store)
  if (approvals > 0) ctx.logger.info('dsh-superagent normalized one-person release approval for %s project(s)', approvals)
  ctx.logger.info(runtime.configured() ? 'dsh-superagent ready; the Superagent sidebar entry opens the management panel' : `dsh-superagent is waiting for setup: ${runtime.setupProblem?.detail ?? ''}`)
}
export type { Deployment, DeploymentConfig } from './deployment.ts'
export * from './core/index.ts'
