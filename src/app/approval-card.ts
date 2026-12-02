/** The chat card for one pending approval: the same content QQ, Telegram, Feishu, DingTalk and WeCom draw. */
import type { Approval } from './governance.ts'
import type { ChannelRef, OutboundCard, OutboundCardAction, OutboundMessage, Ticket } from '../core/index.ts'

/** Where the card points: the ticket's own conversation, when it still names one. */
export const approvalChannel = (ticket: Ticket | undefined): ChannelRef | undefined => ticket?.channels[0]

const SUBJECTS: Record<string, string> = {
  merge: '合并代码', publish: '发布上线', delete: '删除数据', spend: '花钱', external: '对外动作',
}

/** The one-line headline of an approval, so a chat list shows what is waiting before the card is opened. */
export function approvalTitle(approval: Approval, ticket: Ticket | undefined): string {
  const subject = approval.subject ? SUBJECTS[approval.subject] ?? approval.subject : '敏感操作'
  return `需要你确认 · ${subject}${ticket ? ` · ${ticket.title}` : ''}`
}

const clip = (text: string, max: number): string => text.length > max ? `${text.slice(0, max)}…` : text

/** The card body in markdown; channels that cannot draw markdown send it as plain text. */
export function approvalMarkdown(approval: Approval, ticket: Ticket | undefined): string {
  const lines = [`**${approval.id}**${ticket ? ` · ${ticket.id}` : ''}`, '', clip(approval.detail ?? approval.command, 900)]
  if (approval.kind === 'command' && approval.command) lines.push('', '**这条命令**', `\`${clip(approval.command.replace(/^[^:]+(?::|：)\s*/, ''), 700)}\``)
  if (approval.evidence) lines.push('', '**证据**', clip(approval.evidence, 900))
  if (approval.paths?.length) lines.push('', '**改动的文件**', approval.paths.slice(0, 8).map(path => `- ${path}`).join('\n'))
  if (approval.diff?.trim()) {
    const diff = approval.diff.trim().split('\n').slice(0, 24).join('\n')
    lines.push('', '**改动内容**', clip(diff, 1200))
    if (approval.diffTruncated || approval.diff.trim().split('\n').length > 24) lines.push('', '（改动太长，点「📄 完整改动」看全文，或在面板的审批页看）')
  }
  // QQ sends the screenshots as image messages right after the card; a channel that cannot take local images says how many there are.
  if (approval.screenshots?.length) {
    lines.push('', `🖼 另有 ${approval.screenshots.length} 张改动截图（${approval.screenshots.map(screen => screen.caption ?? screen.path.split(/[\\/]/).pop() ?? '截图').slice(0, 4).join('、')}），会跟在这张卡后面发；收不到就在面板的审批页看。`)
  }
  lines.push('', approval.expiresAt ? `⏰ 截止 ${approval.expiresAt}` : '⏰ 没有截止时间，一直等你的决定')
  const quorum = approval.requiredApprovals ?? 1
  if (quorum > 1) lines.push(`👥 需要 ${quorum} 位审批人，已有 ${(approval.approvals ?? []).length} 位同意`)
  return lines.join('\n')
}

/** The buttons every channel draws when it can, and the text command every channel accepts when it cannot. */
export const approvalActions = (approval: Approval): OutboundCardAction[] => [
  { label: '✅ 批准', data: `approve:${approval.id}`, style: 'primary' },
  { label: '❌ 拒绝', data: `deny:${approval.id}`, style: 'danger' },
]

export const approvalFooter = (approval: Approval): string =>
  `没有按钮就回复 /批准 ${approval.id} 同意，回复 /拒绝 ${approval.id} 理由 打回。`

/** Builds the card message the Outbox queues into the ticket's chat. */
export function approvalMessage(approval: Approval, ticket: Ticket | undefined, channel: ChannelRef): OutboundMessage {
  const card: OutboundCard = {
    title: approvalTitle(approval, ticket),
    markdown: approvalMarkdown(approval, ticket),
    actions: approvalActions(approval),
    ...(approval.screenshots?.length ? { images: approval.screenshots.slice(0, 4).map(screen => screen.path) } : {}),
    footer: approvalFooter(approval),
  }
  return {
    id: `approval-card:${approval.id}`,
    channel,
    kind: 'notice',
    ...(ticket ? { ticketId: ticket.id } : {}),
    text: `${card.title}\n\n${card.markdown}\n\n${card.footer}`,
    card,
  }
}
