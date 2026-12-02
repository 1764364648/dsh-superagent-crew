/**
 * Auto-follow of the relay: when the running node of a project finishes and the project manager dispatches the next one,
 * the panel opens that node's Session itself, so a person does not have to find the next conversation in the session list.
 * It runs at plugin scope, not inside the panel, because the panel is unmounted while a person reads a conversation.
 */
import { workerSessionId } from '../core/session-id.ts'

/** localStorage key of the switch; a person who turns it off keeps it off across reloads. */
export const FOLLOW_KEY = 'dsh-orchestrator-follow-baton'
/** localStorage key of the project being followed: the one whose detail page the person last opened. */
export const FOLLOW_PROJECT_KEY = 'dsh-orchestrator-follow-project'

/** Whether the person asked the panel to move with the baton; unset means yes. */
export function following(): boolean {
  try { return localStorage.getItem(FOLLOW_KEY) !== '0' } catch { return true }
}

/**
 * The Session to open after one look, given the Session this project showed before and the one it shows now.
 * `undefined` when nothing should move: no baton yet, the same Session, the switch is off, or this is the first look —
 * opening a project must not yank a person away from where they were.
 */
export function followTarget(seen: string | undefined, sessionId: string | undefined, enabled: boolean): string | undefined {
  if (!enabled || sessionId === undefined || seen === undefined || seen === sessionId) return undefined
  return sessionId
}

/** One look at the governance view: the project being followed and the Session of the node that holds its baton. */
export interface RelayLook {
  project: string
  sessionId: string | undefined
}

/** Reads the project being followed and its running node's Session out of a governance view. */
export function relayLook(projects: readonly { id: string; workItems: readonly { status: string; ticketId?: string }[] }[],
  projectId: string | null): RelayLook | undefined {
  if (projectId === null) return undefined
  const project = projects.find(candidate => candidate.id === projectId)
  if (!project) return undefined
  const active = project.workItems.find(item => item.status === 'active' && item.ticketId)
  return { project: project.id, sessionId: active?.ticketId ? workerSessionId(active.ticketId) : undefined }
}

/**
 * Watches the followed project and opens its next node Session when the baton changes hands.
 * `open` is the panel's own Session navigation; a failure is retried on the next look, because a just dispatched node's
 * Session can be missing from the session list for a couple of seconds.
 */
export function startFollowBaton(open: (sessionId: string) => Promise<void>, look: () => Promise<readonly unknown[]>,
  intervalMs = 4000): () => void {
  const seen = new Map<string, string>()
  let pending: string | undefined
  let attempts = 0
  let stopped = false
  let busy = false
  const read = (): string | null => { try { return localStorage.getItem(FOLLOW_PROJECT_KEY) } catch { return null } }
  const move = async (): Promise<void> => {
    if (pending === undefined) return
    try { await open(pending); pending = undefined; attempts = 0 }
    catch { if (++attempts >= 5) { pending = undefined; attempts = 0 } }
  }
  const tick = async (): Promise<void> => {
    if (stopped || busy) return
    await move()
    if (!following() || document.hidden) return
    busy = true
    try {
      const view = relayLook(await look() as Parameters<typeof relayLook>[0], read())
      if (!view) return
      // Between two nodes the project holds no baton for a while; that is a known state, not a reason to forget the
      // project, or the node dispatched after it would look like the first look and never be followed.
      if (view.sessionId === undefined) { if (!seen.has(view.project)) seen.set(view.project, ''); return }
      const target = followTarget(seen.get(view.project), view.sessionId, true)
      seen.set(view.project, view.sessionId)
      if (target === undefined) return
      pending = target
      await move()
    } catch { /* A restarting orchestrator or a bad payload leaves the next look to try again. */ }
    finally { busy = false }
  }
  const timer = setInterval(() => { void tick() }, intervalMs)
  const onVisible = (): void => { if (!document.hidden) void tick() }
  document.addEventListener('visibilitychange', onVisible)
  return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
}
