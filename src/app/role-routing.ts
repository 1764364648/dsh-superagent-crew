/**
 * Role-tier model routing: every project seat belongs to one tier, and a tier may carry its own default route.
 *
 * The point is that a deployment stops paying leadership-model prices for a docs seat and stops running a review on the
 * cheap built-for-speed route. A tier with no configured route inherits the global executor model, so the routing table
 * is inert until somebody sets it.
 */
import { ROLE_LIBRARY, type ProjectRoleId } from './projects.ts'
import type { RoleModel, RoleTierRoutes } from '../policy.ts'

export type RoleTier = 'lead' | 'deep' | 'build' | 'fast'

/**
 * Which tier each of the 21 seats works in. Leadership and delivery coordinate; research, review, security, compliance
 * and performance carry the judgement calls; the rest build and ship; docs and UI operation are short, mechanical turns.
 */
export const ROLE_TIERS: Record<ProjectRoleId, RoleTier> = {
  pm: 'lead',
  delivery: 'lead',
  'tech-lead': 'lead',
  research: 'deep',
  security: 'deep',
  compliance: 'deep',
  performance: 'deep',
  reviewer: 'deep',
  qa: 'deep',
  frontend: 'build',
  backend: 'build',
  mobile: 'build',
  data: 'build',
  dba: 'build',
  implementer: 'build',
  debugger: 'build',
  ux: 'build',
  devops: 'build',
  release: 'build',
  docs: 'fast',
  'ui-operator': 'fast',
}

export const ROLE_TIER_LABEL: Record<RoleTier, string> = { lead: '统筹', deep: '深度', build: '实现', fast: '轻量' }

/** Every seat of a tier, so an operator can see what one route edit would change. */
export function rolesInTier(tier: RoleTier): ProjectRoleId[] {
  return (Object.keys(ROLE_TIERS) as ProjectRoleId[]).filter(role => ROLE_TIERS[role] === tier)
}

/** Resolve a seat's display name (as stored on an employee) back to its role id. */
export function roleOfName(name: string): ProjectRoleId | undefined {
  const trimmed = name.trim()
  return (Object.keys(ROLE_LIBRARY) as ProjectRoleId[]).find(role => ROLE_LIBRARY[role].name === trimmed)
}

/** The route a seat starts on, or undefined to inherit `executor.model` — the old behaviour. */
export function roleRoute(role: ProjectRoleId, routes: RoleTierRoutes | undefined): RoleModel | undefined {
  return routes?.[ROLE_TIERS[role]] ?? undefined
}

/**
 * Which route a seat actually ends up on, and why. A seat whose employee already carries a model keeps it; the tier route
 * only fills the gap, which is exactly the case that used to fall through to the global executor model.
 */
export function routeFor(role: ProjectRoleId, routes: RoleTierRoutes | undefined, own: RoleModel | null | undefined,
  fallback: RoleModel | null | undefined): { model: RoleModel | null; source: 'employee' | 'tier' | 'executor' } {
  if (own) return { model: own, source: 'employee' }
  const tier = roleRoute(role, routes)
  if (tier) return { model: tier, source: 'tier' }
  return { model: fallback ?? null, source: 'executor' }
}
