#!/usr/bin/env node
/**
 * Load a project-agnostic digital-employee roster into a running instance's store.
 *
 *   node scripts/import-wakers.mjs --db <orchestrator.sqlite> [--roster examples/wakers.generic.json] [--dry-run]
 *
 * The roster is plain JSON (`examples/wakers.generic.json`): 21 roles and one delivery group, none of them
 * bound to a project, language, framework or platform. Each entry is written to the same KV key the panel
 * uses (`waker:<id>` / `waker-group:<id>`), so the running instance picks it up on its next read — no
 * restart, and an existing ticket keeps its own snapshot.
 *
 * Nothing is invented: a record that already exists keeps its `createdAt`, gets the roster body and a fresh
 * `updatedAt`. Ids in the roster are stable, so importing twice is a no-op in effect.
 */
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const value = name => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const dbPath = value('--db')
// default next to this script, not next to whatever directory the caller happens to sit in
const rosterPath = value('--roster') ?? fileURLToPath(new URL('../examples/wakers.generic.json', import.meta.url))
const dryRun = flag('--dry-run')

if (!dbPath) {
  console.error('usage: node scripts/import-wakers.mjs --db <orchestrator.sqlite> [--roster <file>] [--dry-run]')
  process.exit(2)
}

const roster = JSON.parse(readFileSync(rosterPath, 'utf8'))
if (roster.$schema !== 'dsh-waker-roster/1') {
  console.error(`unexpected roster schema: ${roster.$schema}`)
  process.exit(2)
}

const now = new Date().toISOString()
const records = [
  ...(roster.wakers ?? []).map(w => ({ kind: 'waker', prefix: 'waker:', key: w.id, body: w })),
  ...(roster.groups ?? []).map(g => ({ kind: 'waker-group', prefix: 'waker-group:', key: g.id, body: g })),
]

const problems = []
for (const r of records) {
  const required = r.kind === 'waker' ? ['id', 'name', 'role'] : ['id', 'name', 'leaderId']
  for (const field of required) if (!r.body?.[field]) problems.push(`${r.key}: missing ${field}`)
  if (JSON.stringify(r.body).includes('LogLens')) problems.push(`${r.key}: still bound to a named project`)
}
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}

if (dryRun) {
  console.log(`dry run: ${roster.wakers?.length ?? 0} wakers, ${roster.groups?.length ?? 0} groups, no write`)
  process.exit(0)
}

const db = new DatabaseSync(dbPath)
let created = 0
let updated = 0
for (const r of records) {
  const kvKey = r.prefix + r.key
  const existing = db.prepare('select value from kv where key = ?').get(kvKey)
  const createdAt = existing ? (JSON.parse(existing.value).createdAt ?? now) : now
  const body = { ...r.body, createdAt, updatedAt: now }
  db.prepare('insert into kv (key, value) values (?, ?) on conflict(key) do update set value = excluded.value')
    .run(kvKey, JSON.stringify(body))
  existing ? updated++ : created++
}
db.close()
console.log(`roster ${roster.generatedAt}: ${created} created, ${updated} updated (${records.length} total)`)
