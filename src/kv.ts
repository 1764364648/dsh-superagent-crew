/**
 * Typed key-value store keys and key families grouped by the single component that owns and writes each family.
 * Readers and writers refer to a record by its entry here so each key is spelled once with its value type.
 */
import type { ChatLink } from './app/chat-links.ts'
import type { ChatReviewRecord } from './app/chat-review.ts'
import type { AgentRecord, Approval, AttemptEvidence, AuditEvent, ConfigSnapshot, EvalCase, FlowEvent, KillSwitch, KnowledgeEntry, MergeRecord, PolicyConfig, ScreenshotEvidence, TokenUsage, TraceRecord } from './app/governance.ts'
import type { MemoryRecord } from './app/memory.ts'
import type { Project } from './app/projects.ts'
import type { PromptVersion } from './app/prompts.ts'
import type { SettingsVersion } from './app/store.ts'
import type { SettingsSave } from './policy.ts'
import type { Retry } from './sources/github.ts'

/** Key of a KV record whose value has type `V`; a plain string represents an untyped key. */
export type Key<V> = string & { readonly __value?: V }
/** Family of KV records sharing a prefix: callable to build a key from its name parts, and exposing `prefix` for listing. */
export type Family<V, A extends unknown[]> = ((...name: A) => Key<V>) & { readonly prefix: string }
/** Define a single typed KV key; external Source plugins use `record` and `family` to type their own keys. */
export const record = <V>(key: string) => key as Key<V>
/** Define a KV key family whose keys join `prefix` and name parts with `:` (or a custom `format`). */
export function family<V, A extends unknown[] = [string]>(prefix: string, format = (...name: A) => name.join(':')): Family<V, A> {
  return Object.assign((...name: A) => `${prefix}${format(...name)}` as Key<V>, { prefix })
}

export const KV = {
  /** Store: current database schema version. */
  store: { schema: record<number>('schema') },
  /** Settings: current revision, per-block revision, and saved settings snapshots (including the current one). */
  settings: { revision: record<number>('settings-revision'),
    block: family<number, [block: SettingsSave]>('settings-block-revision:'),
    version: family<SettingsVersion, [revision: number]>('settings-version:') },
  /** Prompts: current revision and saved prompt versions. */
  prompts: { revision: record<number>('prompt-revision'), version: family<PromptVersion, [revision: number]>('prompt-version:'),
    /** The built-in text of a prompt part an override was edited from, by its `base`, which shows what an upgrade changed. */
    builtIn: family<string, [base: string]>('prompt-built-in:') },
  /** Runtime: the main Session's ID. */
  runtime: { masterId: record<string>('master-id') },
  /** Sessions: prompt revisions each Session has worked under, ordered oldest first; the last entry (`.at(-1)`) is its active revision. */
  sessions: { prompts: family<number[], [session: string]>('session-prompts:') },
  /** Chat dispatches: the conversation that owns each Ticket, whether its one brief was sent, and the diff review kept when it ended. */
  chat: { link: family<ChatLink, [ticket: string]>('chat-link:'), review: family<ChatReviewRecord, [ticket: string]>('chat-review:') },
  /** Executor profiles: digital employees (Wakers), groups of them, and the binding new tickets fall back to. */
  workers: { waker: family<unknown, [id: string]>('waker:'), group: family<unknown, [id: string]>('waker-group:'),
    permission: family<unknown, [id: string]>('waker-permission:'), fallback: record<unknown>('waker-fallback') },
  /** Projects: the company-mode intake, staffing plan, task DAG and gates, kept apart from individual tickets. */
  projects: { project: family<Project, [id: string]>('project:'),
    /** How many of a project's event log entries the main-chat narrator has already posted. */
    narrated: family<number, [id: string]>('project-narrated:') },
  /**
   * Governance: per-ticket and monthly model usage, configuration snapshots, the append-only audit trail, sensitive-command
   * approvals, and the capability center's knowledge entries.
   */
  governance: { usage: family<TokenUsage, [ticket: string]>('gov-usage:'), month: record<TokenUsage>('gov-month'),
    /** Staffing proposals run outside any ticket, so their spend needs its own bucket to show up at all. */
    staffing: record<TokenUsage>('gov-staffing'),
    snapshot: family<ConfigSnapshot, [revision: number]>('gov-config-snapshot:'), snapshotRevision: record<number>('gov-config-revision'),
    audit: family<AuditEvent, [seq: number]>('gov-audit:', seq => String(seq).padStart(12, '0')), auditSequence: record<number>('gov-audit-sequence'),
    /** High-severity audit rows copied here so an alert list survives even when the audit window is trimmed. */
    alert: family<AuditEvent, [seq: number]>('gov-alert:', seq => String(seq).padStart(12, '0')),
    approval: family<Approval, [id: string]>('gov-approval:'), knowledge: family<KnowledgeEntry, [id: string]>('gov-knowledge:'),
    attempt: family<AttemptEvidence, [ticket: string, assignment: string]>('gov-attempt:'),
    attemptUsage: family<TokenUsage, [ticket: string, assignment: string]>('gov-attempt-usage:'),
    flow: family<FlowEvent, [ticket: string, seq: number]>('gov-flow:'), flowSequence: family<number, [ticket: string]>('gov-flow-seq:'),
    eval: family<EvalCase, [id: string]>('gov-eval:'), auditHead: record<{ seq: number; hash: string }>('gov-audit-head'),
    merge: family<MergeRecord, [ticket: string]>('gov-merge:'),
    screenshots: family<ScreenshotEvidence, [ticket: string]>('gov-screenshots:'),
    agent: family<AgentRecord, [id: string]>('gov-agent:'),
    policy: record<PolicyConfig>('gov-policy'),
    trace: family<TraceRecord, [ticket: string]>('gov-trace:'),
    killSwitch: record<KillSwitch>('gov-kill-switch') },
  /** Layered agent memory: working, episodic and semantic rows, each with its own TTL and source rule. */
  memory: { record: family<MemoryRecord, [id: string]>('memory-record:') },
  /** Schema 11 migration: legacy main-Session queues imported into the effect table. */
  queues: { relays: record<{ id: string; text: string }[]>('relay-queue'), unsubscribed: record<string[]>('subscription-results'),
    prompts: record<number | null>('prompt-notification'), settings: record<number | null>('settings-notification') },
  /** Per-Source resolved display names mapping a named ID (such as a Feishu chat ID) to its display name. */
  sources: { labels: family<Record<string, string>, [source: string]>('source-labels:') },
  /**
   * GitHub Source: notification cursor and pending retries; per-Issue/PR read cursor shared by notification and polled reads;
   * per-stream cursor, start times by kind, and ETag; default-branch CI state; and per-PR CI fingerprint and revision (`revision`
   * counts reported CI changes so each produces a distinct Trigger ID).
   */
  github: { since: record<string>('github-since'), retries: record<Record<string, Retry>>('github-retry'),
    repositories: record<{ at: string; names: string[] }>('github-repositories'),
    cursor: family<string, [number: number, repository?: string]>('github-cursor:', (number, repository = '') => repository ? `${repository}#${number}` : String(number)),
    stream: family<{ since: string; started: Record<string, string>; etag?: string }, [stream: string, repository?: string]>('github-stream:',
      (stream, repository = '') => repository ? `${repository}#${stream}` : stream),
    branchCi: family<{ branch?: string; failures?: string[]; revision: number }, [repository?: string]>('github-branch-ci',
      (repository = '') => repository),
    ci: family<{ fingerprint: string; revision: number }, [number: number, repository?: string]>('github-ci:',
      (number, repository = '') => repository ? `${repository}#${number}` : String(number)) },
  /**
   * Feishu Source: known chats (`true` for direct messages); per-chat history cursor and active topics mapped from topic ID
   * to last-seen timestamp; and per-polled-thread seen message IDs and initialization flag.
   */
  feishu: { chats: record<Record<string, boolean>>('feishu-chats'), history: family<string, [chat: string]>('feishu-history:'),
    topics: family<Record<string, string>, [chat: string]>('feishu-history-threads:'),
    seen: family<string[], [thread: string]>('thread-seen:'), initialized: family<boolean, [thread: string]>('thread-initialized:') },
}
