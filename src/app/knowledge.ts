/**
 * Knowledge freshness and retrieval.
 *
 * The registry already names an owner and an expected shelf life for every label. This module turns that metadata into
 * a runtime decision: the day a person last confirmed the document — its `lastVerified:` line, or its mtime when it has
 * none — decides fresh/stale/expired, expired sources never enter a result, and every hit carries the exact
 * path#section plus the age a worker must cite. There is no model-side freshness guesswork.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { RoleProfile } from './projects.ts'

export type Freshness = 'fresh' | 'stale' | 'expired' | 'external'

export interface KnowledgeStatus {
  label: string
  path: string
  section: string
  owner: string
  freshnessDays: number
  ageDays?: number
  /** The day a person last confirmed this document, from its `lastVerified:` line; the freshness clock's real anchor. */
  lastVerifiedAt?: string
  freshness: Freshness
  warning?: string
}

export interface KnowledgeHit {
  label: string
  path: string
  section: string
  owner: string
  freshness: Freshness
  ageDays?: number
  lastVerifiedAt?: string
  score: number
  snippet: string
  warning?: string
}

export interface KnowledgeAudit {
  (input: { kind: 'knowledge'; actor: string; action: string; detail: string }): void
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_FILE = 400_000
const URL = /^https?:\/\//i
const HEADING = /^(#{1,6})\s+(.+?)\s*$/gm
/** A document states when a person last confirmed it; the freshness clock then runs from that day, not from its mtime. */
const VERIFIED = /^[\s>*-]*last[\s_-]*verified\s*[:=]\s*["']?(\d{4}-\d{2}-\d{2})/im

/** The day a document was last confirmed, when it says so in its head. A malformed or impossible day reads as absent. */
export function lastVerifiedOf(head: string): string | undefined {
  const match = VERIFIED.exec(head)
  if (!match) return undefined
  const day = match[1]!
  const parsed = new Date(`${day}T00:00:00Z`)
  // A day like 2026-02-30 parses by rolling over; only a day that round-trips was written on purpose.
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day ? undefined : day
}

const ageDaysOf = (mtimeMs: number, now: Date): number => Math.max(0, Math.floor((now.getTime() - mtimeMs) / DAY_MS))

const freshnessOf = (ageDays: number, shelfLife: number): Freshness => {
  if (ageDays <= shelfLife) return 'fresh'
  if (ageDays <= shelfLife * 2) return 'stale'
  return 'expired'
}

const sectionOf = (body: string, wanted: string): string => {
  const headings: { index: number; level: number; title: string }[] = []
  HEADING.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = HEADING.exec(body))) headings.push({ index: match.index, level: match[1]!.length, title: match[2]! })
  const at = headings.findIndex(item => item.title.toLowerCase().includes(wanted.toLowerCase())
    || wanted.toLowerCase().includes(item.title.toLowerCase()))
  if (at < 0) return body
  const start = headings[at]!.index
  const next = headings.slice(at + 1).find(item => item.level <= headings[at]!.level)
  return body.slice(start, next?.index ?? body.length)
}

const snippetOf = (body: string, query: string): string => {
  const clean = body.replace(/\s+/g, ' ').trim()
  const at = clean.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return clean.slice(0, 320)
  const start = Math.max(0, at - 90)
  return `${start > 0 ? '…' : ''}${clean.slice(start, Math.min(clean.length, start + 400))}`
}

/** Chinese has no word separators; two-character slices plus Latin words give a small, deterministic retrieval index. */
const queryFeatures = (query: string): string[] => {
  const clean = query.toLowerCase().replace(/\s+/g, ' ').trim()
  const latin = clean.split(/[^\p{L}\p{N}_-]+/u).filter(word => word.length > 1)
  const cjk = [...clean].filter(char => /\p{Script=Han}/u.test(char))
  const bigrams = cjk.length > 1 ? cjk.slice(0, -1).map((char, index) => `${char}${cjk[index + 1]}`) : []
  return [...new Set([clean, ...latin, ...bigrams].filter(item => item.length > 1))]
}

const countOf = (haystack: string, needle: string): number => {
  if (!needle) return 0
  let count = 0
  let at = 0
  while ((at = haystack.indexOf(needle, at)) >= 0) { count++; at += needle.length }
  return count
}

/** File-backed knowledge retrieval: freshness by stated verification day (mtime only as a fallback), deterministic ranking, expired sources excluded. */
export class KnowledgeIndex {
  private readonly root: string
  private readonly audit?: KnowledgeAudit

  constructor(root: string, audit?: KnowledgeAudit) {
    this.root = resolve(root)
    this.audit = audit
  }

  private fileOf(path: string): string | undefined {
    if (URL.test(path)) return undefined
    const target = isAbsolute(path) ? resolve(path) : resolve(this.root, path)
    const rel = relative(this.root, target)
    if (rel.startsWith('..') || isAbsolute(rel)) return undefined
    return existsSync(target) ? target : undefined
  }

  /** The document's head, where a `lastVerified:` line says when a person last confirmed it. */
  private verifiedOf(file: string): string | undefined {
    try { return lastVerifiedOf(readFileSync(file, 'utf8').slice(0, 4096)) } catch { return undefined }
  }

  /** Days since a document was confirmed: from its stated day when it has one, else from its mtime. */
  private ageOf(file: string, now: Date): { ageDays: number; lastVerifiedAt?: string } {
    const lastVerifiedAt = this.verifiedOf(file)
    if (lastVerifiedAt) {
      const at = Date.parse(`${lastVerifiedAt}T00:00:00Z`)
      return { ageDays: Math.max(0, Math.floor((now.getTime() - at) / DAY_MS)), lastVerifiedAt }
    }
    return { ageDays: ageDaysOf(statSync(file).mtimeMs, now) }
  }

  /** Freshness for every label this role owns; expired rows are still listed so the panel can show what was excluded. */
  status(profile: RoleProfile, now = new Date()): KnowledgeStatus[] {
    return Object.entries(profile.knowledgeSources).map(([label, source]) => {
      if (URL.test(source.path)) return { label, path: source.path, section: source.section, owner: source.owner,
        freshnessDays: source.freshnessDays, freshness: 'external' as const }
      const file = this.fileOf(source.path)
      if (!file) return { label, path: source.path, section: source.section, owner: source.owner,
        freshnessDays: source.freshnessDays, freshness: 'expired' as const,
        warning: `source file is missing from this ticket's worktree; do not go looking for the host copy, it is outside what this seat may read` }
      const { ageDays, lastVerifiedAt } = this.ageOf(file, now)
      const freshness = freshnessOf(ageDays, source.freshnessDays)
      const anchor = lastVerifiedAt ? `last verified on ${lastVerifiedAt}` : `file mtime is ${ageDays} days old`
      const warning = freshness === 'fresh' ? undefined : freshness === 'stale'
        ? `${anchor}; the shelf life is ${source.freshnessDays} days`
        : `excluded: ${anchor}, over twice the ${source.freshnessDays}-day shelf life`
      return { label, path: source.path, section: source.section, owner: source.owner, freshnessDays: source.freshnessDays,
        ageDays, ...(lastVerifiedAt ? { lastVerifiedAt } : {}), freshness, ...(warning ? { warning } : {}) }
    }).sort((a, b) => a.label.localeCompare(b.label))
  }

  /**
   * Search only the role's own labels. A stale hit stays visible with a warning and a score penalty; an expired or
   * missing source is never returned, so the worker cannot cite it as current even if the prompt remembered it.
   */
  search(profile: RoleProfile, query: string, limit = 5, now = new Date()): KnowledgeHit[] {
    const features = queryFeatures(query)
    const status = new Map(this.status(profile, now).map(item => [item.label, item]))
    const hits: KnowledgeHit[] = []
    for (const [label, source] of Object.entries(profile.knowledgeSources)) {
      const state = status.get(label)!
      if (state.freshness === 'expired') continue
      const file = this.fileOf(source.path)
      let body = ''
      try { if (file) body = readFileSync(file, 'utf8').slice(0, MAX_FILE) } catch { body = '' }
      const section = sectionOf(body, source.section)
      const haystack = `${label} ${source.path} ${source.section} ${section}`.toLowerCase()
      let score = 0
      for (const feature of features) score += countOf(haystack, feature) * (feature.length >= 4 ? 3 : 1)
      if (label === query.trim()) score += 40
      if (source.section.toLowerCase().includes(query.toLowerCase())) score += 20
      score += (body ? 1 : 0) * 2
      if (state.freshness === 'stale') score -= 15
      hits.push({ label, path: source.path, section: source.section, owner: source.owner,
        freshness: state.freshness, ...(state.ageDays !== undefined ? { ageDays: state.ageDays } : {}),
        ...(state.lastVerifiedAt ? { lastVerifiedAt: state.lastVerifiedAt } : {}), score,
        snippet: body ? snippetOf(section, query) : 'Source file is unreadable; open the path before citing it.',
        ...(state.warning ? { warning: state.warning } : {}) })
    }
    const ranked = hits.filter(hit => hit.score > 0).sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
      .slice(0, Math.max(1, Math.min(10, limit)))
    const excluded = [...status.values()].filter(item => item.freshness === 'expired').map(item => item.label)
    this.audit?.({ kind: 'knowledge', actor: 'executor', action: 'search',
      detail: `${query.slice(0, 120)} -> ${ranked.length} hit(s); excluded ${excluded.length} expired source(s)` })
    return ranked
  }
}
