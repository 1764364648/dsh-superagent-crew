/** Executor Session tools for reading ticket context, acknowledging requests, managing threads, handing back out-of-scope triggers, and reporting status. */
import { z } from 'zod'
import { liveTicket, UserError, type EngineForExecutor, type Ticket } from '../../core/index.ts'
import { IM_WORDS } from '../../infra/text.ts'
import { claimPull, readPull } from '../../sources/github-pull.ts'
import type { SourceContext } from '../../sources/host.ts'
import { readResource, type ResourceHost } from '../resources.ts'
import type { Store } from '../store.ts'
import { reportRelay, threadFollowedNotice } from '../notices.ts'
import { HandoffSchema } from '../handoff.ts'
import type { Sessions } from '../sessions.ts'
import type { Verification } from '../../executor/verification.ts'
import type { Build } from '../../executor/build.ts'
import type { MemoryService, MemoryLayer } from '../memory.ts'
import type { KnowledgeIndex } from '../knowledge.ts'
import type { RoleProfile } from '../projects.ts'
import { fetchPageTool, type FetchPageHost } from './fetch-page.ts'
import { AcknowledgementSchema, readTool, tool, type Tool } from './tool.ts'

/** What submitting screenshots returned: how many were stored, where they now live, and why this ticket needed them. */
export interface ScreenshotSubmission {
  saved: number
  paths: string[]
  /** The rule that made screenshots mandatory for this ticket, when one applies. */
  requirement?: string
}

/** Records screenshots as evidence; it owns copying them somewhere the approval page can serve after a merge. */
export interface ScreenshotHost {
  submit(ticketId: string, images: { path: string; caption?: string }[], note?: string): Promise<ScreenshotSubmission>
  /** Why this ticket still needs a screenshot before it may report ready, or undefined when nothing is required or it has one. */
  required(ticketId: string): Promise<string | undefined>
}

export interface ExecutorToolsHost {
  readonly engine: Pick<EngineForExecutor, 'report' | 'reply' | 'markUnrelated' | 'handback' | 'followForContext'>
  readonly store: Pick<Store, 'tickets' | 'replyStatus' | 'atomic'>
  readonly sessions: Pick<Sessions, 'relay' | 'notify'>
  readonly resources: ResourceHost
  /** Optional host-run checks whose receipt a ready report must match. */
  readonly verification?: Pick<Verification, 'enabled' | 'run' | 'ready'>
  /** The project's host-run build lane; present only when the project configured a build command. */
  readonly build?: Pick<Build, 'enabled' | 'run'>
  /** GitHub Source context whose pull-request rules govern claiming a reported PR. */
  readonly github: SourceContext
  /** Layered memory and the versioned profile that governs this ticket's role. */
  readonly memory: MemoryService
  readonly knowledge: KnowledgeIndex
  /** The same index rooted at this ticket's worktree, so a returned source path is one the worker may actually open. */
  readonly knowledgeFor: (ticketId: string) => KnowledgeIndex
  readonly profileFor: (ticketId: string) => RoleProfile | undefined
  /** Copies real screenshots out of the worktree and records them as this ticket's approval evidence. */
  readonly evidence: Pick<ScreenshotHost, 'submit' | 'required'>
  /** Validates and stores a reviewer's structured blind-review result where the project gate reads it. */
  readonly review: { submit: (ticketId: string, input: unknown) => { saved: true; path: string; pass: 1 | 2; checklist: 'correctness' | 'spec' } }
  /** The sandboxed page reader: `curl` runs through `runAsWorker`, so its connection cannot leave the sandbox's rules. */
  readonly fetchPage: FetchPageHost
  /** Only a code-review ticket may submit a review result; other workers do not get the tool. */
  readonly isReviewTicket: (ticketId: string) => boolean
  /** The host's own red/green run of a falsify suite; offered only to the falsify stage. */
  readonly falsify?: { enabled: (ticketId: string) => boolean
    run: (ticketId: string, input: { command: string }) => Promise<{ ok: boolean; reason?: string
      red: { exit: number; output: string }; green: { exit: number; output: string } }> }
  sendReplies(): Promise<void>
}

/** The tool names this deployment registers for an executor Session. The self-check compares a Waker's tool list
 *  against them, so a role that is granted memory or knowledge is not reported as calling an unknown tool. */
export const EXECUTOR_TOOL_NAMES = ['orchestrator_verify', 'orchestrator_build', 'orchestrator_read', 'orchestrator_evidence', 'orchestrator_review_submit',
  'orchestrator_falsify',
  'orchestrator_memory', 'orchestrator_knowledge', 'orchestrator_ack', 'orchestrator_thread_unrelated', 'orchestrator_thread_follow',
  'orchestrator_trigger_handback', 'orchestrator_report', 'fetch_page'] as const

export function executorTools(host: ExecutorToolsHost, ticket: Ticket): Tool[] {
  const ticketId = ticket.id
  return [
    fetchPageTool(host.fetchPage),
    ...host.build?.enabled(ticketId) ? [tool({
      name: 'orchestrator_build',
      description: 'Run this project\'s operator-configured build on the host in this ticket worktree and return the real exit status and output. Use it instead of running the compiler yourself: the Windows ACL sandbox cannot create the pipes Java/Gradle need. A failed build is returned as ok=false with its output; fix the cause, commit, and run it again.',
      schema: z.object({}).strict(),
      execute: async (_args, signal) => host.build!.run(ticketId, signal),
    })] : [],
    ...host.verification?.enabled ? [tool({
      name: 'orchestrator_verify',
      description: 'Run the operator-configured checks in this workspace and record their actual success. Required before ready; rerun after code or request changes.',
      schema: z.object({}).strict(),
      execute: async (_args, signal) => host.verification!.run(ticketId, signal),
    })] : [],
    readTool('Read one page of a resource of this ticket that the resource parameter lists. Follow next_offset, and next_resource where a page names one.',
      true, (resource, offset, limit, signal) => readResource(host.resources, resource, offset, limit, ticketId, signal)),
    tool({
      name: 'orchestrator_evidence',
      description: 'Submit real screenshots as approval evidence: the rendered UI after a UI change, or a run\'s screen on a declared device. A file list or diff is not a screenshot.',
      schema: z.object({
        screenshots: z.array(z.object({
          path: z.string().trim().min(1).max(600).describe('Workspace screenshot: shots/home.png (PNG/JPEG).'),
          caption: z.string().trim().max(160).optional().describe('What it proves, e.g. “审批页：改动”.'),
        }).strict()).min(1).max(8).describe('Real screenshots, one per changed surface.'),
      }).strict(),
      execute: async ({ screenshots }) => host.evidence.submit(ticketId, screenshots),
    }),
    ...host.isReviewTicket(ticketId) ? [tool({
      name: 'orchestrator_review_submit',
      description: 'Submit this reviewer ticket\'s structured result. The host validates and stores it for the review gate; do not write a file. Submit once. A failed verdict sends the change back.',
      schema: z.object({
        verdict: z.enum(['passed', 'failed']),
        summary: z.string().trim().min(1).max(1200),
        checklist: z.enum(['correctness', 'spec']).optional(),
        coverage: z.enum(['complete', 'partial']).optional(),
        findings: z.array(z.object({ severity: z.enum(['critical', 'major', 'minor']), file: z.string().trim().min(1).max(300),
          line: z.number().int().positive().optional(), issue: z.string().trim().min(1).max(600), evidence: z.string().trim().max(600).optional()
        }).strict()).max(100).optional(),
      }).strict(),
      execute: async args => host.review.submit(ticketId, args),
    })] : [],
    ...host.falsify?.enabled(ticketId) ? [tool({
      name: 'orchestrator_falsify',
      description: 'Submit the falsify suite\'s run command. The host runs it twice itself: on this unrepaired worktree it must fail (red), and on the integrated tree with only your new test files it must pass (green). Both exit codes are recorded as evidence; the falsify stage cannot close without a red→green pair, and only new test files are accepted.',
      schema: z.object({
        command: z.string().trim().min(1).max(600).describe('One command that runs the whole suite, e.g. "node --test tests/limits.test.mjs".'),
      }).strict(),
      execute: async ({ command }) => host.falsify!.run(ticketId, { command }),
    })] : [],
    tool({
      name: 'orchestrator_memory',
      description: 'Read, write or inspect this role\'s layered memory: working (short-lived task state), episodic (ticket history), semantic (durable facts and only with a knowledge source). The host enforces scope permissions, TTL and source rules; a refused write must not be bypassed or restated as if saved.',
      schema: z.object({
        action: z.enum(['read', 'write', 'status']).describe('read a page, write one entry, or show layer counts and permissions.'),
        scope: z.enum(['working', 'episodic', 'semantic']).optional().describe('Required for read and write.'),
        query: z.string().trim().max(300).optional().describe('Read only: words to match against text, tags and source; omit for the newest entries.'),
        text: z.string().trim().min(1).max(2000).optional().describe('Write only: one fact or task state, never secret material.'),
        source: z.string().trim().max(300).optional().describe('Semantic write: one of this role\'s knowledge labels or a source path it owns.'),
        tags: z.array(z.string().trim().min(1).max(30)).max(8).optional().describe('Write only: short retrieval tags.'),
        limit: z.number().int().min(1).max(20).optional().describe('Read only: maximum entries, 8 by default.'),
      }).strict(),
      execute: async args => {
        const profile = host.profileFor(ticketId)
        const role = ticket.execution?.waker?.role ?? 'unassigned'
        if (args.action === 'status') return host.memory.status({ role, ticket: ticketId, profile })
        if (!args.scope) throw new Error('scope is required for read and write')
        const scope = args.scope as MemoryLayer
        if (args.action === 'read') {
          const records = host.memory.read({ role, ticket: ticketId, profile, scope, ...(args.query ? { query: args.query } : {}),
            ...(args.limit ? { limit: args.limit } : {}) })
          return { scope, count: records.length, records: records.map(item => ({ id: item.id, text: item.text,
            ...(item.source ? { source: item.source } : {}), tags: item.tags, createdAt: item.createdAt, expiresAt: item.expiresAt })) }
        }
        if (!args.text) throw new Error('text is required for write')
        const record = host.memory.write({ role, ticket: ticketId, profile, scope, text: args.text,
          ...(args.source ? { source: args.source } : {}), ...(args.tags ? { tags: args.tags } : {}) })
        return { written: true, id: record.id, scope, expiresAt: record.expiresAt }
      },
    }),
    tool({
      name: 'orchestrator_knowledge',
      description: 'Search the role\'s registered knowledge sources and check their freshness. Expired sources are excluded; stale sources are returned with a warning and must be verified before being cited as current.',
      schema: z.object({
        action: z.enum(['search', 'status']).describe('search a query, or list every registered source with its freshness.'),
        query: z.string().trim().min(1).max(300).optional().describe('Search only: the query or exact wording to find.'),
        limit: z.number().int().min(1).max(10).optional().describe('Search only: maximum hits, 5 by default.'),
      }).strict(),
      execute: async args => {
        const profile = host.profileFor(ticketId)
        if (!profile) throw new Error('This ticket has no versioned role profile; knowledge is closed')
        const index = host.knowledgeFor(ticketId)
        if (args.action === 'status') return { sources: index.status(profile) }
        if (!args.query) throw new Error('query is required for search')
        return { hits: index.search(profile, args.query, args.limit ?? 5) }
      },
    }),
    tool({
      name: 'orchestrator_ack',
      description: 'Acknowledge one original human request before substantial work, as the replies section says; it posts as a reply to that message.',
      schema: z.object({
        trigger_id: z.string(),
        text: AcknowledgementSchema.describe(`At most ${IM_WORDS} words; Markdown is supported.`),
      }).strict(),
      execute: async args => {
        // A pipeline dispatch has no Channel: the project itself is the mandate and no person is waiting for a reply.
        // Refusing it as `ackNoChannel` read like a failed step and workers stopped on it, so answer plainly instead.
        const dispatchOnly = { trigger_id: args.trigger_id, acknowledgement: 'not_requested' as const,
          note: 'This ticket was dispatched by the orchestrator, not by a person in a chat, so there is no message to acknowledge. Continue with the work.' }
        try {
          const reply = host.engine.reply({ purpose: 'acknowledgement', ticketId, triggerId: args.trigger_id, text: args.text })
          if (reply.status !== 'sent') await host.sendReplies()
          return { trigger_id: args.trigger_id, acknowledgement: host.store.replyStatus(reply.id)!, reused: reply.reused }
        } catch (error) {
          if (error instanceof UserError && error.code === 'ackNoChannel') return dispatchOnly
          throw error
        }
      },
    }),
    tool({
      name: 'orchestrator_thread_unrelated',
      description: 'Stop following an attached thread that is not about this ticket, as the work section says; its own threads cannot be dropped.',
      schema: z.object({
        thread: z.string().min(1).describe('The thread key, which trigger/<id> of one of its messages shows as thread, such as feishu:<chat>:<root> or github:<number>.'),
        reason: z.string().trim().min(1).max(300).describe('One sentence on why the thread is not about this ticket.'),
      }).strict(),
      execute: async args => { host.engine.markUnrelated(ticketId, args.thread, args.reason); return { removed: true, thread: args.thread } },
    }),
    tool({
      name: 'orchestrator_thread_follow',
      description: 'Follow a related thread, such as an Issue or another PR, for context only.',
      schema: z.object({
        thread: z.string().describe('Thread key, such as github:<number>.'),
        reason: z.string().trim().min(1).max(300).describe('How it relates, in one sentence.'),
      }).strict(),
      execute: async args => host.store.atomic(() => {
        const at = args.thread.indexOf(':')
        if (at < 1 || at === args.thread.length - 1) throw new Error('A thread key is <source>:<id>, such as github:<number>')
        const followed = host.engine.followForContext(ticketId, { source: args.thread.slice(0, at), id: args.thread.slice(at + 1) })
        if (followed) host.sessions.notify(...threadFollowedNotice(ticketId, args.thread, args.reason))
        return { followed, thread: args.thread }
      }),
    }),
    tool({
      name: 'orchestrator_trigger_handback',
      description: 'Hand back a message that asks for work beyond this ticket or for another one, for a fresh assessment; once per message. queued is false while another ticket still decides it, and for a message that was never this ticket\'s to decide, such as a bot\'s, which is assessed without it.',
      schema: z.object({
        trigger_id: z.string().min(1),
        reason: z.string().trim().min(1).max(300).describe('One sentence on what it asks for beyond this ticket.'),
      }).strict(),
      execute: async args => ({ trigger_id: args.trigger_id, queued: host.engine.handback(ticketId, args.trigger_id, args.reason) }),
    }),
    tool({
      name: 'orchestrator_report',
      description: 'Report progress, ready, blocked, failed or dropped, as the work and handoff sections say.',
      schema: z.object({
        assignment_id: z.string().min(1).describe('Your launch assignment id; a stale id is refused.'),
        state: z.enum(['progress', 'ready', 'blocked', 'failed', 'dropped']),
        // The summary is read by the next stage, not archived: every token here is billed as output and then re-read by
        // the following role. Cap it so a report cannot become a transcript dump; the full detail belongs in handoff.
        summary: z.string().min(1).max(6000).describe('Conclusion only, at most 800 characters in practice. Commands, exit codes and file paths belong in handoff.evidence, not here.'),
        human_action: z.string().trim().min(1).max(1000).nullish().describe('One concrete question for a person, also with state=progress; omit to keep the pending one, null to clear it.'),
        question_for_trigger_id: z.string().optional().describe('With human_action: the human message that raised the question, which is asked where that person wrote.'),
        pr_number: z.number().int().positive().nullish().describe(`The ticket's PR: its source PR, or one by ${host.github.deployment.github.login} from a branch named after this ticket (DSH_SUPERAGENT_NAME).`),
        reply_to_trigger_id: z.string().optional().describe('The explicit human question this report answers; never for ordinary progress.'),
        handoff: HandoffSchema.nullish().describe('The typed handoff: who receives the work, the artifacts, the evidence, what stays open and the risks. Required with state=ready; omit otherwise.'),
      }).strict(),
      execute: async (args, signal) => {
        const current = host.store.tickets.get(ticketId)
        if (!current || !liveTicket(current)) throw new Error('Ticket ended (PR was closed or work finished); do not resume it')
        // A ready report hands work to the next stage; prose alone leaves the receiver to guess what it got.
        if (args.state === 'ready' && !args.handoff) throw new Error('Ready needs a typed handoff: pass to, artifacts (at least one real path), evidence (at least one command or observation), open and risks (empty lists when none)')
        // A ticket that declared a test device owes a screenshot of the run; ready is refused until one is recorded.
        const missingShot = args.state === 'ready' ? await host.evidence.required(ticketId) : undefined
        if (missingShot) throw new Error(`Ready needs a screenshot first: ${missingShot}. Capture the real screen, submit it with orchestrator_evidence, then report ready again`)
        const repository = current.execution?.repository || host.github.deployment.repository
        const pull = args.pr_number != null ? await readPull(host.github, args.pr_number, signal, repository) : undefined
        // A ready report needs a receipt that still matches this request and repository; the check runs again at commit.
        const verified = args.state === 'ready' ? await host.verification?.ready(ticketId, signal) : undefined
        // Claim the PR, record the report, and queue the relay atomically so a rejected PR claim or invalid report leaves no partial state, and a recorded report always reaches the main Session.
        return host.store.atomic(() => {
          verified?.()
          const refused = pull && claimPull(host.github, ticketId, pull, repository)
          if (refused) throw new Error(refused)
          const report = { state: args.state, summary: args.summary, ...(args.human_action !== undefined ? { question: args.human_action } : {}),
            ...(args.question_for_trigger_id ? { askedBy: args.question_for_trigger_id } : {}),
            ...(args.reply_to_trigger_id ? { answers: args.reply_to_trigger_id } : {}),
            ...(args.handoff ? { handoff: args.handoff } : {}) }
          const updated = host.engine.report(ticketId, report, args.assignment_id)
          const relay = reportRelay(updated, report)
          if (relay) host.sessions.relay(relay.id, relay.text)
          const notification = relay ? 'orchestrator' : 'internal_only'
          return { reported: true, notification, ...(updated.attention ? { attention: updated.attention } : {}) }
        })
      },
    }),
  ]
}
