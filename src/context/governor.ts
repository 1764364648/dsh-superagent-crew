/**
 * Lossless-first context governance for long-running Superagent sessions.
 *
 * The governor is an optional second line of defense. DSH's native
 * `spill-policy` already caps every large tool result when it is produced
 * (append-only, so the KV cache prefix survives), and
 * `compaction-tool-result-pruner` masks oversized results under compaction
 * pressure. This module adds an earlier, more aggressive pass only when a
 * profile explicitly opts in.
 *
 * When enabled it runs before every model step and rewrites only derived,
 * already superseded history: older tool observations are replaced by a
 * command/exit summary plus an on-disk path to the complete output. Nothing the
 * model still needs is removed: the last several tool observations stay verbatim.
 *
 * System-prompt revisions are not collapsed here. The DSH agent loop already
 * treats the latest non-empty `system/message` as the effective prompt and
 * replaces earlier effective system nodes with empty content, so a second pass
 * would only add log entries.
 *
 * Skill catalogues are not rewritten here. DSH publishes each catalogue as a
 * complete replacement and retires earlier names itself; the session surface
 * does not apply a `replace` to a `skill-catalog` user message, so an attempted
 * rewrite would only add log entries without shrinking the request.
 *
 * Old reasoning blocks are left to DSH's compaction service: a session surface
 * cannot replace an `assistant/message` (its provider stream is embedded, and the
 * surface contract forbids citing source events on it), so removing individual
 * reasoning blocks is a request-projection concern, not a durable-log edit.
 *
 * Structured summarization remains DSH's own compaction service. This module is
 * deliberately model-free, so a bad policy can only cost context, never spend
 * tokens to decide how to save tokens.
 */
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import { freezeMessage } from '@deepseek-ai/dsh-llm'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Policy for the deterministic, model-free part of context governance. */
export interface ContextPolicy {
  enabled: boolean
  /** Number of most recent assistant steps whose tool observations stay verbatim. */
  keepToolTurns: number
  /** Tool output shorter than this is left alone even when old; must exceed head + tail to save tokens. */
  minToolChars: number
  /** Head bytes retained from a masked tool output. */
  headChars: number
  /** Tail bytes retained from a masked tool output. */
  tailChars: number
}

/** Resolved opt-in policy: about ten turns of observations. */
export const DEFAULT_CONTEXT_POLICY: ContextPolicy = {
  enabled: false,
  keepToolTurns: 10,
  minToolChars: 4096,
  headChars: 2000,
  tailChars: 1000,
}

const TOOL_MARKER = '[tool result masked to keep context small]'

/** A tool result that can be masked without losing its recoverable contents. */
interface ToolCandidate {
  seq: SessionSeq
  event: SessionEvent<'tool/result'>
  message: NonNullable<ReturnType<typeof deriveEventMessage>>
  chars: number
  callId?: string
  tool?: string
}

/** A message content block the governor inspects; tool calls carry extra fields. */
type ContentLike = { type: string; text?: string; [key: string]: unknown }

/** Number of Unicode code points in a message's text blocks. */
function textChars(content: readonly { type: string; text?: string }[]): number {
  let chars = 0
  for (const block of content) if (block.type === 'text' && typeof block.text === 'string') chars += Array.from(block.text).length
  return chars
}

/** A masked tool observation: command identity, exit state, output size, and the full-output path. */
export function maskedToolText(text: string, call: { tool?: string; callId?: string; exitCode?: number }, chars: number,
  file: string, headChars: number, tailChars: number): string {
  const points = Array.from(text)
  const body = points.length <= headChars + tailChars
    ? text
    : `${points.slice(0, headChars).join('')}\n…\n${tailChars > 0 ? points.slice(Math.max(headChars, points.length - tailChars)).join('') : ''}`
  return [
    `${TOOL_MARKER} call=${call.tool ?? 'unknown'}${call.callId ? ` id=${call.callId}` : ''}`
    + `${call.exitCode === undefined ? '' : ` exit=${call.exitCode}`} chars=${chars}`,
    `full output: ${file}`,
    '',
    body,
  ].join('\n')
}

/** One tool call's command/exit facts, read from the preceding `tool/call` event. */
function callFacts(events: readonly SessionEvent[], index: number): { tool?: string; callId?: string; exitCode?: number } {
  const result = events[index]
  const callId = (result?.data as { message?: { source?: { callId?: string } } } | undefined)?.message?.source?.callId
  for (let at = index - 1; at >= 0; at--) {
    const event = events[at]
    if (event?.type !== 'tool/call') continue
    const source = ((event.data as { message?: { source?: { callId?: string; name?: string } }; name?: string }).message?.source
      ?? (event.data as { name?: string })) as { callId?: string; name?: string }
    if (callId && source.callId && source.callId !== callId) continue
    const exitCode = (result?.data as { message?: { source?: { exitCode?: number } }; exitCode?: number } | undefined)?.message?.source?.exitCode
      ?? (result?.data as { exitCode?: number } | undefined)?.exitCode
    return { tool: source.name ?? (event.data as { name?: string }).name, callId, exitCode }
  }
  return { callId }
}

/**
 * Apply the deterministic policy to one session surface.
 *
 * Replacements are surface edits over derived history; the original events
 * remain in the durable log, so replay and audit still see exactly what happened.
 *
 * @param session - session whose current surface is rewritten.
 * @param policy - resolved governance policy.
 * @param stateDir - directory for full tool outputs, absent when no state directory exists.
 * @returns count of masked tool results.
 */
export async function governContext(session: Session, policy: ContextPolicy, stateDir: string | undefined): Promise<{
  tools: number
}> {
  if (!policy.enabled) return { tools: 0 }
  const events = session.surface.nodes.map(seq => session.eventAt(seq)).filter((event): event is SessionEvent => event !== undefined)
  const assistants = events.filter(event => event.type === 'assistant/message')
  const assistantCount = assistants.length
  if (process.env.DSH_CONTEXT_DEBUG === '1') {
    console.error(`[context-governor] session=${session.id} events=${events.length} assistants=${assistantCount} policy=${JSON.stringify(policy)}`)
  }
  const keepToolFrom = Math.max(0, assistantCount - policy.keepToolTurns)
  let seenAssistants = 0
  const tools: ToolCandidate[] = []

  for (let index = 0; index < events.length; index++) {
    const event = events[index]!
    if (event.type === 'assistant/message') seenAssistants++
    if (event.type === 'tool/result') {
      const message = deriveEventMessage(event)
      if (!message) continue
      const chars = textChars(message.content as ContentLike[])
      const text = message.content.map(block => block.type === 'text' ? block.text ?? '' : '').join('')
      if (!text.startsWith(TOOL_MARKER) && seenAssistants <= keepToolFrom && chars >= policy.minToolChars) {
        tools.push({ seq: event.seq, event, message, chars, ...callFacts(events, index) })
      }
    }
  }

  let masked = 0
  if (tools.length) {
    const root = stateDir ? join(stateDir, 'context', session.id) : join(tmpdir(), 'dsh-superagent-context', session.id)
    await mkdir(root, { recursive: true })
    for (const tool of tools) {
      const text = tool.message.content.map(block => block.type === 'text' ? block.text ?? '' : '').join('')
      const file = join(root, `${tool.seq}-${(tool.callId ?? 'result').replace(/[^A-Za-z0-9_.-]/g, '_')}.txt`)
      await writeFile(file, text, 'utf8')
      const kept = tool.message.content.filter(block => block.type !== 'text')
      const message = freezeMessage({
        ...tool.message,
        content: [{ type: 'text', text: maskedToolText(text, tool, tool.chars, file, policy.headChars, policy.tailChars) }, ...kept],
      } as never)
      session.append('tool/result', { ...(tool.event.data as object), message } as never, {
        surfaceOp: { op: 'replace', startSeq: tool.seq, endSeq: tool.seq }, sourceEventSeqs: [tool.seq],
      } as never)
      masked++
    }
  }
  return { tools: masked }
}
