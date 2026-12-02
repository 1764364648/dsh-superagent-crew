/**
 * The chat side of approvals: the `/批准 ap-xxx` command every channel accepts, the button payloads QQ and Telegram send
 * back, and the small amount of formatting each channel can draw.
 */
import type { OutboundCard } from '../core/index.ts'
import type { SourceContext } from './host.ts'

/** What one message asks for: approve, deny (with the reason the denial needs), list what is waiting, or show one approval in full. */
export interface ApprovalCommand { action: 'approve' | 'deny' | 'list' | 'detail'; id?: string; note?: string }

const APPROVE = /^[\/／]?(?:批准|通过|同意|approve|accept)\s*(ap-[A-Za-z0-9-]{1,40})?\s*(.*)$/is
const DENY = /^[\/／]?(?:拒绝|打回|驳回|deny|reject)\s*(ap-[A-Za-z0-9-]{1,40})\s*(.*)$/is
const LIST = /^[\/／]?(?:待审批|审批|审批列表|pending|approvals?)$/i
const DETAIL = /^[\/／]?(?:详情|改动|diff|detail)\s*(ap-[A-Za-z0-9-]{1,40})?$/is

/**
 * Reads the command a person typed. A bare `/批准` with no id is treated as "approve the only pending one" further down,
 * because on a phone nobody types the id when a single card is open.
 */
export function parseApprovalCommand(text: string): ApprovalCommand | undefined {
  const clean = text.trim()
  if (!clean) return undefined
  if (LIST.test(clean)) return { action: 'list' }
  const detail = DETAIL.exec(clean)
  if (detail) return { action: 'detail', ...(detail[1] ? { id: detail[1] } : {}) }
  const deny = DENY.exec(clean)
  if (deny?.[1]) return { action: 'deny', id: deny[1], note: (deny[2] ?? '').trim() || undefined }
  const approve = APPROVE.exec(clean)
  if (approve) {
    // A bare word, a slash command, or a word with an id is a command; a sentence that merely starts with 同意 is not.
    const bare = /^(?:批准|通过|同意|approve|accept)$/i.test(clean)
    if (!bare && !clean.startsWith('/') && !clean.startsWith('／') && !approve[1]) return undefined
    return { action: 'approve', ...approve[1] ? { id: approve[1] } : {}, ...(approve[2] ?? '').trim() ? { note: (approve[2] ?? '').trim() } : {} }
  }
  return undefined
}

/** Reads a button payload such as `approve:ap-1a2b` back into a decision. */
export function parseApprovalButton(data: string): { action: 'approve' | 'deny'; id: string } | undefined {
  const match = /^(approve|deny):(ap-[A-Za-z0-9-]{1,40})$/.exec(data.trim())
  if (!match?.[1] || !match[2]) return undefined
  return { action: match[1] === 'approve' ? 'approve' : 'deny', id: match[2] }
}

const short = (text: string, max: number): string => text.length > max ? `${text.slice(0, max)}…` : text

/** The reply a person gets after a command or a button, written for a chat rather than for a log. */
export function runApprovalCommand(ctx: Pick<SourceContext, 'approvals'>, actor: string, command: ApprovalCommand): string {
  if (command.action === 'list') {
    const pending = ctx.approvals.pending()
    if (!pending.length) return '现在没有等你审批的东西。'
    return ['等你审批：', ...pending.slice(0, 8).map(item =>
      `· ${item.id} · ${item.subject} · ${item.ticket}\n  ${short(item.detail.replace(/\s+/g, ' '), 120)}`)].join('\n')
  }
  if (command.action === 'detail') {
    const pending = ctx.approvals.pending()
    const id = command.id ?? (pending.length === 1 ? pending[0]!.id : undefined)
    if (!id) {
      return pending.length
        ? `有 ${pending.length} 个待审批，命令里要带上编号，例如 /详情 ${pending[0]!.id}`
        : '现在没有等你审批的东西。'
    }
    const found = ctx.approvals.detail(id)
    if (!found) return `⚠️ 找不到 ${id}，可能已经处理过了。`
    const lines = [`### 📄 ${found.id} · ${found.subject} · ${found.state === 'pending' ? '待审批' : found.state}`]
    if (found.detail) lines.push('', found.detail)
    if (found.command) lines.push('', '**这条命令**', '```', found.command, '```')
    if (found.evidence) lines.push('', '**证据**', found.evidence)
    if (found.paths?.length) lines.push('', '**改动的文件**', ...found.paths.slice(0, 8).map(path => `- ${path}`))
    if (found.diff?.trim()) {
      lines.push('', '**改动内容**', '```diff', ...found.diff.trim().split('\n').slice(0, 60), '```')
      if (found.diffTruncated || found.diff.trim().split('\n').length > 60) lines.push('', '（改动太长，完整内容在面板的审批页）')
    }
    if (found.screenshots?.length) {
      lines.push('', '**改动截图**', ...found.screenshots.slice(0, 8).map((screen, index) => `${index + 1}. ${screen.caption ?? ''} ${screen.path}`.trim()))
    }
    lines.push('', `回复 /批准 ${found.id} 同意，回复 /拒绝 ${found.id} 理由 打回。`)
    return lines.join('\n')
  }
  let id = command.id
  if (!id) {
    const pending = ctx.approvals.pending()
    if (pending.length !== 1) return pending.length
      ? `有 ${pending.length} 个待审批，命令里要带上编号，例如 /批准 ${pending[0]!.id}`
      : '现在没有等你审批的东西。'
    id = pending[0]!.id
  }
  const result = ctx.approvals.decide(id, command.action === 'approve' ? 'approved' : 'denied', actor, command.note)
  if (!result.ok) return `⚠️ ${id}：${result.reason}`
  if (result.state === 'approved') return command.action === 'approve'
    ? `✅ 已批准 ${id}（${result.by}）。单元会继续把它做下去。`
    : `✅ 已批准 ${id}（${result.by}）。`
  if (result.state === 'denied') return `❌ 已拒绝 ${id}（${result.by}），会按你写的理由返工。`
  return `已记下你这一票，${id} 还需要其他审批人同意。`
}

/** A card as the markdown a chat can draw when it has no native card: title, body, and the commands as the last line. */
export function cardMarkdown(card: OutboundCard): string {
  return [`### ${card.title}`, '', card.markdown, '', card.footer ?? ''].join('\n').trim()
}

/** The plain-text version of a card, for channels that take text only. */
export function cardText(card: OutboundCard, fallback: string): string {
  const body = cardMarkdown(card)
  return body.length ? body : fallback
}
