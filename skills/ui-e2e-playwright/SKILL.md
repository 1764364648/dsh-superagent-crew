---
name: ui-e2e-playwright
description: UI 操作者的端到端验证流程：用技能自带的 Playwright 运行器驱动系统 Chrome，在真实浏览器里走关键路径，把截图、控制台和网络证据留在本工单工作树；不下载浏览器，不改业务代码。
version: "1.1.0"
license: MIT
compatibility: Designed for DSH Superagent UI tickets on Windows; uses the installed Google Chrome through Playwright, no Python and no browser download.
metadata:
  author: dsh-superagent
  source: local
  node: quality
  last-reviewed: "2026-11-30"
---

# UI 端到端验证：浏览器里走过，才算验证

本技能替代需要 Python 的 `webapp-testing` 作为 UI 操作者的开工门禁。只用技能自带的 Playwright 运行器和系统 Chrome；测试脚本、配置和截图只能写 `tests/**`、`.tmp/**`、`shots/**`。

## 1. 先固定运行器，不要下载浏览器

技能目录自带 `@playwright/test`。先找到实际存在的技能根，再设置 `NODE_PATH`，让测试文件能解析同一个运行器：

```powershell
$pwRoot = if (Test-Path 'D:\dsh-superagent\home\skills\ui-e2e-playwright\node_modules\@playwright\test\cli.js') {
  'D:\dsh-superagent\home\skills\ui-e2e-playwright'
} else {
  'C:\Users\Admin\.dsh\skills\ui-e2e-playwright'
}
$env:NODE_PATH = "$pwRoot\node_modules"
node "$pwRoot\node_modules\@playwright\test\cli.js" --version
```

- 必须用技能自带的 `cli.js`，不要改用 `npx playwright`：两个运行器版本只要不同，测试文件就会报 “did not expect test() to be called here”。
- 浏览器用系统 Chrome：配置里写 `use: { channel: 'chrome' }`。本机 Chrome 位于 `C:\Program Files\Google\Chrome\Application\chrome.exe`。
- 不执行 `playwright install chromium`，也不依赖 Python Playwright；下载浏览器会因网络重置失败并白耗预算。

## 2. 写最小测试，不碰业务代码

- 仓库 `package.json` 可能是 `"type": "module"`，配置和测试都用 `.cjs`，避免 `require` 在 ES module 作用域报错。
- 配置放 `.tmp/playwright.config.cjs`，至少包含：

```js
module.exports = {
  testDir: 'tests/ui',
  outputDir: '.tmp/playwright-artifacts',
  timeout: 30000,
  use: { channel: 'chrome', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'tablet', use: { viewport: { width: 768, height: 1024 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 } } },
  ],
}
```

- 测试文件放 `tests/ui/<feature>.e2e.spec.cjs`，固定这样取运行器：`const { test, expect } = require('@playwright/test')`。
- 断言用可见行为：页面标题、关键文案、按钮可用性、跳转后的 URL、空态/错误态文案。不要断言实现细节或像素快照。
- 不修改 `src/**`、不引入业务依赖、不改构建配置；需要修复时把复现步骤交前端。

## 3. 走真实主流程

每个视口至少覆盖：

1. 进入首页或入口页，确认首屏无报错。
2. 走一遍主流程的成功路径，记录每一步操作和结果。
3. 走空态、错误态或权限不足路径中至少一条。
4. 切换关键状态（登录/未登录、有数据/无数据、窄屏/宽屏）时检查布局和可操作性。
5. 收集控制台错误、失败的网络请求和明显的可访问性问题。

截图在测试里直接写到 `shots/<feature>/<viewport>-<step>.png`，文件必须来自本工单工作树；至少一张能证明主流程完成，失败步骤各留一张。

## 4. 运行与收口

```powershell
$pwRoot = if (Test-Path 'D:\dsh-superagent\home\skills\ui-e2e-playwright\node_modules\@playwright\test\cli.js') {
  'D:\dsh-superagent\home\skills\ui-e2e-playwright'
} else {
  'C:\Users\Admin\.dsh\skills\ui-e2e-playwright'
}
$env:NODE_PATH = "$pwRoot\node_modules"
node "$pwRoot\node_modules\@playwright\test\cli.js" test tests/ui/<feature>.e2e.spec.cjs --config=.tmp/playwright.config.cjs --reporter=line
```

- 退出码非 0 时，保留失败用例名、错误栈、截图路径和复现命令，不要改断言掩盖失败。
- 通过时记录通过数、跳过数、耗时和实际执行的命令。
- 报告按五项交付：结论、产物（截图/录屏路径）、验证证据（命令与结果）、风险与未决、交接对象。
- 截图必须用 `orchestrator_evidence` 提交，路径相对本工单工作树；不要引用其他工单工作树。

## 5. 硬边界

- 只验证，不改实现；测试脚本和截图之外的文件一律不写。
- 不部署、不合并、不改密钥、不删数据。
- 服务起不来、Chrome 打不开、关键页面打不开：停在 blocked，写明失败命令与缺什么，交实现或 QA，不许用旧截图或文字描述冒充本次验证。
