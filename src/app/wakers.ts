/**
 * Digital employees (Wakers) and groups of them: stored profiles, the fallback binding for new tickets, routing by
 * match keywords, and the role instructions appended to a ticket's assignment.
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ExecutorBinding, Ticket } from '../core/index.ts'
import type { RoleModel } from '../policy.ts'
import { KV } from '../kv.ts'
import type { Store } from './store.ts'
import type { FlowStage } from './flow-skills.ts'
import type { RolePermissions, RoleProfile } from './projects.ts'

/** A bad Waker or group request that the management API reports with its own status. */
export class WakerError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) { super(message) }
}
const Name = z.string().trim().min(1).max(40)
const Text = (max: number) => z.string().trim().max(max).default('')
const Path = z.string().trim().max(260).refine(value => value === '' || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)
  || value.startsWith('\\\\'), 'An absolute path, or empty to use the ticket workspace').default('')
const Keywords = z.array(z.string().trim().min(1).max(48)).max(12).default([])
/** A teammate name: any letters (Chinese included), digits, dashes or underscores; "lead" stays reserved for the Lead. */
const Handle = z.string().trim().max(40).regex(/^[\p{L}\p{N}_-]{1,40}$/u)
/** A digital employee profile: the role, standing instructions, skills, notes and workspace it executes tickets under. */
export interface Waker {
  id: string
  name: string
  role: string
  /** Teammate name shown in Agent Teams; defaults to the employee's own name. */
  handle?: string
  brief: string
  instruction: string
  directory: string
  skills: string[]
  /** True once a person edited this skill list; role backfills must not silently add defaults again. */
  skillsCustom?: boolean
  /** Global tools this employee may use; empty means the executor's full work-tool set. */
  tools: string[]
  memory: string
  /** Optional per-employee model; empty inherits the global executor model. */
  model?: RoleModel
  /** Versioned role envelope: permissions, gate skills, knowledge, memory, eval ids and tool scope. */
  roleProfile?: RoleProfile
  match: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}
/** A long-lived team of Wakers with one Lead; members share the ticket workspace and coordinate through Agent Teams. */
export interface WakerGroup {
  id: string
  name: string
  brief: string
  leaderId: string
  memberIds: string[]
  instruction: string
  directory: string
  match: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}
/** A reusable, named tool scope a person can create once and assign to any Waker. */
export interface PermissionPreset {
  id: string
  name: string
  description: string
  tools: string[]
  createdAt: string
  updatedAt: string
}
const RolePermissionsSchema = z.object({
  write: z.boolean(), shell: z.boolean(), network: z.boolean(), deploy: z.boolean(), merge: z.boolean(),
  allowPaths: z.array(z.string().trim().min(1).max(160)).max(64).default([]),
  allowCommands: z.array(z.string().trim().min(1).max(64)).max(120).default([]),
  allowDomains: z.array(z.string().trim().min(1).max(160)).max(64).default([]),
}).strict()
const RoleMemoryScopeSchema = z.object({
  read: z.boolean(), write: z.boolean(),
  ttlHours: z.number().int().positive().optional(),
  ttlDays: z.number().int().positive().optional(),
  requiresSource: z.boolean().optional(),
}).strict()
const RoleMemoryScopesSchema = z.object({
  working: RoleMemoryScopeSchema, episodic: RoleMemoryScopeSchema, semantic: RoleMemoryScopeSchema,
}).strict()
const RoleApprovalSchema = z.object({
  tier: z.enum(['standard', 'elevated', 'critical']),
  escalated: z.array(z.enum(['tag', 'release', 'publish', 'destructive', 'system', 'rewrite-history'])).max(6),
  quorum: z.number().int().min(1).max(5), expiresMinutes: z.number().int().min(0).max(1440),
  reason: z.string().trim().min(1).max(300),
}).strict()
const RoleBudgetSchema = z.object({
  // Zero means "no ceiling configured". A budget is an opt-in control that the user sets,
  // never a default that silently stops a ticket.
  maxTokens: z.number().int().nonnegative(), maxMinutes: z.number().int().nonnegative(),
  maxCostCny: z.number().nonnegative().optional(), maxCostUsd: z.number().nonnegative().optional(),
}).strict().transform(({ maxTokens, maxMinutes, maxCostCny, maxCostUsd }) => ({
  maxTokens, maxMinutes,
  // Legacy profiles stored a USD ceiling; convert at the documented planning rate once,
  // so a 1.3.0 profile never reaches the runtime with the old unit.
  maxCostCny: maxCostCny ?? Math.round((maxCostUsd ?? 0) * 7.2 * 100) / 100,
}))
const KnowledgeSourceSchema = z.object({
  path: z.string().trim().min(1).max(260), section: z.string().trim().min(1).max(120),
  owner: z.enum(['docs', 'security', 'repo', 'release']), freshnessDays: z.number().int().positive(),
}).strict()
/** A complete role profile persisted with the employee, so its powers can be audited without re-deriving them. */
const RoleProfileSchema = z.object({
  version: z.string().trim().min(1).max(40),
  instructions: z.string().max(8000),
  tools: z.array(z.string().trim().min(1).max(64)).max(40),
  knowledge: z.array(z.string().trim().min(1).max(80)).max(20),
  knowledgeSources: z.record(z.string().trim().min(1).max(80), KnowledgeSourceSchema),
  memory: z.string().max(4000),
  memoryScopes: RoleMemoryScopesSchema,
  permissions: RolePermissionsSchema,
  gateSkills: z.array(z.string().trim().min(1).max(80)).max(12),
  flowSkills: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  approval: RoleApprovalSchema.optional(),
  evals: z.array(z.string().trim().min(1).max(80)).max(20),
  budget: RoleBudgetSchema,
}).strict()
export const WakerDraftSchema = z.object({
  name: Name,
  role: Name,
  handle: Handle.optional().or(z.literal('').transform(() => undefined)),
  brief: Text(160),
  instruction: Text(4000),
  directory: Path,
  skills: z.array(z.string().trim().min(1).max(80)).max(80).default([]),
  skillsCustom: z.boolean().optional(),
  tools: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  memory: Text(4000),
  roleProfile: RoleProfileSchema.optional(),
  model: z.object({ provider: z.string().trim().min(1), model: z.string().trim().min(1), reasoningEffort: z.string().trim().min(1).optional() }).strict().optional(),
  match: Keywords,
  enabled: z.boolean().default(true),
}).strict()
export const GroupDraftSchema = z.object({
  name: Name,
  brief: Text(160),
  leaderId: z.string().trim().min(1),
  memberIds: z.array(z.string().trim().min(1)).min(2).max(12),
  instruction: Text(4000),
  directory: Path,
  match: Keywords,
  enabled: z.boolean().default(true),
}).strict()
export const PermissionPresetDraftSchema = z.object({
  name: Name,
  description: Text(160),
  tools: z.array(z.string().trim().min(1).max(64)).min(1).max(32),
}).strict()
export type WakerDraft = z.infer<typeof WakerDraftSchema>
export type GroupDraft = z.infer<typeof GroupDraftSchema>
export type PermissionPresetDraft = z.infer<typeof PermissionPresetDraftSchema>

/** A stored profile resolved with its member Wakers, which is what execution and the board use. */
export interface Profile {
  kind: 'waker' | 'group'
  id: string
  name: string
  role: string
  brief: string
  instruction: string
  directory: string
  skills: string[]
  tools: string[]
  memory: string
  /** Optional per-employee model inherited by its tickets. */
  model?: RoleModel
  /** The role's versioned operating envelope, including permissions and gate skills. */
  roleProfile?: RoleProfile
  match: string[]
  enabled: boolean
  /** Group members in order; the first is the Lead. Empty for a single Waker. */
  members: Waker[]
}
const isWaker = (value: unknown): value is Waker => !!value && typeof value === 'object' && 'name' in value && 'role' in value
const isGroup = (value: unknown): value is WakerGroup => !!value && typeof value === 'object' && 'leaderId' in value && 'memberIds' in value

/**
 * The model-facing teammate name for an employee: the name a person set, otherwise the employee's own name. Agent Teams'
 * name pattern accepts letters (Chinese included), digits, dashes and underscores, so "前端工程师" survives unchanged;
 * punctuation, spaces and slashes become dashes and the name is kept unique per group by {@link teammateNames}.
 */
const TEAMMATE_NAME = /^(?!lead$)[\p{L}\p{N}_-]{1,64}$/u
const asTeammateName = (value: string): string => value.normalize('NFC')
  .replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '')
  .slice(0, 64).replace(/-+$/g, '')
export const roleHandle = (waker: Pick<Waker, 'name' | 'role' | 'roleProfile' | 'handle'>): string => {
  const explicit = waker.handle?.trim()
  if (explicit && explicit !== 'lead' && TEAMMATE_NAME.test(explicit)) return explicit
  const named = asTeammateName(waker.name)
  if (named && named !== 'lead') return named
  const evalId = waker.roleProfile?.evals?.[0]?.replace(/-\d+$/, '')
  return evalId && TEAMMATE_NAME.test(evalId) ? evalId : 'worker'
}
/** Teammate names for one group, resolved in member order so two employees sharing a handle stay distinguishable. */
export const teammateNames = (members: Pick<Waker, 'id' | 'name' | 'role' | 'roleProfile' | 'handle'>[]): Map<string, string> => {
  const taken = new Set<string>(), names = new Map<string, string>()
  for (const member of members) {
    const handled = roleHandle(member)
    const base = handled === 'lead' ? 'lead-employee' : handled
    let name = base, index = 2
    while (taken.has(name)) name = `${base}-${index++}`
    taken.add(name)
    names.set(member.id, name)
  }
  return names
}
/** The name one employee is spawned under on its own; a group resolves collisions through {@link teammateNames}. */
export const teammateName = (waker: Pick<Waker, 'id' | 'name' | 'role' | 'roleProfile' | 'handle'>): string => roleHandle(waker)
const cleanText = (value: string): string => value.replace(/\s+/g, ' ').trim()
const now = (): string => new Date().toISOString()

/** Convert a stored 1.3.0 USD budget to CNY on read; stored rows are not re-parsed by Zod. */
const withCnyBudget = (waker: Waker): Waker => {
  const budget = waker.roleProfile?.budget as { maxTokens?: number; maxMinutes?: number; maxCostCny?: number; maxCostUsd?: number } | undefined
  if (!budget || budget.maxCostCny !== undefined || budget.maxCostUsd === undefined) return waker
  return { ...waker, roleProfile: { ...waker.roleProfile!, budget: {
    maxTokens: budget.maxTokens!, maxMinutes: budget.maxMinutes!,
    maxCostCny: Math.round(budget.maxCostUsd * 7.2 * 100) / 100,
  } } }
}

/** All stored Wakers, newest first. */
export function listWakers(store: Pick<Store, 'keys' | 'get'>): Waker[] {
  return store.keys(KV.workers.waker.prefix).flatMap(key => {
    const value = store.get<unknown>(key as never)
    return isWaker(value) ? [withCnyBudget(value)] : []
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
/** All stored groups, newest first. */
export function listGroups(store: Pick<Store, 'keys' | 'get'>): WakerGroup[] {
  return store.keys(KV.workers.group.prefix).flatMap(key => {
    const value = store.get<unknown>(key as never)
    return isGroup(value) ? [value] : []
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
const isPermissionPreset = (value: unknown): value is PermissionPreset => {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<PermissionPreset>
  return typeof record.id === 'string' && typeof record.name === 'string' && typeof record.description === 'string'
    && Array.isArray(record.tools) && record.tools.every(item => typeof item === 'string')
    && typeof record.createdAt === 'string' && typeof record.updatedAt === 'string'
}
/** All saved permission presets, newest first. */
export function listPermissionPresets(store: Pick<Store, 'keys' | 'get'>): PermissionPreset[] {
  return store.keys(KV.workers.permission.prefix).flatMap(key => {
    const value = store.get<unknown>(key as never)
    return isPermissionPreset(value) ? [value] : []
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
/** Create or replace a permission preset; two presets may not share a name. */
export function savePermissionPreset(store: Store, draft: PermissionPresetDraft, id?: string): PermissionPreset {
  const parsed = PermissionPresetDraftSchema.parse(draft)
  const found = id === undefined ? undefined : store.get<unknown>(KV.workers.permission(id))
  const existing = isPermissionPreset(found) ? found : undefined
  if (id !== undefined && !existing) throw new WakerError(404, 'Permission preset not found')
  const at = now()
  const preset: PermissionPreset = { id: existing?.id ?? `pm-${randomUUID().slice(0, 12)}`, name: cleanText(parsed.name),
    description: parsed.description, tools: [...new Set(parsed.tools)], createdAt: existing?.createdAt ?? at, updatedAt: at }
  if (listPermissionPresets(store).some(item => item.id !== preset.id
    && item.name.toLocaleLowerCase() === preset.name.toLocaleLowerCase())) {
    throw new WakerError(409, `A permission preset named ${preset.name} already exists`)
  }
  store.set(KV.workers.permission(preset.id), preset)
  return preset
}
/** Delete a saved permission preset; employees already using its tools are not changed. */
export function deletePermissionPreset(store: Store, id: string): void {
  if (!isPermissionPreset(store.get<unknown>(KV.workers.permission(id)))) throw new WakerError(404, 'Permission preset not found')
  store.delete(KV.workers.permission(id))
}
/** Create or update a Waker; an omitted `id` creates one. */
export function saveWaker(store: Store, draft: WakerDraft, id?: string): Waker {
  const parsed = WakerDraftSchema.parse(draft)
  const found = id === undefined ? undefined : store.get<unknown>(KV.workers.waker(id))
  const existing = isWaker(found) ? found : undefined
  if (id !== undefined && !existing) throw new WakerError(404, 'Waker not found')
  const at = now()
  const waker: Waker = { id: existing?.id ?? `w-${randomUUID().slice(0, 12)}`, ...parsed, name: cleanText(parsed.name),
    role: cleanText(parsed.role), skillsCustom: parsed.skillsCustom ?? existing?.skillsCustom ?? false,
    createdAt: existing?.createdAt ?? at, updatedAt: at }
  if (listWakers(store).some(item => item.id !== waker.id && item.name.toLocaleLowerCase() === waker.name.toLocaleLowerCase())) {
    throw new WakerError(409, `A Waker named ${waker.name} already exists`)
  }
  store.set(KV.workers.waker(waker.id), waker)
  return waker
}
/** Delete a Waker, refusing while a group still uses it (a group with a missing member cannot execute). */
export function deleteWaker(store: Store, id: string): void {
  if (!isWaker(store.get<unknown>(KV.workers.waker(id)))) throw new WakerError(404, 'Waker not found')
  const used = listGroups(store).filter(group => group.memberIds.includes(id) || group.leaderId === id)
  if (used.length) throw new WakerError(409, `In use by group ${used.map(group => group.name).join(', ')}`)
  store.delete(KV.workers.waker(id))
  const fallback = fallbackBinding(store)
  if (fallback?.kind === 'waker' && fallback.id === id) store.delete(KV.workers.fallback)
}
/** Create or update a group; members must be enabled Wakers and include the leader. */
export function saveGroup(store: Store, draft: GroupDraft, id?: string): WakerGroup {
  const parsed = GroupDraftSchema.parse(draft)
  const found = id === undefined ? undefined : store.get<unknown>(KV.workers.group(id))
  const existing = isGroup(found) ? found : undefined
  if (id !== undefined && !existing) throw new WakerError(404, 'Group not found')
  const all = listWakers(store)
  const known = (wakerId: string) => all.find(item => item.id === wakerId && item.enabled)
  if (!known(parsed.leaderId)) throw new WakerError(400, 'The group leader must be an enabled Waker')
  const memberIds = [...new Set([parsed.leaderId, ...parsed.memberIds])]
  for (const wakerId of memberIds) if (!known(wakerId)) throw new WakerError(400, 'Every group member must be an enabled Waker')
  const at = now()
  const group: WakerGroup = { id: existing?.id ?? `g-${randomUUID().slice(0, 12)}`, ...parsed, memberIds,
    name: cleanText(parsed.name), createdAt: existing?.createdAt ?? at, updatedAt: at }
  if (listGroups(store).some(item => item.id !== group.id && item.name.toLocaleLowerCase() === group.name.toLocaleLowerCase())) {
    throw new WakerError(409, `A group named ${group.name} already exists`)
  }
  store.set(KV.workers.group(group.id), group)
  return group
}
/** Delete a group; tickets already bound to it keep their recorded binding. */
export function deleteGroup(store: Store, id: string): void {
  if (!isGroup(store.get<unknown>(KV.workers.group(id)))) throw new WakerError(404, 'Group not found')
  store.delete(KV.workers.group(id))
  const fallback = fallbackBinding(store)
  if (fallback?.kind === 'group' && fallback.id === id) store.delete(KV.workers.fallback)
}
/** Resolve a stored Waker or group to an executable profile, or undefined when it is disabled, deleted, or missing a member. */
export function profileOf(store: Pick<Store, 'keys' | 'get'>, kind: 'waker' | 'group', id: string): Profile | undefined {
  const all = listWakers(store)
  if (kind === 'waker') {
    const value = store.get<unknown>(KV.workers.waker(id))
    if (!isWaker(value) || !value.enabled) return undefined
    return { ...value, kind, tools: value.tools ?? [], members: [] }
  }
  const value = store.get<unknown>(KV.workers.group(id))
  if (!isGroup(value) || !value.enabled) return undefined
  const members = value.memberIds.flatMap(memberId => all.filter(item => item.id === memberId && item.enabled))
    .map(item => ({ ...item, tools: item.tools ?? [] }))
  if (members.length !== value.memberIds.length || !members.length) return undefined
  const lead = members.find(item => item.id === value.leaderId) ?? members[0]!
  const ordered = [lead, ...members.filter(item => item.id !== lead.id)]
  // A group runs under its Lead, but the Lead may need any tool a member needs to delegate. Each teammate is
  // narrowed to its own list when it is spawned, so the union lives only in the Lead's scope.
  const tools = [...new Set(ordered.flatMap(item => item.tools ?? []))]
  return { kind, id: value.id, name: value.name, role: lead.role, brief: value.brief, instruction: value.instruction,
    directory: value.directory, skills: lead.skills, tools, memory: '', ...(lead.model ? { model: lead.model } : {}),
    ...(lead.roleProfile ? { roleProfile: lead.roleProfile } : {}),
    match: value.match, enabled: value.enabled, members: ordered }
}
/** Every executable profile, Wakers before groups, in listing order. */
export function profiles(store: Pick<Store, 'keys' | 'get'>): Profile[] {
  return [...listWakers(store).flatMap(item => profileOf(store, 'waker', item.id) ?? []),
    ...listGroups(store).flatMap(item => profileOf(store, 'group', item.id) ?? [])]
}
/** The fallback profile new tickets use when no match keyword selects one. */
export function fallbackBinding(store: Pick<Store, 'get'>): { kind: 'waker' | 'group'; id: string } | undefined {
  const value = store.get<unknown>(KV.workers.fallback)
  return !!value && typeof value === 'object' && 'kind' in value && 'id' in value
    ? value as { kind: 'waker' | 'group'; id: string } : undefined
}
/** Set or clear the fallback executor for new tickets; the profile must be executable. */
export function setFallback(store: Pick<Store, 'get' | 'set' | 'delete' | 'keys'>, kind: 'waker' | 'group' | undefined, id?: string): void {
  if (kind === undefined) { store.delete(KV.workers.fallback); return }
  if (!id) throw new WakerError(400, 'An id is required for a fallback executor')
  if (!profileOf(store, kind, id)) throw new WakerError(400, 'The fallback must be an enabled Waker or group')
  store.set(KV.workers.fallback, { kind, id })
}
/** The model-facing binding recorded on a ticket for a profile. */
export function bindingOf(profile: Profile): ExecutorBinding {
  return { kind: profile.kind, id: profile.id, name: profile.name, role: profile.role,
    ...profile.kind === 'group' ? { members: profile.members.map(item => ({ id: item.id, name: item.name, role: item.role })) } : {} }
}
/**
 * Pick the profile for a ticket: a match keyword found in its title or request text wins, the longest keyword first; with no
 * matched profile the configured fallback applies. Returns undefined when neither exists, keeping legacy execution.
 */
export function chooseProfile(store: Pick<Store, 'keys' | 'get'>, text: string): Profile | undefined {
  const haystack = text.toLocaleLowerCase()
  const scored = profiles(store).flatMap(profile => profile.match.flatMap(keyword => haystack.includes(keyword.toLocaleLowerCase())
    ? [{ profile, score: keyword.length }] : [])).sort((a, b) => b.score - a.score)
  const fallback = fallbackBinding(store)
  return scored[0]?.profile ?? (fallback ? profileOf(store, fallback.kind, fallback.id) : undefined)
}
/**
 * Role instructions appended to a ticket's assignment. A single Waker works the ticket itself; a group's ticket is worked by
 * its Lead, which coordinates the other members through the official Agent Teams tools.
 */
export function profilePrompt(profile: Profile, flow?: FlowStage): string {
  const roleProfile = profile.roleProfile
  const requiredSkills = roleProfile
    ? [...new Set([...roleProfile.gateSkills, ...(flow ? flow.skills : roleProfile.flowSkills)])]
    : []
  const skillNames = profile.skills
  const optionalSkills = roleProfile ? skillNames.filter(name => !requiredSkills.includes(name)) : skillNames
  const scope = profile.kind === 'group' ? profile.members[0]?.tools ?? [] : profile.tools
  const shared = [profile.instruction.trim() && `Standing instructions:\n${profile.instruction.trim()}`,
    roleProfile && `Role profile v${roleProfile.version}. Permission envelope: write=${roleProfile.permissions.write ? 'yes' : 'no'}, shell=${roleProfile.permissions.shell ? 'yes' : 'no'}, network=${roleProfile.permissions.network ? 'yes' : 'no'}, deploy=${roleProfile.permissions.deploy ? 'yes' : 'no'}, merge=${roleProfile.permissions.merge ? 'yes' : 'no'}.`,
    roleProfile?.gateSkills.length && `Hard gate: before write/edit, pwsh/bash or any network tool, actually load ${roleProfile.gateSkills.join(', ')} with the skill tool. The host denies mutating tools until one of these skills has loaded successfully.`,
    !flow && roleProfile?.flowSkills?.length && `Flow gate: also load every process-node skill ${roleProfile.flowSkills.join(', ')}; unlike the role gate, these are all required, and the host denies the same tools until each one has loaded.`,
    flow && (flow.skills.length
      ? `Flow stage: this ticket serves the ${flow.node} node (${flow.reason}). Load ${flow.skills.join(', ')} with the skill tool; the host denies mutating tools until it has recorded that load.`
      : `Flow stage: this ticket serves the release node (${flow.reason}). Do not self-approve or run a release without a named human signature; prepare the evidence and wait for the release command and rollback path.`),
    roleProfile?.knowledge.length && `Knowledge to consult: ${roleProfile.knowledge.join(', ')}.`,
    roleProfile && `Grounded sources: ${Object.entries(roleProfile.knowledgeSources).map(([label, source]) => `${label} → ${source.path}#${source.section}`).join('; ')}. Cite the path when you use one; if a source cannot be opened, stop and report.`,
    roleProfile && `Memory scopes: working ${roleProfile.memoryScopes.working.read ? 'read' : 'no-read'}/${roleProfile.memoryScopes.working.write ? 'write' : 'no-write'} ${roleProfile.memoryScopes.working.ttlHours ?? 0}h; episodic ${roleProfile.memoryScopes.episodic.read ? 'read' : 'no-read'}/${roleProfile.memoryScopes.episodic.write ? 'write' : 'no-write'} ${roleProfile.memoryScopes.episodic.ttlDays ?? 0}d; semantic ${roleProfile.memoryScopes.semantic.read ? 'read' : 'no-read'}/${roleProfile.memoryScopes.semantic.write ? 'write' : 'no-write'}${roleProfile.memoryScopes.semantic.requiresSource ? ' with a cited source' : ''}. Never turn a temporary inference into long-term memory.`,
    roleProfile && (roleProfile.budget.maxTokens > 0 || roleProfile.budget.maxMinutes > 0 || roleProfile.budget.maxCostCny > 0)
      && `Ticket budget: ${roleProfile.budget.maxTokens} tokens, ${roleProfile.budget.maxMinutes} minutes, ¥${roleProfile.budget.maxCostCny}. This ceiling exists because the user set it; close out before the limit and hand over unfinished work.`,
    roleProfile?.evals.length && `Certification evals for this role: ${roleProfile.evals.join(', ')}.`,
    !roleProfile && skillNames.length && `Skills this role must load before planning: ${skillNames.join(', ')}. Call the skill tool for each one, use its workflow, and say which skills you actually loaded; never claim a skill you did not load.`,
    roleProfile && optionalSkills.length && `Skill catalogue for this role: ${optionalSkills.join(', ')}. After reading the ticket and the repository, classify the surface (web landing, web app, admin/back-office dashboard, mobile app UI, Android/iOS native UI, redesign/UI audit, or API/backend). Then load only the 1-3 catalogue skills whose triggers match; do not load the whole catalogue. Use frontend-task-router first when the surface is mixed or unclear, and state the surface plus the skills loaded and why.`,
    scope.length && `${profile.kind === 'group' ? 'Lead tool scope' : 'Tool scope'}: ${scope.join(', ')}.`,
    profile.kind === 'group' && 'Each teammate is narrowed by the host to its own tool scope; do not ask it to use a tool outside that scope.',
    profile.memory.trim() && `Working notes:\n${profile.memory.trim()}`].filter(Boolean).join('\n')
  if (profile.kind === 'waker') {
    return ['Digital employee:', `You are "${profile.name}", the ${profile.role} executing this ticket.`,
      profile.brief && `Remit: ${profile.brief}`, shared, 'Work only within this remit; report work outside it as dropped.']
      .filter(Boolean).join('\n')
  }
  const names = teammateNames(profile.members)
  const members = profile.members.map(item => `- ${names.get(item.id)} = ${item.name} (${item.role})${item.brief ? ` — ${item.brief}` : ''}`)
  const lead = profile.members[0]!
  return ['Digital employee group:', `You are the Lead of "${profile.name}", acting as ${lead.name} (${lead.role}).`,
    profile.brief && `Group remit: ${profile.brief}`,
    `The host pre-spawns this bench under these Agent Teams names, so each member\'s tool scope can be applied:\n${members.join('\n')}`,
    'A spawned teammate is not yet a participant. Before creating tasks, decide this ticket\'s minimum roster: the Lead plus only',
    'the roles whose trigger applies. Create team tasks and send work only to selected members; leave every other member on the bench',
    'with no task and no message. Do not assign all members by default.',
    'Use the official Agent Teams tools: spawn any listed teammate that is missing, then create shared tasks with team_task_create,'
      + ' assign them with team_task_update, send the work with send_message, and wait_agent while they run. Split write scopes'
      + ' before parallel edits; overlapping writes are not locked. You own the final result and must report it yourself.',
    'Name the roster you selected, the members you left out, and a one-line reason for each in your final report.',
    shared, 'Delegate only within each member\'s remit; a member\'s report is evidence, not the final answer.']
    .filter(Boolean).join('\n')
}
/** Append a profile's role instructions to an assignment without losing its accepted text. */
export const withProfile = (base: string, profile: Profile, flow?: FlowStage): string => base.trim()
  ? `${base.trim()}\n\n--- Executor profile ---\n${profilePrompt(profile, flow)}` : profilePrompt(profile, flow)
/** Count tickets by binding, over open tickets and recent ended tickets. */
export function executorUse(tickets: Ticket[]): Map<string, { assigned: number; working: number }> {
  const use = new Map<string, { assigned: number; working: number }>()
  for (const ticket of tickets) {
    const binding = ticket.execution?.waker
    if (!binding) continue
    const key = `${binding.kind}:${binding.id}`
    const row = use.get(key) ?? { assigned: 0, working: 0 }
    row.assigned++
    if (!ticket.ended && ticket.assignments.at(-1)?.state === 'running') row.working++
    use.set(key, row)
  }
  return use
}
