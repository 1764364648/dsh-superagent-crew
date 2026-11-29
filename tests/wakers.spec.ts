/** Digital employees and groups: storage rules, routing choice, and the leader-first member order a group launch relies on. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { WakerError, bindingOf, chooseProfile, deleteWaker, profileOf, profilePrompt, saveGroup, saveWaker, setFallback, withProfile } from '../src/app/wakers.ts'

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'wakers-'))
  store = new Store(join(directory, 'db.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

const waker = (name: string, role: string, extra: Partial<Parameters<typeof saveWaker>[1]> = {}) =>
  saveWaker(store, { name, role, brief: '', instruction: '', directory: '', skills: [], tools: [], memory: '', match: [], enabled: true, ...extra })

it('stores Wakers with stable ids and refuses a second Waker with the same name', () => {
  const first = waker('巡检员', '前端巡检')
  expect(first.id).toMatch(/^w-/)
  const updated = saveWaker(store, { name: '巡检员', role: '构建巡检', brief: '', instruction: '', directory: '',
    skills: [], tools: [], memory: '', match: [], enabled: true }, first.id)
  expect(updated.id).toBe(first.id)
  expect(updated.role).toBe('构建巡检')
  expect(() => waker('巡检员', '重复')).toThrow(WakerError)
})

it('refuses to delete a Waker that a group still uses, and clears the fallback when a standalone Waker goes', () => {
  const lead = waker('队长', '协调')
  const member = waker('队员', '执行')
  const solo = waker('独行', '文档')
  saveGroup(store, { name: '小队', brief: '', leaderId: lead.id, memberIds: [lead.id, member.id], instruction: '',
    directory: '', match: [], enabled: true })
  expect(() => deleteWaker(store, lead.id)).toThrow(/in use by group/i)
  setFallback(store, 'waker', solo.id)
  deleteWaker(store, solo.id)
  expect(store.get(KV.workers.fallback)).toBeUndefined()
})

it('routes by the longest matching keyword and falls back only when nothing matches', () => {
  const short = waker('短词', '巡检', { match: ['巡检'] })
  const long = waker('长词', '发布巡检', { match: ['发布巡检'] })
  setFallback(store, 'waker', short.id)
  expect(chooseProfile(store, '请做发布巡检')?.id).toBe(long.id)
  expect(chooseProfile(store, '随便看看')?.id).toBe(short.id)
  expect(chooseProfile(store, '')?.id).toBe(short.id)
})

it('ignores a disabled Waker in routing and refuses to make it the fallback', () => {
  const off = waker('停用', '巡检', { enabled: false, match: ['巡检'] })
  expect(profileOf(store, 'waker', off.id)).toBeUndefined()
  expect(() => setFallback(store, 'waker', off.id)).toThrow(WakerError)
  expect(chooseProfile(store, '巡检')).toBeUndefined()
})

it('puts a group leader first even when memberIds lists it last, and gives the Lead the union of member tools to spawn with', () => {
  const first = waker('执行者', '执行', { tools: ['read', 'write'] })
  const lead = waker('队长', '协调', { tools: ['send_message', 'wait_agent'] })
  const group = saveGroup(store, { name: '小队', brief: '', leaderId: lead.id, memberIds: [first.id, lead.id],
    instruction: '先分派再汇总', directory: '', match: ['上线'], enabled: true })
  const profile = profileOf(store, 'group', group.id)!
  expect(profile.members.map(item => item.id)).toEqual([lead.id, first.id])
  expect(profile.role).toBe('协调')
  expect(profile.tools).toEqual(['send_message', 'wait_agent', 'read', 'write'])
  expect(bindingOf(profile).members?.map(item => item.name)).toEqual(['队长', '执行者'])
  expect(profilePrompt(profile)).toContain('Agent Teams')
  expect(profilePrompt(profile)).toContain('A spawned teammate is not yet a participant')
  expect(profilePrompt(profile)).toContain('minimum roster')
  expect(profilePrompt(profile)).toContain('Lead tool scope: send_message, wait_agent')
  expect(profilePrompt(profile)).toContain('队长')
  expect(profilePrompt(profile)).toContain('执行者')
  expect(withProfile('Existing assignment', profile)).toMatch(/^Existing assignment\n\n--- Executor profile ---/)
})

it('refuses a group whose leader or member is not an enabled Waker', () => {
  const enabled = waker('可用', '执行')
  const disabled = waker('停用', '执行', { enabled: false })
  expect(() => saveGroup(store, { name: '坏组', brief: '', leaderId: disabled.id, memberIds: [enabled.id, disabled.id],
    instruction: '', directory: '', match: [], enabled: true })).toThrow(/leader must be an enabled Waker/i)
  expect(() => saveGroup(store, { name: '坏组', brief: '', leaderId: enabled.id, memberIds: [enabled.id, disabled.id],
    instruction: '', directory: '', match: [], enabled: true })).toThrow(/every group member must be an enabled Waker/i)
})
