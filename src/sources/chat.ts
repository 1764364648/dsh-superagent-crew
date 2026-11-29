/** The virtual `chat` Source: a chief-of-staff chat dispatching work inside the same process, with no inbox files or network. */
import { z } from 'zod'
import type { SourceKind } from './kind.ts'

export const CHAT_SOURCE = 'chat'

/**
 * This kind produces no Trigger on its own: `Runtime.dispatchChatTask` writes one directly and hands it to the Engine.
 * It exists so the Policy can name the sender and so the Trigger's Thread scope resolves.
 */
export const chatKind: SourceKind = {
  kind: CHAT_SOURCE,
  title: { zh: '主对话', en: 'Chat' },
  description: {
    zh: '普通 DSH 对话开启总管模式后派出的工单。没有收件目录，也不连接外部服务；派单由对话工具直接交给引擎。',
    en: 'Tasks dispatched by an ordinary DSH chat in chief-of-staff mode. No inbox directory and no external service: the chat tool hands the Trigger straight to the Engine.',
  },
  schema: z.object({}).strict(),
  fields: [],
  health: [],
  policy: {
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().trim().min(1), name: z.string().trim().max(100).optional() }).strict())
        .refine(entries => new Set(entries.map(entry => entry.id)).size === entries.length, 'Duplicate ids')
        .default([{ id: 'chat' }]),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: '能发起工作的对话', en: 'Chats whose dispatch may start work' },
        hint: { zh: '派单的发送者固定为 chat；列在这里才允许它发起工作。', en: 'Dispatched tasks carry the fixed sender id chat; they may originate work only when listed here.' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'id', en: 'id' } }, { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '对话里的派单是明确的请求，直接由工具交给引擎。', en: 'A dispatch in a chat is an explicit request handed to the Engine by the tool.' },
  },
}
