/** One installed skill as listed in the catalog. */
export interface SkillRow {
  name: string
  description: string
  source: string
  modelInvocable: boolean
  userInvocable: boolean
  /** Tools the SKILL.md itself declares it needs, when it declares them. */
  tools?: string[]
}

/** Read-only catalog of installed skills, used by the workforce editor to add or remove one skill at a time. */
export interface SkillCatalogView {
  skills: SkillRow[]
}

/** One skill opened for reading: the catalog row plus the instructions a person needs before binding it. */
export type SkillDetailView = SkillRow & {
  /** SKILL.md without its frontmatter, so the editor shows the real instructions rather than a summary. */
  body: string
  /** Files shipped beside SKILL.md, relative to the package directory. */
  files: string[]
}
