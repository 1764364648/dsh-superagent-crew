import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Config, machineOf, resolveDeployment, type Machine } from '../src/deployment.ts'
import type { Follow } from '../src/core/index.ts'
import { githubChannel, githubThread } from '../src/sources/github-trigger.ts'
import { pullRefsOf, repositoryOfThread, repositoryOfUrl } from '../src/sources/github-pull.ts'
import { githubLink } from '../src/sources/github-channel.ts'

let dir = ''
const machine = (): Machine => {
  dir = mkdtempSync(join(tmpdir(), 'github-account-'))
  return machineOf(Config({ stateDir: dir }))
}
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

describe('account-level GitHub binding', () => {
  it('resolves the signed-in account while leaving the default repository empty', async () => {
    const probes: string[][] = []
    const deployment = await resolveDeployment(machine(), { repository: '', cli: process.execPath }, async argv => {
      probes.push(argv)
      return '{"login":"agent-bot","id":7}\n'
    }, process.env.PATH ?? '')
    expect(deployment.repository).toBe('')
    expect(deployment.github).toMatchObject({ login: 'agent-bot', noreply: '7+agent-bot@users.noreply.github.com' })
    expect(probes).toEqual([[process.execPath, 'api', 'user']])
  })

  it('still requires a CLI when a default repository is named', async () => {
    await expect(resolveDeployment(machine(), { repository: 'acme/widgets', cli: '' }, async () => ''))
      .rejects.toMatchObject({ code: 'agentCliUnset' })
  })

  it('keeps a repository-less deployment local when no CLI is configured', async () => {
    const deployment = await resolveDeployment(machine(), { repository: '', cli: '' }, async () => '')
    expect(deployment).toMatchObject({ repository: '', github: { cli: '', login: '' } })
  })
})

describe('account-wide GitHub threads and PRs', () => {
  it('keeps the default repository on legacy Thread keys and scopes every other repository', () => {
    expect(githubThread('acme/widgets', 7, 'acme/widgets')).toBe('github:7')
    expect(githubThread('other/repo', 7, 'acme/widgets')).toBe('github:other/repo#7')
    expect(githubThread('other/repo', 7)).toBe('github:other/repo#7')
    expect(repositoryOfThread('github:other/repo#7')).toBe('other/repo')
    expect(repositoryOfThread('github:7')).toBeUndefined()
    // A legacy Thread without a repository in its key still names one in the URL it stored.
    expect(repositoryOfUrl('https://github.com/1764364648/loglens/pull/2')).toBe('1764364648/loglens')
    expect(repositoryOfUrl('https://api.github.com/repos/acme/widgets/issues/7')).toBe('acme/widgets')
    expect(repositoryOfUrl('not a url')).toBeUndefined()
  })

  it('addresses a reply to the repository the notification came from', () => {
    const channel = githubChannel(7, 'https://github.com/other/repo/pull/7', 'other/repo', 'acme/widgets')
    expect(channel.thread).toBe('github:other/repo#7')
    expect(channel.address).toEqual({ number: '7', repository: 'other/repo', url: 'https://github.com/other/repo/pull/7' })
    expect(githubChannel(7, undefined, 'acme/widgets', 'acme/widgets').thread).toBe('github:7')
    // A legacy address without a repository field still links the PR its URL names.
    expect(githubLink({ number: '2', url: 'https://github.com/1764364648/loglens/pull/2' }, {}).url)
      .toBe('https://github.com/1764364648/loglens/pull/2')
  })

  it('distinguishes the same PR number followed in two repositories', () => {
    const follows: Follow[] = [
      { thread: 'github:acme/widgets#7', own: true },
      { thread: 'github:other/repo#7', own: false, closed: { at: '2026-12-01T00:00:00Z', outcome: 'merged' } },
      { thread: 'github:7', own: false },
    ]
    expect(pullRefsOf({ follows }, true)).toEqual([
      { repository: 'acme/widgets', number: 7 },
      { repository: undefined, number: 7 },
    ])
    expect(pullRefsOf({ follows })).toEqual([
      { repository: 'acme/widgets', number: 7 },
      { repository: 'other/repo', number: 7 },
      { repository: undefined, number: 7 },
    ])
  })
})
