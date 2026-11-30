/**
 * Install a skill folder chosen in the workforce editor. The panel sends relative paths and base64 file bodies because
 * a browser cannot hand the server a local directory path; this module validates the package, keeps every write inside
 * DSH_HOME/skills, and swaps the result in only after the whole package has been staged.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'

import { parseSkillDocument, assertDirectoryName, SkillFormatError } from './skill-format.ts'

const MAX_FILES = 400
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 20 * 1024 * 1024
const MAX_PATH_LENGTH = 240
const SKIP_SEGMENTS = new Set(['.git', '.hg', '.svn', 'node_modules', '__pycache__', '__MACOSX'])
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

export interface SkillImportFile { path: string; content: string }
export interface SkillImportRequest {
  /** Folder name shown by the browser picker; diagnostics only, never used as a write path. */
  folder?: string
  files: SkillImportFile[]
  overwrite?: boolean
}
export interface ImportedSkill {
  name: string
  description: string
  files: number
  bytes: number
  overwritten: boolean
}

/** A rejected import with an HTTP status the management route can preserve. */
export class SkillImportError extends Error {
  constructor(readonly status: 400 | 409, message: string) { super(message) }
}

/** The user-level skill root the panel's catalogue scans. Project roots are deliberately not writable from the panel. */
export function userSkillRoot(dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')): string {
  return join(dshHome, 'skills')
}

function safePath(value: string): string {
  const path = value.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!path || path.startsWith('/') || path.includes('\0')) throw new SkillImportError(400, `Unsafe skill path: ${value}`)
  if (path.length > MAX_PATH_LENGTH) throw new SkillImportError(400, `Skill path is too long: ${value}`)
  const segments = path.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') throw new SkillImportError(400, `Unsafe skill path: ${value}`)
    if (segment.length > 120 || /[<>:"|?*]/.test(segment) || /[. ]$/.test(segment) || WINDOWS_RESERVED.test(segment)) {
      throw new SkillImportError(400, `Invalid skill path segment: ${segment}`)
    }
  }
  return segments.join('/')
}

const ignored = (path: string): boolean => path.split('/').some(segment => SKIP_SEGMENTS.has(segment) || segment === '.DS_Store'
  || segment === 'Thumbs.db')

/** A GitHub-style download wrapper is packaging, not the skill directory, so its suffix is tolerated. */
const downloadWrapper = (folder: string, name: string): boolean => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped}-(?:main|master|v?\\d+(?:\\.\\d+)*)$`, 'i').test(folder)
}

function decodeBase64(content: string): Buffer {
  if (content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content)) {
    throw new SkillImportError(400, 'A skill file is not valid base64')
  }
  return Buffer.from(content, 'base64')
}

interface DecodedFile { path: string; data: Buffer }

function decodeFiles(files: SkillImportFile[]): DecodedFile[] {
  if (!Array.isArray(files) || files.length === 0) throw new SkillImportError(400, 'Choose a skill folder containing SKILL.md')
  if (files.length > MAX_FILES) throw new SkillImportError(400, `A skill can contain at most ${MAX_FILES} files`)
  const seen = new Map<string, string>()
  const decoded: DecodedFile[] = []
  let total = 0
  for (const file of files) {
    const path = safePath(file.path)
    if (ignored(path)) continue
    const key = path.toLowerCase()
    if (seen.has(key)) throw new SkillImportError(400, `Duplicate skill path: ${path}`)
    seen.set(key, path)
    const data = decodeBase64(file.content)
    if (data.length > MAX_FILE_BYTES) throw new SkillImportError(400, `Skill file is larger than ${MAX_FILE_BYTES} bytes: ${path}`)
    total += data.length
    if (total > MAX_TOTAL_BYTES) throw new SkillImportError(400, `Skill folder is larger than ${MAX_TOTAL_BYTES} bytes`)
    decoded.push({ path, data })
  }
  return decoded
}

/** Find the single SKILL.md package, stripping one wrapping folder such as a downloaded `*-main` directory. */
function packageFiles(files: DecodedFile[]): DecodedFile[] {
  const skillPaths = files.filter(file => file.path === 'SKILL.md' || file.path.endsWith('/SKILL.md'))
    .map(file => file.path)
  if (!skillPaths.length) {
    if (files.some(file => basename(file.path).toLowerCase() === 'skill.md')) {
      throw new SkillImportError(400, 'SKILL.md must be spelled exactly SKILL.md (case-sensitive)')
    }
    throw new SkillImportError(400, 'No SKILL.md found in the selected folder')
  }
  if (skillPaths.length > 1) {
    throw new SkillImportError(400, 'The selected folder contains more than one skill; choose one skill folder')
  }
  let prefix = ''
  if (!skillPaths.some(path => path === 'SKILL.md')) {
    const roots = skillPaths.map(path => path.split('/').slice(0, -1).join('/'))
    const depth = Math.min(...roots.map(root => root ? root.split('/').length : 0))
    const shallow = roots.filter(root => (root ? root.split('/').length : 0) === depth)
    const unique = [...new Set(shallow)]
    const only = unique[0]
    if (unique.length !== 1 || !only) throw new SkillImportError(400, 'The selected folder contains more than one skill; choose one skill folder')
    prefix = only
  }
  const selected = files.filter(file => !prefix || file.path.startsWith(`${prefix}/`))
    .map(file => ({ path: prefix ? file.path.slice(prefix.length + 1) : file.path, data: file.data }))
  if (!selected.some(file => file.path === 'SKILL.md')) {
    if (selected.some(file => file.path.toLowerCase() === 'skill.md')) {
      throw new SkillImportError(400, 'SKILL.md must be spelled exactly SKILL.md (case-sensitive)')
    }
    throw new SkillImportError(400, 'The selected skill has no root SKILL.md')
  }
  return selected
}

function metadata(files: DecodedFile[]): { name: string; description: string } {
  const skill = files.find(file => file.path === 'SKILL.md')
  if (!skill) throw new SkillImportError(400, 'No exact SKILL.md found at the skill root')
  try {
    const parsed = parseSkillDocument(skill.data.toString('utf8'))
    return { name: parsed.metadata.name, description: parsed.metadata.description }
  } catch (error) {
    if (error instanceof SkillFormatError) throw new SkillImportError(400, error.message)
    throw error
  }
}

/** Validate, stage and install a skill package, returning only the public catalogue fields. */
export function installSkillPackage(request: SkillImportRequest, root = userSkillRoot()): ImportedSkill {
  const files = packageFiles(decodeFiles(request.files))
  const { name, description } = metadata(files)
  const folderName = request.folder?.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()
  if (folderName && folderName !== name && !downloadWrapper(folderName, name)) {
    try { assertDirectoryName({ name, description }, folderName) }
    catch (error) {
      if (error instanceof SkillFormatError) throw new SkillImportError(400, error.message)
      throw error
    }
  }
  const directory = resolve(root)
  const target = resolve(directory, name)
  if (!target.startsWith(`${directory}${sep}`)) throw new SkillImportError(400, 'The skill name escapes the skill directory')

  mkdirSync(directory, { recursive: true })
  const stage = join(directory, `.import-${randomUUID()}`)
  mkdirSync(stage, { recursive: true })
  let backup: string | undefined
  let overwritten = false
  try {
    for (const file of files) {
      const path = resolve(stage, file.path)
      if (!path.startsWith(`${stage}${sep}`)) throw new SkillImportError(400, `Unsafe skill path: ${file.path}`)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, file.data, { mode: 0o644 })
    }
    if (existsSync(target)) {
      if (!request.overwrite) throw new SkillImportError(409, `Skill "${name}" is already installed`)
      backup = join(directory, `.backup-${randomUUID()}`)
      renameSync(target, backup)
      overwritten = true
    }
    renameSync(stage, target)
    if (backup) {
      try { rmSync(backup, { recursive: true, force: true }) } catch { /* A completed install wins over backup cleanup. */ }
    }
    return { name, description, files: files.length, bytes: files.reduce((total, file) => total + file.data.length, 0),
      overwritten }
  } catch (error) {
    if (backup && existsSync(backup) && !existsSync(target)) {
      try { renameSync(backup, target) } catch { /* Keep the original backup for manual recovery. */ }
    }
    throw error
  } finally {
    if (existsSync(stage)) {
      try { rmSync(stage, { recursive: true, force: true }) } catch { /* A stale staging folder never becomes a skill. */ }
    }
  }
}

/** Read the installed package after a swap, used by tests and diagnostics without trusting the request body. */
export function installedSkillFile(root: string, name: string): string | undefined {
  const file = join(root, name, 'SKILL.md')
  try {
    if (!existsSync(file) || !statSync(file).isFile()) return undefined
    return readFileSync(file, 'utf8')
  } catch { return undefined }
}
