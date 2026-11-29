/** Operator-run verification: a receipt binds the command's success to one request and one repository state. */
import { describe, expect, it } from 'vitest'
import { SettingsSchema } from '../src/policy.ts'
import type { Ticket } from '../src/core/index.ts'
import { Verification, verifyShell } from '../src/executor/verification.ts'

const ticket = { id: 't1', title: 'x', decisionId: 'd1', mandate: {}, channels: [], inputs: [], follows: [],
  assignments: [{ id: 'a1', state: 'running', createdAt: '2026-11-27T00:00:00Z' }], createdAt: '2026-11-27T00:00:00Z',
  updatedAt: '2026-11-27T00:00:00Z', origin: { triggerId: 'tr1', triggerIds: ['tr1'] },
  execution: { name: 'x', directory: '/w', assignment: 'do it' } } as unknown as Ticket

function host(verify: string, head = 'a'.repeat(40)) {
  let receipt: unknown
  const commands: string[][] = []
  const state = { head }
  const store = {
    settings: () => SettingsSchema.parse({ executor: { verify } }),
    tickets: { get: (id: string) => id === 't1' ? ticket : undefined },
    get: () => receipt, set: (_key: unknown, value: unknown) => { receipt = value }, delete: () => { receipt = undefined },
  }
  const run = async (argv: string[]) => {
    commands.push(argv)
    if (argv[0] === 'git' && argv[1] === 'rev-parse') return `${state.head}\n`
    if (argv[0] === 'git' && argv[1] === 'ls-files') return argv.includes('--deleted') ? '' : 'a.ts\0'
    if (argv[0] === 'git' && argv[1] === 'hash-object') return `${'b'.repeat(40)}\n`
    if (argv[0] === 'git') return ''
    return ''
  }
  return { state, commands, verification: new Verification({ store: store as never, run }),
    reset: () => { receipt = undefined } }
}

describe('verification', () => {
  it('is off with an empty command, and refuses without one', async () => {
    const { verification } = host('')
    expect(verification.enabled).toBe(false)
    expect(await verification.ready('t1', AbortSignal.timeout(1_000))).toBeUndefined()
    await expect(verification.run('t1', AbortSignal.timeout(1_000))).rejects.toThrow('No operator verification command is configured')
  })
  it('runs the operator command in the worker shell and records a receipt that a ready report then finds', async () => {
    const { verification, commands } = host('pnpm test')
    const result = await verification.run('t1', AbortSignal.timeout(5_000))
    expect(result.verified).toBe(true)
    const called = commands.filter(argv => argv[0] !== 'git')
    expect(called.at(-1)?.[0]).toBe(verifyShell().argv[0])
    expect(called.at(-1)?.at(-1)).toBe('pnpm test')
    expect(await verification.ready('t1', AbortSignal.timeout(5_000))).toBeTypeOf('function')
  })
  it('refuses a ready report once the code moved after the check, and a commit whose receipt was replaced', async () => {
    const { verification, state, reset } = host('pnpm test')
    await verification.run('t1', AbortSignal.timeout(5_000))
    state.head = 'c'.repeat(40)
    await expect(verification.ready('t1', AbortSignal.timeout(5_000))).rejects.toThrow('Run orchestrator_verify successfully')
    state.head = 'a'.repeat(40)
    const commit = await verification.ready('t1', AbortSignal.timeout(5_000))
    reset()
    expect(() => commit!()).toThrow('Verification changed before the ready report was committed')
  })
  it('refuses a forbidden command, and a workspace whose files exceed the snapshot limit', async () => {
    const forbidden = host('git push')
    await expect(forbidden.verification.run('t1', AbortSignal.timeout(5_000))).rejects.toThrow(/push|pull request/)
    const many = new Verification({ store: { settings: () => SettingsSchema.parse({ executor: { verify: 'true' } }),
      tickets: { get: () => ticket }, get: () => undefined, set: () => {}, delete: () => {} } as never,
    run: async (argv: string[]) => argv[1] === 'rev-parse' ? 'a'.repeat(40) + '\n'
      : argv[1] === 'ls-files' ? (argv.includes('--deleted') ? '' : Array.from({ length: 10_001 }, (_, index) => `f${index}.ts`).join('\0'))
      : '' })
    await expect(many.run('t1', AbortSignal.timeout(5_000))).rejects.toThrow('10000 files')
  })
})
