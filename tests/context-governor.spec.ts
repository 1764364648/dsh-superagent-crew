import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session, SessionId, deriveEventMessage } from '@deepseek-ai/dsh-session'
import { createAssistantMessage, createSystemMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { DEFAULT_CONTEXT_POLICY, governContext, maskedToolText } from '../src/context/governor.ts'

const text = (value: string) => ({ type: 'text' as const, text: value })
const message = (id: string, role: string, content: unknown[], source: Record<string, unknown> = { kind: role }) =>
  ({ id, role, content, source }) as never

function fakeSession(events: { seq: number; type: string; data: unknown }[]) {
  const appended: { type: string; data: unknown; opts: unknown }[] = []
  return {
    id: 'test-session',
    surface: { nodes: events.map(event => event.seq) },
    eventAt: (seq: number) => events.find(event => event.seq === seq) as never,
    append: (type: string, data: unknown, opts: unknown) => {
      appended.push({ type, data, opts })
      return { seq: events.length + appended.length } as never
    },
    appended,
  } as never
}

describe('context governor', () => {
  it('keeps command identity, exit state and full-output path in a masked observation', () => {
    const output = 'x'.repeat(5000)
    const masked = maskedToolText(output, { tool: 'pwsh', callId: 'call-1', exitCode: 1 }, 5000,
      'D:/state/context/session/7-call-1.txt', 80, 40)
    expect(masked).toContain('call=pwsh')
    expect(masked).toContain('id=call-1')
    expect(masked).toContain('exit=1')
    expect(masked).toContain('chars=5000')
    expect(masked).toContain('full output: D:/state/context/session/7-call-1.txt')
    expect(masked).toContain('x'.repeat(80))
  })

  it('never duplicates head and tail when the output is short', () => {
    const masked = maskedToolText('short output', { tool: 'read' }, 12, '/tmp/o.txt', 8, 8)
    expect(masked).toContain('short output')
    expect(masked.split('short output').length - 1).toBe(1)
  })

  it('masks only observations older than ten turns', async () => {
    const events: { seq: number; type: string; data: unknown }[] = [
      { seq: 1, type: 'system/message', data: { message: message('s1', 'system', [text('old prompt '.repeat(100))]) } },
      { seq: 2, type: 'system/message', data: { message: message('s2', 'system', [text('current prompt')]) } },
      { seq: 5, type: 'tool/call', data: { message: message('tc', 'assistant', [{ type: 'tool-call', id: 'call-0' }],
        { kind: 'model', callId: 'call-0', name: 'pwsh' }) } },
    ]
    for (let index = 0; index < 12; index++) {
      events.push({ seq: 6 + index * 2, type: 'assistant/message', data: { message: message(`a${index}`, 'assistant',
        [{ type: 'reasoning', text: 'thinking '.repeat(50) }, text(`answer ${index}`)], { kind: 'model' }) } })
      events.push({ seq: 7 + index * 2, type: 'tool/result', data: { message: message(`r${index}`, 'tool',
        [text(`output ${index} `.repeat(800))], { kind: 'tool', callId: `call-${index}`, exitCode: 0 }) } })
    }
    const session = fakeSession(events)
    const result = await governContext(session, { ...DEFAULT_CONTEXT_POLICY, enabled: true, minToolChars: 4096 }, await mkdtemp(join(tmpdir(), 'gov-')))
    expect(result).toEqual({ tools: 2 })
    expect((session as never as { appended: { type: string }[] }).appended.filter(item => item.type === 'tool/result')).toHaveLength(2)
  })

  it('applies the same replacements through the real Session surface without violating append rules', async () => {
    const session = Session.create(SessionId('test-context-governor'))
    session.append('system/message', { message: createSystemMessage('old prompt '.repeat(20)) } as never, { surfaceOp: 'append' } as never)
    session.append('system/message', { message: createSystemMessage('current prompt') } as never, { surfaceOp: 'append' } as never)
    session.append('assistant/message', { message: createAssistantMessage({
      content: [{ type: 'tool-call', id: 'call-0' }] as never,
      source: { provider: 'deepseek-official', model: 'deepseek-flash' },
    }) } as never, { surfaceOp: 'append' } as never)
    for (let index = 0; index < 3; index++) {
      session.append('assistant/message', { message: createAssistantMessage({
        content: [{ type: 'reasoning', text: 'thinking '.repeat(40) }, text(`answer ${index}`)] as never,
        source: { provider: 'deepseek-official', model: 'deepseek-flash' },
      }) } as never, { surfaceOp: 'append' } as never)
      session.append('tool/result', { message: createToolResultMessage({ callId: 'call-0' as never,
        content: [text(`output ${index} `.repeat(800))], isError: false }) } as never, { surfaceOp: 'append' } as never)
    }
    const result = await governContext(session, { ...DEFAULT_CONTEXT_POLICY, enabled: true, keepToolTurns: 1, minToolChars: 4096 },
      await mkdtemp(join(tmpdir(), 'gov-real-')))
    expect(result).toEqual({ tools: 2 })
    expect(session.surface.nodes).toHaveLength(9)
    const surfaceText = session.surface.nodes.map(seq => session.eventAt(seq)).filter(event => event?.type === 'tool/result')
      .map(event => deriveEventMessage(event)?.content.map(block => block.type === 'text' ? block.text ?? '' : '').join(''))
      .join('\n')
    expect(surfaceText).toContain('tool result masked')
    expect(surfaceText).toContain('full output:')
    expect(surfaceText).not.toContain('output 0 '.repeat(300))
    const again = await governContext(session, { ...DEFAULT_CONTEXT_POLICY, enabled: true, keepToolTurns: 1, minToolChars: 4096 },
      await mkdtemp(join(tmpdir(), 'gov-real-')))
    expect(again).toEqual({ tools: 0 })
  })

  it('is opt-in and keeps ten observation turns when enabled', () => {
    expect(DEFAULT_CONTEXT_POLICY.enabled).toBe(false)
    expect(DEFAULT_CONTEXT_POLICY.keepToolTurns).toBe(10)
    expect(DEFAULT_CONTEXT_POLICY.minToolChars).toBe(4096)
  })
})





