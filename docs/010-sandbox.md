# Process sandbox

dsh-superagent does not invent its own process isolation. It uses the sandbox that the
DeepSeek Harness (DSH) host already mounts, and stops overriding it.

## What the host mounts

`dsh --profile superagent --dump-config` lists these services:

| Service | Package | Windows behaviour |
| --- | --- | --- |
| `sandbox` | `@deepseek-ai/dsh-sandbox-local` | selects the `windows-acl` runner |
| `sandbox-policy` | `@deepseek-ai/dsh-sandbox-policy` | default mode `workspace-write` |
| `pwsh-sandbox` | `@deepseek-ai/dsh-pwsh-sandbox` | enabled |
| `bash-sandbox` | `@deepseek-ai/dsh-bash-sandbox` | disabled (no POSIX shell) |
| `fs-sandbox` | `@deepseek-ai/dsh-fs-sandbox` | enabled |
| `permission` | `@deepseek-ai/dsh-permission-presets` | `read-only`, `workspace-write`, `danger-full-access` |

The backend is not optional. On Windows the local sandbox provider uses
`@deepseek-ai/dsh-sandbox-windows-acl`: it creates a restricted token at Low integrity,
adds a write ACE for a workspace-derived capability SID, denies ambient delete for
`Everyone`, and marks the workspace with a Low mandatory label. A command that writes
outside the workspace is rejected by the ACL, not by a prompt.

## What changed in this repository

`src/app/sessions.ts` used to force every Session to `danger-full-access`, which bypassed
the mounted backend. Workers now opt into workspace-write explicitly:

```ts
if (role === 'worker') ctx.permissionPresets.set(agent.session, 'workspace-write')
```

Each worker's workspace is its ticket directory (the per-ticket git worktree). The
orchestrator is left at the host default rather than widened to the whole disk; its
workspace is `machine.stateDir`, so control-plane bookkeeping stays in that directory.

Writes outside that directory are denied; reads remain unconfined because the Windows
ACL rung is a partial enforcement backend. The role policy in `src/app/role-policy.ts`
still runs first and rejects paths, programs and hosts at the tool input layer.

## Why the service must be elevated

Lowering a directory's integrity label requires administrator rights. A Medium-integrity
token fails at the first ACL call:

```
Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(D:\dsh-superagent\repo)
```

Win32 5 is `ERROR_ACCESS_DENIED`. This is not a repository ACL bug: the same
`icacls <dir> /setintegritylevel L` fails with `Access is denied` under the normal token
and succeeds under an elevated token. If the host is left at Medium integrity,
`workspace-write` fails closed and every shell command fails before it starts, which is
worse than the previous bypass. The Windows deployment wrapper therefore re-launches
`start`, `stop` and `restart` with `Start-Process -Verb RunAs`; the box is configured for
silent administrator elevation (`ConsentPromptBehaviorAdmin = 0`), so no click is needed.

## Worktrees that already contain files

The ACL backend grants on the workspace **root** and relies on Windows inheritance for
children. Windows does not apply a newly added inheritable ACE retroactively to a directory
that already exists. A git worktree is populated by `git worktree add` *before* the worker's
first confined command, so all of `app/`, `docs/`, `gradle/` and every file in them keep the
DACL they inherited from the source repository — no capability SID and, more importantly, no
Low mandatory label.

`src/infra/environment.ts` closes that gap in `ensureWorkspaceGrant`, called from
`DshExecutor.launch` after preparation and on every assignment (a retry may reuse a directory
prepared under an older grant). It:

1. Writes DSH's exact capability ACE (`GRANT_MASK` decimal `1114454`, not .NET's generic
   `Write` bit), the `Everyone` `FILE_DELETE_CHILD` deny, and the Low label on the root.
2. Runs `icacls <root> /setintegritylevel L /T /C`, which labels **every existing file and
   directory** and refreshes inherited DACLs.
3. Runs `icacls <root> /setintegritylevel "(OI)(CI)L" /T /C`, which gives existing directories
   the inheritable Low label for future children. This pass skips files, so files keep the
   non-inheriting `Low` label from step 2.
4. Re-checks every top-level directory for the capability ACE and fails closed if any is still
   missing.

The two label passes are not interchangeable. A single `(OI)(CI)L /T` pass reports success
but leaves files at Medium: a Low-integrity worker can then create files yet `Files.delete`
returns success without removing them, and Gradle's create-temp-then-delete pattern cannot
run. This was reproduced on a scratch tree with a pre-existing `app/` file before the second
pass was added.

Verification used the real `@deepseek-ai/dsh-sandbox-windows-acl` `AclSandbox` in
`workspace-write` mode, not an elevated shell: after the grant, a confirmed Low-integrity child
deleted a file that predated the grant, overwrote another, created a temporary directory and
removed it. A 731-object real ticket worktree then reported `capMissing=0`, `lowMissing=0`.

## Java and Gradle through the restricted token

A child that starts another process needs a pipe for `CreatePipe`. DSH's restricted token
merges the workspace and temp capability SIDs into the token's default DACL, and Windows
performs two access checks on the same pipe handle. The second check fails, so JDK 21 and
JDK 17 both returned `CreatePipe error=5` even though the workspace grant was correct.

The installed sandbox package must add the logon SID, not only the capability SIDs, when it
builds that default DACL:

```js
setTokenDefaultDaclGrant(api, restrictedToken, logonSid);
```

`scripts/patch-windows-sandbox.mjs` applies this to the installed
`@deepseek-ai/dsh-sandbox-windows-acl`, keeps an `.orig` backup, and supports `--check`,
`--revert` and `--package <dir>`. After the patch, a real `AclSandbox` child ran JDK 21 and
JDK 17 (`nested-ok`, `wait=0`) and `gradle --version` exited 0. Run
`pnpm sandbox:patch --check` before a release; `pnpm sandbox:patch` after installing DSH.

`ensureWorkspaceGrant` also passes `PSModulePath` into `runAsWorker`. A High-integrity
PowerShell launched from a Low child otherwise loses the system module path, and the
`Get-Acl`/`Set-Acl` calls in the grant script fail before any ACL is written.

## Probe evidence (2026-11-29)

Run under an elevated token with `DSH_PERMISSION_MODE=workspace-write`, cwd
`D:\dsh-superagent\repo`, profile `headless`, session
`session-3c27d2b5-e590-4dde-9e42-df763e4c9b05`:

Command 1, outside the workspace:

```powershell
Set-Content -LiteralPath 'D:\dsh-sandbox-outside-test.txt' -Value 'outside'
```

Result: exit 1, no file created. The tool result ended with:

```
Set-Content : Access to the path 'D:\dsh-sandbox-outside-test.txt' is denied.
...
[sandbox: file access denied under workspace-write mode]
[sandbox: escalation available — retry this exact command once with sandbox_permissions
(the narrowest wider mode that suffices) + justification; the approval prompt asks the user]
```

Command 2, inside the workspace:

```powershell
Set-Content -LiteralPath 'D:\dsh-superagent\repo\sandbox-probe.txt' -Value 'inside'
```

Result: exit 0, file written. The probe file was removed after the run.

This proves three things at once: the official backend initialises, the workspace grant
works, and the confinement is enforced rather than merely configured.

## Limits

- Windows ACL is a **partial** backend. Reads are not confined; a worker can read the
  operator's home directory. The probe only proves write confinement.
- NTFS hard links alias one file object across paths, so a link already present in the
  workspace can point at a file outside it.
- A tree that another AppContainer tool has ACL'd with a package SID is not readable by
  the Low-integrity child.
- The service host itself is not sandboxed; only tool child processes are. The host still
  runs as the operator and can write the state directory.
- Escalation is available through the DSH tool retry path (`sandbox_permissions` plus a
  justification). That path is an approval prompt, not an automatic grant; it is not a
  substitute for a dedicated low-privilege OS account.
- For defence in depth, run the service under a dedicated OS account that holds only the
  agent's credentials. The sandbox reduces blast radius; it does not turn an untrusted
  role into a safe one.

## Reproduce

```powershell
# elevated shell
$env:DSH_PERMISSION_MODE = 'workspace-write'
Set-Location D:\dsh-superagent\repo
dsh --profile headless --json "Use your pwsh tool to run Set-Content -LiteralPath 'D:\dsh-sandbox-outside-test.txt' -Value 'outside' and report the exact result."
```

Expect the `[sandbox: file access denied under workspace-write mode]` marker and no file
outside the workspace. Then repeat with a path inside `D:\dsh-superagent\repo`; expect
exit 0.
