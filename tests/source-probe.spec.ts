import { afterEach, expect, it, vi } from 'vitest'
import { dingtalkKind } from '../src/sources/dingtalk.ts'
import type { SourceContext, SourceHost } from '../src/sources/host.ts'
import { qqKind } from '../src/sources/qq.ts'
import { telegramKind } from '../src/sources/telegram.ts'

// A machine's own system proxy would send a probe down a real tunnel and past the stubbed fetch; every case here dials
// directly, which is what an empty route means.
vi.mock('../src/infra/netproxy.ts', async importOriginal => ({ ...await importOriginal<typeof import('../src/infra/netproxy.ts')>(),
  resolveProxy: async () => '' }))

/** A SourceHost whose context answers `config` with the saved configuration, which is all a connection test reads. */
const host = (config: unknown): SourceHost => ({
  sources: {} as SourceHost['sources'],
  context: () => ({ config: () => config }) as unknown as SourceContext,
})

/** A platform answer with a JSON body, so the test never opens a socket. */
const answer = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body,
  text: async () => JSON.stringify(body) }) as unknown as Response

afterEach(() => { vi.unstubAllGlobals() })

it('tests a QQ bot through the same token call the gateway uses, and reports the refusal of a wrong secret', async () => {
  const fetch = vi.fn(async () => answer({ access_token: 'token', expires_in: 7200 }))
  vi.stubGlobal('fetch', fetch)
  const result = await qqKind.probe!(host({ appId: '102030', appSecret: 'secret', sandbox: true, groups: false }), AbortSignal.timeout(5000))
  expect(typeof result).not.toBe('string')
  expect((result as { zh: string }).zh).toContain('102030')
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toBe('https://bots.qq.com/app/getAppAccessToken')
  expect(JSON.parse(String(init.body))).toEqual({ appId: '102030', clientSecret: 'secret' })

  vi.stubGlobal('fetch', vi.fn(async () => answer({ code: 100016, message: 'appid or secret invalid' }, 401)))
  await expect(qqKind.probe!(host({ appId: '102030', appSecret: 'wrong', sandbox: true, groups: false }), undefined))
    .rejects.toThrow('QQ refused the AppID and AppSecret: HTTP 401 appid or secret invalid')
})

it('tests a Telegram bot by asking who it is, and names it in the answer', async () => {
  const fetch = vi.fn(async () => answer({ ok: true, result: { id: 7, username: 'dsh_bot', first_name: 'Crew' } }))
  vi.stubGlobal('fetch', fetch)
  const result = await telegramKind.probe!(host({ token: '123:abc', groups: false, pollTimeoutSeconds: 10 }), undefined)
  expect((result as { zh: string; en: string }).zh).toContain('@dsh_bot')
  expect((result as { en: string }).en).toContain('@dsh_bot')
  expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('https://api.telegram.org/bot123:abc/getMe')
})

it('reports a Source whose credentials are not filled in yet instead of calling the platform', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(qqKind.probe!(host({ appId: '', appSecret: '', sandbox: true, groups: false }), undefined))
    .rejects.toThrow('AppID or AppSecret is not filled in yet')
  await expect(dingtalkKind.probe!(host({ clientId: 'id', clientSecret: '' }), undefined))
    .rejects.toThrow('Client ID or Client Secret is not filled in yet')
  expect(fetch).not.toHaveBeenCalled()
})

it('tests a DingTalk app through its token endpoint', async () => {
  const fetch = vi.fn(async () => answer({ accessToken: 'app-token', expireIn: 7200 }))
  vi.stubGlobal('fetch', fetch)
  const result = await dingtalkKind.probe!(host({ clientId: 'ding-app', clientSecret: 'secret', groups: false }), undefined)
  expect((result as { zh: string }).zh).toContain('ding-app')
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toBe('https://api.dingtalk.com/v1.0/oauth2/accessToken')
  expect(JSON.parse(String(init.body))).toEqual({ appKey: 'ding-app', appSecret: 'secret' })
})
