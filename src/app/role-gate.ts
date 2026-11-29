/**
 * Pure role-gate rules shared by the executor and tests: tool permissions and the skill-load gate. Keeping this
 * separate from Session wiring makes the rule auditable without constructing a DSH runtime.
 */
export const SKILL_GATED_TOOLS = new Set(['write', 'edit', 'bash', 'pwsh', 'job_kill', 'web_search', 'web_fetch'])
const skillNameOf = (value: unknown): string | undefined => typeof value === 'string' && value.trim()
  ? value.trim().replace(/^dsh-superagent-/, '') : undefined

/** Normalize a skill name reported by the DSH tool result. */
export const normalizeLoadedSkill = skillNameOf

/**
 * The hard role gate. It reads the successful skill calls recorded by the worker's own `tools/post-execute` listener,
 * not what the model claims in text. A profile without a gate skill keeps the legacy profile-free behavior.
 */
export function skillGateReason(profile: { roleProfile?: { gateSkills: string[] } } | undefined, loaded: ReadonlySet<string>, tool: string | undefined): string | undefined {
  if (!tool || !SKILL_GATED_TOOLS.has(tool)) return undefined
  const gates = profile?.roleProfile?.gateSkills ?? []
  if (!gates.length || gates.some(name => loaded.has(name))) return undefined
  return `Role gate: load ${gates.join(' or ')} with the skill tool before using ${tool}; the host has not recorded a successful load for this worker.`
}

/** Whether a role profile grants this tool; an empty explicit list keeps the executor's full work-tool set. */
export function roleToolAllowed(profile: { tools: string[] } | undefined, tool: string): boolean {
  return !profile?.tools.length || profile.tools.includes(tool)
}
