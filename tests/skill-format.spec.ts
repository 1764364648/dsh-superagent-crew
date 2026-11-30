/** Agent Skills open-standard validation: https://agentskills.io/specification */
import { expect, it } from 'vitest'
import { assertDirectoryName, parseSkillDocument, SkillFormatError } from '../src/app/skill-format.ts'

const doc = (frontmatter: string, body = '# Skill\n'): string => `---\n${frontmatter}\n---\n${body}`

it('accepts the minimal standard document and keeps the Markdown body', () => {
  const parsed = parseSkillDocument(doc('name: review-helper\ndescription: Review pull requests when asked'))
  expect(parsed.metadata).toEqual({ name: 'review-helper', description: 'Review pull requests when asked' })
  expect(parsed.body).toBe('# Skill\n')
})

it('accepts the optional fields, a metadata string map and unknown top-level fields', () => {
  const parsed = parseSkillDocument(doc([
    'name: review-helper',
    'description: Review pull requests when asked',
    'license: MIT',
    'compatibility: Works in Claude Code and other Agent Skills hosts',
    'metadata:',
    '  owner: platform',
    '  version: "1.2"',
    'allowed-tools: Read Grep',
    'x-extra: ignored',
  ].join('\n')))
  expect(parsed.metadata).toMatchObject({ name: 'review-helper', license: 'MIT' })
})

it('accepts a UTF-8 BOM before the frontmatter', () => {
  expect(parseSkillDocument(`\uFEFF${doc('name: bom-skill\ndescription: Works with a BOM')}`).metadata.name)
    .toBe('bom-skill')
})

it('rejects a missing, empty or non-mapping frontmatter block', () => {
  expect(() => parseSkillDocument('# no frontmatter')).toThrow(/must start with --- YAML frontmatter/)
  expect(() => parseSkillDocument(doc('')))
    .toThrow(/needs a non-empty "name"/)
  expect(() => parseSkillDocument(doc('- one\n- two')))
    .toThrow(/must be a YAML mapping/)
})

it('rejects invalid YAML, duplicate keys and wrongly cased standard fields', () => {
  expect(() => parseSkillDocument(doc('name: "broken')))
    .toThrow(/Invalid YAML frontmatter/)
  expect(() => parseSkillDocument(doc('name: dup\nname: dup\ndescription: Repeated')))
    .toThrow(/Invalid YAML frontmatter/)
  expect(() => parseSkillDocument(doc('Name: wrong\ndescription: Wrong case')))
    .toThrow(/must be lowercase "name"/)
  expect(() => parseSkillDocument(doc('name: wrong\nDESCRIPTION: Wrong case')))
    .toThrow(/must be lowercase "description"/)
})

it('enforces the 1-64 character kebab-case skill name', () => {
  const name = (value: string): string => doc(`name: ${JSON.stringify(value)}\ndescription: Name test`)
  expect(() => parseSkillDocument(name('Upper-Case'))).toThrow(/lowercase letters, numbers and single hyphens/)
  expect(() => parseSkillDocument(name('under_score'))).toThrow(/lowercase letters, numbers and single hyphens/)
  expect(() => parseSkillDocument(name('dot.name'))).toThrow(/lowercase letters, numbers and single hyphens/)
  expect(() => parseSkillDocument(name('-leading'))).toThrow(/leading, trailing or consecutive hyphens/)
  expect(() => parseSkillDocument(name('trailing-'))).toThrow(/leading, trailing or consecutive hyphens/)
  expect(() => parseSkillDocument(name('double--hyphen'))).toThrow(/leading, trailing or consecutive hyphens/)
  expect(() => parseSkillDocument(name('a'.repeat(65)))).toThrow(/1-64 characters/)
  expect(parseSkillDocument(name('a'.repeat(64))).metadata.name).toBe('a'.repeat(64))
})

it('requires a non-empty description of at most 1024 characters without XML angle brackets', () => {
  const description = (value: string): string => doc(`name: description-test\ndescription: ${JSON.stringify(value)}`)
  expect(() => parseSkillDocument(doc('name: no-description'))).toThrow(/non-empty "description"/)
  expect(() => parseSkillDocument(description('')))
    .toThrow(/non-empty "description"/)
  expect(() => parseSkillDocument(description('d'.repeat(1025))))
    .toThrow(/1-1024 characters/)
  expect(() => parseSkillDocument(description('Use <xml> tags')))
    .toThrow(/must not contain XML angle brackets/)
  expect(parseSkillDocument(description(' ' + 'd'.repeat(1024) + ' ')).metadata.description)
    .toBe('d'.repeat(1024))
})

it('validates license, compatibility and allowed-tools types and lengths', () => {
  expect(() => parseSkillDocument(doc('name: bad-license\ndescription: Test\nlicense: ""')))
    .toThrow(/license.*non-empty string/)
  expect(() => parseSkillDocument(doc('name: bad-compat\ndescription: Test\ncompatibility: ""')))
    .toThrow(/compatibility.*1-500 characters/)
  expect(() => parseSkillDocument(doc(`name: bad-compat\ndescription: Test\ncompatibility: ${'c'.repeat(501)}`)))
    .toThrow(/compatibility.*1-500 characters/)
  expect(parseSkillDocument(doc(`name: good-compat\ndescription: Test\ncompatibility: ${'c'.repeat(500)}`))
    .metadata.compatibility).toBe('c'.repeat(500))
  expect(() => parseSkillDocument(doc('name: bad-tools\ndescription: Test\nallowed-tools:\n  - Read')))
    .toThrow(/allowed-tools.*space-separated string/)
  expect(() => parseSkillDocument(doc('name: bad-tools\ndescription: Test\nallowed-tools: ""')))
    .toThrow(/allowed-tools.*space-separated string/)
  expect(parseSkillDocument(doc('name: good-tools\ndescription: Test\nallowed-tools: Read Grep')).metadata.name)
    .toBe('good-tools')
})

it('requires metadata to be a map of non-empty string keys to string values', () => {
  expect(() => parseSkillDocument(doc('name: bad-metadata\ndescription: Test\nmetadata:\n  - one')))
    .toThrow(/metadata.*map/)
  expect(() => parseSkillDocument(doc('name: bad-metadata\ndescription: Test\nmetadata:\n  version: 1')))
    .toThrow(/metadata.version must be a string/)
  expect(() => parseSkillDocument(doc('name: bad-metadata\ndescription: Test\nmetadata:\n  "": blank')))
    .toThrow(/non-empty string keys/)
  expect(() => parseSkillDocument(doc('name: bad-metadata\ndescription: Test\nmetadata:\n  note: "<tag>"')))
    .toThrow(/must not contain XML angle brackets/)
})

it('requires the skill name to equal its package directory', () => {
  const metadata = { name: 'review-helper', description: 'Review pull requests' }
  expect(() => assertDirectoryName(metadata, 'review-helper')).not.toThrow()
  expect(() => assertDirectoryName(metadata, 'other-folder'))
    .toThrow(/must match the skill directory/)
})

it('throws a named format error so the HTTP layer can return 400', () => {
  try { parseSkillDocument('# nope') } catch (error) {
    expect(error).toBeInstanceOf(SkillFormatError)
    expect((error as SkillFormatError).name).toBe('SkillFormatError')
  }
})
