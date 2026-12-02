/** Role-tier routing: every seat has exactly one tier, and a tier route only fills the gap an employee model leaves. */
import { describe, expect, it } from 'vitest'
import { SettingsSchema } from '../src/policy.ts'
import { ROLE_LIBRARY, type ProjectRoleId } from '../src/app/projects.ts'
import { ROLE_TIERS, roleOfName, roleRoute, routeFor, rolesInTier } from '../src/app/role-routing.ts'

const roleIds = Object.keys(ROLE_LIBRARY) as ProjectRoleId[]
const deep = { provider: 'deepseek', model: 'pro' }
const cheap = { provider: 'deepseek', model: 'flash' }

describe('role tier routing', () => {
  it('assigns every one of the seats a tier, and no seat to two tiers', () => {
    expect(roleIds).toHaveLength(21)
    for (const role of roleIds) expect(['lead', 'deep', 'build', 'fast']).toContain(ROLE_TIERS[role])
    const listed = (['lead', 'deep', 'build', 'fast'] as const).flatMap(tier => rolesInTier(tier))
    expect(listed.sort()).toEqual([...roleIds].sort())
  })

  it('leaves the routing inert until a tier is configured', () => {
    const settings = SettingsSchema.parse({})
    expect(settings.executor.roleTiers).toEqual({ lead: null, deep: null, build: null, fast: null })
    expect(roleRoute('reviewer', settings.executor.roleTiers)).toBeUndefined()
    expect(routeFor('reviewer', settings.executor.roleTiers, undefined, { provider: 'x', model: 'y' }))
      .toEqual({ model: { provider: 'x', model: 'y' }, source: 'executor' })
  })

  it('starts a configured tier on its route and keeps an employee model ahead of it', () => {
    const routes = { lead: null, deep, build: cheap, fast: null }
    expect(routeFor('reviewer', routes, undefined, undefined)).toEqual({ model: deep, source: 'tier' })
    expect(routeFor('frontend', routes, undefined, undefined)).toEqual({ model: cheap, source: 'tier' })
    expect(routeFor('frontend', routes, { provider: 'openai', model: 'gpt' }, undefined))
      .toEqual({ model: { provider: 'openai', model: 'gpt' }, source: 'employee' })
    expect(routeFor('pm', routes, undefined, { provider: 'x', model: 'y' })).toEqual(
      { model: { provider: 'x', model: 'y' }, source: 'executor' })
  })

  it('resolves an employee display name back to its seat, and refuses an unknown name', () => {
    expect(roleOfName(ROLE_LIBRARY.backend.name)).toBe('backend')
    expect(roleOfName('  ')).toBeUndefined()
    expect(roleOfName('并不存在的岗位')).toBeUndefined()
  })

  it('keeps the reviewer tier out of the fallback-model trap only by configuration, not by accident', () => {
    // A reviewer on the deep tier must not silently become a same-model review because the tier was left empty.
    const parsed = SettingsSchema.parse({ executor: { roleTiers: { deep } } })
    expect(parsed.executor.roleTiers.deep).toEqual(deep)
    expect(parsed.executor.roleTiers.build).toBeNull()
  })
})
