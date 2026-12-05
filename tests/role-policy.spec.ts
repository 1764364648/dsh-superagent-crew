import { describe, expect, it } from 'vitest'
import { rolePolicyReason } from '../src/app/role-policy.ts'
import { sensitiveCategory } from '../src/app/governance.ts'
import { ROLE_LIBRARY } from '../src/app/projects.ts'

const profile = (permissions: Record<string, unknown>) => ({ roleProfile: { permissions } })

describe('role policy', () => {
  it('keeps writes inside the role path whitelist', () => {
    const p = profile({ allowPaths: ['docs/**', '.tmp/**'] })
    expect(rolePolicyReason(p, 'write', { path: 'docs/plan.md' })).toBeUndefined()
    expect(rolePolicyReason(p, 'edit', { file_path: 'D:/repo/docs/plan.md' })).toBeUndefined()
    expect(rolePolicyReason(p, 'write', { path: 'src/main.ts' })).toContain('outside')
    expect(rolePolicyReason(p, 'write', { path: 'docs/../../.env' })).toContain('traversal')
    expect(rolePolicyReason(p, 'write', {})).toContain('needs a path')
  })

  it('treats an empty path list as a deny, not a missing value', () => {
    expect(rolePolicyReason(profile({ allowPaths: [] }), 'write', { path: 'docs/a.md' })).toContain('may not write')
  })

  it('allows only whitelisted shell programs, including chained segments', () => {
    const p = profile({ allowCommands: ['pnpm', 'git', 'cd'] })
    expect(rolePolicyReason(p, 'bash', { command: 'pnpm test' })).toBeUndefined()
    expect(rolePolicyReason(p, 'bash', { command: 'cd D:/repo && pnpm test' })).toBeUndefined()
    expect(rolePolicyReason(p, 'bash', { command: 'rm -rf build' })).toContain('not in')
    expect(rolePolicyReason(p, 'bash', { command: 'pnpm test && rm -rf build' })).toContain('rm')
    expect(rolePolicyReason(p, 'bash', { command: 'bash -c "rm -rf build"' })).toContain('bash')
    expect(rolePolicyReason(p, 'bash', { command: 'echo $(rm -rf build)' })).toContain('substitution')
    expect(rolePolicyReason(p, 'bash', { command: 'pnpm test > out.log' })).toContain('redirection')
  })

  it('holds a real recursive delete for approval but lets a recursive listing run', () => {
    expect(sensitiveCategory('pwsh', { command: 'Get-ChildItem -Force D:/repos/prize-wheel -Recurse | Out-String -Width 200' }))
      .toBeUndefined()
    expect(sensitiveCategory('pwsh', { command: 'Remove-Item -Recurse -Force .tmp' })?.category).toBe('destructive')
    expect(sensitiveCategory('pwsh', { command: 'Get-ChildItem .tmp | Remove-Item -Recurse -Force' })?.category).toBe('destructive')
  })

  it('reads operators only outside quotes and leaves literals and typed expressions alone', () => {
    const p = profile({ allowCommands: ['node', 'git', 'if', 'foreach', 'write-output'] })
    // A payload that mentions an arrow, a comparison or an ampersand runs nothing.
    expect(rolePolicyReason(p, 'bash', { command: `node -e "const f = a => b > c && d"` })).toBeUndefined()
    expect(rolePolicyReason(p, 'bash', { command: `write-output 'a > b & c'` })).toBeUndefined()
    // A real redirect outside quotes is still refused, and so is a real background operator.
    expect(rolePolicyReason(p, 'bash', { command: 'node build.mjs > out.txt' })).toContain('redirection')
    expect(rolePolicyReason(p, 'bash', { command: 'node build.mjs & node watch.mjs' })).toContain('background')
    // PowerShell literals and .NET calls name no program, so they must not be judged as one.
    expect(rolePolicyReason(p, 'bash', { command: `$s = [string]::Join(',', @('a','b')); write-output $s` })).toBeUndefined()
    expect(rolePolicyReason(p, 'bash', { command: `foreach ($k in @{a=1}.Keys) { write-output $k }` })).toBeUndefined()
  })

  it('refuses destructive git and container commands even when the program is whitelisted', () => {
    const p = profile({ allowCommands: ['git', 'docker', 'kubectl', 'npm'] })
    expect(rolePolicyReason(p, 'bash', { command: 'git reset --hard HEAD~1' })).toContain('destructive')
    expect(rolePolicyReason(p, 'bash', { command: 'git push origin main' })).toContain('dispatcher')
    expect(rolePolicyReason(p, 'bash', { command: 'docker system prune -af' })).toContain('destructive')
    expect(rolePolicyReason(p, 'bash', { command: 'kubectl delete pod web' })).toContain('destructive')
    expect(rolePolicyReason(p, 'bash', { command: 'npm publish' })).toContain('publishing')
  })

  it('limits web_fetch to the role domain whitelist', () => {
    const p = profile({ allowDomains: ['docs.github.com', '*.github.com', 'raw.githubusercontent.com'] })
    expect(rolePolicyReason(p, 'web_fetch', { url: 'https://docs.github.com/en' })).toBeUndefined()
    expect(rolePolicyReason(p, 'web_fetch', { url: 'https://raw.githubusercontent.com/a/b' })).toBeUndefined()
    expect(rolePolicyReason(p, 'web_fetch', { url: 'https://example.com/a' })).toContain('not in')
    expect(rolePolicyReason(p, 'web_fetch', { url: 'not-a-url' })).toContain('valid absolute URL')
    expect(rolePolicyReason(profile({ allowDomains: ['*'] }), 'web_fetch', { url: 'https://example.com/a' })).toBeUndefined()
  })

  it('refuses a browser start for every role but the UI operator, by name and by path', () => {
    const p = profile({ allowCommands: ['node', 'pnpm', 'google-chrome', 'chromium'] })
    expect(rolePolicyReason(p, 'bash', { command: 'google-chrome --headless --print-to-pdf=x.pdf https://example.com' }))
      .toContain('only the UI operator')
    expect(rolePolicyReason(p, 'bash', { command: 'chromium --version' })).toContain('only the UI operator')
    expect(rolePolicyReason(p, 'bash', { command: '/opt/google/chrome/chrome --headless' })).toContain('only the UI operator')
    expect(rolePolicyReason(p, 'bash', { command: 'npx playwright screenshot https://example.com x.png' })).toContain('only the UI operator')
    expect(rolePolicyReason(p, 'pwsh', { command: '& "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"' }))
      .toContain('only the UI operator')
    // A driver loaded as a module is a start too, and so is the CLI under a version tag.
    expect(rolePolicyReason(p, 'bash', { command: 'node -e "require(\'playwright\').chromium.launch()"' })).toContain('only the UI operator')
    expect(rolePolicyReason(p, 'bash', { command: 'npx playwright@1.40.0 test' })).toContain('only the UI operator')
    // Nothing else is tarred by the browser rule.
    expect(rolePolicyReason(p, 'bash', { command: 'node check.mjs' })).toBeUndefined()
  })

  it('lets the UI operator start the browser it is hired to drive, and under its whitelist only', () => {
    const qa = profile({ allowCommands: ['node', 'pnpm', 'npx', 'playwright'] })
    // By roster id and by the display name a Waker persists: both are the same seat.
    expect(rolePolicyReason(qa, 'bash', { command: 'npx playwright test' }, 'ui-operator')).toBeUndefined()
    expect(rolePolicyReason(qa, 'bash', { command: 'npx playwright test' }, 'UI 操作者')).toBeUndefined()
    expect(rolePolicyReason(qa, 'bash', { command: 'playwright test --project=chrome' }, 'UI 操作者/负责人')).toBeUndefined()
    // A browser is a capability of the role, not a free program: a browser the whitelist omits is still refused.
    expect(rolePolicyReason(profile({ allowCommands: ['playwright'] }), 'bash', { command: 'google-chrome --headless' }, 'UI 操作者'))
      .toContain("not in this role's command whitelist")
    // The other roles stay refused even with the same whitelist, and a designer is not the operator.
    expect(rolePolicyReason(profile({ allowCommands: ['playwright'] }), 'bash', { command: 'npx playwright test' }, '前端工程师'))
      .toContain('only the UI operator')
    expect(rolePolicyReason(qa, 'bash', { command: 'chromium --version' }, 'UI/UX 设计师')).toContain('only the UI operator')
    // An unnamed seat is never the operator.
    expect(rolePolicyReason(qa, 'bash', { command: 'npx playwright test' })).toContain('only the UI operator')
    // The operator may load the driver as a module, which is the same capability without the CLI.
    expect(rolePolicyReason(qa, 'bash', { command: 'node -e "require(\'playwright\').chromium.launch()"' }, 'UI 操作者')).toBeUndefined()
  })

  it('refuses a fetch of the machine or its private network even when the whitelist is a wildcard', () => {
    const wildcard = profile({ allowDomains: ['*'] })
    expect(rolePolicyReason(wildcard, 'web_fetch', { url: 'http://127.0.0.1:3082/orchestrator/api/state' })).toContain('loopback')
    expect(rolePolicyReason(wildcard, 'web_fetch', { url: 'http://[::1]:3082/' })).toContain('loopback')
    expect(rolePolicyReason(wildcard, 'web_fetch', { url: 'http://169.254.169.254/latest/meta-data' })).toContain('link-local')
    expect(rolePolicyReason(wildcard, 'web_fetch', { url: 'http://10.1.2.3/admin' })).toContain('private')
    expect(rolePolicyReason(profile({ allowCommands: ['curl'] }), 'bash', { command: 'curl http://127.0.0.1:3082/x' }))
      .toContain('loopback')
  })

  it('leaves legacy profiles without policy fields unchanged', () => {
    expect(rolePolicyReason(profile({}), 'write', { path: 'anything' })).toBeUndefined()
    expect(rolePolicyReason(profile({}), 'bash', { command: 'rm -rf /' })).toBeUndefined()
  })

  it('lets a Windows worker use read-only PowerShell cmdlets and pipelines', () => {
    // Windows tickets run pwsh: the Unix aliases are not what the executor launches, and every pipeline segment is
    // checked separately, so a real worker could not even list a directory before these were whitelisted.
    const w = { roleProfile: { permissions: ROLE_LIBRARY.debugger.profile.permissions } }
    expect(rolePolicyReason(w, 'pwsh', { command: 'Get-ChildItem -Force | Select-Object Name' })).toBeUndefined()
    expect(rolePolicyReason(w, 'pwsh', { command: 'Get-Content invoice.mjs | Select-String taxOf' })).toBeUndefined()
    expect(rolePolicyReason(w, 'pwsh', { command: 'node check.mjs' })).toBeUndefined()
    expect(rolePolicyReason(w, 'pwsh', { command: 'Remove-Item -Recurse -Force .' })).toContain('whitelist')
  })
})
