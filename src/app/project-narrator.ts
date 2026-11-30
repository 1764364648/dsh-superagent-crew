/**
 * Narrates a project's workflow into the main chat, one short message per real transition.
 *
 * The project DAG is the source of truth: every tick reads newly appended `Project.events` and turns the ones a
 * person needs to follow (staffing, item start/finish, gate verdicts, rework, release) into chat messages. The
 * per-project event cursor is persisted so a restart neither replays old steps nor loses an unsent one; delivery
 * itself is idempotent by request id.
 */
import { nextReadyItems, type Project, type ProjectEvent, type ProjectWorkItem } from './projects.ts'
import type { FlowNodeKey } from './flow-skills.ts'

const NODE_LABELS: Record<FlowNodeKey, string> = {
  intake: '接单', dispatch: '拆解派单', work: '实现', review: '评审', quality: '质检', done: '收尾', release: '发布',
}

const GATE_STATE: Record<string, string> = {
  pending: '未开始', 'awaiting-review': '待审', passed: '已通过', failed: '已驳回', blocked: '受阻',
}

export interface ProjectNarratorOptions {
  /** Whether narration is allowed right now; read every tick so the global pause applies at once. */
  enabled(): boolean
  projects(): Project[]
  /** Number of this project's events already narrated, or `undefined` when it has never been seen. */
  cursor(projectId: string): number | undefined
  saveCursor(projectId: string, events: number): void
  /** Delivers one narration line to the main chat without waking it; failures are logged, not thrown. */
  send(projectId: string, sequence: number, text: string): Promise<void>
  log(message: string): void
  everyMs?: number
}

/** Compact stage description shown next to the role: `implement（实现）· flow-execute`. */
function stageText(item: ProjectWorkItem): string {
  const node = item.flowNode ? `${item.flowNode}（${NODE_LABELS[item.flowNode]}）` : '未标注节点'
  return `${node} · 技能 ${item.flowSkill ?? '人工签署'}`
}

function itemOf(project: Project, title: string): ProjectWorkItem | undefined {
  return project.workItems.find(item => item.title === title)
}

function stepOf(project: Project, item: ProjectWorkItem | undefined): string {
  if (!item) return `?/${project.workItems.length}`
  return `${project.workItems.indexOf(item) + 1}/${project.workItems.length}`
}

function nextAfter(project: Project): ProjectWorkItem | undefined {
  // The relay is strictly serial: the baton goes to the one item that is actually ready now, never to the next row in
  // the array when that row is still blocked by a dependency or a gate.
  return nextReadyItems(project)[0]
}

/** The first sighting of a project: who the project manager assigned, and which step is live now. */
function kickoff(project: Project): string {
  const total = project.workItems.length
  const team = project.team.length
  const current = project.workItems.find(item => item.id === project.currentItemId)
    ?? project.workItems.find(item => item.status === 'active')
    ?? project.workItems.find(item => item.status === 'pending')
  const roster = project.team.map(member => member.missing
    ? `${member.roleName}（空缺）`
    : `${member.roleName} · ${member.profileName ?? member.roleName}`).join('、')
  return `🧭 项目经理已进场，接手「${project.title}」并完成点将：${team} 个岗位、${total} 道工序。`
    + `\n点名进场：${roster}。`
    + (current ? `\n下一棒：第 ${stepOf(project, current)} 棒「${current.title}」（${current.roleName}），${stageText(current)}。` : '')
    + `\n执行方式：严格串行接力，一个岗位完成后才交给下一个岗位。`
    + `\n门禁：${project.gates.map(gate => `${gate.label} ${GATE_STATE[gate.status] ?? gate.status}`).join(' · ')}。`
}

/** Turns one project event into a chat line; `undefined` means the event is internal bookkeeping, not a step. */
export function narrateEvent(project: Project, event: ProjectEvent): string | undefined {
  switch (event.action) {
    case 'plan':
      return kickoff(project)
    case 'staff': {
      return `🧑‍💼 项目经理安排岗位：${event.detail}。`
    }
    case 'start-item': {
      const title = event.detail.split(' → ')[0] ?? event.detail
      const owner = event.detail.split(' → ')[1]
      const item = itemOf(project, title)
      return `▶ 第 ${stepOf(project, item)} 棒「${title}」交棒`
        + (item ? `：${owner ? `${owner}（${item.roleName}）` : item.roleName}接手 · ${stageText(item)}。` : '。')
        + (item ? `\n目标：${item.objective}` : '')
    }
    case 'finish-item': {
      const title = event.detail.split('：')[0] ?? event.detail
      const item = itemOf(project, title)
      const next = nextAfter(project)
      return `✅ 第 ${stepOf(project, item)} 棒「${title}」完成：${event.detail.replace(/^[^：]*：/, '')}`
        + (next ? `\n🔁 下一棒交给：第 ${stepOf(project, next)} 棒「${next.title}」（${next.roleName}），${stageText(next)}。`
          : project.status === 'awaiting-review' || project.status === 'awaiting-owner'
            ? '\n⏸ 下一棒暂缓：先等门禁判定，判定通过后再由项目经理交棒。'
            : '\n⏸ 下一棒暂缓：当前没有满足前置条件的任务。')
    }
    case 'block-item':
      return `⛔ 工作流受阻：${event.detail}。等待处理后再继续。`
    case 'reopen-item':
      return `↩ 工作流退回返工：${event.detail}。`
    case 'dispatch':
      return `📨 已派单：${event.detail}。`
    case 'gate-approved':
      return `🚦 门禁通过：${event.detail}。`
    case 'gate-approval-recorded':
      return `🚦 门禁签字：${event.detail}。`
    case 'gate-denied':
      return `🚫 门禁驳回：${event.detail}。`
    case 'pull-request':
      return `🔀 已开合并请求：${event.detail}。`
    case 'rework-requested':
      return `🔁 返工：${event.detail}。`
    case 'rework-escalated':
      return `⚠ 返工到上限，需要人决策：${event.detail}。`
    case 'defect-reported':
      return `🐞 发现缺陷：${event.detail}。`
    case 'defect-fixed':
      return `🔧 缺陷已修：${event.detail}。`
    case 'risk-acceptance':
      return `⚠ 风险接受：${event.detail}。`
    case 'cancel':
      return `⏹ 项目取消：${project.title}。`
    default:
      return undefined
  }
}

/** Polls projects and emits each new step exactly once; the cursor moves only after a successful delivery. */
export class ProjectNarrator {
  private timer?: ReturnType<typeof setInterval>
  private running = false

  constructor(private readonly options: ProjectNarratorOptions) {}

  start(): void {
    if (this.timer !== undefined) return
    this.timer = setInterval(() => { void this.tick() }, this.options.everyMs ?? 5_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  /** One pass; exposed so a test can drive it without timers. */
  async tick(): Promise<void> {
    if (this.running || !this.options.enabled()) return
    this.running = true
    try {
      await this.run()
    } catch (error) {
      this.options.log(`project narration pass failed: ${String(error)}`)
    } finally {
      this.running = false
    }
  }

  private async run(): Promise<void> {
    for (const project of this.options.projects()) {
      if (project.status === 'cancelled') continue
      const known = this.options.cursor(project.id)
      if (known === undefined) {
        await this.options.send(project.id, -1, kickoff(project))
        this.options.saveCursor(project.id, project.events.length)
        continue
      }
      if (project.events.length <= known) continue
      for (let index = known; index < project.events.length; index += 1) {
        const text = narrateEvent(project, project.events[index]!)
        if (text === undefined) continue
        await this.options.send(project.id, index, text)
      }
      this.options.saveCursor(project.id, project.events.length)
    }
  }
}
