/** Resolves and seeds per-role default models on newly created sessions without mutating the global DSH default. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { RoleModel } from '../policy.ts'

/** Resolve a configured route through the live provider; catalog membership is not a restriction. */
export async function resolveRoleModel(ctx: Context, model: RoleModel): Promise<ModelSelection> {
  const value = await ctx.llm.resolveCallConfig({ provider: model.provider, model: model.model,
    ...(model.reasoningEffort ? { reasoningEffort: ReasoningEffortId(model.reasoningEffort) } : {}) })
  return { provider: value.provider, model: value.model, ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}) }
}

/** In-memory provider circuit: three transient failures inside the window open it, and a later success closes it again. */
export class ModelCircuit {
  private readonly state = new Map<string, { failures: number; openedAt: number }>()
  constructor(private readonly threshold = 3, private readonly cooldownMs = 60_000) {}
  isOpen(provider: string): boolean {
    const found = this.state.get(provider)
    if (!found || found.failures < this.threshold) return false
    if (Date.now() - found.openedAt < this.cooldownMs) return true
    // Half-open: let the next request probe the provider again; one more failure re-opens it immediately.
    found.failures = this.threshold - 1
    return false
  }
  fail(provider: string): void {
    const found = this.state.get(provider) ?? { failures: 0, openedAt: 0 }
    found.failures++
    if (found.failures >= this.threshold) found.openedAt = Date.now()
    this.state.set(provider, found)
  }
  success(provider: string): void { this.state.delete(provider) }
  snapshot(): { provider: string; failures: number; open: boolean }[] {
    return [...this.state].map(([provider, value]) => ({ provider, failures: value.failures, open: this.isOpen(provider) }))
  }
}

/**
 * Pick `primary`, or `fallback` when the primary provider is not currently routable and the fallback provider is.
 * Resolution goes through the live provider, so a configured route is never narrowed by a cached catalog.
 */
export async function chooseRoleModel(ctx: Context, primary: RoleModel, fallback?: RoleModel | null,
  circuit?: ModelCircuit): Promise<{ model: RoleModel; fellBack: boolean }> {
  if (!fallback || fallback.provider === primary.provider && fallback.model === primary.model) return { model: primary, fellBack: false }
  const routable = async (model: RoleModel): Promise<boolean> => {
    try {
      await ctx.llm.resolveCallConfig({ provider: model.provider, model: model.model,
        ...(model.reasoningEffort ? { reasoningEffort: ReasoningEffortId(model.reasoningEffort) } : {}) })
      return true
    } catch { return false }
  }
  if (!circuit?.isOpen(primary.provider) && await routable(primary)) return { model: primary, fellBack: false }
  if (await routable(fallback)) return { model: fallback, fellBack: true }
  return { model: primary, fellBack: false }
}

/** Seed a role's configured model onto a brand-new session before its first request, leaving later manual or durable selections intact. */
export async function initializeRoleModel(ctx: Context, agent: Agent, primary: RoleModel | null, fallback?: RoleModel | null,
  circuit?: ModelCircuit): Promise<boolean> {
  if (!primary) return false
  if (agent.session.requestHeader() || agent.session.snapshotEvents().some(event => event.type === 'model/selection')) return false
  const choice = await chooseRoleModel(ctx, primary, fallback, circuit)
  const selected = await resolveRoleModel(ctx, choice.model)
  // Avoid selectModel because it mutates the global DSH default; inject the selection for the initial request only.
  agent.session.append('model/selection', selected)
  let initial = true
  let assembled: ModelSelection | undefined
  agent.ctx.effect(() => {
    const disposers = [
      agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
        const selection = initial ? selected : undefined
        const result = await next()
        assembled = selection
        return selection ? { ...result, variables: { ...result.variables, provider: selection.provider, model: selection.model } } : result
      }, { prepend: true }),
      agent.ctx.on('agent/request', async (_payload, next) => {
        const result = await next()
        if (!assembled) return result
        const { reasoningEffort: _inherited, ...rest } = result
        return { ...rest, ...assembled }
      }, { prepend: true }),
      ctx.on('session/event', (session, event) => {
        if (session === agent.session && (event.type === 'request/header' || event.type === 'model/selection')) initial = false
      }),
    ]
    return () => disposers.forEach(dispose => dispose())
  })
  await ctx.sessionPersistence.flush()
  return choice.fellBack
}
