/**
 * Agent Teams only spawns teammates whose name is lower-kebab-case (`frontend`, `qa-build`), so an employee's Chinese
 * name cannot be shown in the roster. This applies the smallest local change to the installed service: the name pattern
 * also accepts letters (Chinese included), digits, dashes and underscores, still at most 64 characters and never "lead".
 *
 * The patch is idempotent and must be re-run after installing or upgrading dsh, which replaces the package:
 *   node scripts/patch-agent-team-names.mjs            # default: ../home/profiles
 *   node scripts/patch-agent-team-names.mjs <dir>      # any directory holding profile/node_modules
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const OLD_PATTERN = 'const MEMBER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;'
const NEW_PATTERN = 'const MEMBER_NAME = /^(?!lead$)[\\p{L}\\p{N}_-]{1,64}$/u;'
const OLD_MESSAGE = 'teammate name must be lower-kebab-case, at most 64 characters, and not \\"lead\\"'
const NEW_MESSAGE = 'teammate name must use letters, digits, dashes or underscores, be at most 64 characters, and not be \\"lead\\"'
const PACKAGE = join('node_modules', '@deepseek-ai', 'dsh-experimental-agent-team', 'lib', 'index.js')

const root = process.argv[2] ?? fileURLToPath(new URL('../../home/profiles', import.meta.url))
/** Every profile directory that carries the installed Agent Teams package. */
const packages = (directory) => readdirSync(directory).flatMap(name => {
  const file = join(directory, name, PACKAGE)
  return existsSync(file) && statSync(file).isFile() ? [file] : []
})

const files = packages(root)
if (!files.length) {
  console.error(`No Agent Teams package under ${root}; nothing to patch`)
  process.exit(1)
}
let patched = 0
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const hasPattern = source.includes(NEW_PATTERN)
  if (!hasPattern && !source.includes(OLD_PATTERN)) throw new Error(`${file} does not contain the expected name pattern; the package changed, review before patching`)
  const next = (hasPattern ? source : source.replace(OLD_PATTERN, NEW_PATTERN)).replace(OLD_MESSAGE, NEW_MESSAGE)
  if (next === source) {
    console.log(`already patched  ${file}`)
    continue
  }
  const backup = `${file}.orig-2026-12-02`
  if (!existsSync(backup)) copyFileSync(file, backup)
  writeFileSync(file, next)
  console.log(`patched          ${file}`)
  patched += 1
}
if (!patched) console.log('All copies were already patched')
