/** Tools a chief-of-staff chat keeps after its execution tools are removed. */
import { z } from 'zod'
import { tool, type Tool } from '../app/tools/tool.ts'
import type { Project, ProjectPlanInput, ProjectRoleId } from '../app/projects.ts'
import { needsExecutionOrder, PROJECT_ROLE_IDS } from '../app/projects.ts'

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
  /** Asks the project-manager model for a roster and saves the planned project; it does not start any work. */
  planProject(input: ProjectPlanInput): Promise<Project>
  /** Starts a planned project the person has confirmed. */
  startProject(projectId: string): Promise<Project>
  /** Records a person's explicit implementation order, with their stated reason, before any implementation stage starts. */
  orderProject(projectId: string, order: readonly ProjectRoleId[], reason?: string): Promise<Project>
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

const ProjectToolSchema = z.object({
  action: z.enum(['plan', 'start', 'order']).describe('plan asks the project-manager model to name a team without starting it; order records the implementation sequence before work starts; start begins a planned project the person confirmed.'),
  requirement: z.string().trim().min(1).max(2000).optional()
    .describe('For action="plan": the person\'s delivery requirement in their own words. Required when planning.'),
  title: z.string().trim().min(1).max(120).optional(),
  type: z.enum(['feature', 'bugfix', 'architecture', 'ui', 'release', 'security']).optional(),
  risk: z.enum(['low', 'medium', 'high']).optional(),
  repository: z.string().trim().max(400).optional()
    .describe('Optional GitHub owner/name or local path. Omit to use the deployment\'s configured repository.'),
  pinned_waker_ids: z.array(z.string().trim().min(1).max(80)).max(21).optional()
    .describe('Only employees the person explicitly required; the project-manager model fills every other seat.'),
  execution_order: z.array(z.enum(PROJECT_ROLE_IDS)).min(1).max(21).optional()
    .describe('Implementation role ids in the sequence the person requires, e.g. ["frontend","backend"] when they said frontend first. Copy only an explicit requirement; never infer a role order. For action="order", required.'),
  execution_order_reason: z.string().trim().min(1).max(400).optional()
    .describe('The reason the person gave for that order, copied from their words. Omit when they gave no reason; never invent one.'),
  project_id: z.string().trim().min(1).max(80).optional()
    .describe('For action="start" or "order": the project_id returned by action="plan". Required then.'),
}).strict()

function projectView(project: Project, action: 'planned' | 'started' | 'ordered'): Record<string, unknown> {
  const team = project.team.map(member => ({
    role: member.role,
    role_name: member.roleName,
    employee: member.profileName ?? '',
    employee_kind: member.profileKind ?? 'waker',
    missing: member.missing,
  }))
  return {
    action,
    project_id: project.id,
    title: project.title,
    status: project.status,
    repository: project.repository,
    team_count: team.length,
    team,
    staffing_model: project.staffing?.model ?? '',
    rationale: project.staffing?.rationale ?? project.rationale,
    execution_order: project.executionOrder ?? [],
    execution_order_source: project.executionOrderSource ?? '',
    execution_order_reason: project.executionOrderReason ?? '',
    requires_execution_order: needsExecutionOrder(project),
    blockers: project.blockers,
    work_items: project.workItems.slice(0, 20).map(item => ({
      id: item.id, title: item.title, role: item.role, status: item.status, ticket_id: item.ticketId ?? null,
    })),
    next: action === 'planned'
      ? `The project-manager model named ${team.length} people and decided the implementation order${needsExecutionOrder(project) ? '; this is a legacy project with no recorded order, so ask the person for that legacy order and call action="order"' : ', with its reason recorded'}. Read the exact names, the order and the reason back to the person, then wait for their go-ahead; only then call chat_project with action="start" and project_id="${project.id}".`
      : action === 'ordered'
        ? 'The implementation order and reason are recorded. Continue only after the person confirms starting the project.'
        : 'Work has started. Use chat_status for progress and chat_followup for corrections to an existing ticket.',
  }
}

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
      name: 'chat_project',
      description: 'Plan a project with the project-manager model, or start the planned project after the person confirms. Use this only when the person explicitly asks to set up a project, convene a team, or have the project manager pick people; for one task use chat_dispatch.',
      schema: ProjectToolSchema,
      execute: async args => {
        if (args.action === 'plan') {
          if (!args.requirement) throw new Error('action="plan" requires requirement')
          const input: ProjectPlanInput = { requirement: args.requirement }
          if (args.title !== undefined) input.title = args.title
          if (args.type !== undefined) input.type = args.type
          if (args.risk !== undefined) input.risk = args.risk
          if (args.repository !== undefined) input.repository = args.repository
          if (args.pinned_waker_ids !== undefined) input.pinnedWakerIds = args.pinned_waker_ids
          if (args.execution_order !== undefined) input.executionOrder = args.execution_order
          if (args.execution_order_reason !== undefined) input.executionOrderReason = args.execution_order_reason
          return projectView(await host.planProject(input), 'planned')
        }
        if (!args.project_id) throw new Error(`action="${args.action}" requires project_id`)
        if (args.action === 'order') {
          if (!args.execution_order?.length) throw new Error('action="order" requires execution_order')
          return projectView(await host.orderProject(args.project_id, args.execution_order, args.execution_order_reason), 'ordered')
        }
        // Starting a project with several implementation seats and no declared order is refused downstream: the
        // scheduler will not choose a sequence from role names.
        return projectView(await host.startProject(args.project_id), 'started')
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

When the person explicitly asks to set up a project, convene a team, or have the project manager pick people, call chat_project with action="plan". Do not choose the seats or employees yourself and do not turn a project request into a single chat_dispatch task: the project-manager model is the only staffing authority, and project creation fails rather than falling back to a rule roster. The project-manager model also decides the implementation order and must give its reason; read the exact head-count, role names, employee names, order and reason back to the person, then wait for their go-ahead. If the person already stated an implementation order, such as frontend before backend, pass it as execution_order with their execution_order_reason and the person's order wins; never infer an order from role names. A plan result with requires_execution_order=true is a legacy project with no recorded order: do not infer one, ask the person for that legacy order and call action="order". Call chat_project with action="start" only after the person confirms, using the project_id from the plan result.

Workers are separate conversations. Each task gets its own agent session, working directory and context. They report back here as short briefs. Never copy a worker's full output, file contents or tool results into this conversation, and never investigate a task yourself to answer it.

You may read the shared ticket list with chat_status, forward a person's answer with chat_answer, send corrections or review comments to the existing worker with chat_followup, ask a clarifying question, and report progress in one or two sentences. Prefer chat_followup over dispatching a duplicate when the work already has a ticket. You have no command, file-write, web or subagent tools; if a task needs something read, checked or changed, dispatch a worker instead of trying to work around the restriction.

Do not wait for results with polling or long tool calls. End the turn when nothing is left to do; briefs arrive as messages on their own.`
