/**
 * Export a recorded blind review to a GitHub pull request.
 *
 * Inline comments are attempted only for findings with a line number; GitHub rejects a line outside the diff, so a
 * failure is skipped and the summary comment still carries every finding. Posting is an explicit panel action, never
 * an automatic side effect of recording a review.
 */
import type { ReviewFinding, ReviewRun } from './verification.ts'
import { defaultGhRunner, type GhRunner } from './github-pr.ts'

export interface ReviewCommentInput {
  repository: string
  number: number
  headSha?: string
  title: string
  run: ReviewRun
  /** Defaults to the authenticated gh CLI. */
  runGh?: GhRunner
}

const severityLabel: Record<ReviewFinding['severity'], string> = { critical: 'P0 critical', major: 'P1 major', minor: 'P2 minor' }

const findingLine = (finding: ReviewFinding): string => {
  const confidence = finding.confidence !== undefined ? ` · confidence ${finding.confidence}` : ''
  const ignored = finding.ignored ? ` · 已标记非阻塞（${finding.ignoreReason ?? 'known non-issue'}）` : ''
  return `**[${severityLabel[finding.severity]}]** \`${finding.file}${finding.line ? `:${finding.line}` : ''}\`\n\n`
    + `${finding.issue}\n\n证据：${finding.evidence}${confidence}${ignored}`
    + `${finding.suggestion ? `\n\n建议：${finding.suggestion}` : ''}`
    + `${finding.rule ? `\n\n规则：${finding.rule}` : ''}`
}

/** One pull-request comment body; kept deterministic so a retry does not produce a different audit artifact. */
export function reviewCommentBody(title: string, run: ReviewRun): string {
  const blocking = run.findings.filter(finding => !finding.ignored && !finding.resolved
    && (finding.severity === 'critical' || finding.severity === 'major'))
  const ignored = run.findings.filter(finding => finding.ignored)
  return [
    `## DSH 盲审 · 第 ${run.pass} 遍 · ${run.checklist}`,
    `项目：${title}`,
    `结论：${run.status === 'passed' ? '通过' : '未通过'} · 覆盖：${run.coverage === 'complete' ? '完整' : '不完整'}`
      + `${run.model ? ` · reviewer ${run.model.provider}/${run.model.model}` : ''}`,
    run.summary,
    blocking.length
      ? `### 阻塞发现（${blocking.length}）\n${blocking.map(finding => `- ${findingLine(finding)}`).join('\n\n')}`
      : '### 阻塞发现\n无。',
    ignored.length
      ? `### 已确认的非问题（${ignored.length}，不阻塞）\n${ignored.map(finding => `- ${findingLine(finding)}`).join('\n\n')}`
      : '',
    '_这是 AI 审查证据，不是门禁批准；人工仍需签字。_',
  ].filter(Boolean).join('\n\n')
}

/**
 * Post a summary comment and attempt one inline comment per finding. Inline failures are reported, not fatal: a line
 * that GitHub cannot anchor (because it is outside the diff) must not hide the rest of the review.
 */
export async function postGitHubReviewComments(input: ReviewCommentInput): Promise<{ summary: boolean; inline: number; errors: string[] }> {
  const runGh = input.runGh ?? defaultGhRunner
  const errors: string[] = []
  let inline = 0
  if (!input.headSha) errors.push('inline skipped: pull request has no head SHA')
  for (const finding of input.headSha ? input.run.findings : []) {
    if (!finding.line || finding.ignored || finding.resolved) continue
    if (finding.severity !== 'critical' && finding.severity !== 'major') continue
    try {
      await runGh(['api', '--method', 'POST', `repos/${input.repository}/pulls/${input.number}/comments`,
        '-f', `body=${findingLine(finding)}`, '-f', `path=${finding.file}`, '-F', `line=${finding.line}`,
        '-f', 'side=RIGHT', ...(input.headSha ? ['-f', `commit_id=${input.headSha}`] : [])])
      inline++
    } catch (error) {
      errors.push(`${finding.file}${finding.line ? `:${finding.line}` : ''}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  let summary = false
  try {
    await runGh(['pr', 'comment', String(input.number), '--repo', input.repository, '--body', reviewCommentBody(input.title, input.run)])
    summary = true
  } catch (error) {
    errors.push(`summary: ${error instanceof Error ? error.message : String(error)}`)
  }
  return { summary, inline, errors }
}
