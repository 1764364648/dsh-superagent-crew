/**
 * Read-only repository context for a blind review.
 *
 * A diff-only reviewer misses a change that breaks an import three directories away. This collector adds a bounded
 * set of changed files, their direct imports, and files that mention the changed module. It never reads git history,
 * commit messages, implementer reports, or unrelated repository content.
 */
import { basename, dirname, extname, join, normalize } from 'node:path'
import type { ReviewContextFile } from './verification.ts'

const SKIP = /(^|\/)(\.git|node_modules|dist|build|out|coverage|vendor|third_party|\.next|target)(\/|$)/
const BINARY = /\.(png|jpg|jpeg|gif|webp|ico|pdf|zip|gz|tgz|7z|jar|class|so|dll|exe|woff2?|ttf|mp4|mov|mp3|wav)$/i
const LOCK = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum)$/
const MAX_FILE_CHARS = 40_000
const MAX_LINES = 700

export interface ContextReader {
  read(path: string): string | undefined
  /** Files that mention a string, relative to the repository root; empty when the repository cannot be searched. */
  grep(text: string): Promise<string[]>
}

const norm = (path: string): string => path.replace(/\\/g, '/').replace(/^\.?\//, '')
const isTextPath = (path: string): boolean => !BINARY.test(path) && !LOCK.test(path) && !SKIP.test(path)

/** Keep a file readable but bounded; the marker tells the reviewer that it may not see the whole file. */
function bounded(content: string): { content: string; truncated: boolean } {
  const lines = content.split(/\r?\n/)
  const cut = lines.slice(0, MAX_LINES).join('\n').slice(0, MAX_FILE_CHARS)
  return { content: cut, truncated: lines.length > MAX_LINES || cut.length < content.length }
}

/** Resolve a relative import to an existing source file; absolute/package imports are intentionally not followed. */
function resolveImport(from: string, spec: string, exists: (path: string) => boolean): string | undefined {
  if (!spec.startsWith('.')) return undefined
  const base = norm(join(dirname(from), spec))
  const candidates = [base, ...['.ts', '.tsx', '.js', '.mjs', '.cjs', '.vue', '.svelte']
    .map(extension => `${base}${extension}`), ...['index.ts', 'index.tsx', 'index.js', 'index.mjs']
    .map(name => `${base}/${name}`)]
  return candidates.find(exists)
}

const IMPORT_PATTERN = /(?:from\s*['"]([^'"]+)['"]|require\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"])/g

/**
 * Build context in priority order: changed files, direct relative imports, then modules that mention a changed file.
 * Every item carries the reason it is present, and the total is capped before it reaches the reviewer prompt.
 */
export async function collectReviewContext(input: {
  files: string[]
  maxFiles: number
  maxChars: number
  reader: ContextReader
}): Promise<ReviewContextFile[]> {
  if (input.maxFiles <= 0 || input.maxChars <= 0) return []
  const changed = [...new Set(input.files.map(norm).filter(isTextPath))].slice(0, 20)
  const result: ReviewContextFile[] = []
  const seen = new Set<string>()
  let used = 0
  const add = (path: string, reason: string): void => {
    const clean = norm(path)
    if (!clean || seen.has(clean) || !isTextPath(clean) || result.length >= input.maxFiles) return
    const raw = input.reader.read(clean)
    if (raw === undefined || raw.includes('\0')) return
    const boundedFile = bounded(raw)
    const remaining = input.maxChars - used
    if (remaining <= 0) return
    const content = boundedFile.content.slice(0, remaining)
    result.push({ path: clean, reason, content, ...(boundedFile.truncated || content.length < boundedFile.content.length
      ? { truncated: true } : {}) })
    used += content.length
    seen.add(clean)
  }
  for (const file of changed) add(file, 'changed file')
  for (const file of changed) {
    const raw = input.reader.read(file)
    if (!raw) continue
    const imports = [...raw.matchAll(IMPORT_PATTERN)].map(match => match[1] ?? match[2] ?? match[3] ?? '')
    for (const spec of imports.slice(0, 12)) {
      const resolved = resolveImport(file, spec, path => input.reader.read(path) !== undefined)
      if (resolved) add(resolved, `direct import of ${file}`)
    }
  }
  for (const file of changed.slice(0, 6)) {
    const stem = basename(file, extname(file))
    if (stem.length < 3) continue
    const mentioners = await input.reader.grep(stem)
    for (const path of mentioners.filter(item => !changed.includes(norm(item))).slice(0, 3)) {
      add(path, `mentions ${basename(file)}`)
    }
  }
  return result
}

/** Read from a worktree, refusing paths that escape it. */
export function worktreeReader(root: string, readFile: (path: string) => string | undefined): ContextReader {
  const canonicalRoot = normalize(root).replace(/\\/g, '/').replace(/\/$/, '')
  return {
    read: path => {
      const full = normalize(join(root, path)).replace(/\\/g, '/')
      if (!full.startsWith(`${canonicalRoot}/`)) return undefined
      return readFile(full)
    },
    grep: async () => [],
  }
}
