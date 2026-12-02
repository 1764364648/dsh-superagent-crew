/** Telegram source kind: Bot API long polling, sendMessage replies, health, Policy part, and Cordis plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { isoTime } from '../core/model.ts'
import type { Trigger } from '../core/model.ts'
import type { OutboundMessage } from '../core/ports.ts'
import { readFile } from 'node:fs/promises'
import { cardText, parseApprovalButton, parseApprovalCommand, runApprovalCommand } from './approval.ts'
import { postJson, postRaw, resolveProxy } from '../infra/netproxy.ts'
import { renderChangeImage } from '../infra/change-image.ts'
import { approvalTitle } from '../app/approval-card.ts'
import { sourceContext, type SourceContext, type SourceHost } from './host.ts'
import { waitForConfig } from './reload.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'telegram'
const API = 'https://api.telegram.org'
const MAX_TEXT = 4096

/**
 * getUpdates needs no public address, no webhook and no tenant: a person makes a bot with @BotFather and pastes the token.
 * https://core.telegram.org/bots/api#getupdates
 */
const TelegramConfigSchema = z.object({
  token: z.string().trim().max(200).default(''),
  groups: z.boolean().default(true),
  pollTimeoutSeconds: z.number().int().min(1).max(50).default(25),
  apiBase: z.string().trim().max(200).default(''),
  proxy: z.string().trim().max(200).default(''),
}).strict()
export type TelegramConfig = z.infer<typeof TelegramConfigSchema>

interface TgUser { id?: number; username?: string; first_name?: string; is_bot?: boolean }
interface TgChat { id?: number; type?: string; title?: string; username?: string }
interface TgMessage { message_id?: number; chat?: TgChat; from?: TgUser; text?: string; date?: number }
interface TgUpdate { update_id: number; message?: TgMessage; edited_message?: TgMessage; callback_query?: { id?: string; data?: string; from?: TgUser; message?: TgMessage } }

/**
 * Where the Bot API lives and how to reach it. Telegram is blocked on mainland connections, so the API can be an own
 * reverse-proxy domain and the dial can go through a local Clash/V2Ray listener; both stay empty for a direct dial.
 */
const route = { base: API, proxy: '' }

/** Applies the saved endpoint settings before the first call of a session, a probe or a reply. */
async function applyRoute(config: TelegramConfig): Promise<void> {
  route.base = (config.apiBase || API).replace(/\/+$/, '')
  route.proxy = await resolveProxy(config.proxy)
}

const call = async <T>(token: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 15000, signal?: AbortSignal): Promise<T> => {
  let answer: { status: number; text: string }
  try {
    answer = await postJson(`${route.base}/bot${token}/${method}`, params, { proxy: route.proxy, timeoutMs, signal })
  } catch (error) {
    throw new Error(`Telegram ${method} 没连上 ${route.base}：${(error as Error).message}。国内直连 api.telegram.org 通常不通，在卡片「高级」里填代理（如 127.0.0.1:7897）或自己的反代地址`)
  }
  const payload = JSON.parse(answer.text || '{}') as { ok?: boolean; result?: T; description?: string }
  if (!answer.status || answer.status >= 400 || payload.ok !== true) throw new Error(`Telegram ${method} failed: ${payload.description ?? answer.status}`)
  return payload.result as T
}

const chatId = (message: TgMessage | undefined): string => String(message?.chat?.id ?? '')
const isGroup = (message: TgMessage | undefined): boolean => message?.chat?.type === 'group' || message?.chat?.type === 'supergroup'
export const telegramTriggerId = (messageId: string): string => `telegram:${messageId}`

/** /start 和 /help：Telegram 上第一次点 Start 的人需要一句人话，否则界面上只会看到自己发的消息没有回应。 */
const HELP = /^[\/／](?:start|help|帮助|菜单|menu)(?:@[A-Za-z0-9_]+)?$/i
/** Telegram 上这句是不是 /start、/help 一类的问候命令（群里带 @bot 后缀也算）。 */
export const isTelegramHelp = (text: string): boolean => HELP.test(text.trim())
const helpText = (): string => [
  '我在。直接把要做的事发给我就行，一句话就是一条工单；做完我会把结果发回这个聊天。',
  '',
  '审批相关的命令：',
  '· /待审批 —— 看现在等你点头的事',
  '· /批准 ap-xxx —— 同意',
  '· /拒绝 ap-xxx 理由 —— 打回并写明原因',
  '· /详情 ap-xxx —— 看这条审批的完整改动',
  '',
  '审批卡上的按钮和这些命令等价。',
].join('\n')

/** The `sendMessage` parameters one message becomes: a card brings its buttons as an inline keyboard. */
export const telegramParams = (message: OutboundMessage): Record<string, unknown> => {
  const drawn = message.card?.actions?.filter(action => action.data) ?? []
  // The approval id rides on the approve button, so Telegram gets the same third button QQ draws: the whole change as one tall picture.
  // The short card asked after that picture opts out of it, so it stays two buttons.
  const approveId = /^approve:(ap-[A-Za-z0-9-]{1,40})$/.exec(drawn.find(action => action.data!.startsWith('approve:'))?.data ?? '')?.[1]
  const buttons = approveId && !message.card?.hideDetail && !drawn.some(action => action.data === `detail:${approveId}`)
    ? [...drawn, { label: '📄 完整改动', data: `detail:${approveId}` }]
    : drawn
  const markup = buttons.length
    ? { inline_keyboard: [buttons.map(action => ({ text: action.label, callback_data: action.data!.slice(0, 64) }))] }
    : undefined
  return { chat_id: message.channel.address.chatId ?? '', text: (message.card ? cardText(message.card, message.text) : message.text).slice(0, MAX_TEXT),
    disable_web_page_preview: true, ...markup ? { reply_markup: markup } : {} }
}

/**
 * The change-picture one approval renders as. It goes out as a document, not a photo: Telegram re-compresses photos to
 * screen size, which turns a tall diff into unreadable blur; a document keeps the pixels and opens full size.
 */
const sendChangeFile = async (token: string, chat: string, png: string, id: string): Promise<boolean> => {
  let bytes: Buffer
  try {
    bytes = await readFile(png)
  } catch {
    return false
  }
  // The Bot API refuses documents above 50 MB; a change picture never gets close, and a failed upload helps nobody.
  if (bytes.byteLength > 45_000_000) return false
  const boundary = `----dsh${Date.now().toString(16)}`
  const filename = `change-${id}.png`
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${chat}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n${id} 的完整改动\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  try {
    const answer = await postRaw(`${route.base}/bot${token}/sendDocument`, `multipart/form-data; boundary=${boundary}`, body,
      { proxy: route.proxy, timeoutMs: 120_000 })
    const payload = JSON.parse(answer.text || '{}') as { ok?: boolean }
    return payload.ok === true
  } catch {
    return false
  }
}

/** Replies go to the chat the message came from; a bot may answer a chat it has already heard from. */
const send = async (_host: unknown, message: OutboundMessage): Promise<'sent' | 'gone'> => {
  const token = (message.channel.address.token ?? '').trim()
  const chat = message.channel.address.chatId ?? ''
  if (!token || !chat) return 'gone'
  try {
    const config = sourceContext(_host as SourceHost, telegramKind).config<TelegramConfig>(SOURCE)
    if (config) await applyRoute(config)
  } catch { /* A reply must not fail on a configuration read; the session applied the route already. */ }
  try {
    await call(token, 'sendMessage', telegramParams(message))
    return 'sent'
  } catch (error) {
    if (/chat not found|bot was blocked|kicked/i.test(String(error))) return 'gone'
    throw error
  }
}

export const telegramKind: SourceKind<TelegramConfig> = {
  kind: SOURCE,
  title: { zh: '电报', en: 'Telegram' },
  description: { zh: '用 Bot API 长轮询接收私聊和群消息，不需要公网地址、不需要 webhook、不需要企业账号。', en: 'Receives direct and group messages by polling the Bot API; no public address, webhook or tenant needed.' },
  schema: TelegramConfigSchema,
  fields: [
    { key: 'token', type: 'text', label: { zh: '机器人 Token', en: 'Bot token' },
      hint: { zh: '在 Telegram 里找 @BotFather，发 /newbot，拿到形如 123456:ABC-DEF 的 Token 填在这里；填进去自动保存，几秒内开始轮询，不用重启。', en: 'Message @BotFather in Telegram, send /newbot, and paste the token it returns, like 123456:ABC-DEF; filling it in saves it and polling starts within seconds, no restart.' } },
    { key: 'groups', type: 'switch', label: { zh: '接收群消息', en: 'Group messages' },
      hint: { zh: '群里的隐私模式默认只给机器人看 @ 它的消息；要收全部消息需向 @BotFather 发 /setprivacy 关闭隐私模式。', en: 'Group privacy mode shows the bot only messages that mention it; send /setprivacy to @BotFather to turn it off and receive all messages.' } },
    { key: 'pollTimeoutSeconds', type: 'number', advanced: true, min: 1, max: 50, label: { zh: '长轮询等待 / 秒', en: 'Long poll timeout / s' } },
    { key: 'proxy', type: 'text', advanced: true, label: { zh: '代理（可选）', en: 'Proxy (optional)' },
      hint: { zh: '形如 127.0.0.1:7897，走 HTTP/SOCKS 的本地代理；留空就用系统代理或 HTTPS_PROXY 环境变量，都没有才是直连。', en: 'Like 127.0.0.1:7897, a local HTTP proxy; blank falls back to the system proxy or HTTPS_PROXY, and direct only when neither exists.' } },
    { key: 'apiBase', type: 'text', advanced: true, label: { zh: '反代地址（可选）', en: 'Reverse proxy base (optional)' },
      hint: { zh: '自己的 Bot API 反代域名，如 https://tg.example.com；留空用官方 api.telegram.org。', en: 'Your own Bot API mirror, like https://tg.example.com; blank keeps the official api.telegram.org.' } },
  ],
  guide: [
    { text: { zh: '个人自用也可以从这里开始（和 QQ 一样，不需要任何企业身份）：在 Telegram 里打开 @BotFather，发 /newbot，起个名字，拿到 token。', en: 'For personal use this also works from scratch, with no company identity like QQ: open @BotFather in Telegram, send /newbot, pick a name, and copy the token.' }, url: 'https://t.me/BotFather' },
    { text: { zh: '把 token 填进下面的「机器人 Token」，填进去自动保存，几秒内开始轮询，不用重启。', en: 'Paste the token into Bot token below; it saves as you type and polling starts within seconds, without a restart.' } },
    { text: { zh: '用手机给这个机器人发一句任意消息（第一次要先点 Start）；卡片状态从 paused 变成 ready 就是连上了。', en: 'Send the bot any message from your phone (tap Start first); the card turns from paused to ready once it is connected.' } },
    { text: { zh: '国内网络直连 api.telegram.org 会被拦，卡片如果一直报「没连上」：在「高级」里把代理填成 127.0.0.1:7897（Clash / V2Ray 的本地端口），或者把自己的 Bot API 反代域名填进「反代地址」，两者填一个就够；留空时自动用系统代理。', en: 'A mainland connection cannot reach api.telegram.org; if the card keeps saying it cannot connect, put your local proxy (127.0.0.1:7897 for Clash/V2Ray) into the advanced proxy field, or your Bot API mirror into the reverse-proxy field — one of the two; blank falls back to the system proxy.' } },
  ],
  health: ['telegram'],
  /**
   * The connection test: getMe answers for a live bot token and names it, and Telegram's own description ("Unauthorized")
   * comes back for a wrong one, so the card can say which before a single poll happens.
   */
  async probe(host, signal) {
    const config = sourceContext(host, telegramKind).config<TelegramConfig>(SOURCE)
    if (!config?.token) throw new Error('Bot token is not filled in yet')
    await applyRoute(config)
    const me = await call<{ username?: string; first_name?: string }>(config.token, 'getMe', {}, 15000, signal)
    const name = me.username ? `@${me.username}` : me.first_name ?? ''
    const via = route.proxy ? `，经代理 ${route.proxy}` : ''
    return { zh: `电报接受这个 token：机器人 ${name}${via}`.trim(), en: `Telegram accepted the token: bot ${name}${route.proxy ? `, via proxy ${route.proxy}` : ''}`.trim() }
  },
  scope({ meta }, config) {
    if (meta.group === true) return config.groups ? { listened: true, observed: false, row: 'group' } : { listened: false, reason: 'groups_not_allowed' }
    return { listened: true, observed: false, row: 'direct' }
  },
  channel: {
    allowed: () => true,
    send,
    link: () => ({ url: '', label: { zh: '在电报里回复', en: 'Reply in Telegram' } }),
  },
  policy: {
    unnamed: { person: { zh: '电报用户', en: 'Telegram user' }, bot: { zh: '电报机器人', en: 'Telegram bot' } },
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().min(1).max(40), name: z.string().trim().max(100).optional() }).strict())
        .refine(users => new Set(users.map(user => user.id)).size === users.length, 'Duplicate user ids').default([]),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的电报用户', en: 'Telegram users who may originate work' },
        hint: { zh: '数字用户 ID，可借助 @userinfobot 查到。', en: 'The numeric user id; @userinfobot tells it to you.' },
        columns: [{ key: 'id', type: 'text', label: { zh: '用户 ID', en: 'User id' } }, { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '名单内的人私聊机器人，或在群里 @ 机器人，就是明确的请求。', en: 'Someone on the list who messages the bot directly, or mentions it in a group, makes an explicit request.' },
  },
}

/** Turns one Telegram message into the Trigger the Engine takes in. */
export const telegramTrigger = (message: TgMessage, config: TelegramConfig): Trigger => {
  const chat = chatId(message)
  const group = isGroup(message)
  return {
    id: telegramTriggerId(String(message.message_id ?? `${chat}:${message.date ?? 0}`)),
    source: SOURCE,
    threads: [{ source: SOURCE, id: chat }],
    actor: { source: SOURCE, id: String(message.from?.id ?? 'unknown') },
    human: message.from?.is_bot !== true,
    addressed: group ? 'mention' : 'direct',
    at: isoTime(Number.isFinite(message.date) ? new Date(Number(message.date) * 1000).toISOString() : new Date().toISOString()),
    text: String(message.text ?? '').trim(),
    channel: { source: SOURCE, thread: chat, address: { chatId: chat, token: config.token, group: group ? 'true' : 'false' } },
    meta: {
      chatId: chat, chatType: String(message.chat?.type ?? ''), chatTitle: String(message.chat?.title ?? ''),
      messageId: String(message.message_id ?? ''), username: String(message.from?.username ?? ''), group,
    },
  }
}

const healthOf = (detail: string, state: 'paused' | 'ready' | 'error', code?: 'setupPending' | 'sourceOff') =>
  code ? { state, detail, code } : { state, detail, at: new Date().toISOString() }

async function runTelegram(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    // Waits for a token saved in the panel instead of returning, so filling it in connects without a restart.
    const config = await waitForConfig<TelegramConfig>(ctx, SOURCE, (value): value is TelegramConfig => !!value?.token,
      value => value
        ? healthOf('The Telegram Source is on, and its bot token is not set', 'paused', 'setupPending')
        : healthOf('The Telegram Source is off', 'paused', 'sourceOff'), signal)
    if (!config) return
    await telegramSession(ctx, signal, config)
  }
}

/** One polling session for the configuration it started with; it ends when the panel saves different values. */
async function telegramSession(ctx: SourceContext, signal: AbortSignal, config: TelegramConfig): Promise<void> {
  const token = config.token
  let offset = 0
  try {
    await applyRoute(config)
    const me = await call<{ username?: string }>(token, 'getMe')
    // getUpdates and a webhook are mutually exclusive; this kind only polls.
    await call(token, 'deleteWebhook', { drop_pending_updates: false }).catch(() => undefined)
    ctx.report('telegram', healthOf(`Polling as @${me.username ?? 'bot'}`, 'ready'))
  } catch (error) {
    if (!signal.aborted) ctx.report('telegram', healthOf(`Telegram rejected the bot token: ${String((error as Error)?.message ?? error)}`, 'error'))
    return
  }
  let backoff = 1000
  while (!signal.aborted) {
    // A token saved in the panel ends this session within one poll, and the wrapper reconnects with the new one.
    if (JSON.stringify(ctx.config<TelegramConfig>(SOURCE)) !== JSON.stringify(config)) return
    try {
      const updates = await call<TgUpdate[]>(token, 'getUpdates', {
        offset, timeout: config.pollTimeoutSeconds, allowed_updates: ['message', 'edited_message', 'callback_query'],
      }, config.pollTimeoutSeconds * 1000 + 10000)
      backoff = 1000
      for (const update of updates) {
        offset = update.update_id + 1
        // A pressed card button arrives as a callback_query: the two answers decide the approval, the third shows the change.
        const press = update.callback_query
        if (press?.data) {
          const chat = chatId(press.message)
          const shown = /^detail:(ap-[A-Za-z0-9-]{1,40})$/.exec(press.data.trim())?.[1]
          if (!chat || (!shown && !parseApprovalButton(press.data))) continue
          const actor = String(press.from?.id ?? 'unknown')
          if (shown) {
            const channel = { source: SOURCE, thread: chat, address: { chatId: chat, token } }
            void (async () => {
              await call(token, 'answerCallbackQuery', { callback_query_id: press.id ?? '', text: '正在把完整改动发给你' }).catch(() => undefined)
              const detail = ctx.approvals.detail(shown)
              if (!detail) {
                await call(token, 'sendMessage', { chat_id: chat, text: `⚠️ 找不到 ${shown}，可能已经处理过了。` }).catch(() => undefined)
                return
              }
              // The change goes out as one tall picture (as a file, so Telegram keeps the pixels), then the question
              // comes back with only the two answers under it.
              const png = await renderChangeImage(detail).catch(() => '')
              if (png) await sendChangeFile(token, chat, png, shown)
              else await call(token, 'sendMessage', { chat_id: chat, text: `⚠️ ${shown} 的改动图没画出来，回复 /详情 ${shown} 看文字版。` }).catch(() => undefined)
              ctx.notify({
                id: `approval-card:${shown}:again:${press.id ?? Date.now()}`,
                channel,
                kind: 'notice',
                text: `${approvalTitle(detail as unknown as Parameters<typeof approvalTitle>[0], undefined)}\n\n**${shown}** 还在等你决定。`,
                card: {
                  title: approvalTitle(detail as unknown as Parameters<typeof approvalTitle>[0], undefined),
                  markdown: `**${shown}** 还在等你决定。`,
                  actions: [
                    { label: '✅ 批准', data: `approve:${shown}`, style: 'primary' },
                    { label: '❌ 拒绝', data: `deny:${shown}`, style: 'danger' },
                  ],
                  footer: '同意就点批准，不同意就点拒绝（拒绝时补一句理由更好）。',
                  hideDetail: true,
                },
              })
            })().catch((error: unknown) => { if (!signal.aborted) ctx.report(SOURCE, healthOf(String(error), 'error')) })
            continue
          }
          const pressed = parseApprovalButton(press.data)!
          const reply = runApprovalCommand(ctx, actor, { action: pressed.action, id: pressed.id })
          void (async () => {
            await call(token, 'answerCallbackQuery', { callback_query_id: press.id ?? '', text: reply.slice(0, 200) }).catch(() => undefined)
            await call(token, 'sendMessage', { chat_id: chat, text: reply.slice(0, MAX_TEXT) }).catch(() => undefined)
          })()
          continue
        }
        const message = update.message ?? update.edited_message
        if (!message) continue
        const trigger = telegramTrigger(message, config)
        if (!trigger.text) continue
        if (!telegramKind.scope!({ meta: { group: isGroup(message) } }, config).listened) continue
        if (isTelegramHelp(trigger.text) && trigger.channel) {
          ctx.notify({ id: `command:${trigger.id}`, channel: trigger.channel, text: helpText(), kind: 'notice' })
          continue
        }
        const command = parseApprovalCommand(trigger.text)
        if (command && trigger.channel) {
          ctx.notify({ id: `command:${trigger.id}`, channel: trigger.channel,
            text: runApprovalCommand(ctx, String(trigger.actor?.id ?? ''), command), kind: 'notice' })
          continue
        }
        void Promise.resolve(ctx.receive(trigger)).catch((error: unknown) => {
          if (!signal.aborted) ctx.report('telegram', healthOf(String(error), 'error'))
        })
      }
    } catch (error) {
      if (signal.aborted) break
      ctx.report('telegram', healthOf(String((error as Error)?.message ?? error), 'error'))
      await new Promise(resolve => setTimeout(resolve, backoff))
      backoff = Math.min(backoff * 2, 30_000)
    }
  }
}

export const name = 'dsh-superagent-telegram'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(telegramKind), 'telegram: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = runTelegram(sourceContext(ctx.orchestrator, telegramKind), controller.signal)
    return async () => { controller.abort(); await running }
  })
}
