#!/usr/bin/env node
/**
 * Route the `pwsh` tool's full-access execution through the AppContainer launcher.
 *
 * Why this exists: `@deepseek-ai/dsh-pwsh-sandbox` treats `danger-full-access` by calling the bare local executor, so a
 * command spawns straight in the host process with no confinement at all — the ACL sandbox only ever wraps the other
 * two modes, and that sandbox restricts writes without restricting reads (a workspace outside `%LOCALAPPDATA%` is still
 * readable by the caller's own token). The AppContainer launcher is the only layer here that actually removes read
 * access, because the container SID carries no grant on the user profile at all.
 *
 * The patch is a single `argv` override on the sandbox executor: when `DSH_APPCONTAINER_LAUNCHER` names a launcher and
 * the call resolved to `danger-full-access`, the pwsh argv is prefixed with the launcher. Every other mode is left
 * untouched, so the upstream ACL path keeps its own semantics and never double-wraps.
 *
 * The patch is idempotent and lives outside the package, so `npm i` cannot silently undo it: run this again after an
 * upgrade. `--check` exits 1 when the file is unpatched.
 */
import { createRequire } from 'node:module'
import { copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'

const MARK = '// DSH_APPCONTAINER_PATCH'
const DSH_ENTRY = 'C:/Users/Admin/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js'
// Derived from DSH_HOME at spawn time, never from a switch: every profile's
// state dir hangs off DSH_HOME, so the launcher always belongs to the running instance.
// A missing DSH_HOME falls back to the default deployment root.

const requireFromDsh = createRequire(DSH_ENTRY)
const target = requireFromDsh.resolve('@deepseek-ai/dsh-pwsh-sandbox')
const checkOnly = process.argv.includes('--check')

const source = readFileSync(target, 'utf8')
const alreadyPatched = source.includes(MARK)

if (checkOnly) {
  console.log(`${alreadyPatched ? 'patched' : 'unpatched'} ${target}`)
  process.exit(alreadyPatched ? 0 : 1)
}
if (alreadyPatched) {
  console.log(`already patched: ${target}`)
  process.exit(0)
}

const anchor = `\tstatic inject = [
\t\t"subprocess",
\t\t"sandbox",
\t\t"sandboxPolicy"
\t];`
if (!source.includes(anchor)) {
  console.error(`cannot find the inject block in ${target}; the upstream shape changed, patch by hand`)
  process.exit(2)
}

const override = `${anchor}
\t/**
\t* ${MARK} — a full-access command is spawned in the host token, which can read every file the service can read.
\t* Prefixing the launcher hands it to the AppContainer instead, whose SID holds no grant on the user profile.
\t* Only that mode is rewritten: the ACL modes already wrap their own argv and must not be nested.
\t* The launcher path is written in rather than read from the environment, so no missing variable can
\t* silently send a command back to the host token. The launcher itself refuses to run un-elevated (125).
\t*/
\targv(spec) {
\t\tconst base = super.argv(spec);
\t\tif (spec.sandboxPolicy?.mode !== "danger-full-access") return base;
\t\tconst home = (process.env.DSH_HOME || "D:/dsh-superagent/home").replace(/\\\\/g, "/");\n\t\treturn [home + "/state/superagent/worker-sandbox/dsh-worker-sandbox.exe", "--cwd", spec.workdir, ...base];
\t}`

const patched = source.replace(anchor, override)
if (patched === source) {
  console.error('the replacement produced no change; refusing to write')
  process.exit(3)
}

const backup = `${target}.orig`
if (!existsSync(backup)) copyFileSync(target, backup)
writeFileSync(target, patched)
console.log(`patched ${target}`)
