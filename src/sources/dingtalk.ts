/** DingTalk (钉钉) source kind: Stream-mode receive, sessionWebhook reply, health, Policy part, and Cordis plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import { DWClient, TOPIC_ROBOT } from 'dingtalk-stream'
import type { DWClientDownStream } from 'dingtalk-stream'
import { z } from 'zod'
import { readFile } from 'node:fs/promises'
import { renderChangeImage } from '../infra/change-image.ts'
import { isoTime } from '../core/model.ts'
import type { Trigger } from '../core/model.ts'
import type { OutboundCard, OutboundMessage } from '../core/ports.ts'
import { cardMarkdown, parseApprovalCommand, runApprovalCommand } from './approval.ts'
import { sourceContext, type SourceContext } from './host.ts'
import { waitForConfig, watchConfig } from './reload.ts'
import type { SourceKind } from './kind.ts'

export const SOURCE = 'dingtalk'
/** The token endpoint the connection test calls; Stream mode itself only answers on the WebSocket. */
const TOKEN_URL = 'https://api.dingtalk.com/v1.0/oauth2/accessToken'

/**
 * Stream mode is an outbound WebSocket to DingTalk's gateway, so the Source needs no public address:
 * https://open.dingtalk.com/document/resourcedownload/introduction-to-stream-mode
 */
const DingTalkConfigSchema = z.object({
  clientId: z.string().trim().max(200).default(''),
  clientSecret: z.string().trim().max(200).default(''),
  directMessages: z.boolean().default(true),
  groups: z.boolean().default(true),
}).strict()
export type DingTalkConfig = z.infer<typeof DingTalkConfigSchema>

/** One message of the `/v1.0/im/bot/messages/get` topic, as DingTalk sends it. */
interface BotMessage {
  msgId?: string
  msgtype?: string
  text?: { content?: string }
  conversationType?: string
  conversationId?: string
  conversationTitle?: string
  senderId?: string
  senderStaffId?: string
  senderNick?: string
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
  robotCode?: string
  createAt?: number
}

const isDirect = (message: BotMessage): boolean => message.conversationType === '1'
const senderId = (message: BotMessage): string => message.senderStaffId ?? message.senderId ?? 'unknown'
export const dingtalkTriggerId = (messageId: string): string => `dingtalk:${messageId}`

/** The JSON a sessionWebhook takes: a card with buttons becomes an ActionCard, any other card markdown, anything else text. */
export const dingtalkBody = (message: OutboundMessage): Record<string, unknown> => {
  if (!message.card) return { msgtype: 'text', text: { content: message.text } }
  const card = message.card
  if ((card.actions?.length ?? 0) > 0) {
    return { msgtype: 'actionCard', actionCard: { ...dingtalkActionCard(card), btnOrientation: '1' } }
  }
  return { msgtype: 'markdown', markdown: { title: card.title, text: cardMarkdown(card) } }
}

/**
 * ActionCard buttons carry a dtmd link instead of a card-template callback: a tap makes DingTalk send the same text
 * command the chat already accepts back to the robot, so an approval gets real buttons without a card template,
 * a card callback address or a public endpoint. See
 * https://open.dingtalk.com/document/orgapp/dingtalk-chatbot-for-one-on-one-query
 */
const dtmdLink = (data: string): string => {
  const match = /^(approve|deny):(ap-[A-Za-z0-9-]{1,40})$/.exec(data.trim())
  const command = match ? (match[1] === 'approve' ? `/批准 ${match[2]}` : `/拒绝 ${match[2]}`) : data.trim()
  return `dtmd://dingtalkclient/sendMessage?content=${encodeURIComponent(command)}`
}

export const dingtalkActionCard = (card: OutboundCard): { title: string; text: string; btns: Array<{ title: string; actionURL: string }> } => {
  const btns = (card.actions ?? []).slice(0, 3)
    .filter(action => action.url || action.data)
    .map(action => ({ title: action.label.slice(0, 20), actionURL: action.url ?? dtmdLink(action.data ?? '') }))
  // DingTalk draws three buttons where QQ draws three: the third reprints the card's full content, which a chat may have clipped.
  const approveId = (card.actions ?? []).map(action => action.data ?? '').find(data => data.startsWith('approve:'))?.slice('approve:'.length)
  if (btns.length > 0 && btns.length < 3 && approveId && approveId.startsWith('ap-')) {
    btns.push({ title: '📄 完整改动', actionURL: dtmdLink(`/详情 ${approveId}`) })
  }
  return { title: card.title, text: card.markdown, btns }
}

/**
 * The Stream client of the live session, kept so a reply can ask it for the app access token
 * the official Node tutorial sends with every sessionWebhook call.
 */
let live: DWClient | undefined
/** The credentials of the running session, kept so a token can be fetched when no Stream client is open. */
let auth: { clientId: string; clientSecret: string } | undefined
const tokenCache = { value: '', until: 0 }

const accessToken = async (): Promise<string> => {
  if (tokenCache.value && Date.now() < tokenCache.until) return tokenCache.value
  const remember = (value: string): string => {
    if (value) { tokenCache.value = value; tokenCache.until = Date.now() + 100 * 60_000 }
    return value
  }
  if (live) {
    try { const value = remember(String(await live.getAccessToken() ?? '')); if (value) return value } catch { /* fall through to the REST token */ }
  }
  if (!auth) return ''
  try {
    const response = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appKey: auth.clientId, appSecret: auth.clientSecret }),
      signal: AbortSignal.timeout(8000),
    })
    const payload = await response.json().catch(() => ({})) as { accessToken?: string }
    return remember(String(payload.accessToken ?? ''))
  } catch { return '' }
}

/** The robot API message templates: sampleActionCard2/3 for a card with buttons, sampleMarkdown otherwise. */
const robotCardPayload = (card: OutboundCard): { msgKey: string; msgParam: string } => {
  const actionCard = dingtalkActionCard(card)
  const count = actionCard.btns.length
  if (count === 0) return { msgKey: 'sampleMarkdown', msgParam: JSON.stringify({ title: card.title, text: cardMarkdown(card) }) }
  const msgParam: Record<string, string> = { title: actionCard.title, text: actionCard.text }
  actionCard.btns.forEach((button, index) => {
    msgParam[`actionTitle${index + 1}`] = button.title
    msgParam[`actionURL${index + 1}`] = button.actionURL
  })
  return { msgKey: count === 1 ? 'sampleActionCard' : count === 2 ? 'sampleActionCard2' : 'sampleActionCard3', msgParam: JSON.stringify(msgParam) }
}

/**
 * Sends outside the message's `sessionWebhook` through the robot APIs, which have no session window.
 * A ticket finished hours after the request needs this: an approval card cannot rely on a webhook that expired long ago.
 */
const robotAddress = (message: OutboundMessage): { robotCode: string; direct: boolean; userId: string } | undefined => {
  const address = message.channel.address
  const robotCode = String(address.robotCode ?? '')
  const direct = String(address.direct ?? '') === 'true'
  const userId = String(address.userId ?? '')
  if (!robotCode || (direct && !userId)) return undefined
  return { robotCode, direct, userId }
}

/** One robot message through oToMessages (single chat) or groupMessages (group); reports a gone address as gone. */
const robotSend = async (message: OutboundMessage, kind: { msgKey: string; msgParam: string }, token: string): Promise<'sent' | 'gone'> => {
  const target = robotAddress(message)
  if (!target) return 'gone'
  const url = target.direct ? 'https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend'
    : 'https://api.dingtalk.com/v1.0/robot/groupMessages/send'
  const body = target.direct
    ? { robotCode: target.robotCode, userIds: [target.userId], ...kind }
    : { robotCode: target.robotCode, openConversationId: String(message.channel.thread ?? ''), ...kind }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-acs-dingtalk-access-token': token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  })
  const payload = await response.json().catch(() => ({})) as { invalidStaffIdList?: string[]; invalidGroupIdList?: string[]; message?: string; code?: string }
  if (!response.ok) throw new Error(`DingTalk robot ${target.direct ? 'oToMessages' : 'groupMessages'} ${response.status} ${payload.code ?? ''} ${payload.message ?? ''}`.trim())
  if ((payload.invalidStaffIdList?.length ?? 0) > 0 || (payload.invalidGroupIdList?.length ?? 0) > 0) return 'gone'
  return 'sent'
}

const proactive = async (message: OutboundMessage): Promise<'sent' | 'gone'> => {
  const token = await accessToken()
  if (!token || !robotAddress(message)) return 'gone'
  const kind = message.card
    ? robotCardPayload(message.card)
    : { msgKey: 'sampleText', msgParam: JSON.stringify({ content: message.text }) }
  const result = await robotSend(message, kind, token)
  if (result === 'sent') await sendPictures(message, token)
  return result
}

const pictureType = (path: string): string => /\.png$/i.test(path) ? 'image/png' : /\.gif$/i.test(path) ? 'image/gif'
  : /\.bmp$/i.test(path) ? 'image/bmp' : 'image/jpeg'

/**
 * Sends a card's screenshots as their own image messages, the way QQ does: the file goes up to DingTalk's media space
 * (https://open.dingtalk.com/document/development/upload-media-files) and the picture is sent by its mediaId, which
 * `sampleImageMsg` accepts in `photoURL`. A picture that cannot go must never fail the card, so each one is best effort.
 */
export const sendPictures = async (message: OutboundMessage, token: string): Promise<number> => {
  let sent = 0
  for (const path of message.card?.images?.slice(0, 4) ?? []) {
    try {
      const bytes = await readFile(path)
      const form = new FormData()
      form.append('media', new Blob([bytes], { type: pictureType(path) }), path.split(/[\\/]/).pop() ?? 'screenshot')
      form.append('type', 'image')
      const upload = await fetch(`https://oapi.dingtalk.com/media/upload?access_token=${encodeURIComponent(token)}&type=image`, {
        method: 'POST', body: form, signal: AbortSignal.timeout(20000),
      })
      const uploaded = await upload.json().catch(() => ({})) as { media_id?: string }
      if (!uploaded.media_id) continue
      await robotSend(message, { msgKey: 'sampleImageMsg', msgParam: JSON.stringify({ photoURL: uploaded.media_id }) }, token)
      sent += 1
    } catch { /* a screenshot the media API rejects leaves the card itself intact */ }
  }
  return sent
}

/** Replies go back through the message's own `sessionWebhook`, which stops working about 1.5 hours after the user wrote in; past that the robot sends directly. */
const send = async (_host: unknown, message: OutboundMessage): Promise<'sent' | 'gone'> => {
  const webhook = message.channel.address.sessionWebhook
  const until = Number(message.channel.address.expiresAt ?? 0)
  if (!webhook || (Number.isFinite(until) && until > 0 && Date.now() > until)) return proactive(message)
  const token = await accessToken()
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', ...(token ? { 'x-acs-dingtalk-access-token': token } : {}) },
    body: JSON.stringify(dingtalkBody(message)),
    signal: AbortSignal.timeout(8000),
  })
  const payload = await response.json().catch(() => ({})) as { errcode?: number | string; errmsg?: string }
  const code = Number(payload.errcode ?? 0)
  if (code === 300001 || code === 400106) return proactive(message)
  if (!response.ok || code !== 0) throw new Error(`DingTalk sessionWebhook ${response.status} errcode=${String(payload.errcode)} ${payload.errmsg ?? ''}`)
  if (token && message.card?.images?.length) await sendPictures(message, token)
  return 'sent'
}

export const dingtalkKind: SourceKind<DingTalkConfig> = {
  kind: SOURCE,
  title: { zh: '钉钉', en: 'DingTalk' },
  description: { zh: '用 Stream 长连接接收机器人私聊和群聊消息，不需要公网地址，也不需要回调域名。', en: 'Receives messages to the bot in direct messages and groups over a Stream long connection; no public address or callback domain needed.' },
  schema: DingTalkConfigSchema,
  fields: [
    { key: 'clientId', type: 'text', label: { zh: 'Client ID（AppKey）', en: 'Client ID (AppKey)' },
      hint: { zh: '钉钉开放平台 → 企业内部应用 → 凭证与基础信息里的 Client ID；要有组织管理员权限才看得到。', en: 'The Client ID under Credentials of an internal app in the DingTalk console; it needs organization admin rights to be visible.' } },
    { key: 'clientSecret', type: 'text', label: { zh: 'Client Secret（AppSecret）', en: 'Client Secret (AppSecret)' },
      hint: { zh: '同一个页面里的 Client Secret。填进这一栏会自动保存，几秒内建立长连接，不用重启。', en: 'The Client Secret on the same page. Filling it in saves it automatically and the long connection opens within seconds, without a restart.' } },
    { key: 'directMessages', type: 'switch', label: { zh: '接收私聊', en: 'Direct messages' },
      hint: { zh: '谁的消息能发起工作看策略里的准入。', en: 'Whose messages may originate work is the Policy\'s admission.' } },
    { key: 'groups', type: 'switch', label: { zh: '接收群聊', en: 'Groups' } },
  ],
  guide: [
    { text: { zh: '这栏只在公司已经在用钉钉时才有意义：你不需要为了接机器人去注册钉钉、也不用自己建一个组织。手头没有公司的钉钉账号，就跳过这栏，个人自用直接用 QQ 或电报。', en: 'This channel only makes sense when your company already runs DingTalk: you do not sign up for DingTalk or create an organization just to connect a bot. Without a company account, skip it and use QQ or Telegram instead.' } },
    { text: { zh: '找组织管理员（你自己是管理员就自己来）在钉钉开放平台 → 应用开发 → 企业内部应用 → 创建应用，从「凭证与基础信息」拿 Client ID 和 Client Secret。', en: 'Have the organization admin (yourself, if you are one) create an internal app in the DingTalk console → App development → Internal app, then copy the Client ID and Client Secret from Credentials.' }, url: 'https://open-dev.dingtalk.com/fe/app' },
    { text: { zh: '在这个应用里开启机器人，接收消息的模式选 Stream（长连接），不需要公网回调地址；顺手把你自己的账号加进应用的可见范围。', en: 'Turn on the bot in that app and set the message mode to Stream (long connection); no public callback address is needed. Add your own account to the app\'s visibility range.' } },
    { text: { zh: '把两个值填进下面两栏，填进去自动保存并建立长连接，几秒内生效，不用重启；私聊机器人一句，卡片变 ready 就是连上了。', en: 'Fill both values below; they save as you type, the Stream connects within seconds and no restart is needed. Message the bot and the card turns ready.' } },
  ],
  health: ['dingtalk'],
  /**
   * The connection test: DingTalk's own token endpoint answers for a valid app, so a bad Client ID or Secret is reported
   * here instead of as a Stream connect failure in the log.
   */
  async probe(host, signal) {
    const config = sourceContext(host, dingtalkKind).config<DingTalkConfig>(SOURCE)
    if (!config?.clientId || !config.clientSecret) throw new Error('Client ID or Client Secret is not filled in yet')
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appKey: config.clientId, appSecret: config.clientSecret }),
      ...(signal ? { signal } : {}),
    })
    const payload = await response.json().catch(() => ({})) as { accessToken?: string; message?: string; code?: string }
    if (!response.ok || !payload.accessToken) {
      throw new Error(`DingTalk refused the Client ID and Secret: HTTP ${response.status}${payload.message ? ` ${payload.message}` : ''}`)
    }
    return { zh: `钉钉接受了 Client ID ${config.clientId}，应用令牌已拿到`, en: `DingTalk accepted Client ID ${config.clientId}; the app token is issued` }
  },
  scope({ meta }, config) {
    if (meta.direct === true) return config.directMessages ? { listened: true, observed: false, row: 'direct' } : { listened: false, reason: 'direct_messages_not_allowed' }
    return config.groups ? { listened: true, observed: false, row: 'group' } : { listened: false, reason: 'groups_not_allowed' }
  },
  channel: {
    allowed: (address, config) => dingtalkKind.scope!({ meta: { direct: address.direct === 'true' } }, config).listened,
    send,
    link: () => ({ url: '', label: { zh: '在钉钉里回复', en: 'Reply in DingTalk' } }),
  },
  policy: {
    unnamed: { person: { zh: '钉钉用户', en: 'DingTalk user' }, bot: { zh: '钉钉机器人', en: 'DingTalk bot' } },
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().min(1).max(100), name: z.string().trim().max(100).optional() }).strict())
        .refine(users => new Set(users.map(user => user.id)).size === users.length, 'Duplicate user ids').default([]),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的钉钉用户', en: 'DingTalk users who may originate work' },
        hint: { zh: '填发给机器人那条消息里的发送人 ID（staffId，或没有 staffId 时的 senderId）。', en: 'The sender id from the message that reached the bot: the staffId, or the senderId when there is none.' },
        columns: [{ key: 'id', type: 'text', label: { zh: '发送人 ID', en: 'Sender id' } }, { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '名单内的人私聊机器人，或在群里 @ 机器人，就是明确的请求。', en: 'Someone on the list who messages the bot directly, or mentions it in a group, makes an explicit request.' },
  },
}

/** Turns one downstream bot message into the Trigger the Engine takes in. */
export const dingtalkTrigger = (message: BotMessage): Trigger => {
  const id = String(message.msgId ?? '')
  const chat = String(message.conversationId ?? '')
  const direct = isDirect(message)
  const until = Number(message.sessionWebhookExpiredTime ?? 0)
  const at = Number(message.createAt ?? 0)
  return {
    id: dingtalkTriggerId(id),
    source: SOURCE,
    threads: [{ source: SOURCE, id: chat }],
    actor: { source: SOURCE, id: senderId(message) },
    human: true,
    addressed: direct ? 'direct' : 'mention',
    at: isoTime(Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : new Date().toISOString()),
    text: String(message.text?.content ?? '').trim(),
    channel: { source: SOURCE, thread: chat, address: {
      sessionWebhook: String(message.sessionWebhook ?? ''),
      expiresAt: until > 0 ? String(until) : '',
      direct: direct ? 'true' : 'false',
      // Kept so a message sent after the webhook expires still has a target: the robot APIs address a person by userId.
      userId: senderId(message),
      robotCode: String(message.robotCode ?? ''),
    } },
    meta: {
      conversationId: chat,
      conversationType: String(message.conversationType ?? ''),
      conversationTitle: String(message.conversationTitle ?? ''),
      msgId: id,
      senderNick: String(message.senderNick ?? ''),
      robotCode: String(message.robotCode ?? ''),
      direct,
    },
  }
}

const HEALTH_LABELS = {
  noCredentials: { state: 'paused', detail: 'The DingTalk Source is on, and its Client ID or Client Secret is not set', code: 'setupPending' },
  off: { state: 'paused', detail: 'The DingTalk Source is off', code: 'sourceOff' },
} as const

/** Keeps the Stream connection open and hands every inbound message to the Engine until aborted. */
async function runDingTalk(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    // Waits for the Client ID and Secret to be saved in the panel, so the Stream connects without a restart.
    const config = await waitForConfig<DingTalkConfig>(ctx, SOURCE,
      (value): value is DingTalkConfig => !!value?.clientId && !!value?.clientSecret,
      value => value ? HEALTH_LABELS.noCredentials : HEALTH_LABELS.off, signal)
    if (!config) return
    await dingtalkSession(ctx, signal, config)
  }
}

/** One Stream session for the credentials it started with; it ends when the panel saves different ones. */
async function dingtalkSession(ctx: SourceContext, signal: AbortSignal, config: DingTalkConfig): Promise<void> {
  const seen = new Set<string>()
  const client = new DWClient({ clientId: config.clientId, clientSecret: config.clientSecret, ua: 'dsh-superagent' })
  live = client
  auth = { clientId: config.clientId, clientSecret: config.clientSecret }
  const stop = (): void => { try { client.disconnect() } catch { /* already closed */ } if (live === client) { live = undefined; auth = undefined } }
  signal.addEventListener('abort', stop, { once: true })
  client.registerCallbackListener(TOPIC_ROBOT, (downstream: DWClientDownStream) => {
    // Ack fast so DingTalk does not redeliver the frame while the Engine takes it in.
    try { client.send(downstream.headers.messageId, { response: { status: 'SUCCESS' } }) } catch { /* best effort */ }
    let message: BotMessage
    try { message = JSON.parse(downstream.data) as BotMessage } catch { ctx.report('dingtalk', { state: 'error', detail: 'Unreadable bot message' }); return }
    const key = String(message.msgId ?? downstream.headers.messageId ?? '')
    if (key && seen.has(key)) return
    if (key) seen.add(key)
    const trigger = dingtalkTrigger(message)
    if (!trigger.text) return
    const listened = dingtalkKind.scope!({ meta: { direct: message.conversationType === '1' } }, config).listened
    if (!listened) return
    // `/批准 ap-xxx` decides the approval and answers in the same conversation instead of opening a ticket.
    const command = parseApprovalCommand(trigger.text)
    if (command && trigger.channel) {
      const channel = trigger.channel
      // `/详情 ap-xxx` draws the change as one tall picture, the way the QQ card shows it; a channel that cannot draw it falls back to text.
      if (command.action === 'detail') {
        void (async () => {
          let id = command.id
          if (!id) { const pending = ctx.approvals.pending(); id = pending.length === 1 ? pending[0]!.id : undefined }
          const detail = id ? ctx.approvals.detail(id) : undefined
          if (!detail) { ctx.notify({ id: `command:${trigger.id}`, channel, text: runApprovalCommand(ctx, senderId(message), command), kind: 'notice' }); return }
          try {
            const image = await renderChangeImage(detail)
            // A pending approval gets its buttons again after the picture, the way QQ does, so deciding needs no typing.
            const decide = (): void => {
              if (detail.state !== 'pending') return
              ctx.notify({ id: `command:${trigger.id}:decide`, channel, kind: 'notice',
                text: `审批 ${detail.id} 待处理：点上面的按钮，或回复 /批准 ${detail.id} 同意、/拒绝 ${detail.id} 理由打回。`,
                card: {
                  title: `处理审批 · ${detail.subject}`,
                  markdown: `${detail.id} · ${detail.ticket}\n改动图已发，看完直接选：`,
                  // Buttons carry the dtmd link itself: the card then holds exactly two, without the automatic detail button.
                  actions: [
                    { label: '✅ 批准', url: dtmdLink(`/批准 ${detail.id}`), style: 'primary' as const },
                    { label: '❌ 拒绝', url: dtmdLink(`/拒绝 ${detail.id}`), style: 'danger' as const },
                  ],
                } })
            }
            // The tap sends one picture and nothing else: the card body the command would print is what the reader asked to skip.
            const token = await accessToken().catch(() => '')
            const sent = token ? await sendPictures({ id: `command:${trigger.id}`, channel, kind: 'notice', text: '', card: { title: '', markdown: '', images: [image] } }, token) : 0
            if (sent > 0) { decide(); return }
            ctx.notify({ id: `command:${trigger.id}`, channel, kind: 'notice',
              text: `改动详情 · ${detail.id}`,
              card: { title: `改动详情 · ${detail.ticket}`, markdown: `${detail.subject} · ${detail.state === 'pending' ? '待审批' : detail.state}${detail.paths?.length ? ` · ${detail.paths.length} 个文件` : ''}`, images: [image] } })
            decide()
          } catch (error) {
            const reason = String((error as Error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 240)
            ctx.notify({ id: `command:${trigger.id}`, channel, text: `改动详情没画出来：${reason}`, kind: 'notice' })
          }
        })()
        return
      }
      ctx.notify({ id: `command:${trigger.id}`, channel: trigger.channel,
        text: runApprovalCommand(ctx, senderId(message), command), kind: 'notice' })
      return
    }
    void Promise.resolve(ctx.receive(trigger)).then(result => {
      // A direct message the Policy filtered would otherwise look like nothing happened, so this one says why.
      const channel = trigger.channel
      if (result !== 'filtered' || trigger.addressed !== 'direct' || !channel) return
      ctx.notify({ id: `filtered:${trigger.id}`, channel,
        text: `我收到这句了，但没往下处理：发送人 ${senderId(message)} 不在这个来源的名单里。`
          + `去面板的「钉钉」策略里把这个 ID 加进去，再说一句就能用。`, kind: 'notice' })
    }).catch((error: unknown) => {
      if (!signal.aborted) ctx.report('dingtalk', { state: 'error', detail: String(error) })
    })
  })
  try {
    await client.connect()
  } catch (error) {
    stop()
    if (!signal.aborted) ctx.report('dingtalk', { state: 'error', detail: `Stream connect failed: ${String((error as Error)?.message ?? error)}` })
    return
  }
  if (signal.aborted) { stop(); return }
  ctx.report('dingtalk', { state: 'ready', detail: 'Stream connected to the DingTalk gateway', at: new Date().toISOString() })
  // Saves in the panel close this session; the wrapper opens a new one with what was saved.
  let stopWatch: () => void = () => undefined
  const saved = new Promise<void>(resolve => {
    stopWatch = watchConfig<DingTalkConfig>(ctx, SOURCE, config, () => { stop(); resolve() })
  })
  try {
    await Promise.race([new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })), saved])
  } finally { stopWatch(); stop() }
}

export const name = 'dsh-superagent-dingtalk'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(dingtalkKind), 'dingtalk: source kind')
  ctx.effect(() => {
    const controller = new AbortController()
    const running = runDingTalk(sourceContext(ctx.orchestrator, dingtalkKind), controller.signal)
    return async () => { controller.abort(); await running }
  })
}
