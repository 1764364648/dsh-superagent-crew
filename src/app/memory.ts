/**
 * Layered agent memory with runtime enforcement.
 *
 * Working, episodic and semantic memory are different stores, not three prompt paragraphs. A write is refused unless the
 * role profile grants it; every entry has a TTL and is deleted when it expires; a semantic entry must cite a knowledge
 * label this role actually owns. Reads and writes are audited, and the service never trusts the model to police itself.
 */
import { randomUUID } from 'node:crypto'
import { KV } from '../kv.ts'
import type { RoleMemoryScope, RoleProfile } from './projects.ts'
import type { Store } from './store.ts'

export type MemoryLayer = 'working' | 'episodic' | 'semantic'
export const MEMORY_LAYERS: readonly MemoryLayer[] = ['working', 'episodic', 'semantic']

export interface MemoryRecord {
  id: string
  scope: MemoryLayer
  /** The role that owns the entry; semantic facts are shared by that role across tickets. */
  role: string
  /** The ticket the entry was learned on; semantic entries still keep provenance. */
  ticket: string
  text: string
  /** Knowledge label or source path cited for a semantic entry. */
  source?: string
  tags: string[]
  createdAt: string
  expiresAt: string
}

export interface MemoryHit extends MemoryRecord {
  /** Milliseconds until deletion; negative cannot occur because expired rows are pruned first. */
  ttlMs: number
}

export interface MemoryStatus {
  role: string
  ticket: string
  layers: Record<MemoryLayer, { records: number; expiredRemoved: number; writable: boolean; readable: boolean; ttl: string }>
}

const MAX_TEXT = 2_000
const MAX_TAGS = 8
const MAX_PER_SCOPE = 400
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
/** A semantic entry can outlive a sprint but not forever; the profile can shorten it, not remove the ceiling. */
const SEMANTIC_MAX_DAYS = 365
const SECRET = /(?:BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|-----BEGIN|sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|password\s*[:=]\s*\S{8,})/i

const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim()
const tokens = (value: string): string[] => normalize(value.toLowerCase()).split(/[^\p{L}\p{N}_-]+/u).filter(word => word.length > 1)

const ttlOf = (scope: MemoryLayer, policy: RoleMemoryScope): number => {
  if (scope === 'working') return Math.max(1, Math.min(72, policy.ttlHours ?? 24)) * HOUR_MS
  if (scope === 'episodic') return Math.max(1, Math.min(180, policy.ttlDays ?? 30)) * DAY_MS
  return Math.max(1, Math.min(SEMANTIC_MAX_DAYS, policy.ttlDays ?? SEMANTIC_MAX_DAYS)) * DAY_MS
}

const describeTtl = (scope: MemoryLayer, policy: RoleMemoryScope): string =>
  scope === 'working' ? `${policy.ttlHours ?? 24}h` : `${policy.ttlDays ?? (scope === 'semantic' ? SEMANTIC_MAX_DAYS : 30)}d`

export interface MemoryAudit {
  (input: { kind: 'memory'; actor: string; action: string; ticket?: string; detail: string }): void
}

/**
 * One role/ticket-scoped store over the shared KV database. All public methods are synchronous and deterministic so the
 * same rules can be unit-tested without a runtime.
 */
export class MemoryService {
  constructor(private readonly store: Store, private readonly audit?: MemoryAudit) {}

  private keyOf(id: string): string { return KV.memory.record(id) }

  private records(role: string, ticket: string, scope: MemoryLayer): MemoryRecord[] {
    return this.store.keys(KV.memory.record)
      .flatMap(key => this.store.get(key) ?? [])
      .filter(item => item.role === role && (scope === 'semantic' ? true : item.ticket === ticket) && item.scope === scope)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private note(action: string, role: string, ticket: string, detail: string, actor = 'executor'): void {
    this.audit?.({ kind: 'memory', actor, action, ticket, detail: `${role}: ${detail}` })
  }

  /** Delete every expired row and report how many went; expired entries can never be read even before this runs. */
  prune(now = new Date()): number {
    let removed = 0
    for (const key of this.store.keys(KV.memory.record)) {
      const item = this.store.get(key)
      if (!item || Date.parse(item.expiresAt) > now.getTime()) continue
      this.store.delete(key)
      removed++
      this.note('prune', item.role, item.ticket, `${item.scope} ${item.id} expired at ${item.expiresAt}`, 'system')
    }
    return removed
  }

  private scopePolicy(profile: RoleProfile, scope: MemoryLayer): RoleMemoryScope {
    const policy = profile.memoryScopes[scope]
    if (!policy) throw new Error(`Role has no ${scope} memory policy; memory is closed`)
    return policy
  }

  /** A role may read only its granted layers; a missing or denied layer is a hard refusal, not an empty page. */
  read(input: { role: string; ticket: string; profile?: RoleProfile; scope: MemoryLayer; query?: string; limit?: number }): MemoryHit[] {
    if (!input.profile) throw new Error(`Role ${input.role} has no versioned profile; memory is closed until it is re-certified`)
    const policy = this.scopePolicy(input.profile, input.scope)
    if (!policy.read) throw new Error(`Role ${input.role} has no read access to ${input.scope} memory`)
    this.prune()
    const limit = Math.max(1, Math.min(20, input.limit ?? 8))
    const queryTokens = tokens(input.query ?? '')
    const now = Date.now()
    const rows = this.records(input.role, input.ticket, input.scope)
      .map(item => ({ item, score: queryTokens.length ? queryTokens.reduce((sum, token) =>
        sum + (normalize(`${item.text} ${item.tags.join(' ')} ${item.source ?? ''}`).toLowerCase().includes(token) ? 1 : 0), 0) : 0 }))
      .filter(row => !queryTokens.length || row.score > 0)
      .sort((a, b) => b.score - a.score || b.item.createdAt.localeCompare(a.item.createdAt))
      .slice(0, limit)
    this.note('read', input.role, input.ticket, `${input.scope}${input.query ? ` query=${normalize(input.query).slice(0, 80)}` : ''} -> ${rows.length}`)
    return rows.map(({ item }) => ({ ...item, ttlMs: Math.max(0, Date.parse(item.expiresAt) - now) }))
  }

  /**
   * Write one entry. Semantic writes need a source this role owns, no secret-shaped text, and a size bound; working and
   * episodic writes still obey the profile and the TTL. The oldest entry of the same layer is evicted at the cap.
   */
  write(input: { role: string; ticket: string; profile?: RoleProfile; scope: MemoryLayer; text: string; source?: string;
    tags?: string[]; now?: Date }): MemoryRecord {
    if (!input.profile) throw new Error(`Role ${input.role} has no versioned profile; memory is closed until it is re-certified`)
    const policy = this.scopePolicy(input.profile, input.scope)
    if (!policy.write) throw new Error(`Role ${input.role} has no write access to ${input.scope} memory`)
    const text = normalize(input.text)
    if (!text) throw new Error('Memory text is empty')
    if (text.length > MAX_TEXT) throw new Error(`Memory text is ${text.length} characters; the limit is ${MAX_TEXT}`)
    if (SECRET.test(text)) throw new Error('Memory refused: the text looks like secret material; store a reference, not the secret')
    const source = input.source ? normalize(input.source) : undefined
    if (input.scope === 'semantic' || policy.requiresSource) {
      if (!source) throw new Error('Semantic memory needs a knowledge source; write the label and the fact, not an unsourced guess')
      const known = input.profile.knowledgeSources[source]
      const byPath = Object.values(input.profile.knowledgeSources).some(item => item.path === source)
      if (!known && !byPath) throw new Error(`Semantic source "${source.slice(0, 80)}" is not one of this role's knowledge labels`)
    }
    this.prune()
    const scopeRows = this.records(input.role, input.ticket, input.scope)
    const ownRows = input.scope === 'semantic' ? scopeRows : scopeRows.filter(item => item.ticket === input.ticket)
    if (ownRows.length >= MAX_PER_SCOPE) {
      const oldest = ownRows.at(-1)!
      this.store.delete(this.keyOf(oldest.id))
      this.note('evict', input.role, input.ticket, `${input.scope} ${oldest.id} at the ${MAX_PER_SCOPE}-entry cap`, 'system')
    }
    const now = input.now ?? new Date()
    const createdAt = now.toISOString()
    const record: MemoryRecord = {
      id: `mem-${randomUUID().slice(0, 10)}`, scope: input.scope, role: input.role, ticket: input.ticket,
      text, ...(source ? { source } : {}),
      tags: [...new Set((input.tags ?? []).map(tag => normalize(tag).slice(0, 30)).filter(Boolean))].slice(0, MAX_TAGS),
      createdAt, expiresAt: new Date(now.getTime() + ttlOf(input.scope, policy)).toISOString(),
    }
    this.store.set(this.keyOf(record.id), record)
    this.note('write', input.role, input.ticket, `${input.scope} ${record.id} (${text.length} chars${source ? `, source=${source}` : ''})`)
    return record
  }

  /** Every live row of every layer, across roles: the operator's inventory, which grants no role a read it lacks. */
  inventory(filter: { role?: string; scope?: MemoryLayer; query?: string; limit?: number } = {}): MemoryRecord[] {
    const now = Date.now()
    const query = normalize(filter.query ?? '').toLowerCase()
    return this.store.keys(KV.memory.record).flatMap(key => this.store.get<MemoryRecord>(key) ?? [])
      .filter(item => Date.parse(item.expiresAt) > now)
      .filter(item => (!filter.role || item.role === filter.role) && (!filter.scope || item.scope === filter.scope))
      .filter(item => !query || normalize(`${item.text} ${item.tags.join(' ')} ${item.role} ${item.ticket}`).toLowerCase().includes(query))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(1, Math.min(400, filter.limit ?? 200)))
  }

  /** Delete one row by id, whoever wrote it; the audit records the operator's deletion, never the executor's. */
  remove(id: string, actor = 'panel'): boolean {
    const key = this.keyOf(id)
    const item = this.store.get<MemoryRecord>(key)
    if (!item) return false
    this.store.delete(key)
    this.note('delete', item.role, item.ticket, `${item.scope} ${id} removed by the operator`, actor)
    return true
  }

  /** Per-layer counts and permissions, used by the tool and the governance panel without exposing memory text. */  status(input: { role: string; ticket: string; profile?: RoleProfile }): MemoryStatus {
    if (!input.profile) throw new Error(`Role ${input.role} has no versioned profile; memory is closed until it is re-certified`)
    this.prune()
    const layers = Object.fromEntries(MEMORY_LAYERS.map(scope => {
      const policy = this.scopePolicy(input.profile!, scope)
      return [scope, { records: this.records(input.role, input.ticket, scope).length, expiredRemoved: 0,
        writable: policy.write, readable: policy.read, ttl: describeTtl(scope, policy) }]
    })) as MemoryStatus['layers']
    return { role: input.role, ticket: input.ticket, layers }
  }
}
