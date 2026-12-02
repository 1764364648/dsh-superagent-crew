/** QQ source kind: the official bot WebSocket gateway, passive replies, health, Policy part, and Cordis plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import WebSocket from 'ws'
import { z } from 'zod'
import { isoTime } from '../core/model.ts'
import type { Trigger } from '../core/model.ts'
import type { OutboundMessage } from '../core/ports.ts'
import { readFile, appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { cardMarkdown, parseApprovalButton, parseApprovalCommand, runApprovalCommand } from './approval.ts'
import { sourceContext, type SourceContext } from './host.ts'
import { renderChangeImage } from '../infra/change-image.ts'
import { approvalTitle } from '../app/approval-card.ts'
import { waitForConfig, watchConfig } from './reload.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'qq'
/** Group/C2C messages plus interaction events; the same intents the approval adapter used. */
const INTENTS = (1 << 25) | (1 << 26)
const MAX_TEXT = 20480
const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'

/**
 * A QQ account can register as an individual developer and create a bot; the bot dials the Open Platform gateway, so no
 * public callback URL, ICP filing or company is needed. https://bot.q.qq.com/wiki/develop/api-v2/
 */
const QQConfigSchema = z.object({
  appId: z.string().trim().max(100).default(''),
  appSecret: z.string().trim().max(200).default(''),
  sandbox: z.boolean().default(false),
  groups: z.boolean().default(true),
}).strict()
export type QQConfig = z.infer<typeof QQConfigSchema>

interface QQPayload { id?: string; op: number; d?: Record<string, unknown>; s?: number; t?: string }
/** `GROUP_AT_MESSAGE_CREATE` (group) and `C2C_MESSAGE_CREATE` (direct) both carry the sender and content this kind needs. */
interface QQEvent {
  id?: string
  content?: string
  timestamp?: string
  group_openid?: string
  author?: { id?: string; union_openid?: string; member_openid?: string; user_openid?: string }
}

const apiBase = (config: QQConfig): string => config.sandbox ? 'https://sandbox.api.sgroup.qq.com' : 'https://api.sgroup.qq.com'

/** The access token lasts about two hours; the loop refreshes it before it lapses and the Channel reuses the cached one. */
let cached: { token: string; until: number } | undefined
let current: QQConfig | undefined

const accessToken = async (config: QQConfig): Promise<string> => {
  if (cached && Date.now() < cached.until) return cached.token
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appId: config.appId, clientSecret: config.appSecret }),
  })
  const payload = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number | string }
  if (!response.ok || !payload.access_token) throw new Error(`QQ token rejected: ${response.status}`)
  const seconds = Number(payload.expires_in ?? 7200)
  cached = { token: payload.access_token, until: Date.now() + Math.max(60, seconds - 120) * 1000 }
  return payload.access_token
}

/**
 * The connection test: the same token call the gateway connection starts with, so a wrong AppID or AppSecret is reported before a message is ever sent.
 * A cached token would hide a credential that was just changed, so this call always asks the platform.
 */
const probeQQ = async (host: Parameters<NonNullable<SourceKind<QQConfig>['probe']>>[0], signal?: AbortSignal): Promise<{ zh: string; en: string }> => {
  const config = sourceContext(host, qqKind).config<QQConfig>(SOURCE)
  if (!config?.appId || !config.appSecret) throw new Error('AppID or AppSecret is not filled in yet')
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appId: config.appId, clientSecret: config.appSecret }),
    ...(signal ? { signal } : {}),
  })
  const payload = await response.json().catch(() => ({})) as { access_token?: string; code?: number; message?: string }
  if (!response.ok || !payload.access_token) throw new Error(`QQ refused the AppID and AppSecret: HTTP ${response.status}${payload.message ? ` ${payload.message}` : ''}`)
  return { zh: `QQ 接受了 AppID ${config.appId}，网关令牌已拿到`, en: `QQ accepted AppID ${config.appId}; the gateway issued a token` }
}

export const qqTriggerId = (eventId: string): string => `qq:${eventId}`

/** One line per picture or card posting attempt under the service's own logs, so a silent refusal can still be read. */
const traceQQ = async (text: string): Promise<void> => {
  const home = process.env.DSH_HOME
  if (!home) return
  try {
    await mkdir(join(home, 'logs'), { recursive: true })
    await appendFile(join(home, 'logs', 'qq.log'), `${new Date().toISOString()} ${text}\n`, 'utf8')
  } catch { /* logging must never fail the reply */ }
}

/** The keyboard QQ draws under a card: one button per action, each sending its `data` back on a click. */
const qqKeyboard = (message: OutboundMessage): Record<string, unknown> | undefined => {
  const drawn = message.card?.actions?.filter(action => action.data) ?? []
  if (!drawn.length) return undefined
  // The approval id rides on the approve button, so the third button can show the whole change the way the other channels do.
  // A short follow-up card asks the question again with only the two answers, so it opts out of that third button.
  const approveId = /^approve:(ap-[A-Za-z0-9-]{1,40})$/.exec(drawn.find(action => action.data!.startsWith('approve:'))?.data ?? '')?.[1]
  const actions = approveId && !message.card?.hideDetail && !drawn.some(action => action.data === `detail:${approveId}`)
    ? [...drawn, { label: '📄 完整改动', data: `detail:${approveId}` }]
    : drawn
  // One row, buttons side by side, which is how QQ lays out the two answers under its own approval card.
  return {
    content: {
      rows: [{
        buttons: actions.map(action => ({
          id: action.data!.split(':')[0] ?? 'action',
          render_data: { label: action.label, visited_label: action.data!.startsWith('deny:') ? '已拒绝' : action.data!.startsWith('detail:') ? '已查看' : '已批准',
            style: action.style === 'danger' ? 0 : 1 },
          action: { type: 1, permission: { type: 2 }, data: action.data,
            unsupport_tips: action.data!.split(':')[0] === 'deny' ? `请回复 /拒绝 ${action.data!.split(':')[1] ?? ''}`
              : action.data!.split(':')[0] === 'detail' ? `请回复 /详情 ${action.data!.split(':')[1] ?? ''}`
              : `请回复 /批准 ${action.data!.split(':')[1] ?? ''}` },
        })),
      }],
    },
  }
}

/** The JSON one message becomes: a card with a keyboard when there is one, else one plain paragraph. */
export const qqBody = (message: OutboundMessage, seq = 1): Record<string, unknown> => {
  const keyboard = qqKeyboard(message)
  return message.card && keyboard
    ? { msg_type: 2, markdown: { content: cardMarkdown(message.card).slice(0, MAX_TEXT) }, keyboard,
      msg_id: message.channel.address.msgId, msg_seq: seq }
    : { content: message.text.slice(0, MAX_TEXT), msg_type: 0, msg_id: message.channel.address.msgId, msg_seq: seq }
}

/** QQ rejects a second reply that reuses the same `msg_seq` for one incoming `msg_id`, so replies to the same message count up. */
const SEQ_LIMIT = 5
const seqs = new Map<string, number>()
const nextSeq = (msgId: string): number => {
  if (!msgId) return 1
  const next = (seqs.get(msgId) ?? 0) + 1
  seqs.set(msgId, next)
  if (seqs.size > 500) {
    const oldest = seqs.keys().next().value
    if (oldest !== undefined) seqs.delete(oldest)
  }
  return Math.min(next, SEQ_LIMIT)
}

const send = async (_host: unknown, message: OutboundMessage): Promise<'sent' | 'gone'> => {
  const { peer, scope, msgId } = message.channel.address
  if (!peer || !current) return 'gone'
  try {
    const token = await accessToken(current)
    const path = scope === 'group' ? `${apiBase(current)}/v2/groups/${peer}/messages` : `${apiBase(current)}/v2/users/${peer}/messages`
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `QQBot ${token}` },
      body: JSON.stringify(qqBody(message, nextSeq(String(msgId ?? '')))),
      signal: AbortSignal.timeout(10000),
    })
    if (response.ok) return 'sent'
    const detail = (await response.text().catch(() => '')).slice(0, 160)
    // 304023/304024 mean the reply window closed or the message is gone.
    if (response.status === 404 || response.status === 400) return 'gone'
    throw new Error(`QQ send failed: ${response.status}${detail ? ' ' + detail : ''}`)
  } catch (error) {
    if (/gone|not found|invalid/i.test(String(error))) return 'gone'
    throw error
  }
}

/** Turns one gateway event into the Trigger the Engine takes in. */
export const qqTrigger = (type: string, event: QQEvent, fallbackId?: string): Trigger | undefined => {
  const group = type.startsWith('GROUP')
  const peer = String((group ? event.group_openid : event.author?.user_openid) ?? '')
  const user = String((group ? event.author?.member_openid : event.author?.user_openid) ?? event.author?.id ?? '')
  const id = String(event.id ?? fallbackId ?? '')
  if (!peer || !user || !id) return undefined
  return {
    id: qqTriggerId(id),
    source: SOURCE,
    threads: [{ source: SOURCE, id: peer }],
    actor: { source: SOURCE, id: user },
    human: true,
    addressed: group ? 'mention' : 'direct',
    at: isoTime(event.timestamp ?? new Date().toISOString()),
    text: String(event.content ?? '').trim(),
    channel: { source: SOURCE, thread: peer, address: { peer, scope: group ? 'group' : 'c2c', msgId: id } },
    meta: { peer, scope: group ? 'group' : 'c2c', eventId: id, unionOpenId: String(event.author?.union_openid ?? ''), group },
  }
}

/** One `INTERACTION_CREATE`: a person pressed a button under a card, and `button_data` says which decision it was. */
interface QQInteraction {
  id?: string
  scene?: string
  group_openid?: string
  user_openid?: string
  group_member_openid?: string
  button_data?: string
  data?: { resolved?: { button_data?: string; message_id?: string }; button_data?: string; data?: string }
}

const qqPost = async (config: QQConfig, path: string, body: unknown): Promise<Response> =>
  fetch(`${apiBase(config)}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `QQBot ${await accessToken(config)}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  })

/**
 * Sends one PNG as a picture message: the upload call carries `srv_send_msg`, so QQ posts the picture itself. A second
 * `msg_type: 7` message built on the file info is refused by the platform, and this is the shape that actually lands.
 */
const sendQQPicture = async (config: QQConfig, group: boolean, peer: string, png: string): Promise<boolean> => {
  const bytes = await readFile(png)
  if (bytes.byteLength > 4_000_000) return false
  const path = group ? `/v2/groups/${peer}/files` : `/v2/users/${peer}/files`
  const upload = await qqPost(config, path, { file_type: 1, url: '', srv_send_msg: true, file_data: bytes.toString('base64') })
  const body = await upload.json().catch(() => ({})) as { file_info?: string; message?: string }
  return upload.ok && !!body.file_info
}

/**
 * A pressed button decides the approval in place, answers the interaction so QQ stops the spinner, and then says in the
 * chat what happened. Everything here is passive: it rides the interaction's own event id, so it costs no active quota.
 */
async function qqInteraction(ctx: SourceContext, config: QQConfig, event: QQInteraction, rawId: string): Promise<void> {
  const group = event.scene === 'group' || (!!event.group_openid && event.scene !== 'c2c')
  const peer = String((group ? event.group_openid : event.user_openid) ?? '')
  const user = String((group ? event.group_member_openid || event.user_openid : event.user_openid) ?? '')
  const interactionId = String(event.id ?? '').replace(/^INTERACTION_CREATE:/i, '') || rawId
  const button = String(event.button_data ?? event.data?.resolved?.button_data ?? event.data?.button_data ?? event.data?.data ?? '')
  if (!peer || !user || !button || !interactionId) return
  const path = group ? `/v2/groups/${peer}/messages` : `/v2/users/${peer}/messages`
  const pressed = parseApprovalButton(button)
  const shown = /^detail:(ap-[A-Za-z0-9-]{1,40})$/.exec(button.trim())?.[1]
  if (!pressed && !shown) return
  const reply = pressed
    ? runApprovalCommand(ctx, user, { action: pressed.action, id: pressed.id })
    : runApprovalCommand(ctx, user, { action: 'detail', id: shown })
  const decided = /^[✅❌]/.test(reply)
  await fetch(`${apiBase(config)}/interactions/${encodeURIComponent(interactionId)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `QQBot ${await accessToken(config)}` },
    body: JSON.stringify({ code: decided || shown ? 0 : 1 }), signal: AbortSignal.timeout(10000),
  }).catch(() => undefined)
  // The third button shows the change as the tall picture, then puts the decision buttons back under it so the person
  // can still approve or deny without reopening the earlier card.
  if (shown) {
    const detail = ctx.approvals.detail(shown)
    if (!detail) {
      for (const eventId of [interactionId, `INTERACTION_CREATE:${interactionId}`]) {
        const answer = await qqPost(config, path, { content: reply.slice(0, MAX_TEXT), msg_type: 0, event_id: eventId })
        if (answer.ok) return
      }
      return
    }
    const png = await renderChangeImage(detail).catch(() => '')
    if (png) await sendQQPicture(config, group, peer, png).catch(() => false)
    // After the picture, ask the same question again in one short card: only ✅ 批准 and ❌ 拒绝, no diff body.
    const brief = {
      id: `approval-card:${shown}:again`,
      channel: { source: SOURCE, thread: peer, address: { peer, scope: group ? 'group' : 'c2c' } },
      kind: 'notice' as const,
      text: approvalTitle(detail as unknown as Parameters<typeof approvalTitle>[0], undefined),
      card: {
        title: approvalTitle(detail as unknown as Parameters<typeof approvalTitle>[0], undefined),
        markdown: `**${shown}** 还在等你决定。`,
        actions: [
          { label: '✅ 批准', data: `approve:${shown}`, style: 'primary' as const },
          { label: '❌ 拒绝', data: `deny:${shown}`, style: 'danger' as const },
        ],
        footer: `同意就点批准，不同意就点拒绝（拒绝时补一句理由更好）。`,
        hideDetail: true,
      },
    }
    const answer = await qqPost(config, path, { ...qqBody(brief, 2), event_id: interactionId }).catch(() => undefined)
    if (answer?.ok) return
    await traceQQ(`card after picture refused: ${answer?.status ?? 'no answer'} ${(await answer?.text().catch(() => '') ?? '').slice(0, 160)}`)
    // The interaction may allow only one reply; posting the card as its own message still leaves the buttons in the chat.
    await send(undefined, brief).catch((error: unknown) => traceQQ(`card after picture failed: ${String(error)}`))
    return
  }
  for (const eventId of [interactionId, `INTERACTION_CREATE:${interactionId}`]) {
    const response = await qqPost(config, path, { content: reply.slice(0, MAX_TEXT), msg_type: 0, event_id: eventId })
    if (response.ok) return
  }
}

export const qqKind: SourceKind<QQConfig> = {
  kind: SOURCE,
  title: { zh: 'QQ', en: 'QQ' },
  description: { zh: '用 QQ 开放平台的机器人网关接收群聊和私聊消息，不需要公网回调地址。', en: 'Receives group and direct messages over the QQ Open Platform bot gateway; no public callback address.' },
  schema: QQConfigSchema,
  fields: [
    { key: 'appId', type: 'text', label: { zh: 'AppID', en: 'AppID' },
      hint: { zh: 'QQ 开放平台 → 机器人 → 开发设置里的 AppID；个人开发者即可注册，不需要企业资质。', en: 'The AppID under Development of a bot on the QQ Open Platform; an individual developer account has it without company papers.' } },
    { key: 'appSecret', type: 'text', label: { zh: 'AppSecret', en: 'AppSecret' },
      hint: { zh: '同一个页面里的 AppSecret。填进这一栏会自动保存，几秒内连上网关，不用重启。', en: 'The AppSecret on the same page. Filling it in saves it automatically and the gateway is reached within seconds, without a restart.' } },
    { key: 'sandbox', type: 'switch', label: { zh: '使用沙箱环境', en: 'Use the sandbox' },
      hint: { zh: '机器人还没上线审核时打开，走 sandbox.api.sgroup.qq.com。', en: 'Turn on while the bot is not yet reviewed; it uses sandbox.api.sgroup.qq.com.' } },
    { key: 'groups', type: 'switch', label: { zh: '接收群聊', en: 'Group messages' } },
  ],
  guide: [
    { text: { zh: '个人自用就从这栏开始：有自己的 QQ 号就能接，不用企业身份，也不用公司审批。', en: 'For personal use start here: an ordinary QQ account is enough, with no company identity and no approval from anyone.' } },
    { text: { zh: '到 QQ 开放平台注册个人开发者，创建机器人应用，拿到 AppID 和 AppSecret。', en: 'Register as an individual developer on the QQ open platform, create a bot app, and copy the AppID and AppSecret.' }, url: 'https://q.qq.com/' },
    { text: { zh: '开发阶段先勾上下面的「使用沙箱环境」，并把你的 QQ 号加进这个应用的沙箱成员，否则机器人收不到你的消息。', en: 'While developing, turn on Use the sandbox below and add your QQ number to the app\'s sandbox members; otherwise the bot never receives your messages.' } },
    { text: { zh: '把 AppID 和 AppSecret 填进下面两栏，填进去自动保存并连上网关，几秒内生效，不用重启；在 QQ 里私聊机器人或 @机器人 发一句，卡片变 ready 就是连上了。', en: 'Fill in the AppID and AppSecret below; saving happens as you type, the gateway connects within seconds and no restart is needed. Message the bot in QQ and the card turns ready.' } },
  ],
  health: ['qq'],
  probe: (host, signal) => probeQQ(host, signal),
  scope({ meta }, config) {
    if (meta.group === true) return config.groups ? { listened: true, observed: false, row: 'group' } : { listened: false, reason: 'groups_not_allowed' }
    return { listened: true, observed: false, row: 'direct' }
  },
  channel: {
    allowed: () => true,
    send,
    link: () => ({ url: '', label: { zh: '在 QQ 里回复', en: 'Reply in QQ' } }),
  },
  policy: {
    unnamed: { person: { zh: 'QQ 用户', en: 'QQ user' }, bot: { zh: 'QQ 机器人', en: 'QQ bot' } },
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().min(1).max(200), name: z.string().trim().max(100).optional() }).strict())
        .refine(users => new Set(users.map(user => user.id)).size === users.length, 'Duplicate user ids').default([]),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的 QQ 用户', en: 'QQ users who may originate work' },
        hint: { zh: '填消息里的 member_openid（群）或 user_openid（私聊）。', en: 'The member_openid (group) or user_openid (direct) from the message.' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'openid', en: 'openid' } }, { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '名单内的人私聊机器人，或在群里 @ 机器人，就是明确的请求。', en: 'Someone on the list who messages the bot directly, or mentions it in a group, makes an explicit request.' },
  },
}

async function runQQ(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  let backoff = 1000
  while (!signal.aborted) {
    // Parks here until the panel has an AppID and an AppSecret, so saving them starts the gateway without a restart.
    const config = await waitForConfig<QQConfig>(ctx, SOURCE, (value): value is QQConfig => !!value?.appId && !!value?.appSecret,
      value => value
        ? { state: 'paused', detail: 'The QQ Source is on, and its AppID or AppSecret is not set', code: 'setupPending' }
        : { state: 'paused', detail: 'The QQ Source is off', code: 'sourceOff' }, signal)
    if (!config) break
    current = config
    cached = undefined
    let socket: WebSocket | undefined
    let heartbeat: ReturnType<typeof setInterval> | undefined
    let reloaded = false
    const cleanup = (): void => { if (heartbeat) clearInterval(heartbeat); heartbeat = undefined; try { socket?.close() } catch { /* closed */ } }
    const stopWatch = watchConfig<QQConfig>(ctx, SOURCE, config, next => {
      reloaded = true
      current = next
      try { socket?.close() } catch { /* reconnecting with the saved values */ }
    })
    try {
      const token = await accessToken(config)
      const response = await fetch(`${apiBase(config)}/gateway`, { headers: { authorization: `QQBot ${token}` }, signal: AbortSignal.timeout(15000) })
      const payload = await response.json().catch(() => ({})) as { url?: string }
      if (!response.ok || !payload.url) throw new Error(`QQ gateway refused: ${response.status}`)
      const url = payload.url
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(url)
        socket = ws
        let seq = 0
        ws.on('open', () => { backoff = 1000 })
        ws.on('message', (raw: WebSocket.RawData) => {
          let frame: QQPayload
          try { frame = JSON.parse(String(raw)) as QQPayload } catch { return }
          if (typeof frame.s === 'number') seq = frame.s
          if (frame.op === 10) {
            const interval = Number((frame.d as { heartbeat_interval?: number } | undefined)?.heartbeat_interval ?? 45000)
            if (heartbeat) clearInterval(heartbeat)
            heartbeat = setInterval(() => { try { ws.send(JSON.stringify({ op: 1, d: seq })) } catch { /* reconnecting */ } }, Math.max(1000, interval))
            ws.send(JSON.stringify({ op: 2, d: { token: `QQBot ${token}`, intents: INTENTS, shard: [0, 1], properties: { $os: 'windows', $browser: 'dsh-superagent', $device: 'dsh-superagent' } } }))
            return
          }
          if (frame.op === 7 || frame.op === 9) { ws.close(); return }
          if (frame.op !== 0) return
          if (frame.t === 'READY') { ctx.report('qq', { state: 'ready', detail: 'Authenticated with the QQ gateway', at: new Date().toISOString() }); return }
          if (!frame.t || !frame.d) return
          // A card button comes as an interaction, not a message: it approves in place instead of starting new work.
          if (frame.t === 'INTERACTION_CREATE') {
            const interaction = frame.d as QQInteraction
            void qqInteraction(ctx, config, interaction, String(frame.id ?? interaction.id ?? ''))
              .catch((error: unknown) => { if (!signal.aborted) ctx.report('qq', { state: 'error', detail: String(error) }) })
            return
          }
          const trigger = qqTrigger(String(frame.t), frame.d as QQEvent, frame.id)
          if (!trigger || !trigger.text) return
          if (!qqKind.scope!({ meta: { group: trigger.meta.group === true } }, config).listened) return
          // `/批准 ap-xxx` and `/拒绝 ap-xxx 理由` are decided here, so the chat does not have to become a ticket.
          const command = parseApprovalCommand(trigger.text)
          if (command && trigger.channel) {
            ctx.notify({ id: `command:${trigger.id}`, channel: trigger.channel,
              text: runApprovalCommand(ctx, String(trigger.actor?.id ?? ''), command), kind: 'notice' })
            return
          }
          void Promise.resolve(ctx.receive(trigger)).catch((error: unknown) => {
            if (!signal.aborted) ctx.report('qq', { state: 'error', detail: String(error) })
          })
        })
        ws.on('close', () => resolve())
        ws.on('error', (error: Error) => { cleanup(); reject(error) })
      })
      if (!signal.aborted && !reloaded) ctx.report('qq', { state: 'error', detail: 'The QQ gateway connection closed' })
    } catch (error) {
      if (signal.aborted) break
      if (!reloaded) {
        ctx.report('qq', { state: 'error', detail: String((error as Error)?.message ?? error) })
        await new Promise(resolve => setTimeout(resolve, backoff))
        backoff = Math.min(backoff * 2, 60_000)
      }
    } finally {
      stopWatch()
      cleanup()
    }
  }
  current = undefined
}

export const name = 'dsh-superagent-qq'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(qqKind), 'qq: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = runQQ(sourceContext(ctx.orchestrator, qqKind), controller.signal)
    return async () => { controller.abort(); await running }
  })
}
