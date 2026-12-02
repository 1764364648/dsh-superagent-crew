/** Panel view of digital employees and groups: profiles, their load, the fallback executor, and Agent Teams availability. */
import type { Ticket } from '../../core/index.ts'
import type { Store } from '../store.ts'
import type { ExecutorBinding } from '../../core/index.ts'
import { bindingOf, executorUse, fallbackBinding, listGroups, listPermissionPresets, listWakers, profileOf, roleHandle } from '../wakers.ts'
import type { RoleProfile } from '../projects.ts'
import type { PermissionPreset } from '../wakers.ts'

export interface WorkforceView {
  /** Whether the official Agent Teams service is loaded, which groups need to spawn teammates. */
  team: { available: boolean }
  /** Reusable tool scopes a person saved for assigning to employees. */
  permissionPresets: PermissionPreset[]
  fallback: (ExecutorBinding & { kind: 'waker' | 'group' }) | null
  wakers: {
    id: string
    name: string
    role: string
    /** The name the employee is spawned under in Agent Teams, shown next to the Chinese name. */
    handle: string
    brief: string
    instruction: string
    directory: string
    skills: string[]
    tools: string[]
    memory: string
    model?: { provider: string; model: string; reasoningEffort?: string }
    /** Versioned role envelope, present on employees hired or backfilled after role profiles shipped. */
    roleProfile?: RoleProfile
    match: string[]
    enabled: boolean
    updatedAt: string
    assigned: number
    working: number
    fallback: boolean
    executable: boolean
  }[]
  groups: {
    id: string
    name: string
    brief: string
    instruction: string
    directory: string
    match: string[]
    enabled: boolean
    updatedAt: string
    leader: { id: string; name: string; role: string } | null
    members: { id: string; name: string; role: string }[]
    assigned: number
    working: number
    fallback: boolean
    executable: boolean
  }[]
}
/** Recent window used for load counts, matching the task board. */
const since = (): number => Date.now() - 30 * 86_400_000
const useKey = (kind: 'waker' | 'group', id: string): string => kind + ':' + id
function windowTickets(store: Store): Ticket[] {
  const cutoff = since()
  return [...store.tickets.open(), ...store.tickets.list().filter(ticket => ticket.ended && Date.parse(ticket.updatedAt) >= cutoff)]
}
/** Builds the workforce page from stored profiles and the tickets they executed in the board window. */
export function workforce(store: Store, teamAvailable: boolean): WorkforceView {
  const tickets = windowTickets(store), use = executorUse(tickets), fallback = fallbackBinding(store)
  const wakers = listWakers(store).map(waker => {
    const stat = use.get(useKey('waker', waker.id)), profile = profileOf(store, 'waker', waker.id)
    return { id: waker.id, name: waker.name, role: waker.role, handle: roleHandle(waker), brief: waker.brief, instruction: waker.instruction,
      directory: waker.directory, skills: waker.skills, tools: waker.tools ?? [], memory: waker.memory, ...(waker.model ? { model: waker.model } : {}),
      ...(waker.roleProfile ? { roleProfile: waker.roleProfile } : {}),
      match: waker.match, enabled: waker.enabled,
      updatedAt: waker.updatedAt, assigned: stat?.assigned ?? 0, working: stat?.working ?? 0,
      fallback: fallback?.kind === 'waker' && fallback.id === waker.id, executable: profile !== undefined }
  })
  const groups = listGroups(store).map(group => {
    const stat = use.get(useKey('group', group.id)), profile = profileOf(store, 'group', group.id)
    const members = group.memberIds.flatMap(id => {
      const waker = listWakers(store).find(item => item.id === id)
      return waker ? [{ id, name: waker.name, role: waker.role }] : []
    })
    const leader = members.find(item => item.id === group.leaderId) ?? members[0] ?? null
    return { id: group.id, name: group.name, brief: group.brief, instruction: group.instruction, directory: group.directory,
      match: group.match, enabled: group.enabled, updatedAt: group.updatedAt, leader, members,
      assigned: stat?.assigned ?? 0, working: stat?.working ?? 0,
      fallback: fallback?.kind === 'group' && fallback.id === group.id, executable: profile !== undefined }
  })
  const selected = fallback ? profileOf(store, fallback.kind, fallback.id) : undefined
  return { team: { available: teamAvailable }, permissionPresets: listPermissionPresets(store),
    fallback: selected ? bindingOf(selected) : null, wakers, groups }
}
