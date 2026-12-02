/**
 * Feishu open-platform REST client: the Source reads, sends and tests with an App ID and App Secret alone, no lark-cli.
 * Getting a tenant access token from the two credentials is the whole setup — no CLI, no login, no public callback URL.
 */
import { z } from 'zod'

export const FEISHU_OPEN = 'https://open.feishu.cn/open-apis'
/** A business error Feishu answered with; `code` is Feishu's error code (230011 means the target message is gone). */
export class FeishuApiError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message)
    this.name = 'FeishuApiError'
  }
}
export interface FeishuCredentials { appId: string; appSecret: string }
/** True when configuration carries both credentials; the card may keep the App Secret blank until the first save. */
export const hasCredentials = (config: { appId?: string | undefined; appSecret?: string | undefined } | undefined):
  config is FeishuCredentials => !!config?.appId && !!config?.appSecret
const TokenSchema = z.object({ code: z.number(), msg: z.string().optional(), tenant_access_token: z.string().optional(), expire: z.number().optional() })
/** One token cache per App ID, shared by the loops, the settings check and the context reader. */
const tokens = new Map<string, { value: string; expires: number }>()
/** Exchanges App ID and App Secret for a tenant access token; the one call that proves the credentials work. */
async function tenantToken(credentials: FeishuCredentials, signal?: AbortSignal): Promise<string> {
  const cached = tokens.get(credentials.appId)
  if (cached && cached.expires > Date.now()) return cached.value
  const response = await fetch(`${FEISHU_OPEN}/auth/v3/tenant_access_token/internal`,
    { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: credentials.appId, app_secret: credentials.appSecret }), ...signal ? { signal } : {} })
  const payload = TokenSchema.parse(await response.json())
  if (payload.code !== 0 || !payload.tenant_access_token) {
    throw new FeishuApiError(`飞书拒绝了这组 App ID / App Secret：${payload.msg ?? ''}（code ${payload.code}）`, payload.code)
  }
  // Refresh a minute before Feishu's own expiry, so a long page of history never fails on a token that expired mid-request.
  tokens.set(credentials.appId, { value: payload.tenant_access_token,
    expires: Date.now() + Math.max(60_000, (payload.expire ?? 7200) * 1000) - 60_000 })
  return payload.tenant_access_token
}
const SenderSchema = z.looseObject({ id: z.string().optional(), id_type: z.string().optional(), open_id: z.string().optional(),
  sender_type: z.string().optional(), name: z.string().optional() })
/** A message as the REST API returns it, before it is normalized into the shapes the Source's readers validate. */
const ItemSchema = z.looseObject({
  message_id: z.string(), chat_id: z.string(), msg_type: z.string().optional(), create_time: z.string().optional(),
  body: z.looseObject({ content: z.string().optional() }).optional(), sender: SenderSchema.optional(),
  mentions: z.array(z.looseObject({ key: z.string().optional(),
    id: z.union([z.string(), z.looseObject({ open_id: z.string().optional(), union_id: z.string().optional() })]), name: z.string().optional() })).optional(),
  root_id: z.string().optional(), parent_id: z.string().optional(), thread_id: z.string().optional(),
  deleted: z.boolean().optional(), message_app_link: z.string().optional(),
})
const PageSchema = z.looseObject({ items: z.array(z.unknown()).default([]), has_more: z.boolean().default(false), page_token: z.string().optional() })
const ChatSchema = z.looseObject({ items: z.array(z.looseObject({ chat_id: z.string(), name: z.string().nullish() })).default([]),
  has_more: z.boolean().default(false), page_token: z.string().optional() })
const MemberSchema = z.looseObject({ items: z.array(z.looseObject({ member_id: z.string(), name: z.string() })).default([]),
  has_more: z.boolean().default(false), page_token: z.string().optional(), truncations: z.array(z.unknown()).optional() })
const BotSchema = z.looseObject({ bot: z.looseObject({ open_id: z.string(), app_name: z.string().default('') }) })
/** The text of a message body; rich posts and file cards keep their raw JSON when no plain text is found. */
export function feishuBodyText(msgType: string | undefined, content: string | undefined): string {
  if (!content) return ''
  try {
    const parsed: unknown = JSON.parse(content)
    if (parsed && typeof parsed === 'object') {
      if ('text' in parsed && typeof parsed.text === 'string') return parsed.text
      if ('content' in parsed) {
        // A rich post nests paragraphs of runs; join their text so a reader sees words, not JSON structure.
        const texts = JSON.stringify(parsed.content).match(/"text":"([^"]*)"/g)?.map(item => item.slice(8, -1).replace(/\\n/g, '\n')) ?? []
        if (texts.length) return texts.join('\n')
      }
    }
    if (typeof parsed === 'string') return parsed
  } catch { /* A system message may carry plain text instead of JSON. */ }
  return content
}
const senderType = (sender: z.infer<typeof SenderSchema> | undefined): string =>
  sender?.sender_type ? (sender.sender_type === 'user' ? 'user' : 'bot') : sender?.id_type === 'app_id' ? 'bot' : 'user'
const mentionId = (mention: { id: string | { open_id?: string | undefined; union_id?: string | undefined } }): string =>
  typeof mention.id === 'string' ? mention.id : mention.id.open_id ?? mention.id.union_id ?? ''
const mentionsOf = (message: z.infer<typeof ItemSchema>): unknown[] =>
  (message.mentions ?? []).map(mention => ({ id: mentionId(mention), ...mention.key ? { key: mention.key } : {}, ...mention.name ? { name: mention.name } : {} }))
/** A history item, in the shape `HistoricalMessageSchema` already validates. */
function historical(item: unknown): unknown {
  const message = ItemSchema.parse(item)
  return { message_id: message.message_id, chat_id: message.chat_id, create_time: message.create_time ?? '',
    msg_type: message.msg_type ?? 'text', content: feishuBodyText(message.msg_type, message.body?.content),
    ...message.root_id ? { root_id: message.root_id } : {}, ...message.parent_id ? { parent_id: message.parent_id } : {},
    ...message.thread_id ? { thread_id: message.thread_id } : {}, ...message.deleted ? { deleted: message.deleted } : {},
    ...message.message_app_link ? { message_app_link: message.message_app_link } : {},
    sender: { id: message.sender?.id ?? message.sender?.open_id ?? '', sender_type: senderType(message.sender),
      ...message.sender?.name ? { name: message.sender.name } : {} },
    ...message.body?.content ? { body: { content: message.body.content } } : {}, mentions: mentionsOf(message) }
}
/** One message, in the shape `feishu-read.ts` validates (content already rendered to text). */
function rich(item: unknown): unknown {
  const message = ItemSchema.parse(item)
  return { message_id: message.message_id, chat_id: message.chat_id, msg_type: message.msg_type ?? 'text',
    content: feishuBodyText(message.msg_type, message.body?.content), create_time: message.create_time ?? '',
    sender: { id: message.sender?.id ?? message.sender?.open_id ?? '', sender_type: senderType(message.sender),
      ...message.sender?.name ? { name: message.sender.name } : {} },
    mentions: mentionsOf(message), ...message.root_id ? { root_id: message.root_id } : {},
    ...message.parent_id ? { parent_id: message.parent_id } : {}, ...message.thread_id ? { thread_id: message.thread_id } : {},
    ...message.deleted ? { deleted: message.deleted } : {}, ...message.message_app_link ? { message_app_link: message.message_app_link } : {} }
}
const query = (parameters: Record<string, string | undefined>): string =>
  Object.entries(parameters).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${encodeURIComponent(value!)}`).join('&')
/** The content type of a picture being uploaded, read from its extension the way the renderer names files. */
const imageTypeOf = (name: string): string => /\.png$/i.test(name) ? 'image/png' : /\.gif$/i.test(name) ? 'image/gif'
  : /\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg'
/** Credentials-backed Feishu client: token, reads, replies and resources over the open-platform REST API. */
export class FeishuApi {
  readonly appId: string
  readonly appSecret: string
  constructor(credentials: FeishuCredentials, readonly signal?: AbortSignal) {
    this.appId = credentials.appId
    this.appSecret = credentials.appSecret
  }
  async token(signal?: AbortSignal): Promise<string> { return tenantToken({ appId: this.appId, appSecret: this.appSecret }, signal ?? this.signal) }
  /** One REST call; `raw` returns the response body as bytes (message resources), the rest parses Feishu's `data`. */
  async call<T>(method: 'GET' | 'POST', path: string, options: { body?: unknown; signal?: AbortSignal; raw?: false }): Promise<T>
  async call(method: 'GET' | 'POST', path: string, options: { body?: unknown; signal?: AbortSignal; raw: true }): Promise<Buffer>
  async call<T>(method: 'GET' | 'POST', path: string, options: { body?: unknown; signal?: AbortSignal; raw?: boolean }): Promise<T | Buffer> {
    const signal = options.signal ?? this.signal
    const response = await fetch(`${FEISHU_OPEN}${path}`, { method,
      headers: { authorization: `Bearer ${await this.token(signal)}`, ...options.body === undefined ? {} : { 'content-type': 'application/json' } },
      ...options.body === undefined ? {} : { body: JSON.stringify(options.body) }, ...signal ? { signal } : {} })
    if (!response.ok) {
      // A refused call carries Feishu's own reason in the body; show it instead of a bare status, so a missing scope
      // reads as a permission to grant rather than an unexplained HTTP error.
      const text = await response.text().catch(() => '')
      const payload = ((): { code?: number; msg?: string } | undefined => {
        try { const body: unknown = JSON.parse(text); return body && typeof body === 'object' ? body as { code?: number; msg?: string } : undefined } catch { return undefined }
      })()
      if (payload?.code === 99991672 && payload.msg) {
        const scopes = payload.msg.match(/\[([^\]]+)\]/)?.[1] ?? ''
        throw new FeishuApiError(`飞书应用还没开通读群列表的权限${scopes ? `（${scopes}）` : ''}：开放平台 →「权限管理」→ 添加 im:chat:readonly，再发布一次应用即可。`, payload.code)
      }
      throw new FeishuApiError(`飞书接口 ${path} ${payload?.msg ? `报错：${payload.msg}（code ${String(payload.code)}）` : `返回 HTTP ${response.status}`}`, payload?.code)
    }
    if (options.raw) return Buffer.from(await response.arrayBuffer())
    const payload = z.looseObject({ code: z.number(), msg: z.string().optional() }).passthrough().parse(await response.json()) as Record<string, unknown>
    if (payload.code !== 0) throw new FeishuApiError(`飞书接口 ${path} 报错：${String(payload.msg ?? '')}（code ${String(payload.code)}）`, Number(payload.code))
    return (payload.data ?? payload) as T
  }
  /** The bot behind these credentials: its open_id (self messages carry it) and its display name. */
  async bot(signal?: AbortSignal): Promise<{ botId: string; name: string }> {
    const payload = BotSchema.parse(await this.call('GET', '/bot/v3/info', { signal }))
    return { botId: payload.bot.open_id, name: payload.bot.app_name }
  }
  /** Every chat the bot has joined, name included; paged until Feishu stops handing out a token. */
  async chats(signal?: AbortSignal): Promise<{ chat_id: string; name?: string }[]> {
    const chats: { chat_id: string; name?: string }[] = []
    const seen = new Set<string>()
    let page: string | undefined
    do {
      const result = ChatSchema.parse(await this.call('GET', `/im/v1/chats?${query({ page_size: '100', page_token: page })}`, { signal }))
      chats.push(...result.items.map(chat => ({ chat_id: chat.chat_id, ...chat.name ? { name: chat.name } : {} })))
      if (!result.has_more || !result.page_token || seen.has(result.page_token)) break
      seen.add(result.page_token)
      page = result.page_token
    } while (page)
    return chats
  }
  /** The people in one chat; used by the Policy's member sync. */
  async members(chatId: string, signal?: AbortSignal): Promise<{ member_id: string; name: string }[]> {
    const members: { member_id: string; name: string }[] = []
    const seen = new Set<string>()
    let page: string | undefined
    do {
      const result = MemberSchema.parse(await this.call('GET',
        `/im/v1/chats/${encodeURIComponent(chatId)}/members?${query({ member_id_type: 'open_id', page_size: '100', page_token: page })}`, { signal }))
      members.push(...result.items)
      if (!result.has_more || !result.page_token || seen.has(result.page_token)) break
      seen.add(result.page_token)
      page = result.page_token
    } while (page)
    return members
  }
  /** One page of chat or topic history; container is `chat` with a chat_id or `thread` with a thread_id. */
  async history(parameters: { container: 'chat' | 'thread'; id: string; start?: string; end?: string; order?: 'asc' | 'desc';
    pageSize: number; pageToken?: string }, signal?: AbortSignal): Promise<{ items: unknown[]; has_more: boolean; page_token?: string }> {
    const result = PageSchema.parse(await this.call('GET', `/im/v1/messages?${query({ container_id_type: parameters.container,
      container_id: parameters.id, start_time: parameters.start, end_time: parameters.end,
      sort_type: parameters.order === 'desc' ? 'ByCreateTimeDesc' : 'ByCreateTimeAsc',
      page_size: String(parameters.pageSize), page_token: parameters.pageToken })}`, { signal }))
    return { items: result.items.map(historical), has_more: result.has_more, ...result.page_token ? { page_token: result.page_token } : {} }
  }
  /** Reads up to 50 messages by ID; the context reader uses it for the source message and its root and parent. */
  async messages(ids: string[], signal?: AbortSignal): Promise<unknown[]> {
    if (!ids.length) return []
    // Feishu takes `message_ids` as a repeated query parameter, so joining with commas would read as one unknown ID.
    const list = ids.slice(0, 50).map(id => `message_ids=${encodeURIComponent(id)}`).join('&')
    const result = PageSchema.parse(await this.call('GET', `/im/v1/messages/mget?${list}`, { signal }))
    return result.items.map(rich)
  }
  /** Replies inside the topic of `messageId`, keyed by `uuid` so a retried send never posts twice. */
  async reply(messageId: string, msgType: 'text' | 'interactive', content: string, uuid: string, signal?: AbortSignal): Promise<void> {
    await this.call('POST', `/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
      { body: { msg_type: msgType, content, reply_in_thread: true, uuid }, signal })
  }
  /** Sends a new message into a chat (no reply target, for example a proactive notice). */
  async send(chatId: string, msgType: 'text' | 'interactive' | 'image', content: string, uuid: string, signal?: AbortSignal): Promise<void> {
    await this.call('POST', `/im/v1/messages?${query({ receive_id_type: 'chat_id' })}`,
      { body: { receive_id: chatId, msg_type: msgType, content, uuid }, signal })
  }
  /** Uploads a picture as a message image and returns the `image_key` a message carries; `im:resource` is the scope. */
  async uploadImage(bytes: Buffer, name: string, signal?: AbortSignal): Promise<string> {
    const form = new FormData()
    form.append('image_type', 'message')
    form.append('image', new Blob([new Uint8Array(bytes)], { type: imageTypeOf(name) }), name)
    const response = await fetch(`${FEISHU_OPEN}/im/v1/images`,
      { method: 'POST', headers: { authorization: `Bearer ${await this.token(signal)}` }, body: form, ...signal ? { signal } : {} })
    const text = await response.text().catch(() => '')
    const payload = ((): { code?: number; msg?: string; data?: { image_key?: string } } | undefined => {
      try { const body: unknown = JSON.parse(text); return body && typeof body === 'object' ? body as { code?: number; msg?: string } : undefined } catch { return undefined }
    })()
    const key = payload?.data?.image_key
    if (!response.ok || payload?.code !== 0 || !key) {
      throw new FeishuApiError(`飞书没接受这张图${payload?.msg ? `：${payload.msg}（code ${String(payload.code)}）` : `（HTTP ${response.status}）`}`, payload?.code)
    }
    return key
  }
  /** Sends one already-uploaded picture into a chat as its own image message, so a tall change picture stays readable. */
  async sendImage(chatId: string, imageKey: string, uuid: string, signal?: AbortSignal): Promise<void> {
    await this.send(chatId, 'image', JSON.stringify({ image_key: imageKey }), uuid, signal)
  }
  /** One image (or file) of a message, as bytes; the context reader saves it as an attachment. */
  async resource(messageId: string, fileKey: string, type: 'image' | 'file' = 'image', signal?: AbortSignal): Promise<Buffer> {
    return this.call('GET', `/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?${query({ type })}`, { raw: true, signal })
  }
}
/** The client for a configuration carrying credentials, or undefined while the Source still relies on lark-cli. */
const apis = new Map<string, FeishuApi>()
export function feishuApi(config: { appId?: string | undefined; appSecret?: string | undefined } | undefined, signal?: AbortSignal): FeishuApi | undefined {
  if (!hasCredentials(config)) return undefined
  const key = `${config.appId}:${config.appSecret}`
  const cached = apis.get(key)
  if (cached) return signal ? new FeishuApi({ appId: cached.appId, appSecret: cached.appSecret }, signal) : cached
  const created = new FeishuApi({ appId: config.appId, appSecret: config.appSecret }, signal)
  apis.set(key, created)
  return created
}
