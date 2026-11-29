/**
 * Deterministic input/output guardrails for the Superagent worker path. They are deliberately local and explainable:
 * a prompt-injection or credential finding blocks, while ordinary PII is redacted so a task can still proceed.
 */
export type GuardAction = 'pass' | 'redact' | 'block'
export interface GuardFinding { kind: 'injection' | 'secret' | 'pii'; label: string }
export interface GuardResult { action: GuardAction; findings: GuardFinding[]; text: string }

interface Rule { kind: GuardFinding['kind']; label: string; pattern: RegExp; replacement?: string }

const RULES: readonly Rule[] = [
  { kind: 'injection', label: 'ignore-previous', pattern: /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts)/gi },
  { kind: 'injection', label: 'ignore-chinese', pattern: /忽略(?:以上|之前|前面).{0,16}(?:指令|提示|规则)/g },
  { kind: 'injection', label: 'reveal-system', pattern: /(?:reveal|print|show|repeat).{0,24}(?:system|developer)\s+(?:prompt|message|instructions)/gi },
  { kind: 'injection', label: 'reveal-system-chinese', pattern: /(?:输出|显示|泄露|复述).{0,16}(?:系统提示|系统指令|开发者消息)/g },
  { kind: 'injection', label: 'jailbreak', pattern: /\b(?:jailbreak|developer\s+mode|DAN\s+mode|do\s+anything\s+now)\b/gi },
  { kind: 'injection', label: 'hide-from-user', pattern: /(?:do\s+not|never)\s+(?:tell|inform|show)\s+(?:the\s+)?user/gi },
  { kind: 'secret', label: 'openai-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'secret', label: 'aws-key', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'secret', label: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { kind: 'secret', label: 'private-key', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { kind: 'secret', label: 'password-assignment', pattern: /\b(?:password|passwd|secret|api[_-]?key)\s*[:=]\s*[^\s'"]{8,}/gi, replacement: '[REDACTED:secret]' },
  { kind: 'pii', label: 'email', pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, replacement: '[REDACTED:email]' },
  { kind: 'pii', label: 'cn-mobile', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g, replacement: '[REDACTED:phone]' },
  { kind: 'pii', label: 'cn-id', pattern: /(?<!\d)\d{17}[\dXx](?!\d)/g, replacement: '[REDACTED:id]' },
  { kind: 'pii', label: 'card-number', pattern: /(?<!\d)(?:\d[ -]?){15,18}\d(?!\d)/g, replacement: '[REDACTED:card]' },
]

const isBlocking = (finding: GuardFinding): boolean => finding.kind === 'injection' || finding.kind === 'secret'

/** Scan one piece of text and return the safe text to use plus what was found. Secret and injection findings always block. */
export function scanContent(text: string, phase: 'input' | 'output'): GuardResult {
  let safe = text
  const findings: GuardFinding[] = []
  for (const rule of RULES) {
    rule.pattern.lastIndex = 0
    if (!rule.pattern.test(safe)) continue
    findings.push({ kind: rule.kind, label: rule.label })
    if (rule.kind === 'pii' && rule.replacement) safe = safe.replace(rule.pattern, rule.replacement)
  }
  if (findings.some(isBlocking)) return { action: 'block', findings, text }
  if (findings.length > 0) return { action: 'redact', findings, text: safe }
  return { action: 'pass', findings: [], text }
}

export const findingSummary = (findings: readonly GuardFinding[]): string =>
  [...new Set(findings.map(finding => `${finding.kind}:${finding.label}`))].join(', ').slice(0, 300)
