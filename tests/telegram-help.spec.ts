import { describe, expect, it } from 'vitest'
import { isTelegramHelp } from '../src/sources/telegram.ts'

describe('telegram help commands', () => {
  it('一个人第一次点 Start 就能拿到回复', () => {
    for (const text of ['/start', ' /start ', '/help', '/帮助', '/菜单', '/menu']) expect(isTelegramHelp(text)).toBe(true)
  })

  it('群里带上机器人后缀也算', () => {
    for (const text of ['/start@dshdeliverbot', '/帮助@dshdeliverbot']) expect(isTelegramHelp(text)).toBe(true)
  })

  it('真正的活不会被当成问候吃掉', () => {
    for (const text of ['帮我修下登录', '/批准 ap-x', '/待审批', 'start', 'help me']) expect(isTelegramHelp(text)).toBe(false)
  })
})
