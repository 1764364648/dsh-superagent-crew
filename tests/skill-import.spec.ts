/** Importing a folder from the workforce editor: staging, wrapper stripping, conflicts and path safety. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SkillImportError, installSkillPackage, type SkillImportFile } from '../src/app/skill-import.ts'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'skill-import-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const file = (path: string, text = ''): SkillImportFile => ({ path, content: Buffer.from(text).toString('base64') })
const skill = (name: string, description = 'A test skill'): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`

it('installs a folder with a root SKILL.md and nested assets', () => {
  const imported = installSkillPackage({ folder: 'review-helper', files: [
    file('SKILL.md', skill('review-helper', 'Review pull requests')),
    file('scripts/check.mjs', 'console.log("ok")\n'),
  ] }, root)
  expect(imported).toMatchObject({ name: 'review-helper', description: 'Review pull requests', files: 2, overwritten: false })
  expect(readFileSync(join(root, 'review-helper', 'SKILL.md'), 'utf8')).toContain('name: review-helper')
  expect(existsSync(join(root, 'review-helper', 'scripts', 'check.mjs'))).toBe(true)
})

it('strips one wrapping folder, as a downloaded skill archive has', () => {
  const imported = installSkillPackage({ folder: 'my-skill-main', files: [
    file('my-skill-main/SKILL.md', skill('my-skill')),
    file('my-skill-main/references/guide.md', '# Guide'),
  ] }, root)
  expect(imported.name).toBe('my-skill')
  expect(existsSync(join(root, 'my-skill', 'references', 'guide.md'))).toBe(true)
  expect(existsSync(join(root, 'my-skill-main'))).toBe(false)
})

it('rejects traversal, duplicate paths and more than one skill in a folder', () => {
  const traversal = () => installSkillPackage({ files: [file('../escape/SKILL.md', skill('escape'))] }, root)
  expect(traversal).toThrow(SkillImportError)
  const duplicate = () => installSkillPackage({ files: [
    file('SKILL.md', skill('dupe')), file('skill.md', skill('dupe')),
  ] }, root)
  expect(duplicate).toThrow(/Duplicate skill path/)
  const ambiguous = () => installSkillPackage({ files: [
    file('one/SKILL.md', skill('one')), file('two/SKILL.md', skill('two')),
  ] }, root)
  expect(ambiguous).toThrow(/more than one skill/)
})

it('requires SKILL.md frontmatter with a safe name', () => {
  expect(() => installSkillPackage({ files: [file('README.md', '# no skill')] }, root)).toThrow(/No SKILL.md/)
  expect(() => installSkillPackage({ files: [file('SKILL.md', '# no frontmatter')] }, root)).toThrow(/YAML frontmatter/)
  expect(() => installSkillPackage({ files: [file('SKILL.md', '---\nname: safe-name\n---\n')] }, root)).toThrow(/description/)
})

it('accepts a SKILL.md written with a UTF-8 BOM', () => {
  const imported = installSkillPackage({ files: [file('SKILL.md', `\uFEFF${skill('bom-skill')}`)] }, root)
  expect(imported.name).toBe('bom-skill')
  expect(readFileSync(join(root, 'bom-skill', 'SKILL.md'), 'utf8')).toContain('\uFEFF')
})

it('requires the exact SKILL.md spelling and one skill per folder', () => {
  expect(() => installSkillPackage({ files: [file('skill.md', skill('lower-case-file'))] }, root))
    .toThrow(/exactly SKILL.md/)
  expect(() => installSkillPackage({ files: [
    file('SKILL.md', skill('root-skill')), file('examples/demo/SKILL.md', skill('nested-skill')),
  ] }, root)).toThrow(/more than one skill/)
})

it('rejects a frontmatter name that differs from the selected folder', () => {
  expect(() => installSkillPackage({
    folder: 'selected-folder',
    files: [file('SKILL.md', skill('other-name'))],
  }, root)).toThrow(/must match the skill directory "selected-folder"/)
  expect(() => installSkillPackage({
    folder: 'other-name-notes',
    files: [file('SKILL.md', skill('other-name'))],
  }, root)).toThrow(/must match the skill directory "other-name-notes"/)
})

it('refuses to overwrite an installed skill unless asked, then replaces it atomically', () => {
  installSkillPackage({ files: [file('SKILL.md', skill('replace-me', 'old'))] }, root)
  try {
    installSkillPackage({ files: [file('SKILL.md', skill('replace-me', 'new'))] }, root)
    throw new Error('expected a conflict')
  } catch (error) {
    expect(error).toBeInstanceOf(SkillImportError)
    expect((error as SkillImportError).status).toBe(409)
  }
  const replaced = installSkillPackage({ files: [file('SKILL.md', skill('replace-me', 'new'))], overwrite: true }, root)
  expect(replaced.overwritten).toBe(true)
  expect(readFileSync(join(root, 'replace-me', 'SKILL.md'), 'utf8')).toContain('description: new')
})
