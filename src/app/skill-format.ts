/**
 * Validate a skill package against the Agent Skills open standard.
 * https://agentskills.io/specification
 *
 * This module only decides whether a `SKILL.md` is a well-formed skill. Installation, path limits and overwrite
 * policy belong to skill-import.ts; keeping the format rules here makes them testable on their own.
 */
import { isMap, isScalar, parseDocument, YAMLMap, type Scalar } from 'yaml'

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?/
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const FIELD_NAMES = ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'] as const
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
const ANGLE = /[<>]/
const NAME_MAX = 64
const DESCRIPTION_MAX = 1024
const COMPATIBILITY_MAX = 500

/** A rejected `SKILL.md` with a message safe to surface as an HTTP 400. */
export class SkillFormatError extends Error {
  constructor(message: string) { super(message); this.name = 'SkillFormatError' }
}

export interface SkillMetadata {
  name: string
  description: string
  license?: string
  compatibility?: string
}

export interface ParsedSkill {
  metadata: SkillMetadata
  /** Markdown after the closing frontmatter delimiter. */
  body: string
}

const fail = (message: string): never => { throw new SkillFormatError(message) }
const chars = (value: string): number => [...value].length
const safeText = (value: string, field: string): string => {
  if (CONTROL.test(value)) fail(`${field} must not contain control characters`)
  if (ANGLE.test(value)) fail(`${field} must not contain XML angle brackets (< or >)`)
  return value
}

function textField(map: YAMLMap, key: string): string | undefined {
  const node = map.get(key, true)
  if (node === undefined) return undefined
  if (!isScalar(node)) fail(`Frontmatter field "${key}" must be a string`)
  const value = (node as Scalar).value
  if (typeof value !== 'string') fail(`Frontmatter field "${key}" must be a string`)
  return value as string
}

function checkMetadata(map: YAMLMap): void {
  const node: unknown = map.get('metadata', true)
  if (node === undefined) return
  if (!isMap(node)) fail('Frontmatter field "metadata" must be a map of string keys to string values')
  const metadataMap = node as YAMLMap
  for (const pair of metadataMap.items) {
    const keyNode: unknown = pair.key
    if (!isScalar(keyNode)) fail('Frontmatter field "metadata" must use non-empty string keys')
    const key: unknown = (keyNode as Scalar).value
    if (typeof key !== 'string' || !key) fail('Frontmatter field "metadata" must use non-empty string keys')
    const valueNode: unknown = pair.value
    if (!isScalar(valueNode)) fail(`Frontmatter metadata.${key} must be a string`)
    const value: unknown = (valueNode as Scalar).value
    if (typeof value !== 'string') fail(`Frontmatter metadata.${key} must be a string`)
    safeText(value as string, `metadata.${key}`)
  }
}

function checkFields(map: YAMLMap): void {
  for (const pair of map.items) {
    const keyNode: unknown = pair.key
    if (!isScalar(keyNode)) fail('Frontmatter field names must be strings')
    const key: unknown = (keyNode as Scalar).value
    if (typeof key !== 'string' || !key) fail('Frontmatter field names must be non-empty strings')
    const keyText = key as string
    const canonical = FIELD_NAMES.find(name => name.toLowerCase() === keyText.toLowerCase())
    if (canonical && canonical !== keyText) fail(`Frontmatter field "${keyText}" must be lowercase "${canonical}"`)
  }
}

/** Parse and validate the YAML frontmatter and Markdown body of a `SKILL.md` file. */
export function parseSkillDocument(text: string): ParsedSkill {
  const normalized = text.replace(/^\uFEFF/, '')
  const match = normalized.match(FRONTMATTER)
  if (!match) throw new SkillFormatError('SKILL.md must start with --- YAML frontmatter')
  const frontmatter = match[1] ?? ''
  const body = match[2] ?? ''

  const doc = parseDocument(frontmatter, { uniqueKeys: true })
  if (doc.errors.length) {
    const first = doc.errors[0]!.message.split('\n')[0]!
    fail(`Invalid YAML frontmatter: ${first}`)
  }
  const contents: unknown = doc.contents
  if (contents !== null && !isMap(contents)) fail('SKILL.md frontmatter must be a YAML mapping')
  const map = contents === null ? new YAMLMap() : contents as YAMLMap
  checkFields(map)

  const name = textField(map, 'name')?.trim() ?? ''
  if (!name) fail('SKILL.md frontmatter needs a non-empty "name" string')
  if (chars(name) > NAME_MAX) fail(`Skill name must be 1-${NAME_MAX} characters`)
  if (!NAME.test(name)) {
    fail('Skill name must use lowercase letters, numbers and single hyphens, without leading, trailing or consecutive hyphens')
  }

  const description = textField(map, 'description')?.trim().replace(/\s+/g, ' ') ?? ''
  if (!description) fail('SKILL.md frontmatter needs a non-empty "description" string')
  if (chars(description) > DESCRIPTION_MAX) fail(`Skill description must be 1-${DESCRIPTION_MAX} characters`)
  safeText(description, 'Skill description')

  const license = textField(map, 'license')?.trim() ?? ''
  if (map.get('license', true) !== undefined) {
    if (!license) fail('Frontmatter field "license" must be a non-empty string')
    safeText(license, 'license')
  }

  const compatibility = textField(map, 'compatibility')?.trim() ?? ''
  if (map.get('compatibility', true) !== undefined) {
    if (!compatibility || chars(compatibility) > COMPATIBILITY_MAX) {
      fail(`Frontmatter field "compatibility" must be 1-${COMPATIBILITY_MAX} characters`)
    }
    safeText(compatibility, 'compatibility')
  }

  const allowedNode = map.get('allowed-tools', true)
  if (allowedNode !== undefined) {
    if (!isScalar(allowedNode)) fail('Frontmatter field "allowed-tools" must be a space-separated string')
    const allowedTools = textField(map, 'allowed-tools')?.trim() ?? ''
    if (!allowedTools) fail('Frontmatter field "allowed-tools" must be a space-separated string')
    safeText(allowedTools, 'allowed-tools')
  }

  checkMetadata(map)
  return { metadata: { name, description, ...(license ? { license } : {}), ...(compatibility ? { compatibility } : {}) },
    body }
}

/** Enforce the standard's requirement that `name` equals the package directory name. */
export function assertDirectoryName(metadata: SkillMetadata, directory: string): void {
  if (metadata.name !== directory) fail(`Skill name "${metadata.name}" must match the skill directory "${directory}"`)
}
