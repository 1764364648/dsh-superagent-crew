/**
 * Stall watch: a Ticket whose worker runs but has not changed for too long, reported to the main Session.
 *
 * A worker that spins without progress looks exactly like a busy one from the inside, which is why the official design puts
 * this judgement outside the worker. This is the deterministic half of that loop: it never stops a Ticket and never calls a
 * model, it only tells the main Session once per stall episode that the Ticket has gone quiet, so a person can retry or stop
 * it instead of paying for an idle worker all night.
 */
import { runningAssignment, type Ticket } from '../core/index.ts'

/** A running Ticket with no change for this long counts as stalled. */
export const STALL_MINUTES = 45
/**
 * Past this silence a Ticket is no longer merely stalled but abandoned, and one report has already made that clear: repeating
 * it every silence episode only piles copies of the same warning into a Session that replays them on every later turn.
 */
export const MAX_REPORT_MINUTES = 720
/** How often the watch looks; an interval that is a divisor of the summary keeps the check cheap. */
export const SWEEP_MINUTES = 15

/** Minutes since `at`, never negative; an unreadable timestamp counts as 0. */
export function quietMinutes(at: string | undefined, now: number): number {
  const then = Date.parse(at ?? '')
  return Number.isFinite(then) ? Math.max(0, (now - then) / 60_000) : 0
}

/** Open Tickets with a running Assignment that have not changed for at least `stallMinutes`, quietest last. */
export function stalledTickets(tickets: readonly Ticket[], now: number, stallMinutes = STALL_MINUTES, maxMinutes = MAX_REPORT_MINUTES):
{ id: string; title: string; quiet: number; at: string }[] {
  return tickets
    .filter(ticket => runningAssignment(ticket) !== undefined)
    .map(ticket => ({ id: ticket.id, title: ticket.title, quiet: quietMinutes(ticket.updatedAt, now), at: ticket.updatedAt }))
    .filter(ticket => ticket.quiet >= stallMinutes && ticket.quiet <= maxMinutes)
    .sort((a, b) => b.quiet - a.quiet)
}

/**
 * The loop itself: one look per interval, one report per stall episode. An episode starts when a Ticket first goes quiet and
 * ends when it changes again or ends; a failed look is logged and forgotten, as the watch must survive its own errors.
 */
export class StallWatch {
  private timer?: ReturnType<typeof setInterval>
  /** The change time each reported Ticket was reported at; a different change time is a new silence episode. */
  private readonly reported = new Map<string, string>()

  constructor(private readonly host: {
    /** The open or active Tickets to judge. */
    tickets: () => readonly Ticket[]
    /** Tells a person about one stalled Ticket; called once per stall episode. */
    report: (ticket: { id: string; title: string; quiet: number }) => void
    log: (message: string) => void
    intervalMinutes?: number
    stallMinutes?: number
  }) {}

  /** Arms the loop; a second call changes nothing. */
  start(): void {
    if (this.timer) return
    const every = (this.host.intervalMinutes ?? SWEEP_MINUTES) * 60_000
    this.timer = setInterval(() => { this.tick() }, every)
    // Never hold the process open for the watch alone.
    this.timer.unref?.()
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined }

  /** One look; public so a test can drive it without waiting for the interval. */
  tick(now = Date.now()): void {
    try {
      const stalled = stalledTickets(this.host.tickets(), now, this.host.stallMinutes ?? STALL_MINUTES)
      const live = new Set(stalled.map(ticket => ticket.id))
      // Forget episodes that ended or whose Ticket moved on: a later silence is a new episode.
      for (const id of [...this.reported.keys()]) if (!live.has(id)) this.reported.delete(id)
      for (const ticket of stalled) {
        if (this.reported.get(ticket.id) === ticket.at) continue
        this.reported.set(ticket.id, ticket.at)
        this.host.report({ id: ticket.id, title: ticket.title, quiet: ticket.quiet })
      }
    } catch (error) {
      this.host.log(`the stall watch could not look: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
