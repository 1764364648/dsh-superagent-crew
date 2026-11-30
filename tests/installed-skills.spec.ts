/** Installed-skill discovery for the workforce editor: real SKILL.md packages, not an empty registry view. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installedSkills, skillDetail } from '../src/app/installed-skills.ts'

let directory: string
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'installed-skills-')) })
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

const pack = (root: string, name: string, text: string) => {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'SKILL.md'), text)
}
const dshHomeOf = (root: string): string => join(root, 'home')

it('scans project, DSH home and agents roots, parses names and descriptions, and skips unreadable packs', () => {
  const cwd = join(directory, 'work')
  const project = join(cwd, '.dsh', 'skills')
  const home = join(dshHomeOf(directory), 'skills')
  mkdirSync(project, { recursive: true })
  mkdirSync(home, { recursive: true })
  pack(project, 'ui-craft', '---\nname: ui-craft\ndescription: Anti-generic interface polish\n---\n# UI craft\n')
  pack(home, 'expo-router', '---\nname: expo-router\ndescription: |\n  File-based routing\n  for Expo apps\n---\n')
  pack(home, 'broken', 'no frontmatter here')
  pack(project, 'ui-craft-dup', '---\nname: ui-craft\ndescription: project copy wins\n---\n')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dshHomeOf(directory)
  try {
    const skills = installedSkills(cwd).filter(skill => ['expo-router', 'ui-craft'].includes(skill.name))
    expect(skills.map(skill => skill.name)).toEqual(['expo-router', 'ui-craft'])
    expect(skills.find(skill => skill.name === 'ui-craft')?.source).toBe('project-dsh')
    expect(skills.find(skill => skill.name === 'ui-craft')?.description).toBe('Anti-generic interface polish')
    expect(skills.find(skill => skill.name === 'expo-router')?.description).toBe('File-based routing for Expo apps')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

it('reads a SKILL.md that starts with a UTF-8 BOM', () => {
  const home = join(dshHomeOf(directory), 'skills')
  mkdirSync(home, { recursive: true })
  pack(home, 'bom-skill', '\uFEFF---\nname: bom-skill\ndescription: written on Windows\n---\n')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dshHomeOf(directory)
  try {
    const skill = installedSkills(directory).find(item => item.name === 'bom-skill')
    expect(skill?.description).toBe('written on Windows')
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

it('keeps the full description and reads tools the package declares', () => {
  const home = join(dshHomeOf(directory), 'skills')
  mkdirSync(home, { recursive: true })
  const long = 'Use this skill when a release needs a careful rollout. '.repeat(30).trim()
  pack(home, 'release-check', `---\nname: release-check\ndescription: ${long}\nallowed-tools: "Read,Write,Bash(npx *eas-cli@*)"\n---\n`)
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dshHomeOf(directory)
  try {
    const skill = installedSkills(directory).find(item => item.name === 'release-check')
    expect(skill?.description.length).toBeGreaterThan(1000)
    expect(skill?.description).toBe(long)
    expect(skill?.tools).toEqual(['Read', 'Write', 'Bash(npx *eas-cli@*)'])
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

it('returns the full SKILL.md body and the files shipped beside it for the detail pane', () => {
  const home = join(dshHomeOf(directory), 'skills')
  mkdirSync(home, { recursive: true })
  pack(home, 'release-check', '---\nname: release-check\ndescription: Roll out a release safely\nallowed-tools: Read\n---\n# Release check\n\nRun every gate before publishing.\n')
  writeFileSync(join(home, 'release-check', 'reference.md'), '# Reference\n')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dshHomeOf(directory)
  try {
    const detail = skillDetail('release-check', directory)
    expect(detail?.body).toBe('# Release check\n\nRun every gate before publishing.')
    expect(detail?.files).toEqual(['SKILL.md', 'reference.md'])
    expect(detail?.tools).toEqual(['Read'])
    expect(skillDetail('../release-check', directory)).toBeUndefined()
    expect(skillDetail('missing-skill', directory)).toBeUndefined()
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

it('marks a skill non-invocable when its frontmatter disables model or user invocation', () => {
  const home = join(dshHomeOf(directory), 'skills')
  mkdirSync(home, { recursive: true })
  pack(home, 'private-skill', '---\nname: private-skill\ndescription: only by a person\ndisable-model-invocation: true\n---\n')
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dshHomeOf(directory)
  try {
    const skill = installedSkills(directory).find(item => item.name === 'private-skill')
    expect(skill?.modelInvocable).toBe(false)
    expect(skill?.userInvocable).toBe(true)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})
