/** Normalizes a Jira webhook or Linear AgentSession payload into the project intake shape. */

export interface ExternalIntake {
  ref?: string
  title: string
  description: string
  url?: string
  repository?: string
}

const textOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('\n')
  if (!value || typeof value !== 'object') return ''
  const node = value as Record<string, unknown>
  // Atlassian Document Format: keep text, hard breaks and paragraph boundaries; ignore marks and layout wrappers.
  if (typeof node.text === 'string') return node.text
  if (node.type === 'hardBreak') return '\n'
  const children = textOf(node.content)
  return node.type === 'paragraph' || node.type === 'blockquote' ? `${children}\n` : children
}

const recordOf = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}

/** Accepts either the normalized panel body or a raw Jira/Linear webhook body. */
export function normalizeExternalIntake(source: 'jira' | 'linear', payload: unknown): ExternalIntake {
  const root = recordOf(payload)
  // Normalized shape first: a relay can send this directly without copying provider fields.
  if (typeof root.title === 'string' && typeof root.description === 'string') {
    return { title: root.title.trim().slice(0, 200), description: root.description.trim().slice(0, 4000),
      ...(typeof root.ref === 'string' && root.ref.trim() ? { ref: root.ref.trim().slice(0, 120) } : {}),
      ...(typeof root.url === 'string' && root.url.trim() ? { url: root.url.trim().slice(0, 500) } : {}),
      ...(typeof root.repository === 'string' && root.repository.trim() ? { repository: root.repository.trim().slice(0, 300) } : {}) }
  }
  if (source === 'jira') {
    const issue = recordOf(root.issue)
    const fields = recordOf(issue.fields ?? root.fields)
    const title = textOf(fields.summary ?? root.summary).trim()
    const description = textOf(fields.description ?? root.description).trim()
    const key = typeof issue.key === 'string' ? issue.key : typeof root.key === 'string' ? root.key : undefined
    const url = typeof root.url === 'string' && root.url ? root.url : typeof issue.self === 'string' ? issue.self : undefined
    if (!title) throw new Error('Jira 载荷里没有 issue.fields.summary')
    return { title: title.slice(0, 200), description: (description || title).slice(0, 4000),
      ...(key ? { ref: key.slice(0, 120) } : {}), ...(url ? { url: url.slice(0, 500) } : {}),
      ...(typeof root.repository === 'string' && root.repository.trim() ? { repository: root.repository.trim().slice(0, 300) } : {}) }
  }
  const data = recordOf(root.data)
  const issue = recordOf(data.issue ?? root.issue)
  const title = textOf(issue.title ?? root.title).trim()
  const description = textOf(issue.description ?? root.description).trim()
  const identifier = typeof issue.identifier === 'string' ? issue.identifier : undefined
  const url = typeof issue.url === 'string' ? issue.url : typeof root.url === 'string' ? root.url : undefined
  if (!title) throw new Error('Linear 载荷里没有 data.issue.title')
  return { title: title.slice(0, 200), description: (description || title).slice(0, 4000),
    ...(identifier ? { ref: identifier.slice(0, 120) } : {}), ...(url ? { url: url.slice(0, 500) } : {}),
    ...(typeof root.repository === 'string' && root.repository.trim() ? { repository: root.repository.trim().slice(0, 300) } : {}) }
}
