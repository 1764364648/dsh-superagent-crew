/**
 * Skills a person can bind to a digital employee. The host's `ctx.skills` view exposes bundled skills to this plugin,
 * but not the user/project filesystem layers that workers actually load, so the editor catalog scans those roots and
 * merges the bundled list on top. Read-only: it never loads or executes a skill body.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { SkillCatalogView, SkillDetailView } from './views/skills.ts'

type CatalogSkill = SkillCatalogView['skills'][number]
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

const scalar = (frontmatter: string, key: string): string | undefined => {
  const direct = frontmatter.match(new RegExp(`^${key}:\\s*["']?([^"'\\r\\n]+)`, 'm'))?.[1]?.trim()
  if (direct && !/^[>|][-+]?$/.test(direct)) return direct
  const block = frontmatter.match(new RegExp(`^${key}:\\s*[>|][-+]?\\s*\\r?\\n((?:\\s{2,}.+\\r?\\n?)+)`, 'm'))?.[1]
  return block?.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join(' ')
}

const flag = (frontmatter: string, keys: string[]): boolean | undefined => {
  for (const key of keys) {
    const value = scalar(frontmatter, key)
    if (value !== undefined) return !/^(?:true|yes|1)$/i.test(value)
  }
  return undefined
}

const bodySummary = (text: string): string => text.replace(FRONTMATTER, '').split(/\r?\n/)
  .map(line => line.replace(/^#+\s*/, '').trim()).find(line => line && !line.startsWith('```')) ?? ''

/** What the package says it needs to run, if it declares `allowed-tools`; a skill body alone grants nothing. */
const declaredTools = (frontmatter: string): string[] => {
  const raw = scalar(frontmatter, 'allowed-tools') ?? scalar(frontmatter, 'allowed_tools') ?? scalar(frontmatter, 'tools')
  if (!raw) return []
  return raw.split(',').map(part => part.trim().replace(/^["']|["']$/g, '')).filter(Boolean).slice(0, 12)
}

/** One installed skill package, or undefined when the directory has no readable SKILL.md. */
function readSkill(directory: string, source: string): CatalogSkill | undefined {
  const file = join(directory, 'SKILL.md')
  try {
    if (!existsSync(file) || !statSync(file).isFile()) return undefined
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const frontmatter = text.match(FRONTMATTER)?.[1]
    if (frontmatter === undefined) return undefined
    const name = scalar(frontmatter, 'name')
    if (!name || !/^[a-z0-9][a-z0-9._-]*$/i.test(name)) return undefined
    const description = (scalar(frontmatter, 'description') ?? bodySummary(text)).slice(0, 2000)
    const modelInvocable = flag(frontmatter, ['disable-model-invocation', 'model-invocable']) ?? true
    const userInvocable = flag(frontmatter, ['disable-user-invocation', 'user-invocable']) ?? true
    return { name, description, source, modelInvocable, userInvocable, tools: declaredTools(frontmatter) }
  } catch { return undefined }
}

/** Skill roots in precedence order: the project's own, the user's DSH home, then the user's agents home. */
export function skillRoots(cwd = process.cwd(), dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')) {
  const project = resolve(cwd)
  return [
    { path: join(project, '.dsh', 'skills'), source: 'project-dsh' },
    { path: join(project, '.agents', 'skills'), source: 'project-agents' },
    { path: join(dshHome, 'skills'), source: 'user-dsh' },
    { path: join(homedir(), '.agents', 'skills'), source: 'user-agents' },
  ]
}

/** Every installed skill visible to a worker, deduplicated by name with the earlier root winning. */
export function installedSkills(cwd = process.cwd()): CatalogSkill[] {
  const found = new Map<string, CatalogSkill>()
  for (const root of skillRoots(cwd)) {
    let names: string[]
    try { names = readdirSync(root.path, { withFileTypes: true }).filter(item => item.isDirectory() || item.isSymbolicLink())
      .map(item => item.name) } catch { continue }
    for (const name of names) {
      const skill = readSkill(join(root.path, name), root.source)
      if (skill && !found.has(skill.name)) found.set(skill.name, skill)
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The first installed package by name, with the full SKILL.md body and the files that ship beside it. */
export function skillDetail(name: string, cwd = process.cwd()): SkillDetailView | undefined {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) return undefined
  for (const root of skillRoots(cwd)) {
    const directory = join(root.path, name)
    const skill = readSkill(directory, root.source)
    if (!skill || skill.name !== name) continue
    try {
      const text = readFileSync(join(directory, 'SKILL.md'), 'utf8').replace(/^\uFEFF/, '')
      const names = readdirSync(directory, { withFileTypes: true })
        .filter(item => item.isFile() || item.isSymbolicLink())
        .map(item => item.name).sort((a, b) => a.localeCompare(b)).slice(0, 39)
      const files = ['SKILL.md', ...names.filter(name => name !== 'SKILL.md')].slice(0, 40)
      return { ...skill, body: text.replace(FRONTMATTER, '').trim().slice(0, 120_000), files }
    } catch { return undefined }
  }
  return undefined
}
