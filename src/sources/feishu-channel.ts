/** Feishu outbound channel: posts threaded bot replies and constructs chat deep links. */
import { readFile } from 'node:fs/promises'
import type { OutboundCard, OutboundMessage } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { checkedImText } from '../infra/text.ts'
import { FeishuApi, FeishuApiError, feishuApi } from './feishu-api.ts'
/** Only the credentials matter to the outbound side; the Source passes its full configuration. */
interface FeishuSendConfig { cli?: string; appId?: string; appSecret?: string }
import type { SourceContext } from './host.ts'
import type { ChannelLink, ChannelLinks } from './kind.ts'
import { feishuTriggerId } from './feishu-trigger.ts'

/** Feishu or Lark AppLink that opens a chat; used when the message's own link was not delivered with the event. */
export const feishuChatLink = (brand: 'feishu' | 'lark', chatId: string): string =>
  `https://applink.${brand === 'lark' ? 'larksuite.com' : 'feishu.cn'}/client/chat/open?openChatId=${encodeURIComponent(chatId)}`
/**
 * True when Feishu permanently rejects a reply because the target message was recalled, withdrawn, or not found.
 * Only a Feishu response carrying one of these error codes means the target message is gone; timeouts or crashes do not.
 */
const gone = (error: unknown): boolean => {
  const code = error instanceof CliError || error instanceof FeishuApiError ? error.code : undefined
  if (code === undefined) return false
  return code === 230011 || /withdrawn/i.test(String((error as Error).message))
    || (Math.floor(code / 100) === 2300 && /not found/i.test(String((error as Error).message)))
}
/** A card as Feishu's `interactive` message JSON: a header, the body, the buttons, and the command line under it. */
export function feishuCard(card: OutboundCard): string {
  const actions = card.actions ?? []
  // The approval id behind a 批准/拒绝 button, so the card can carry a third button that draws the change picture.
  const approval = actions.map(action => /^(?:approve|deny):(ap-[A-Za-z0-9_-]+)$/.exec(action.data ?? '')?.[1]).find(Boolean)
  // Feishu draws at most three buttons well; a fourth would wrap under the body on a phone.
  const buttons = [
    ...actions.map(action => ({
      tag: 'button',
      text: { tag: 'plain_text', content: action.label },
      type: action.style === 'danger' ? 'danger' : 'primary',
      ...(action.data ? { value: { action: action.data } } : {}),
      ...(action.url ? { url: action.url, multi_url: { url: action.url, pc_url: action.url, android_url: action.url, ios_url: action.url } } : {}),
    })),
    // The third button sends `detail:ap-xxx` back over the card callback, the same way the approve/deny buttons decide.
    ...approval && actions.length < 3 ? [{
      tag: 'button',
      text: { tag: 'plain_text', content: '📄 完整改动' },
      type: 'default',
      value: { action: `detail:${approval}` },
    }] : [],
  ]
  return JSON.stringify({
    config: { wide_screen_mode: true },
    header: { template: 'orange', title: { tag: 'plain_text', content: card.title.slice(0, 100) } },
    elements: [
      { tag: 'div', text: { tag: 'lark_md', content: card.markdown } },
      ...(buttons.length ? [{ tag: 'action', actions: buttons }] : []),
      ...(card.footer ? [{ tag: 'note', elements: [{ tag: 'plain_text', content: card.footer }] }] : []),
    ],
  })
}

/** A notice as a card whose body is `lark_md`, so the markdown the CLI path rendered still renders over REST. */
export function feishuTextCard(text: string): string {
  return JSON.stringify({ config: { wide_screen_mode: true }, elements: [{ tag: 'div', text: { tag: 'lark_md', content: text } }] })
}

/** Sends one local picture into a chat as its own image message; the change picture is too tall for a card body. */
export async function sendFeishuPicture(api: FeishuApi, chatId: string, path: string, uuid: string, signal?: AbortSignal): Promise<void> {
  const name = path.split(/[\\/]/).pop() ?? 'change.png'
  const key = await api.uploadImage(await readFile(path), name, signal)
  await api.sendImage(chatId, key, uuid, signal)
}

/** Replies in the topic of the target message; Feishu keeps at most one reply per idempotency key (the outgoing message's `id`). */
export async function sendFeishu(host: Pick<SourceContext, 'commands'>, message: OutboundMessage,
  config?: FeishuSendConfig): Promise<'sent' | 'gone'> {
  const messageId = message.channel.address.messageId
  if (!messageId) throw new Error('Missing Feishu reply target')
  const api = feishuApi(config)
  // A card is one `interactive` message; a notice rides a one-element card so its markdown still renders.
  if (api) {
    const body = checkedImText(message.text)
    try {
      // An all-empty card body is refused by Feishu, so an empty notice still carries one blank character.
      await api.reply(messageId, 'interactive', message.card ? feishuCard(message.card) : feishuTextCard(body.trim() ? body : ' '), message.id)
    } catch (error) {
      if (gone(error)) return 'gone'
      throw error
    }
    // A card's screenshots follow it as image messages, the way DingTalk and QQ send them; one that cannot go never fails the card.
    const chatId = message.channel.address.chatId
    for (const [index, path] of (message.card?.images ?? []).slice(0, 4).entries()) {
      try { if (chatId) await sendFeishuPicture(api, chatId, path, `${message.id}:image:${index}`) } catch { /* the card already went */ }
    }
    return 'sent'
  }
  const reply = message.card
    ? ['im', '+messages-reply', '--message-id', messageId, '--content', feishuCard(message.card), '--msg-type', 'interactive',
      '--reply-in-thread', '--idempotency-key', message.id]
    : ['im', '+messages-reply', '--message-id', messageId, '--markdown', checkedImText(message.text), '--reply-in-thread',
      '--idempotency-key', message.id]
  try { await host.commands.lark(reply) }
  catch (error) {
    if (gone(error)) return 'gone'
    throw error
  }
  return 'sent'
}
/** Fallback chat link on the bot's brand; the message's own deep link on its Trigger is preferred when available. */
export const feishuLink = (address: Record<string, string>, links: ChannelLinks): ChannelLink => ({
  url: feishuChatLink(links.feishu?.brand ?? 'feishu', address.chatId ?? ''), label: { zh: '飞书消息', en: 'Feishu message' },
  ...address.messageId ? { triggerId: feishuTriggerId(address.messageId) } : {},
})
