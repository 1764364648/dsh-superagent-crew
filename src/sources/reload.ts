/** Applies saved Source configuration to a running connection, so credentials typed in the panel take effect without a restart. */
import type { Health, SourceContext } from './host.ts'

/** How often a running connection looks at the configuration the panel saved. */
export const WATCH_MS = 2000

const sleep = (ms: number): Promise<void> => new Promise(resolve => {
  const timer = setTimeout(resolve, ms)
  timer.unref?.()
})

/**
 * Waits until the Source has a configuration its kind can connect with. A Source that is switched off or missing
 * credentials parks here instead of returning, so saving the credentials later starts the connection on its own.
 */
export async function waitForConfig<C extends Record<string, unknown>>(ctx: SourceContext, kind: string,
  ready: (config: C | undefined) => config is C, paused: (config: C | undefined) => Health, signal: AbortSignal,
  watchMs = WATCH_MS): Promise<C | undefined> {
  while (!signal.aborted) {
    const config = ctx.config<C>(kind)
    if (ready(config)) return config
    ctx.report(kind, paused(config))
    await sleep(watchMs)
  }
  return undefined
}

/**
 * Runs one Source for as long as its signal lives: parks until the panel holds a configuration the kind can connect
 * with, opens exactly one session for that configuration, and reopens it when the session returns because the saved
 * values changed. Telegram, WeCom and DingTalk share this; QQ cannot, because its gateway loop owns the backoff and
 * the socket for the whole Source rather than one connection per configuration.
 */
export async function supervise<C extends Record<string, unknown>>(ctx: SourceContext, kind: string, signal: AbortSignal,
  ready: (config: C | undefined) => config is C, paused: (config: C | undefined) => Health,
  session: (signal: AbortSignal, config: C) => Promise<void>): Promise<void> {
  while (!signal.aborted) {
    const config = await waitForConfig(ctx, kind, ready, paused, signal)
    if (!config) return
    await session(signal, config)
  }
}

/**
 * Closes a connection when the Source is aborted, including when it was already aborted before the connection opened —
 * an abort listener alone would miss that case and leave the socket running with nobody reading it.
 */
export function closeOnAbort(signal: AbortSignal, close: () => void): void {
  if (signal.aborted) { close(); return }
  signal.addEventListener('abort', () => close(), { once: true })
}

/**
 * Watches the saved configuration while one connection is open and calls `changed` when it stops matching `applied`,
 * which is what closes the socket so the loop reconnects with the new token or secret.
 */
export function watchConfig<C extends Record<string, unknown>>(ctx: SourceContext, kind: string, applied: C,
  changed: (next: C | undefined) => void, watchMs = WATCH_MS): () => void {
  const snapshot = JSON.stringify(applied)
  const timer = setInterval(() => {
    const next = ctx.config<C>(kind)
    if (JSON.stringify(next) === snapshot) return
    clearInterval(timer)
    changed(next)
  }, watchMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
