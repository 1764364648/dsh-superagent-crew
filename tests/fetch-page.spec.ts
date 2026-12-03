import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { charsetOf, fetchPageArgv, fetchPageRefusal, fetchPageRequest, fetchPageStatus, fetchPageTool, htmlToMarkdown } from '../src/app/tools/fetch-page.ts'

const CURL = process.platform === 'win32' ? 'curl.exe' : 'curl'
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'fetch-page-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks() })

describe('fetch_page', () => {
  it('dials with curl, keeps the response on disk, and prints only the status on stdout', () => {
    const argv = fetchPageArgv({ url: 'https://example.com/a', method: 'GET', headers: {},
      responseHead: join(dir, 'h'), responseBody: join(dir, 'b'), maxBytes: 4096 })
    expect(argv[0]).toBe(CURL)
    expect(argv).toContain('--dump-header')
    expect(argv.slice(argv.indexOf('--dump-header') + 1, argv.indexOf('--dump-header') + 3)).toEqual([join(dir, 'h'), '--output'])
    expect(argv.slice(argv.indexOf('--max-filesize') + 1, argv.indexOf('--max-filesize') + 2)).toEqual(['4096'])
    expect(argv[argv.length - 1]).toBe('https://example.com/a')
    expect(argv).toContain('<<dsh:status:%{http_code}>>')
    expect(argv).not.toContain('-X')
  })

  it('sends a named method, custom headers and a body file when the caller asks for one', () => {
    const plan = { url: 'https://example.com/api', method: 'POST' as const, headers: { Accept: 'application/json', 'X-Trace': 'a' },
      requestBody: join(dir, 'req'), responseHead: join(dir, 'h'), responseBody: join(dir, 'b'), maxBytes: 4096 }
    const argv = fetchPageArgv(plan)
    expect(argv.slice(argv.indexOf('-X') + 1, argv.indexOf('-X') + 2)).toEqual(['POST'])
    expect(argv.slice(argv.indexOf('-H') + 1, argv.indexOf('-H') + 3)).toEqual(['Accept: application/json', '-H'])
    expect(argv).toContain('@' + join(dir, 'req'))
    const head = fetchPageArgv({ ...plan, method: 'HEAD' })
    expect(head).toContain('-I')
  })

  it('resolves the method a request means, and refuses the shapes curl would silently rewrite', () => {
    const get = fetchPageRequest({ url: 'https://example.com/' })
    expect(get).toEqual({ method: 'GET' })
    expect(fetchPageRequest({ url: 'https://example.com/', body: 'a=1' })).toEqual({ method: 'POST' })
    expect(fetchPageRequest({ url: 'https://example.com/', method: 'get' })).toEqual({ method: 'GET' })
    expect(fetchPageRequest({ url: 'https://example.com/', method: 'GET', body: 'a=1' })).toMatchObject({ refusal: expect.stringContaining('cannot send a body with GET') })
    expect(fetchPageRequest({ url: 'https://example.com/', method: 'TRACE' })).toMatchObject({ refusal: expect.stringContaining('cannot use TRACE') })
    expect(fetchPageRequest({ url: 'https://example.com/', headers: { 'X-A': 'a\r\nHost: evil' } }))
      .toMatchObject({ refusal: expect.stringContaining('line break') })
    expect(fetchPageRequest({ url: 'https://example.com/', headers: { 'bad name': 'a' } }))
      .toMatchObject({ refusal: expect.stringContaining('not a valid HTTP header name') })
    expect(fetchPageRequest({ url: 'https://example.com/', body: 'x'.repeat(65_537) }))
      .toMatchObject({ refusal: expect.stringContaining('capped at') })
    expect(fetchPageRequest({ url: 'http://192.168.21.1/', body: 'a=1' }))
      .toMatchObject({ refusal: expect.stringContaining('private') })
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

  it('keeps the structure a research seat reads: headings, lists, tables, fences, links and quotes survive', async () => {
    const markup = '<html><head><style>p{}</style><script>alert(1)</script></head><body>'
      + '<nav><a href="/">Home</a></nav><h1>标题 一</h1><h2>Section 2</h2>'
      + '<p>普通 <strong>粗</strong> 和 <em>斜</em>，链接 <a href="https://example.com/x">点我</a>。</p>'
      + '<ul><li>甲</li><li>乙<ul><li>乙-1</li></ul></li></ul><ol><li>第一</li><li>第二</li></ol>'
      + '<table><thead><tr><th>列A</th><th>列B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
      + '<pre><code class="language-js">const a = 1\nconsole.log(a)</code></pre>'
      + '<blockquote>引用一句</blockquote><p>末尾&nbsp;空格 &amp; 实体</p></body></html>'
    const md = await htmlToMarkdown(markup)
    expect(md).toContain('# 标题 一')
    expect(md).toContain('## Section 2')
    expect(md).toContain('**粗**')
    expect(md).toContain('*斜*')
    expect(md).toContain('[点我](https://example.com/x)')
    expect(md).toContain('-   甲')
    expect(md).toContain('-   乙-1')
    expect(md).toContain('1.  第一')
    expect(md).toContain('| 列A | 列B |')
    expect(md).toContain('| --- | --- |')
    expect(md).toContain('| 1 | 2 |')
    expect(md).toContain('```js\nconst a = 1\nconsole.log(a)\n```')
    expect(md).toContain('> 引用一句')
    expect(md).toContain('末尾 空格 & 实体')
    expect(md).not.toContain('alert(1)')
    expect(md).not.toContain('p{}')
    // The first conversion in a run builds `jsdom`'s module graph, which takes tens of seconds under `vitest`'s
    // module runner; later calls in the same process are cached. The tool imports it lazily so no other suite pays.
  }, 90_000)

  it('reads the article, not the navigation, once the page is long enough to have one', async () => {
    const body = '正文内容一段话，用来撑起文章长度。'.repeat(120)
    const markup = '<html><body><nav><a href="/a">Nav A</a><a href="/b">Nav B</a></nav>'
      + '<article><h1>真实标题</h1><p>' + body + '</p><p>第二段文字</p></article>'
      + '<footer><a href="/c">Footer C</a></footer></body></html>'
    const md = await htmlToMarkdown(markup, 'https://example.com/article')
    expect(md).toContain('# 真实标题')
    expect(md).toContain('第二段文字')
    expect(md).not.toContain('Nav A')
    expect(md).not.toContain('Footer C')
  })

  it('keeps the whole page when the article is too short to be one', async () => {
    const md = await htmlToMarkdown('<html><body><h1>面板</h1><p>ok</p><nav><a href="/n">Nav A</a></nav></body></html>')
    expect(md).toContain('# 面板')
    expect(md).toContain('Nav A')
  })

  it('never throws on markup it cannot parse, and still returns the readable words', async () => {
    expect(await htmlToMarkdown('<p>a &amp; b</p><b>unclosed')).toContain('a & b')
    expect(await htmlToMarkdown('')).toBe('')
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
    expect(result.text).toBe('# 面板\n\nok')
  })

  it('sends a POST body from a scratch file and removes it afterwards', async () => {
    const environment = await import('../src/infra/environment.ts')
    let argv: string[] = []
    vi.spyOn(environment, 'runAsWorker').mockImplementation(async (_subprocess, sent) => {
      argv = sent
      const request = argv[argv.indexOf('--data-binary') + 1]!
      expect(request.startsWith('@')).toBe(true)
      expect(readFileSync(request.slice(1), 'utf8')).toBe('q=1')
      writeFileSync(argv[argv.indexOf('--dump-header') + 1]!, 'content-type: text/plain\r\n')
      writeFileSync(argv[argv.indexOf('--output') + 1]!, 'ok')
      return '<<dsh:status:201>>'
    })
    const tool = fetchPageTool({ stateDir: dir, subprocess: {} } as never)
    const result = await tool.execute({ url: 'https://example.com/api', method: 'POST', body: 'q=1' } as never,
      new AbortController().signal) as { status: number; text: string }
    expect(argv.slice(argv.indexOf('-X') + 1, argv.indexOf('-X') + 2)).toEqual(['POST'])
    expect(result).toEqual(expect.objectContaining({ status: 201, text: 'ok' }))
    expect(existsSync(argv[argv.indexOf('--data-binary') + 1]!.slice(1))).toBe(false)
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
