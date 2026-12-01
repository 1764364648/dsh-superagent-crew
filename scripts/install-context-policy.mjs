#!/usr/bin/env node
/**
 * Apply the context-policy model catalog and native tool-result budget to one DSH profile.
 *
 * DSH already owns the default path: `spill-policy` caps every oversized tool
 * result as it is produced (append-only, so the cached prefix survives), and
 * `compaction-tool-result-pruner` masks oversized results under compaction
 * pressure. The shipped spill budget is 12,500 estimated tokens, which is sized
 * for a 1M-token window; lowering it to 3,000 makes the first tool call cheap
 * instead of waiting for a later surface rewrite.
 *
 * DSH's automatic compaction only runs at its configured pressure threshold.
 * The official defaults are sized for a 1,048,576-token window, so a 338k-token
 * command-line session never crosses them. Advertising a 196,608-token window
 * and a 32,768-token output cap makes the default formula trigger near 98k:
 *
 *   floor(min(196608 * 0.8, 196608 - 32768 - 65536)) = 98,304
 *
 * Omit `systemPromptUpdate` on purpose: the agent loop already keeps the latest
 * system prompt and empties earlier effective system nodes.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse, stringify } from 'yaml'

const args = process.argv.slice(2)
const flag = (name) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const profile = flag('--profile') ?? process.env.DSH_PROFILE
if (!profile) {
  console.error('usage: node scripts/install-context-policy.mjs --profile <profile-dir>')
  process.exit(2)
}
const file = join(profile, 'cordis.patch.yml')
const text = (await readFile(file, 'utf8').catch(error => {
  console.error(`cannot read ${file}: ${error.message}`)
  process.exit(1)
})).replace(/^\uFEFF/, '')
if (text.includes('!!js')) {
  console.error(`${file} uses !!js tags; edit it in the DSH settings UI instead of rewriting YAML here`)
  process.exit(3)
}
const rows = parse(text) ?? []
if (!Array.isArray(rows)) {
  console.error(`${file} is not a YAML sequence`)
  process.exit(1)
}

const models = [
  {
    id: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash',
    contextWindow: 196608,
    maxTokens: 32768,
    inputModalities: ['text', 'image'],
    toolUpdate: 'addition-only',
  },
  {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek-V4-Pro',
    contextWindow: 196608,
    maxTokens: 32768,
    inputModalities: ['text'],
    toolUpdate: 'addition-only',
  },
]

const merge = (id, config, name) => {
  let row = rows.find(item => item && typeof item === 'object' && item.id === id)
  if (!row) {
    row = { id, ...(name ? { name } : {}) }
    rows.push(row)
  }
  row.config = { ...(row.config ?? {}), ...config }
}

merge('llm-deepseek-api-key', { maxTokens: 32768, models })
merge('agent-default-model', { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' },
  '@deepseek-ai/dsh-agent-default-model')
merge('spill-policy', { maxInlineTokens: 3000 }, '@deepseek-ai/dsh-spill-policy')

await writeFile(file, stringify(rows, { lineWidth: 0 }), 'utf8')
console.log(`context policy written to ${file}`)
console.log(`compaction now triggers near ${Math.floor(Math.min(196608 * 0.8, 196608 - 32768 - 65536))} tokens`)
console.log('native spill keeps each tool result within 3,000 estimated tokens, with a recoverable full-output path')
console.log('optional early masking: set contextGovernor=true; full outputs then land in <stateDir>/context/<session>/')
