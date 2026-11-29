/**
 * Local inbox source kind: a Markdown file dropped into a watched directory becomes a Trigger, so one local operator
 * needs neither a GitHub account nor a Feishu bot. The file's mtime and content hash name the Trigger, a dropped file
 * is taken in only once it stops changing, and its replies land in a reply file next to the archived task.
 */
import type { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { key, type OutboundMessage, type ScopeResult, type Trigger } from '../core/index.ts'
import { sourceContext, type SourceContext, type SourceHost } from './host.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'local'
/** Nothing processes the inbox before setup resolves, so a slow default keeps polling cheap. */
const DEFAULT_POLL_SECONDS = 10
/** Files this fresh may still be being written by a sync client or a slow copy; taking one in would ingest half a request. */
export const INBOX_STABILITY_MS = 2_000
const MAX_TEXT_CHARS = 200_000

const LocalConfigSchema = z.object({
  inbox: z.string().trim().refine(path => path === '' || isAbsolute(path), 'An absolute directory path').default(''),
  extensions: z.string().trim().default('md,txt'),
  pollSeconds: z.number().int().min(5).max(3600).default(DEFAULT_POLL_SECONDS),
  archive: z.boolean().default(true),
}).strict()
export type LocalConfig = z.infer<typeof LocalConfigSchema>

/** One waited file as the scan sees it. */
interface InboxFile { path: string; name: string; content: string; mtimeMs: number }

/** The Trigger of one dropped file; unchanged replays share one id, an edit or a re-drop makes a new event. */
export const localTrigger = (file: InboxFile, root: string): Trigger => {
  const hash = createHash('sha256').update(file.content).digest('hex').slice(0, 16)
  const stableId = key(SOURCE, file.name)
  const id = key(SOURCE, file.name, String(Math.floor(file.mtimeMs)), hash)
  const text = file.content.length > MAX_TEXT_CHARS
    ? `${file.content.slice(0, MAX_TEXT_CHARS)}\n\n[truncated: the file holds ${file.content.length} characters]`
    : file.content
  return {
    id, source: SOURCE, threads: [{ source: SOURCE, id: stableId }],
    actor: { source: SOURCE, id: 'local' }, human: true, addressed: 'direct',
    at: new Date(file.mtimeMs).toISOString(), text, url: pathToFileURL(file.path).href,
    channel: { source: SOURCE, thread: stableId, address: { file: file.name, path: file.path,
      reply: join(root, 'done', `${file.name}.reply.md`) } },
    meta: { file: file.name, path: file.path, stableId },
  }
}

/** Appends one reply to the reply file named by the message address, idempotently by message id. */
export async function sendLocal(_host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const { reply, file } = message.channel.address
  if (!reply) throw new Error('Missing local reply path')
  mkdirSync(dirname(reply), { recursive: true })
  const name = String(file ?? '')
  let existing = ''
  try { existing = readFileSync(reply, 'utf8') } catch { /* the first reply creates the file */ }
  if (!existing.includes(`<!-- msg:${message.id} -->`))
    appendFileSync(reply, `<!-- msg:${message.id} -->\n**${message.kind} · ${new Date().toISOString()} · ${name}**\n\n${message.text}\n\n`)
  return 'sent'
}

export const localKind: SourceKind<LocalConfig> = {
  kind: SOURCE,
  title: { zh: '本地收件箱', en: 'Local inbox' },
  description: {
    zh: '监视一个目录，投进去的每个文件就是一条工单；结果写进 done 下的同名回信文件。不需要 GitHub 仓库，也不需要飞书机器人。',
    en: 'Watches one directory; every file dropped into it is a ticket, and results land in a reply file under done/. It needs neither a GitHub repository nor a Feishu bot.',
  },
  schema: LocalConfigSchema,
  fields: [
    { key: 'inbox', type: 'text', label: { zh: '收件目录', en: 'Inbox directory' },
      hint: { zh: '绝对路径。把 .md 或 .txt 文件投进这个目录，执行器就会接下这件事；处理过的文件和回信移到 done/ 子目录。',
        en: 'An absolute path. Drop a .md or .txt file into it and the Executor takes up that work; processed files and replies move into done/.' } },
    { key: 'extensions', type: 'text', label: { zh: '接受的扩展名', en: 'Accepted extensions' },
      hint: { zh: '逗号分隔，例如 md,txt。', en: 'Comma separated, such as md,txt.' } },
    { key: 'archive', type: 'switch', label: { zh: '处理过的文件移到 done/', en: 'Move processed files to done/' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 5, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' } },
  ],
  health: ['inbox'],
  // Every file in the watched directory is listened to, and none is merely observed: a dropped file is always a request.
  scope: (): ScopeResult => ({ listened: true, observed: false, row: 'inbox' }),
  channel: {
    allowed: address => typeof address.reply === 'string' && address.reply.length > 0,
    send: sendLocal,
    link: address => ({ url: address.path ? pathToFileURL(address.path).href : '',
      label: { zh: `本地任务 ${address.file ?? ''}`, en: `Local task ${address.file ?? ''}` } }),
  },
  threadContext: {
    messageId: trigger => String(trigger.meta.stableId ?? ''),
    // A local Thread is flat: one dropped file, whose text the Trigger already carries.
    read: async (_commands, trigger) => {
      const messages = [{ id: String(trigger.meta.stableId ?? ''), from: 'local', at: trigger.at, text: trigger.text }]
      return { messages, body: { messages } }
    },
  },
  policy: {
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().trim().min(1), name: z.string().trim().max(100).optional() }).strict())
        .refine(entries => new Set(entries.map(entry => entry.id)).size === entries.length, 'Duplicate ids')
        .default([{ id: 'local' }]),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能投入文件的发送者', en: 'Senders whose files may start work' },
        hint: { zh: '这个来源的发送者只有一个固定的 id（local），列在这里才允许它发起工作。', en: 'This Source has one fixed sender id (local); it may originate work only when listed here.' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'id', en: 'id' } }, { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '收件目录里的每个文件都是明确的请求，不需要 @ 谁。', en: 'Every file in the inbox directory is an explicit request; nothing has to mention anyone.' },
  },
  environment: {
    variables: [{ key: 'DSH_SUPERAGENT_INBOX_FILE', description: {
      zh: '接下工单的本地任务文件名；工单不是从收件目录来的时为空',
      en: 'The inbox task file that started the ticket; empty when the ticket did not start on this Source' } }],
    values: ({ trigger }) => ({ DSH_SUPERAGENT_INBOX_FILE: trigger?.source === SOURCE ? String(trigger.meta.file ?? '') : '' }),
  },
}

/** Moves a processed file out of the watched set so it is not read again, keeping its original name for later inspection. */
function archive(file: string, name: string, config: LocalConfig): void {
  if (!config.archive) return
  const done = join(config.inbox, 'done')
  mkdirSync(done, { recursive: true })
  renameSync(file, join(done, `${Date.now()}-${name}`))
}

/**
 * Reads the inbox once: a file that stopped changing becomes one Trigger, and a file already ingested is archived
 * instead of sent twice. A person's file is explicit work, so it is both human and direct.
 */
async function scan(context: SourceContext, config: LocalConfig, signal: AbortSignal, now = Date.now()): Promise<number> {
  if (!config.inbox) {
    context.report('inbox', { state: 'paused', detail: 'The inbox directory is not set.' })
    return 0
  }
  mkdirSync(config.inbox, { recursive: true })
  const extensions = config.extensions.split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
  const names = readdirSync(config.inbox)
    .filter(name => !name.startsWith('.') && name !== 'done' && extensions.some(extension => name.toLowerCase().endsWith(`.${extension}`)))
  let sent = 0
  for (const name of names) {
    if (signal.aborted) return sent
    const file = join(config.inbox, name)
    let info
    try { info = statSync(file) } catch { continue }
    if (!info.isFile() || info.size === 0) continue
    // A file written within the grace window may still be growing; the next round reads it whole.
    if (now - info.mtimeMs < INBOX_STABILITY_MS) continue
    const content = readFileSync(file, 'utf8').trim()
    if (!content) { archive(file, name, config); continue }
    const trigger = localTrigger({ path: file, name, content, mtimeMs: info.mtimeMs }, config.inbox)
    if (context.triggers.get(trigger.id)) { archive(file, name, config); continue }
    await context.receive(trigger)
    archive(file, name, config)
    sent++
  }
  context.report('inbox', { state: 'ready', detail: `${names.length} file(s) waiting in ${config.inbox}`, at: new Date().toISOString() })
  return sent
}

/** Polls the inbox for as long as the plugin is mounted, waiting for setup before reading so no work is handed to an unready orchestrator. */
export async function runLocal(host: SourceHost, signal: AbortSignal): Promise<void> {
  let failures = 0
  while (!signal.aborted) {
    const context = sourceContext(host, localKind)
    const config = context.config<LocalConfig>(SOURCE)
    if (config && context.configured()) {
      await context.ready.catch(() => {})
      if (signal.aborted) return
      try {
        await scan(context, config, signal)
        failures = 0
      } catch (error) {
        failures += 1
        // One filesystem failure is retried on the next round; three in a row need a person.
        if (!signal.aborted && failures >= 3)
          context.report('inbox', { state: 'error', detail: `${failures} failed reads in a row: ${error instanceof Error ? error.message : String(error)}` })
      }
    } else {
      context.report('inbox', { state: 'paused', detail: config ? 'Waiting for the deployment check' : 'The Local inbox Source is off.' })
    }
    await delay((config?.pollSeconds ?? DEFAULT_POLL_SECONDS) * 1000, undefined, { signal }).catch(() => {})
  }
}

export const name = 'dsh-superagent-local'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(localKind), 'local: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = runLocal(ctx.orchestrator, controller.signal)
    return async () => { controller.abort(); await running }
  })
}
