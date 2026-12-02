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
