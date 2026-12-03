import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ancestorsOf, APP_CONTAINER_PROFILE, INTERNET_CLIENT, LAUNCHER_SOURCE, loopbackExemptArgv, pageScratchDir, sandboxCompiler, sandboxLauncher, sandboxSidFile, sandboxedArgv }
  from '../src/infra/appcontainer.ts'
import { workspaceGrantScript } from '../src/infra/environment.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'appcontainer-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('AppContainer launcher', () => {
  it('wraps every worker command as the launcher followed by the original argv', () => {
    expect(sandboxedArgv('C:\\state\\dsh-worker-sandbox.exe', ['git', 'status', '--porcelain=1']))
      .toEqual(['C:\\state\\dsh-worker-sandbox.exe', 'git', 'status', '--porcelain=1'])
  })

  it('keeps the launcher inside the deployment state directory, so a deployment carries its own sandbox', () => {
    expect(sandboxLauncher('C:\\state')).toBe(join('C:\\state', 'worker-sandbox', 'dsh-worker-sandbox.exe'))
  })

  it('gives the container one writable directory, where fetch_page lands the response it then reads', () => {
    expect(pageScratchDir('C:\\state')).toBe(join('C:\\state', '.fetch-page'))
    // The state directory itself is read-only to the profile; only this directory gets Modify.
    const source = readFileSync(new URL('../src/infra/appcontainer.ts', import.meta.url), 'utf8')
    expect(source).toContain('pageScratchDir(stateDir)')
    expect(source).toContain('`*${sid}:(OI)(CI)(M)`')
  })

  it('writes the profile SID beside the launcher, because a worker start cannot ask AppModel for it', () => {
    expect(sandboxSidFile('C:\\state')).toBe(join('C:\\state', 'worker-sandbox', 'sid.txt'))
  })

  it('prefers the 64-bit compiler, falls back to the 32-bit one, and reports nothing when neither is installed', () => {
    const compiler = (framework: string): string => {
      const path = join(dir, 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe')
      mkdirSync(join(dir, 'Microsoft.NET', framework, 'v4.0.30319'), { recursive: true })
      writeFileSync(path, '')
      return path
    }
    expect(sandboxCompiler({ SystemRoot: dir })).toBeUndefined()
    const framework32 = compiler('Framework')
    expect(sandboxCompiler({ SystemRoot: dir })).toBe(framework32)
    const framework64 = compiler('Framework64')
    expect(sandboxCompiler({ SystemRoot: dir })).toBe(framework64)
    expect(sandboxCompiler({ windir: dir })).toBe(framework64)
  })

  it('exempts the profile from loopback, which is how a sandboxed worker still reaches the panel on 127.0.0.1', () => {
    expect(loopbackExemptArgv()).toEqual(['LoopbackExempt', '-a', `-n=${APP_CONTAINER_PROFILE}`])
  })

  it('names every directory between the state directory and the drive root, so each one can be granted traverse', () => {
    expect(ancestorsOf('C:\\Users\\Admin\\.dsh')).toEqual(['C:\\Users\\Admin', 'C:\\Users', 'C:\\'])
    expect(ancestorsOf('D:\\work\\state')).toEqual(['D:\\work', 'D:\\'])
    expect(ancestorsOf('C:\\state')).toEqual(['C:\\'])
  })
})

describe('launcher source', () => {
  it('carries the AppContainer profile, the internet-only capability, and the SID subcommand setup reads', () => {
    expect(APP_CONTAINER_PROFILE).toBe('dsh-superagent-worker')
    expect(INTERNET_CLIENT).toBe('S-1-15-3-1')
    expect(LAUNCHER_SOURCE).toContain('CreateAppContainerProfile')
    expect(LAUNCHER_SOURCE).toContain('DeriveAppContainerSidFromAppContainerName')
    expect(LAUNCHER_SOURCE).toContain('"--sid"')
    expect(LAUNCHER_SOURCE).toContain(`"${APP_CONTAINER_PROFILE}"`)
    // The capability list is what withholds loopback, the LAN and cloud metadata: an empty one grants everything.
    expect(LAUNCHER_SOURCE).toContain(`"${INTERNET_CLIENT}"`)
    expect(LAUNCHER_SOURCE).toContain('STARTF_USESTDHANDLES')
    expect(LAUNCHER_SOURCE).toContain('DuplicateHandle')
    expect(LAUNCHER_SOURCE).toContain('GetExitCodeProcess')
  })

  it('reads the profile SID from the file setup wrote, so an ordinary worker start never calls into AppModel', () => {
    // CreateAppContainerProfile answers E_ACCESSDENIED on every token without administrator rights, for a profile
    // that already exists as much as for a new one, and the SID it derives for a name that was never registered
    // makes CreateProcess block. Reading sid.txt is the only question a worker start can safely ask.
    expect(LAUNCHER_SOURCE).toContain('PreparedProfile')
    expect(LAUNCHER_SOURCE).toContain('sid.txt')
    expect(LAUNCHER_SOURCE).toContain('the AppContainer profile is not prepared next to this launcher')
    const registration = LAUNCHER_SOURCE.slice(LAUNCHER_SOURCE.indexOf('args[0] == "--sid"'), LAUNCHER_SOURCE.indexOf('int created = CreateAppContainerProfile'))
    expect(registration.length).toBeGreaterThan(0)
    expect(LAUNCHER_SOURCE.indexOf('CreateAppContainerProfile')).toBeLessThan(LAUNCHER_SOURCE.indexOf('int created'))
  })

  it('falls back to a direct start on a token that cannot create a container process, and says so', () => {
    expect(LAUNCHER_SOURCE).toContain('WindowsPrincipal')
    expect(LAUNCHER_SOURCE).toContain('runs outside the AppContainer')
    expect(LAUNCHER_SOURCE).toContain('if (elevated) flags |= EXTENDED_STARTUPINFO_PRESENT')
  })

  it('carries no backtick, which would end the template literal it is written in', () => {
    expect(LAUNCHER_SOURCE).not.toContain('`')
  })
})

describe('worktree grant', () => {
  it('names the AppContainer profile only when the sandbox is in use, and opens the tree to it for git', () => {
    const sid = 'S-1-4-100-200'
    expect(workspaceGrantScript('C:\\ticket', sid)).not.toContain('icacls (app container)')
    const script = workspaceGrantScript('C:\\ticket', sid, 'S-1-15-2-1234-5678-9')
    expect(script).toContain('& icacls $root /grant "*S-1-15-2-1234-5678-9:(OI)(CI)(M)" /T /C | Out-Null')
    expect(script).toContain('icacls (app container) failed')
  })
})
