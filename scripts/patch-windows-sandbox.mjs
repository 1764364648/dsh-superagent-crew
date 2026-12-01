#!/usr/bin/env node
/**
 * Repair the Windows ACL sandbox's restricted-token default DACL so confined
 * processes can create the pipes Java and Gradle need.
 *
 * The upstream backend (`@deepseek-ai/dsh-sandbox-windows-acl`) merges a
 * *capability* SID into the restricted token's default DACL. A capability SID
 * is in the token's restricting-SID list but not in its normal group list, and
 * Windows requires BOTH access checks to pass; the pipe client open therefore
 * gets ERROR_ACCESS_DENIED (5). The logon SID is in both lists, so granting it
 * full access on objects the token creates without an explicit security
 * descriptor (anonymous pipes, events, mutexes) fixes the pipe without
 * granting any file-system write outside the workspace.
 *
 * Usage:
 *   node scripts/patch-windows-sandbox.mjs            # patch the installed DSH package
 *   node scripts/patch-windows-sandbox.mjs --check    # exit 1 when unpatched
 *   node scripts/patch-windows-sandbox.mjs --revert   # restore the .orig backup
 *   node scripts/patch-windows-sandbox.mjs --package <path-to-package-dir>
 *
 * The package is resolved from `@deepseek-ai/dsh`, then from the global npm
 * root, because this repository consumes DSH as a host rather than bundling it.
 */
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync, writeFileSync, copyFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PACKAGE = '@deepseek-ai/dsh-sandbox-windows-acl'
const UNPATCHED = 'setTokenDefaultDaclGrant(api, restrictedToken, this.tempWriteSidPtr ?? this.writeSidPtr ?? worldSid);'
const PATCHED = 'setTokenDefaultDaclGrant(api, restrictedToken, logonSid);'

/** Locate the installed sandbox package without assuming a hoisted layout. */
export function findPackage() {
  const explicit = process.env.DSH_SANDBOX_WINDOWS_ACL_ROOT
  if (explicit && existsSync(explicit)) return explicit
  const bases = []
  if (process.env.DSH_ROOT) bases.push(process.env.DSH_ROOT)
  try {
    const require = createRequire(pathToFileURL(join(process.cwd(), 'package.json')))
    bases.push(dirname(require.resolve('@deepseek-ai/dsh/package.json')))
  } catch {}
  // A custom npm prefix (this deployment keeps DSH beside the repository).
  for (const candidate of [
    join(dirname(process.cwd()), 'npm-global', 'node_modules', '@deepseek-ai', 'dsh'),
    join(process.cwd(), 'npm-global', 'node_modules', '@deepseek-ai', 'dsh'),
  ]) if (existsSync(join(candidate, 'package.json'))) bases.push(candidate)
  // The dsh launcher on PATH points at the installed package's bin directory.
  try {
    const where = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['dsh'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim()
    const prefix = dirname(dirname(where))
    bases.push(join(prefix, 'node_modules', '@deepseek-ai', 'dsh'))
  } catch {}
  try {
    const root = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], { encoding: 'utf8' }).trim()
    bases.push(join(root, '@deepseek-ai', 'dsh'))
  } catch {}
  for (const base of bases) {
    for (const candidate of [join(base, 'node_modules', PACKAGE), join(dirname(base), PACKAGE)]) {
      if (existsSync(join(candidate, 'package.json'))) return candidate
    }
  }
  return undefined
}

/** The single built `types-*.js` file that carries the default-DACL call. */
export function typesFile(root) {
  const lib = join(root, 'lib')
  const matches = readdirSync(lib).filter(name => /^types-.*\.js$/.test(name))
    .map(name => join(lib, name)).filter(path => readFileSync(path, 'utf8').includes(UNPATCHED) || readFileSync(path, 'utf8').includes(PATCHED))
  if (matches.length !== 1) throw new Error(`expected one built types-*.js under ${lib}, found ${matches.length}`)
  return matches[0]
}

export function status(root) {
  const file = typesFile(root)
  const text = readFileSync(file, 'utf8')
  return text.includes(PATCHED) ? 'patched' : text.includes(UNPATCHED) ? 'unpatched' : 'unknown'
}

export function patch(root) {
  const file = typesFile(root)
  const text = readFileSync(file, 'utf8')
  if (text.includes(PATCHED)) return { file, changed: false }
  if (!text.includes(UNPATCHED)) throw new Error(`the expected default-DACL call is not present in ${file}`)
  const backup = `${file}.orig`
  if (!existsSync(backup)) copyFileSync(file, backup)
  writeFileSync(file, text.replace(UNPATCHED, PATCHED))
  return { file, changed: true }
}

export function revert(root) {
  const file = typesFile(root)
  const backup = `${file}.orig`
  if (!existsSync(backup)) throw new Error(`no backup at ${backup}`)
  renameSync(backup, file)
  return { file }
}

function main(argv) {
  if (process.platform !== 'win32') {
    console.log('patch-windows-sandbox: not Windows; nothing to do')
    return 0
  }
  const check = argv.includes('--check')
  const revertMode = argv.includes('--revert')
  const flag = argv.indexOf('--package')
  const root = flag >= 0 ? argv[flag + 1] : findPackage()
  if (!root) {
    const message = `patch-windows-sandbox: ${PACKAGE} is not installed; install DSH first or pass --package <dir>`
    if (check) { console.error(message); return 1 }
    console.warn(message)
    return 0
  }
  if (revertMode) {
    const result = revert(root)
    console.log(`patch-windows-sandbox: reverted ${result.file}`)
    return 0
  }
  if (check) {
    const state = status(root)
    console.log(`patch-windows-sandbox: ${state} (${root})`)
    return state === 'patched' ? 0 : 1
  }
  const result = patch(root)
  console.log(`patch-windows-sandbox: ${result.changed ? 'patched' : 'already patched'} ${result.file}`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2))
