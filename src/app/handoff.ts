/**
 * The typed handoff a stage hands to the next stage.
 *
 * A handoff is data, not prose: the receiving role, the artifacts it gets, the evidence that proves them, what stays
 * open, and the risks. The worker tool validates it with this schema before the host records a `ready` report, and the
 * role prompt names the same fields, so the contract and the check cannot drift apart.
 */
import { z } from 'zod'
import type { Handoff } from '../core/model.ts'

const entry = z.string().trim().min(1).max(500)

export const HandoffSchema = z.object({
  to: entry.describe('The role id, person or gate that receives the work.'),
  artifacts: z.array(entry).min(1).max(20).describe('Worktree paths handed over; at least one.'),
  evidence: z.array(entry).min(1).max(20).describe('What was run or observed to prove it; at least one.'),
  open: z.array(entry).max(20).describe('Still to decide or finish; [] when none.'),
  risks: z.array(entry).max(20).describe('What may fail and how to recover; [] when none.'),
}).strict()

/** Fields a role prompt names, generated from the schema so the contract text and the validation cannot diverge. */
export const HANDOFF_FIELDS: readonly (keyof Handoff)[] = ['to', 'artifacts', 'evidence', 'open', 'risks']

/** How the role contract describes a typed handoff; `sentence` is the role's own prose about who receives the work. */
export const handoffRule = (sentence: string): string =>
  `交接：${sentence}；交接按 typed schema 提交，字段 ${HANDOFF_FIELDS.join('/')}：artifacts 与 evidence 各至少一条，`
  + 'open 与 risks 没有就传空数组；ready 报告缺这个对象会被宿主拒收，不要用一段话代替。'

/** One line per section, for the relay the main Session reads and for the ticket result view. */
export const formatHandoff = (handoff: Handoff): string =>
  [`to: ${handoff.to}`, `artifacts: ${handoff.artifacts.join(', ')}`, `evidence: ${handoff.evidence.join('; ')}`,
    `open: ${handoff.open.length ? handoff.open.join('; ') : 'none'}`, `risks: ${handoff.risks.length ? handoff.risks.join('; ') : 'none'}`].join('\n')
