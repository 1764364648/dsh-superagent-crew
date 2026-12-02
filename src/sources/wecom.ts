/** WeCom (企业微信) smart-robot source kind: long connection, proactive sendMessage replies, health, Policy, plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import AiBot, { generateReqId } from '@wecom/aibot-node-sdk'
import type { EventMessageWith, ReplyMsgItem, TemplateCard, TemplateCardButton, TemplateCardEventData, WsFrame, TextMessage } from '@wecom/aibot-node-sdk'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { isoTime } from '../core/model.ts'
import type { Trigger } from '../core/model.ts'
import type { OutboundCard, OutboundMessage } from '../core/ports.ts'
import { renderChangeImage } from '../infra/change-image.ts'
import { cardMarkdown, parseApprovalCommand, runApprovalCommand } from './approval.ts'
import { sourceContext, type ApprovalDetail, type SourceContext } from './host.ts'
import { waitForConfig, watchConfig } from './reload.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'wecom'
const MAX_TEXT = 20480

/**
 * API mode with a long connection: the process dials wss://openws.work.weixin.qq.com and authenticates with the robot's
 * Bot ID and Secret, so no public callback URL, Token or EncodingAESKey is needed.
 * https://developer.work.weixin.qq.com/document/path/100142
 */
const WeComConfigSchema = z.object({
  botId: z.string().trim().max(200).default(''),
  secret: z.string().trim().max(200).default(''),
  groups: z.boolean().default(true),
  wsUrl: z.string().trim().max(200).optional(),
}).strict()
export type WeComConfig = z.infer<typeof WeComConfigSchema>

/** The loop keeps the live connection here so the Channel can push without a callback frame. */
let active: InstanceType<typeof AiBot.WSClient> | undefined
/** The credentials of the live connection once it authenticated, so the connection test reports that connection instead of dialling a second one. */
let authenticated: string | undefined
/**
 * WeCom wants a reply within five seconds of the callback, then replaces a `finish=false` placeholder with the final text
 * under the same stream id (https://www-sg.tencentcloud.com/document/product/1316/84454). The frame of the message being answered
 * is kept here so the outbox reply lands in that stream instead of arriving as a second message.
 */
const pending = new Map<string, { frame: WsFrame<TextMessage>; streamId: string; at: number }>()
/** A placeholder older than this is left alone: WeCom closes a stream after six minutes, and a proactive push still reaches the chat. */
const STREAM_MS = 5 * 60_000
/** How long a placeholder may wait for an answer before it is closed with "还在处理": silence otherwise looks like a hang. */
const WATCHDOG_MS = 60_000
/** What the person sees while the Engine works; WeCom replaces it in place when the real answer arrives. */
const PLACEHOLDER = ' 收到，正在处理…'
const configKey = (config: WeComConfig): string => `${config.botId}:${config.secret}`

/** The markdown body a smart robot draws as a card, or the plain text of anything else. */
export const wecomBody = (message: OutboundMessage): string =>
  (message.card ? cardMarkdown(message.card) : message.text).slice(0, MAX_TEXT)

/** Template cards take plain text, so markdown markers are dropped and the text is cut to the card's own limit. */
const plain = (text: string, limit: number): string =>
  text.replace(/[*_`#>~|]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit)

/** One card message keeps its task id, so a button press can update that exact card later. */
const taskIdOf = (message: OutboundMessage): string => `dsh${createHash('sha1').update(message.id).digest('hex').slice(0, 24)}`

/** A card's buttons; the third one opens the change picture, the same as the Feishu and DingTalk cards. */
const cardButtons = (card: OutboundCard): TemplateCardButton[] => {
  const buttons: TemplateCardButton[] = (card.actions ?? []).map(action => ({
    text: action.label.slice(0, 10),
    style: action.style === 'primary' ? 1 : action.style === 'danger' ? 3 : 2,
    key: action.data ?? action.label,
  }))
  if (buttons.length < 3) {
    const id = (card.actions ?? []).map(action => /^(?:approve|deny):(ap-[A-Za-z0-9_-]+)$/.exec(action.data ?? '')?.[1]).find(Boolean)
    if (id) buttons.push({ text: '📄 完整改动', style: 2, key: `detail:${id}` })
  }
  return buttons.slice(0, 6)
}

/** The card as a WeCom button card: title, one paragraph, and the buttons a click reports back through. */
export const wecomCard = (card: OutboundCard, taskId: string): TemplateCard => ({
  card_type: 'button_interaction',
  task_id: taskId,
  main_title: { title: card.title.slice(0, 26) },
  sub_title_text: plain(`${card.markdown}${card.footer ? ` ${card.footer}` : ''}`, 112),
  button_list: cardButtons(card),
})

/** What the card turns into once a button was pressed: one plain line, since the decision is already made. */
const noticeCard = (taskId: string, title: string, text: string): TemplateCard => ({
  card_type: 'text_notice',
  task_id: taskId,
  main_title: { title: title.slice(0, 26) },
  sub_title_text: plain(text, 112),
})

/** A local picture as the in-bubble image a finished stream may carry: base64 and its md5, JPG or PNG under 10 MB. */
const imageItem = async (path: string): Promise<ReplyMsgItem | undefined> => {
  try {
    const buffer = await readFile(path)
    return { msgtype: 'image', image: { base64: buffer.toString('base64'), md5: createHash('md5').update(buffer).digest('hex') } }
  } catch { return undefined }
}
const imageItems = async (paths: readonly string[]): Promise<ReplyMsgItem[]> => {
  const items = await Promise.all(paths.slice(0, 10).map(path => imageItem(path)))
  return items.filter((item): item is ReplyMsgItem => !!item)
}

/** Uploads a picture as a temporary material and pushes it as its own image message. */
const pushPicture = async (client: InstanceType<typeof AiBot.WSClient>, chatid: string, path: string): Promise<void> => {
  const { media_id } = await client.uploadMedia(await readFile(path), { type: 'image', filename: path.split(/[\\/]/).pop() ?? 'image.png' })
  await client.sendMediaMessage(chatid, 'image', media_id)
}

/**
 * The long change picture: attached to this chat's open stream when there is one, pushed as its own message otherwise;
 * a still-pending approval then gets its two decision buttons again so the next step needs no typing.
 */
async function sendDetail(ctx: SourceContext, chatid: string, id: string | undefined, stream?: { frame: WsFrame<TextMessage>; streamId: string },
  report?: (message: string) => void): Promise<void> {
  const client = active
  if (!client || !chatid) return
  let target = id
  if (!target) { const pendingList = ctx.approvals.pending(); target = pendingList.length === 1 ? pendingList[0]!.id : undefined }
  const detail: ApprovalDetail | undefined = target ? ctx.approvals.detail(target) : undefined
  if (!detail) {
    const line = target ? `找不到审批 ${target}。` : '现在没有只有一张的待审批单，请带上编号：/详情 ap-xxx'
    if (stream) await client.replyStreamWithCard(stream.frame, stream.streamId, line, true).catch(() => undefined)
    else await client.sendMessage(chatid, { msgtype: 'markdown', markdown: { content: line } }).catch(() => undefined)
    return
  }
  let path: string
  try { path = await renderChangeImage(detail) }
  catch (error) {
    const line = `改动详情没画出来：${String((error as Error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 200)}`
    if (stream) await client.replyStreamWithCard(stream.frame, stream.streamId, line, true).catch(() => undefined)
    else await client.sendMessage(chatid, { msgtype: 'markdown', markdown: { content: line } }).catch(() => undefined)
    return
  }
  const item = await imageItem(path)
  if (stream && item) {
    // One finished stream carries both the caption and the picture, so the chat keeps a single bubble pair.
    try { await client.replyStreamWithCard(stream.frame, stream.streamId, `改动详情 · ${detail.id}`, true, { msgItem: [item] }) }
    catch (error) { report?.(`Picture in stream failed: ${(error as Error).message}`); await pushPicture(client, chatid, path).catch(() => undefined) }
  } else await pushPicture(client, chatid, path).catch(() => undefined)
  if (detail.state === 'pending') {
    const card = wecomCard({
      title: `处理审批 · ${detail.subject}`,
      markdown: `${detail.id} · ${detail.ticket}\n改动图已发，看完直接选：`,
      actions: [
        { label: '✅ 批准', data: `approve:${detail.id}`, style: 'primary' },
        { label: '❌ 拒绝', data: `deny:${detail.id}`, style: 'danger' },
      ],
    }, `dsh${createHash('sha1').update(`decide:${detail.id}:${chatid}`).digest('hex').slice(0, 20)}`)
    await client.sendMessage(chatid, { msgtype: 'template_card', template_card: card }).catch(() => undefined)
  }
}

const send = async (_host: unknown, message: OutboundMessage): Promise<'sent' | 'gone'> => {
  const chatid = message.channel.address.chatid ?? ''
  if (!chatid || !active) return 'gone'
  const client = active
  const waiting = pending.get(chatid)
  const card = message.card
  const taskId = taskIdOf(message)
  // A card with pictures carries them inside the finished stream, so the picture lands in the same bubble pair.
  const items = card?.images?.length ? await imageItems(card.images) : []
  try {
    // A stream still open for this chat: the answer replaces the placeholder, so the history keeps one message, not two.
    if (waiting && Date.now() - waiting.at < STREAM_MS) {
      pending.delete(chatid)
      await client.replyStreamWithCard(waiting.frame, waiting.streamId, wecomBody(message), true, {
        ...(items.length ? { msgItem: items } : {}),
        ...(card ? { templateCard: wecomCard(card, taskId) } : {}),
      })
      return 'sent'
    }
    if (card) await client.sendMessage(chatid, { msgtype: 'template_card', template_card: wecomCard(card, taskId) })
    else await client.sendMessage(chatid, { msgtype: 'markdown', markdown: { content: wecomBody(message) } })
    // Pictures the card names but no stream could carry go out as their own image messages.
    for (const path of card?.images ?? []) await pushPicture(client, chatid, path).catch(() => undefined)
    return 'sent'
  } catch (error) {
    if (/chat|conversation|not found|invalid/i.test(String(error))) return 'gone'
    throw error
  }
}

export const wecomTriggerId = (messageId: string): string => `wecom:${messageId}`

/** Turns one smart-robot text message into the Trigger the Engine takes in; an empty frame yields none. */
export const wecomTrigger = (frame: WsFrame<TextMessage>): Trigger | undefined => {
  const body = frame.body
  if (!body) return undefined
  const group = body.chattype === 'group'
  const thread = String(body.chatid ?? body.from.userid)
  const at = Number(body.create_time ?? 0)
  return {
    id: wecomTriggerId(String(body.msgid ?? `${thread}:${at}`)),
    source: SOURCE,
    threads: [{ source: SOURCE, id: thread }],
    actor: { source: SOURCE, id: String(body.from.userid) },
    human: true,
    addressed: group ? 'mention' : 'direct',
    at: isoTime(at > 0 ? new Date(at * 1000).toISOString() : new Date().toISOString()),
    text: String(body.text?.content ?? '').trim(),
    channel: { source: SOURCE, thread, address: { chatid: thread, group: group ? 'true' : 'false' } },
    meta: {
      chatid: thread, chattype: String(body.chattype), msgid: String(body.msgid ?? ''),
      aibotid: String(body.aibotid ?? ''), group,
    },
  }
}

/** The chat a Trigger answers in: a group id, or the user id in a one-to-one chat. */
const chatidOf = (trigger: Trigger): string => String(trigger.meta?.chatid ?? trigger.channel?.thread ?? '')

export const wecomKind: SourceKind<WeComConfig> = {
  kind: SOURCE,
  title: { zh: '企业微信', en: 'WeCom' },
  description: { zh: '以智能机器人的 API 模式长连接接收单聊和群聊消息，不需要公网回调地址。', en: 'Receives direct and group messages over the smart robot\'s API-mode long connection; no public callback address.' },
  schema: WeComConfigSchema,
  fields: [
    { key: 'botId', type: 'text', label: { zh: '机器人 Bot ID', en: 'Robot Bot ID' },
      hint: { zh: '企业微信管理后台 → 智能机器人 → 机器人详情里的 Bot ID（不是应用 AgentId）。', en: 'The Bot ID on the smart robot page of the WeCom admin console, not the app\'s AgentId.' } },
    { key: 'secret', type: 'text', label: { zh: '机器人 Secret', en: 'Robot Secret' },
      hint: { zh: '同一个页面里的 Secret。填进这一栏会自动保存，几秒内建立长连接，不用重启。', en: 'The Secret on the same page. Filling it in saves it automatically and the long connection opens within seconds, without a restart.' } },
    { key: 'groups', type: 'switch', label: { zh: '接收群聊', en: 'Group messages' } },
    { key: 'wsUrl', type: 'text', advanced: true, label: { zh: '长连接地址', en: 'Long connection URL' },
      hint: { zh: '留空用官方 wss://openws.work.weixin.qq.com，只有自建网关时才改。', en: 'Leave empty for the official wss://openws.work.weixin.qq.com; only a self-hosted gateway needs another value.' } },
  ],
  guide: [
    { text: { zh: '这栏只在公司已经在用企业微信时才有意义：企业微信是给公司和组织用的，你不需要为了接机器人去注册一个企业。手头没有公司的企业微信，就跳过这栏，个人自用直接用 QQ 或电报。', en: 'This channel only makes sense when your company already runs WeCom: WeCom is for companies and organizations, so you do not register an organization just to connect a bot. Without a company account, skip it and use QQ or Telegram instead.' } },
    { text: { zh: '找企业管理员登录管理后台 → 应用管理 → 智能机器人 → 创建，拿到 Bot ID 和 Secret。', en: 'Have the company admin open the WeCom admin console → App management → Smart robot → create, and copy the Bot ID and Secret.' }, url: 'https://work.weixin.qq.com/wework_admin/frame' },
    { text: { zh: '把这个机器人开给要用的人：在可见范围/可用成员里加上你自己和要用的同事，否则他们收不到机器人。', en: 'Give the bot to the people who will use it: add yourself and the colleagues who need it to the visibility / available members list, or they never see the bot.' } },
    { text: { zh: '把 Bot ID 和 Secret 填进下面两项，填进去自动保存并建立长连接，几秒内生效，不用重启；在企业微信里给机器人发一句，卡片变 ready 就是连上了。', en: 'Fill the Bot ID and Secret below; they save as you type, the long connection opens within seconds and no restart is needed. Message the bot in WeCom and the card turns ready.' } },
  ],
  health: ['wecom'],
  /**
   * The connection test: reports the live connection when it authenticated with the saved credentials, and otherwise dials a
   * throwaway one, since this platform issues no REST token to check.
   */
  async probe(host, signal) {
    const config = sourceContext(host, wecomKind).config<WeComConfig>(SOURCE)
    if (!config?.botId || !config.secret) throw new Error('Bot ID or Secret is not filled in yet')
    if (authenticated === configKey(config)) {
      return { zh: '现在挂着的那条长连接已经通过认证，消息就收发在这条上', en: 'The live long connection already authenticated; messages go through it' }
    }
    return await probeWeCom(config, signal)
  },
  scope({ meta }, config) {
    if (meta.group === true) return config.groups ? { listened: true, observed: false, row: 'group' } : { listened: false, reason: 'groups_not_allowed' }
    return { listened: true, observed: false, row: 'direct' }
  },
  channel: {
    allowed: () => true,
    send,
    link: () => ({ url: '', label: { zh: '在企业微信里回复', en: 'Reply in WeCom' } }),
  },
  policy: {
    unnamed: { person: { zh: '企业微信成员', en: 'WeCom member' }, bot: { zh: '企业微信机器人', en: 'WeCom robot' } },
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().min(1).max(100), name: z.string().trim().max(100).optional() }).strict())
        .refine(users => new Set(users.map(user => user.id)).size === users.length, 'Duplicate user ids').default([]),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的成员', en: 'Members who may originate work' },
        hint: { zh: '填成员的 userid，与机器人对话时会出现在消息的 from.userid 里。', en: 'The member\'s userid, which appears as the message\'s from.userid.' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'userid', en: 'userid' } }, { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '名单内的人和机器人单聊，或在群里 @ 机器人，就是明确的请求。', en: 'A member on the list who messages the robot directly, or mentions it in a group, makes an explicit request.' },
  },
}

async function runWeCom(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    // Waits for the Bot ID and Secret to be saved in the panel, so the long connection opens without a restart.
    const config = await waitForConfig<WeComConfig>(ctx, SOURCE,
      (value): value is WeComConfig => !!value?.botId && !!value?.secret,
      value => value
        ? { state: 'paused', detail: 'The WeCom Source is on, and its Bot ID or Secret is not set', code: 'setupPending' }
        : { state: 'paused', detail: 'The WeCom Source is off', code: 'sourceOff' }, signal)
    if (!config) return
    await wecomSession(ctx, signal, config)
  }
}

/**
 * A throwaway long connection for the connection test: it authenticates with the saved credentials and closes itself.
 * It never reconnects, so a refused Secret fails once and reports instead of retrying in the background.
 */
async function probeWeCom(config: WeComConfig, signal?: AbortSignal): Promise<{ zh: string; en: string }> {
  const client = new AiBot.WSClient({
    botId: config.botId,
    secret: config.secret,
    ...(config.wsUrl ? { wsUrl: config.wsUrl } : {}),
    maxReconnectAttempts: 0,
    maxAuthFailureAttempts: 1,
    heartbeatInterval: 30_000,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  })
  try {
    return await new Promise<{ zh: string; en: string }>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        if (error) reject(error)
        else resolve({ zh: '企业微信接受了 Bot ID 和 Secret，长连接已通过认证', en: 'WeCom accepted the Bot ID and Secret; the long connection authenticated' })
      }
      client.on('authenticated', () => finish())
      client.on('error', (error: Error) => finish(new Error(`WeCom refused the Bot ID and Secret: ${error.message}`)))
      signal?.addEventListener('abort', () => finish(new Error('The connection test timed out before WeCom answered')), { once: true })
      try { client.connect() } catch (error) {
        finish(new Error(`The connection test could not open: ${String((error as Error)?.message ?? error)}`))
      }
    })
  } finally { try { client.disconnect() } catch { /* already closed */ } }
}

/** One long connection for the credentials it started with; it ends when the panel saves different ones. */
async function wecomSession(ctx: SourceContext, signal: AbortSignal, config: WeComConfig): Promise<void> {
  const client = new AiBot.WSClient({
    botId: config.botId,
    secret: config.secret,
    ...(config.wsUrl ? { wsUrl: config.wsUrl } : {}),
    maxReconnectAttempts: -1,
    maxAuthFailureAttempts: 5,
    heartbeatInterval: 30_000,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  })
  active = client
  const key = configKey(config)
  const close = (): void => { try { client.disconnect() } catch { /* already closed */ } }
  signal.addEventListener('abort', close, { once: true })
  client.on('connected', () => { ctx.report('wecom', { state: 'ready', detail: 'Long connection open, waiting for authentication', at: new Date().toISOString() }) })
  client.on('authenticated', () => {
    authenticated = key
    ctx.report('wecom', { state: 'ready', detail: 'Authenticated as the smart robot', at: new Date().toISOString() })
  })
  client.on('disconnected', () => {
    if (authenticated === key) authenticated = undefined
    ctx.report('wecom', { state: 'error', detail: 'The long connection dropped' })
  })
  client.on('error', (error: Error) => {
    if (authenticated === key) authenticated = undefined
    if (!signal.aborted) ctx.report('wecom', { state: 'error', detail: error.message })
  })
  client.on('message.text', (frame: WsFrame<TextMessage>) => {
    const trigger = wecomTrigger(frame)
    if (!trigger || !trigger.text) return
    if (!wecomKind.scope!({ meta: { group: trigger.meta.group === true } }, config).listened) return
    // WeCom expects a reply within five seconds: answer the callback now with a stream that the real reply later completes.
    const streamId = generateReqId('stream')
    const slot = trigger.channel?.thread ?? trigger.id
    pending.set(slot, { frame, streamId, at: Date.now() })
    /** Completes the placeholder in place; used when nothing will ever come back, so it cannot stay on "正在处理" forever. */
    const settle = (text: string): void => {
      const waiting = pending.get(slot)
      if (!waiting) return
      pending.delete(slot)
      if (Date.now() - waiting.at >= STREAM_MS) return
      void Promise.resolve(client.replyStream(waiting.frame, waiting.streamId, text.slice(0, MAX_TEXT), true))
        .catch((error: Error) => { if (!signal.aborted) ctx.report('wecom', { state: 'error', detail: `Stream close failed: ${error.message}` }) })
    }
    void Promise.resolve(client.replyStream(frame, streamId, PLACEHOLDER, false)).catch((error: Error) => {
      if (!signal.aborted) ctx.report('wecom', { state: 'error', detail: `Placeholder failed: ${error.message}` })
    })
    // `/批准 ap-xxx` decides the approval and answers here instead of opening a ticket.
    const command = parseApprovalCommand(trigger.text)
    if (command && trigger.channel) {
      // `/详情 ap-xxx` answers with the long change picture in this same bubble pair; every other command answers in words.
      if (command.action === 'detail') {
        // The picture takes over this stream, so the placeholder and its watchdog are no longer needed here.
        pending.delete(slot)
        void sendDetail(ctx, chatidOf(trigger), command.id, { frame, streamId }, detail => {
          if (!signal.aborted) ctx.report('wecom', { state: 'error', detail })
        })
        return
      }
      ctx.notify({ id: `command:${trigger.id}`, channel: trigger.channel,
        text: runApprovalCommand(ctx, String(trigger.actor?.id ?? ''), command), kind: 'notice' })
      return
    }
    void Promise.resolve(ctx.receive(trigger)).then(result => {
      // A duplicate or a message the Source scope filters out produces no answer by design, so the placeholder is closed here.
      if (result === 'duplicate') settle('这条消息刚才已经收到过了，不用再发一遍。')
      else if (result === 'filtered') settle('这条消息没有进入处理：私聊或群聊的接收设置里没开它。')
    }).catch((error: unknown) => {
      if (!signal.aborted) ctx.report('wecom', { state: 'error', detail: String(error) })
    })
    // A ticket can hold the placeholder while the Engine works; past this it is closed so the chat never sits on dots forever.
    setTimeout(() => settle('收到，还在处理；结果出来会单独发给你。'), WATCHDOG_MS).unref?.()
  })
  client.on('event.template_card_event', (frame: WsFrame<EventMessageWith<TemplateCardEventData>>) => {
    const body = frame.body
    if (!body) return
    const chatid = String(body.chatid ?? body.from.userid)
    const actor = String(body.from.userid)
    const taskId = String(body.event.task_id ?? '')
    const key = String(body.event.event_key ?? '')
    /** The press must be acknowledged within five seconds by replacing the card, so this runs before any slow work. */
    const rewrite = (title: string, text: string): void => {
      void Promise.resolve(client.updateTemplateCard(frame, noticeCard(taskId, title, text)))
        .catch((error: Error) => { if (!signal.aborted) ctx.report('wecom', { state: 'error', detail: `Card update failed: ${error.message}` }) })
    }
    const match = /^(approve|deny|detail):(ap-[A-Za-z0-9_-]+)$/.exec(key)
    if (!match) { rewrite('处理审批', `这个按钮没有对应操作（${key || '空'}）`); return }
    const [, verb, id] = match
    if (verb === 'detail') {
      rewrite('处理审批', `改动图正在发送…（${id}）`)
      void sendDetail(ctx, chatid, id, undefined, detail => {
        if (!signal.aborted) ctx.report('wecom', { state: 'error', detail })
      })
      return
    }
    const result = ctx.approvals.decide(id!, verb === 'approve' ? 'approved' : 'denied', actor)
    if (!result.ok) { rewrite('处理审批', result.reason); return }
    rewrite(result.state === 'approved' ? '✅ 已批准' : '❌ 已拒绝',
      result.state === 'approved' ? `${id} 已批准，会继续处理。` : `${id} 已拒绝，会按理由返工。`)
  })
  try {
    client.connect()
  } catch (error) {
    ctx.report('wecom', { state: 'error', detail: `Long connection failed: ${String((error as Error)?.message ?? error)}` })
    return
  }
  if (signal.aborted) { close(); active = undefined; return }
  // Saves in the panel close this connection; the wrapper opens a new one with what was saved.
  let stopWatch: () => void = () => undefined
  const saved = new Promise<void>(resolve => {
    stopWatch = watchConfig<WeComConfig>(ctx, SOURCE, config, () => { close(); resolve() })
  })
  try {
    await Promise.race([new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })), saved])
  } finally { stopWatch(); close(); pending.clear() }
  if (authenticated === key) authenticated = undefined
  active = undefined
}

export const name = 'dsh-superagent-wecom'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(wecomKind), 'wecom: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = runWeCom(sourceContext(ctx.orchestrator, wecomKind), controller.signal)
    return async () => { controller.abort(); await running }
  })
}
