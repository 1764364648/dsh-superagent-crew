/** Compact live project projection for the always-on workflow dock in the Super Agent shell. */
import type { Store } from '../store.ts'
import { listProjects, type Project, type ProjectWorkItem } from '../projects.ts'

export interface LiveNode {
  id: string
  title: string
  role: string
  owner?: string
  status: ProjectWorkItem['status']
  reworkRounds: number
}

export interface LiveProjectView {
  id: string
  title: string
  status: Project['status']
  risk: Project['risk']
  type: Project['type']
  step: number
  total: number
  done: number
  blocked: number
  updatedAt: string
  current?: LiveNode
  nodes: LiveNode[]
  gates: { id: string; label: string; status: string; blockers: number }[]
  events: { at: string; actor: string; action: string; detail: string }[]
}

export interface LiveProjectsView {
  at: string
  projects: LiveProjectView[]
}

const node = (item: ProjectWorkItem): LiveNode => ({
  id: item.id, title: item.title, role: item.roleName, status: item.status,
  ...(item.owner?.profileName ? { owner: item.owner.profileName } : {}), reworkRounds: item.reworkRounds ?? 0,
})

const compact = (text: string, max = 140): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max)}…` : one
}

const project = (value: Project): LiveProjectView => {
  const items = value.workItems
  const index = value.currentItemId ? items.findIndex(item => item.id === value.currentItemId) : -1
  const current = index >= 0 ? items[index] : undefined
  return {
    id: value.id, title: value.title, status: value.status, risk: value.risk, type: value.type,
    step: index >= 0 ? index + 1 : Math.min(items.length, items.filter(item => item.status === 'done').length + 1),
    total: items.length,
    done: items.filter(item => item.status === 'done').length,
    blocked: items.filter(item => item.status === 'blocked').length,
    updatedAt: value.updatedAt,
    ...(current ? { current: node(current) } : {}),
    nodes: items.map(node),
    gates: value.gates.map(gate => ({ id: gate.id, label: gate.label, status: gate.status,
      blockers: gate.blockers?.length ?? 0 })),
    events: value.events.slice(-4).map(event => ({ at: event.at, actor: event.actor, action: event.action,
      detail: compact(event.detail) })),
  }
}

const priority = (value: Project): number => value.status === 'active' ? 0 : value.status === 'awaiting-review' ? 1
  : value.status === 'blocked' ? 2 : value.status === 'awaiting-owner' ? 3 : value.status === 'completed' ? 5 : 4

/** Most relevant first: running, waiting for a gate, blocked, then recent finished work. */
export function liveProjects(store: Store, limit = 12): LiveProjectsView {
  const projects = listProjects(store)
    .filter(value => value.status !== 'cancelled')
    .sort((a, b) => priority(a) - priority(b) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.max(1, Math.min(limit, 30)))
  return { at: new Date().toISOString(), projects: projects.map(project) }
}
