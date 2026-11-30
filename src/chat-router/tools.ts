/** Tools a chief-of-staff chat keeps after its execution tools are removed. */
import { z } from 'zod'
import { tool, type Tool } from '../app/tools/tool.ts'

/** What handing a task to the Engine produced: the ticket it created, or why nothing was created. */
export interface DispatchedTask {
  ticketId?: string
  triggerId: string
  /** `stored` means the Engine took the Trigger; `duplicate`/`filtered` mean no ticket exists for it. */
  result: 'stored' | 'duplicate' | 'filtered'
}

export interface ChatRouterToolsHost {
  /**
   * Hands one task to the Engine as an explicit Trigger and accepts it at once. It does not go through the Router
   * Session, so dispatch keeps working when that Session is unavailable; the worker still gets its own Session.
   */
  submit(title: string, request: string, context?: string, name?: string, role?: string, testResources?: string[]): Promise<DispatchedTask>
  /** Read-only view of the shared ticket store, for the chat that dispatched the work. */
  status(): Promise<unknown>
  /** Passes a person's answer back to the worker that asked. */
  answer(ticketId: string, text: string): Promise<unknown>
  /** Sends a correction or next step to the same ticket's worker, resuming it when it already ended. */
  followUp(ticketId: string, text: string): Promise<unknown>
}

const TaskSchema = z.object({
  title: z.string().trim().min(1).max(200).describe('A short label of the original request; do not turn it into a plan.'),
  request: z.string().trim().min(1).max(20_000).describe('The request in the person\'s own words, verbatim. Never add implementation steps, acceptance criteria or checklists.'),
  context: z.string().trim().max(4000).optional().describe('Optional background the worker needs, copied from this conversation. It is the only context the worker receives.'),
  // A ticket's execution needs a kebab-case worktree name; without one, ticket creation throws before any worker runs.
  name: z.string().trim().max(32).regex(/^[a-z]+(?:-[a-z0-9]+){0,3}$/, 'Use 1–4 short English words in lowercase kebab-case, at most 32 characters').optional()
    .describe('Short English kebab-case name for the ticket worktree, e.g. create-hello-file. Translate the title into 1–4 lowercase English words; omit it and one is generated.'),
  // The roster names the ids; without one the worker is the same default worker as before team roles existed.
  role: z.string().trim().min(1).max(32).optional()
    .describe('Optional team role id from the roster in this conversation\'s prompt, e.g. reviewer. Omit it when no role fits.'),
  test_resources: z.array(z.string().trim().min(1).max(160)).max(12).optional()
    .describe('Optional test resources the person offered for this task: an Android phone over USB, an emulator or virtual machine, wireless debugging, a connected browser, a printer, and so on. Copy exactly what they said; the worker is told to test on these and to submit real screenshots. Omit when they offered none and never invent a device.'),
}).strict()

export function chatRouterTools(host: ChatRouterToolsHost): Tool[] {
  return [
    tool({
      name: 'chat_dispatch',
      description: 'Dispatch one or more independent tasks to isolated worker sessions. You must call this for every task; you cannot do the work yourself. Each task becomes its own ticket with its own conversation, directory and context.',
      schema: z.object({ tasks: z.array(TaskSchema).min(1).max(10) }).strict(),
      execute: async ({ tasks }) => {
        const results = []
        for (const task of tasks) {
          try {
            const dispatched = await host.submit(task.title, task.request, task.context, task.name, task.role, task.test_resources)
            // Report what actually happened: a ticket id, or the reason nothing was created.
            results.push(dispatched.ticketId
              ? { title: task.title, ticket_id: dispatched.ticketId, status: 'created', ...(task.role !== undefined ? { role: task.role } : {}),
                ...(task.test_resources?.length ? { test_resources: task.test_resources } : {}) }
              : { title: task.title, status: dispatched.result, reason: dispatched.result === 'duplicate'
                ? 'This exact task was already dispatched; look it up with chat_status.' : 'The Engine filtered this Trigger; no ticket was created.' })
          } catch (error) {
            results.push({ title: task.title, status: 'failed', error: error instanceof Error ? error.message : String(error) })
          }
        }
        return { results }
      },
    }),
    tool({
      name: 'chat_status',
      description: 'Read the state of tickets in the shared ticket store, including ones another main chat dispatched. Read only; it never grants execution tools.',
      schema: z.object({}).strict(),
      execute: async () => host.status(),
    }),
    tool({
      name: 'chat_answer',
      description: 'Forward the person\'s answer to a worker that asked a question, without taking over its work.',
      schema: z.object({ ticket_id: z.string().trim().min(1), text: z.string().trim().min(1).max(4000) }).strict(),
      execute: async ({ ticket_id, text }) => host.answer(ticket_id, text),
    }),
    tool({
      name: 'chat_followup',
      description: 'Send a correction or the next step to the same worker that already has a ticket. It keeps its Session, worktree and branch; an ended ticket resumes instead of starting a duplicate task. Use this for review comments and changes to existing work.',
      schema: z.object({ ticket_id: z.string().trim().min(1), text: z.string().trim().min(1).max(4000),
        reason: z.string().trim().max(200).optional().describe('Optional short label of why the work is going back, such as a failed check or a line comment.') }).strict(),
      execute: async ({ ticket_id, text, reason }) => host.followUp(ticket_id, reason ? `${reason}\n\n${text}` : text),
    }),
  ]
}

/** Text also shipped as the chat chief-of-staff prompt section; kept inline so no runtime file IO is needed. */
export const CHAT_ROUTER_PROMPT = `You are the chief of staff for this conversation, not a worker.

Dispatch every task. Call chat_dispatch for each independent goal a person gives you, one item per goal; a single message may become several tasks. Put the person's request in \`request\` verbatim. Never add implementation plans, acceptance criteria, file lists or checklists; the worker derives its own scope from the original source.

Workers are separate conversations. Each task gets its own agent session, working directory and context. They report back here as short briefs. Never copy a worker's full output, file contents or tool results into this conversation, and never investigate a task yourself to answer it.

You may read the shared ticket list with chat_status, forward a person's answer with chat_answer, send corrections or review comments to the existing worker with chat_followup, ask a clarifying question, and report progress in one or two sentences. Prefer chat_followup over dispatching a duplicate when the work already has a ticket. You have no command, file-write, web or subagent tools; if a task needs something read, checked or changed, dispatch a worker instead of trying to work around the restriction.

Do not wait for results with polling or long tool calls. End the turn when nothing is left to do; briefs arrive as messages on their own.`
