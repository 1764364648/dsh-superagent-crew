import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { charsetOf, fetchPageArgv, fetchPageRefusal, fetchPageStatus, fetchPageTool, htmlToText } from '../src/app/tools/fetch-page.ts'

const CURL = process.platform === 'win32' ? 'curl.exe' : 'curl'
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'fetch-page-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks() })

describe('fetch_page', () => {
  it('dials with curl, keeps the response on disk, and prints only the status on stdout', () => {
    const argv = fetchPageArgv('https://example.com/a', join(dir, 'h'), join(dir, 'b'), 4096)
    expect(argv[0]).toBe(CURL)
    expect(argv).toContain('--dump-header')
    expect(argv.slice(argv.indexOf('--dump-header') + 1, argv.indexOf('--dump-header') + 3)).toEqual([join(dir, 'h'), '--output'])
    expect(argv.slice(argv.indexOf('--max-filesize') + 1, argv.indexOf('--max-filesize') + 2)).toEqual(['4096'])
    expect(argv[argv.length - 1]).toBe('https://example.com/a')
    expect(argv).toContain('<<dsh:status:%{http_code}>>')
  })

  it('reads the status curl printed, and reports none when the transfer failed first', () => {
    expect(fetchPageStatus('<<dsh:status:200>>\n')).toBe(200)
    expect(fetchPageStatus('<<dsh:status:404>>')).toBe(404)
    expect(fetchPageStatus('curl: (7) Failed to connect')).toBeUndefined()
  })

  it('refuses loopback, the LAN, link-local and the cloud metadata address before any dial', () => {
    expect(fetchPageRefusal('http://127.0.0.1:9109/panel')).toContain('loopback')
    expect(fetchPageRefusal('http://192.168.21.1/')).toContain('private (192.168.0.0/16)')
    expect(fetchPageRefusal('http://169.254.169.254/latest/meta-data')).toContain('link-local / cloud metadata')
    expect(fetchPageRefusal('http://localhost:8787/')).toContain('loopback')
    expect(fetchPageRefusal('file:///C:/Windows/win.ini')).toContain('cannot dial')
    expect(fetchPageRefusal('not a url')).toContain('absolute')
    expect(fetchPageRefusal('https://example.com/a')).toBeUndefined()
  })

  it('keeps a page that declares GBK readable, and falls back to UTF-8 when it declares nothing', () => {
    expect(charsetOf('content-type: text/html; charset=gbk\r\n', '')).toBe('gb18030')
    expect(charsetOf('', '<meta charset="gb2312">')).toBe('gb18030')
    expect(charsetOf('content-type: text/html', '')).toBe('utf-8')
    expect(charsetOf('content-type: text/plain; charset=iso-8859-1', '')).toBe('windows-1252')
  })

  it('turns markup into text: scripts, styles and tags go, entities come back, blank lines collapse', () => {
    const text = htmlToText('<html><head><style>p{}</style><script>alert(1)</script></head>'
      + '<body><!-- note --><h1>Title</h1><p>one&nbsp;two &amp; three</p><br><div>  </div><p>&#39;q&#39;</p></body></html>')
    expect(text).toBe("Title\none two & three\n'q'")
  })

  it('fetches inside the sandbox and returns decoded text with its status', async () => {
    const environment = await import('../src/infra/environment.ts')
    const runner = vi.spyOn(environment, 'runAsWorker')
    runner.mockImplementation(async (_subprocess, argv) => {
      const headers = argv[argv.indexOf('--dump-header') + 1]!
      const body = argv[argv.indexOf('--output') + 1]!
      writeFileSync(headers, 'content-type: text/html; charset=utf-8\r\n')
      writeFileSync(body, '<html><body><h1>面板</h1><p>ok</p></body></html>')
      return '<<dsh:status:200>>'
    })
    const subprocess = { spawn: () => { throw new Error('fetch_page must not spawn on the orchestrator') } }
    const tool = fetchPageTool({ stateDir: dir, subprocess } as never)
    const result = await tool.execute({ url: 'https://example.com/a' } as never, new AbortController().signal) as {
      status: number; bytes: number; text: string }
    expect(runner).toHaveBeenCalledTimes(1)
    expect(result.status).toBe(200)
    expect(result.text).toBe('面板\nok')
  })

  it('refuses a private URL without running curl at all', async () => {
    const environment = await import('../src/infra/environment.ts')
    const runner = vi.spyOn(environment, 'runAsWorker')
    const tool = fetchPageTool({ stateDir: dir, subprocess: {} } as never)
    await expect(tool.execute({ url: 'http://192.168.21.235:9000/' } as never, new AbortController().signal))
      .rejects.toThrow('private (192.168.0.0/16)')
    expect(runner).not.toHaveBeenCalled()
  })
})
