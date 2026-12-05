/**
 * Pure role-gate rules shared by the executor and tests: tool permissions and the skill-load gate. Keeping this
 * separate from Session wiring makes the rule auditable without constructing a DSH runtime.
 */
export const SKILL_GATED_TOOLS = new Set(['write', 'edit', 'bash', 'pwsh', 'job_kill', 'web_search', 'web_fetch', 'fetch_page'])
const skillNameOf = (value: unknown): string | undefined => typeof value === 'string' && value.trim()
  ? value.trim().replace(/^dsh-superagent-/, '') : undefined

/** Normalize a skill name reported by the DSH tool result. */
export const normalizeLoadedSkill = skillNameOf

/**
 * The hard role gate. It reads the successful skill calls recorded by the worker's own `tools/post-execute` listener,
 * not what the model claims in text. A profile without a gate skill keeps the legacy profile-free behavior.
 */
export function skillGateReason(profile: { roleProfile?: { gateSkills: string[]; flowSkills?: string[] } } | undefined, loaded: ReadonlySet<string>, tool: string | undefined, flowSkills?: string[]): string | undefined {
  if (!tool || !SKILL_GATED_TOOLS.has(tool)) return undefined
  const gates = profile?.roleProfile?.gateSkills ?? []
  const flows = flowSkills ?? profile?.roleProfile?.flowSkills ?? []
  // Both gates are reported in one refusal: listing them a round at a time made the worker load one skill, get
  // refused for the next, load again, and burn three steps before it could run a single command.
  const gateMissing = gates.length && !gates.some(name => loaded.has(name)) ? gates : []
  const flowMissing = flows.filter(name => !loaded.has(name))
  const missing = [...gateMissing, ...flowMissing]
  if (!missing.length) return undefined
  const rule = gateMissing.length && flowMissing.length
    ? `one of ${gates.join(' / ')} plus every process-node skill`
    : gateMissing.length ? `one of ${gates.join(' / ')}` : 'every process-node skill'
  return `Skill gate: load ${[...new Set(missing)].join(', ')} with the skill tool before using ${tool}; `
    + `this role needs ${rule}, and the host records only a real successful load.`
}

/** Whether a role profile grants this tool; an empty explicit list keeps the executor's full work-tool set. */
export function roleToolAllowed(profile: { tools: string[] } | undefined, tool: string): boolean {
  return !profile?.tools.length || profile.tools.includes(tool)
}
