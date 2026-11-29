/** Relays a worker's state changes to the chief-of-staff chat that dispatched the ticket, one short line per change. */

export interface ChatProgressItem {
  ticketId: string
  chatId: string
  title: string
  /** The report's own timestamp: a new report, even in the same state, makes a fresh signature. */
  at: string
  state: string
  brief: string
}

export interface ChatProgressOptions {
  /** Whether the feature and its `reply.onProgress` switch are on right now; read every tick so a save applies at once. */
  enabled(): boolean
  /** The open tickets this deployment dispatched from a chat, with their latest report. */
  items(): ChatProgressItem[]
  send(chatId: string, requestId: string, text: string): Promise<void>
  log(message: string): void
  /** Defaults to five seconds: a worker's report reaches the person without turning every token into a message. */
  everyMs?: number
}

const STATE: Record<string, string> = {
  progress: '进行中', waiting: '等待中', blocked: '受阻', failed: '失败', ready: '已完成', dropped: '已放弃',
}

/**
 * The watcher deliberately keeps no durable state: the dispatch map itself is memory-only, so after a restart there is
 * nothing to replay. It sends a ticket's first observed report and each later change of state or report timestamp.
 */
export class ChatProgress {
  private readonly seen = new Map<string, string>()
  private timer?: ReturnType<typeof setInterval>

  constructor(private readonly options: ChatProgressOptions) {}

  start(): void {
    if (this.timer !== undefined) return
    this.timer = setInterval(() => { this.tick() }, this.options.everyMs ?? 5_000)
    // Do not keep a standalone CLI process alive just for progress.
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.seen.clear()
  }

  /** One pass over the open chat tickets; exposed so a test can drive it without timers. */
  tick(): void {
    if (!this.options.enabled()) return
    const current = new Set<string>()
    for (const item of this.options.items()) {
      current.add(item.ticketId)
      const signature = `${item.at}\u0000${item.state}`
      const previous = this.seen.get(item.ticketId)
      this.seen.set(item.ticketId, signature)
      if (previous === signature) continue
      const state = STATE[item.state] ?? item.state
      const text = `工单「${item.title}」：${state}${item.brief ? `\n${item.brief.replace(/\n+/g, ' · ')}` : ''}`
      // The state belongs in the id: two states reported in the same second must not share a delivery.
      const requestId = `chat-progress:${item.ticketId}:${item.at.replace(/[^0-9]/g, '')}:${item.state}`
      void this.options.send(item.chatId, requestId, text)
        .catch(error => { this.options.log(`could not relay chat progress: ${String(error)}`) })
    }
    for (const ticketId of this.seen.keys()) if (!current.has(ticketId)) this.seen.delete(ticketId)
  }
}
