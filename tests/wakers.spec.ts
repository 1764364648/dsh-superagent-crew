/** Digital employees and groups: storage rules, routing choice, and the leader-first member order a group launch relies on. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { WakerError, bindingOf, chooseProfile, deletePermissionPreset, deleteWaker, listPermissionPresets, profileOf, profilePrompt, roleHandle, saveGroup, savePermissionPreset, saveWaker, setFallback, teammateNames, withProfile } from '../src/app/wakers.ts'
import { backfillRoleSkills } from '../src/app/projects.ts'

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

it('keeps room for a full frontend/App skill roster: 80 skills are stored, 81 are refused', () => {
  const skills = Array.from({ length: 80 }, (_, index) => `skill-${index}`)
  const saved = waker('全能前端', '前端', { skills })
  expect(saved.skills).toHaveLength(80)
  expect(() => waker('溢出前端', '前端', { skills: [...skills, 'skill-extra'] })).toThrow()
})

it('keeps a user-edited skill list custom across updates and role backfills', () => {
  const saved = waker('自定义前端', '前端', { skills: ['ui-craft'], skillsCustom: true })
  expect(saved.skillsCustom).toBe(true)
  const updated = saveWaker(store, { name: saved.name, role: saved.role, brief: '', instruction: '', directory: '',
    skills: ['ui-craft'], tools: [], memory: '', match: [], enabled: true }, saved.id)
  expect(updated.skillsCustom).toBe(true)
  expect(backfillRoleSkills(store)).toBe(0)
  expect(profileOf(store, 'waker', saved.id)?.skills).toEqual(['ui-craft'])
})

it('creates, renames and deletes reusable permission presets, refusing a duplicate name', () => {
  const preset = savePermissionPreset(store, { name: '只读巡检', description: '看代码和日志', tools: ['read', 'grep', 'read'] })
  expect(preset.id).toMatch(/^pm-/)
  expect(preset.tools).toEqual(['read', 'grep'])
  expect(listPermissionPresets(store).map(item => item.name)).toEqual(['只读巡检'])
  expect(() => savePermissionPreset(store, { name: '只读巡检', description: '', tools: ['read'] }))
    .toThrow(WakerError)
  try { savePermissionPreset(store, { name: '只读巡检', description: '', tools: ['read'] }) }
  catch (error) { expect((error as WakerError).status).toBe(409) }
  const renamed = savePermissionPreset(store, { name: '只读巡检 2', description: '', tools: ['read'] }, preset.id)
  expect(renamed.id).toBe(preset.id)
  expect(renamed.createdAt).toBe(preset.createdAt)
  expect(() => savePermissionPreset(store, { name: '幽灵', description: '', tools: ['read'] }, 'pm-missing'))
    .toThrow(/not found/i)
  deletePermissionPreset(store, preset.id)
  expect(listPermissionPresets(store)).toEqual([])
  expect(() => deletePermissionPreset(store, preset.id)).toThrow(/not found/i)
})

it('keeps an employee tool allowlist unchanged when its preset is deleted or edited', () => {
  const preset = savePermissionPreset(store, { name: '标准实现', description: '', tools: ['read', 'write', 'bash'] })
  const employee = waker('实现者', '后端', { tools: [...preset.tools] })
  savePermissionPreset(store, { name: '标准实现', description: '改需求', tools: ['read'] }, preset.id)
  deletePermissionPreset(store, preset.id)
  expect(profileOf(store, 'waker', employee.id)?.tools).toEqual(['read', 'write', 'bash'])
})

it('spawns teammates under their employee name, keeps an explicit name, and resolves duplicates', () => {
  const frontend = waker('前端工程师', '前端工程师')
  expect(roleHandle(frontend)).toBe('前端工程师')
  expect(roleHandle(waker('质量与构建工程师（QA / Build）', '质量与构建工程师')))
    .toBe('质量与构建工程师-QA-Build')
  expect(roleHandle(waker('发布与文档工程师（Release Manager / TW）', '发布与文档工程师')))
    .toBe('发布与文档工程师-Release-Manager-TW')
  expect(roleHandle(waker('LogLens UI/UX 设计师（交互 / 视觉）', 'UI/UX 设计师')))
    .toBe('LogLens-UI-UX-设计师-交互-视觉')
  expect(roleHandle(waker('小王', '前端工程师', { handle: 'wang-ui' }))).toBe('wang-ui')
  expect(roleHandle(waker('阿May', '前端工程师', { handle: '阿May' }))).toBe('阿May')
  expect(() => waker('坏代号', '前端', { handle: 'Front End' })).toThrow()
  const reserved = waker('Lead 员工', '前端', { handle: 'lead' })
  expect(roleHandle(reserved)).toBe('Lead-员工')
  const twins = teammateNames([frontend, { id: 'w-two', name: '前端工程师', role: '前端工程师' }])
  expect(twins.get(frontend.id)).toBe('前端工程师')
  expect(twins.get('w-two')).toBe('前端工程师-2')
})

it('names every one of the 21 seats in Chinese, so the Agent Teams roster is not a list of ids', () => {
  const seats: [string, string][] = [
    ['产品经理', '产品经理'], ['交付经理', '交付经理'], ['研究员', '研究员'],
    ['技术负责人（Tech Lead）', '技术负责人-Tech-Lead'], ['数据库工程师', '数据库工程师'], ['UX 设计师（交互 / 视觉）', 'UX-设计师-交互-视觉'],
    ['前端工程师', '前端工程师'], ['后端工程师', '后端工程师'], ['移动端工程师', '移动端工程师'],
    ['数据分析师', '数据分析师'], ['性能工程师', '性能工程师'], ['合规与隐私工程师', '合规与隐私工程师'],
    ['安全工程师', '安全工程师'], ['实现工程师', '实现工程师'], ['故障诊断工程师', '故障诊断工程师'],
    ['代码审查员', '代码审查员'], ['质量与构建工程师（QA / Build）', '质量与构建工程师-QA-Build'], ['UI 操作者', 'UI-操作者'],
    ['运维工程师（DevOps）', '运维工程师-DevOps'], ['文档工程师', '文档工程师'], ['发布与文档工程师（Release Manager / TW）', '发布与文档工程师-Release-Manager-TW'],
  ]
  for (const [role, handle] of seats) {
    const named = roleHandle({ name: role, role })
    expect(named, role).toBe(handle)
    expect(named).toMatch(/^(?!lead$)[\p{L}\p{N}_-]{1,64}$/u)
    expect(named).not.toBe('lead')
  }
})
