const { test, expect } = require('@playwright/test')
const { mkdirSync } = require('node:fs')
const path = require('node:path')

const shotDir = path.join('D:\\dsh-superagent\\repo', 'shots', 'waker-library')
let createdPresetName

// A UI run must not leave a personal preset in the deployment it points at. The test normally deletes its preset through
// the UI; this fallback removes it through the same API even when an assertion aborts the run first.
test.afterEach(async ({ page }) => {
  if (!createdPresetName) return
  try {
    const base = new URL(process.env.DSH_URL)
    const token = base.searchParams.get('token')
    if (!token) return
    const headers = { 'x-orchestrator-request': '1', 'x-orchestrator-actor': 'Admin' }
    const list = await page.request.get(`${base.origin}/orchestrator/api/workforce?token=${token}`, { headers })
    if (!list.ok()) return
    const preset = ((await list.json()).permissionPresets ?? []).find(item => item.name === createdPresetName)
    if (preset) await page.request.delete(
      `${base.origin}/orchestrator/api/workforce/permissions/${encodeURIComponent(preset.id)}?token=${token}`,
      { headers })
  } finally { createdPresetName = undefined }
})

test('shows the whole skill library, full SKILL.md, and creates a reusable permission preset', async ({ page }) => {
  const consoleErrors = []
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', error => consoleErrors.push(error.message))
  mkdirSync(shotDir, { recursive: true })
  page.on('dialog', dialog => { void dialog.accept() })

  await page.goto(process.env.DSH_URL, { waitUntil: 'domcontentloaded' })
  await page.getByText('Superagent', { exact: true }).click()
  await page.locator('#dt-tab-execution').click()
  await page.getByRole('tab', { name: /^(Wakers|数字员工)$/ }).click()
  await expect(page.locator('.ct-cards')).toBeVisible()
  const roster = await page.locator('.ct-cards').innerText()
  expect(roster).not.toMatch(/LogLens|loglens-/)
  expect(await page.locator('.ct-cards > *').count()).toBeGreaterThan(10)
  await page.screenshot({ path: path.join(shotDir, 'desktop-00-workforce.png'), fullPage: true })
  await page.getByRole('button', { name: /^(New Waker|新建 Waker)$/ }).click()

  const modal = page.locator('.dt-modal.dt-waker-modal')
  await expect(modal).toBeVisible()
  const wide = await modal.boundingBox()
  expect(wide.width).toBeGreaterThan(950)

  await page.getByRole('button', { name: /^(Open skill library|打开技能库)/ }).click()
  const rows = page.locator('.ct-skill-row')
  await expect(page.locator('.ct-skill-count')).toContainText(/Showing \d+ of \d+|显示 \d+ \/ \d+ 个/)
  await expect(rows.first()).toBeVisible()
  expect(await rows.count()).toBeGreaterThan(20)

  await page.locator('.ct-skill-browser input').first().fill('loglens')
  await expect(page.locator('.ct-skill-count')).toContainText(/Showing 0 of \d+|显示 0 \/ \d+ 个/)
  await page.screenshot({ path: path.join(shotDir, 'desktop-00-no-loglens.png'), fullPage: true })

  await page.locator('.ct-skill-browser input').first().fill('code-review')
  const exact = page.locator('.ct-skill-row:has(.ct-skill-option-name:text-is("code-review"))')
  await expect(exact).toHaveCount(1)
  await exact.click()
  const body = page.locator('.ct-skill-body')
  await expect(body).toBeVisible()
  expect((await body.textContent()).trim().length).toBeGreaterThan(20)
  await body.scrollIntoViewIfNeeded()
  expect(await page.locator('.ct-skill-badge').count()).toBeGreaterThan(0)
  await page.screenshot({ path: path.join(shotDir, 'desktop-01-skill-detail.png'), fullPage: true })

  // The permission area now starts from named presets, not a bare list of tool names.
  await page.locator('.ct-scope-option').filter({ hasText: /Use a permission preset|使用权限方案/ })
    .locator('input').check()
  await expect(page.locator('.ct-preset-card-head strong').filter({ hasText: /^Read-only audit$|^只读巡检$/ })).toBeVisible()
  await expect(page.locator('.ct-preset-card-head strong').filter({ hasText: /^Standard build$|^标准实现$/ })).toBeVisible()
  await expect(page.locator('.ct-preset-new')).toBeVisible()
  expect(await page.locator('.ct-preset-card').count()).toBeGreaterThanOrEqual(5)
  await expect(page.locator('.ct-preset-card-head strong').filter({ hasText: /^Standard build$|^标准实现$/ })
    .locator('xpath=ancestor::button')).toHaveAttribute('data-active', 'true')
  await expect(page.getByText(/In use: Standard build|当前使用：标准实现/)).toBeVisible()
  await page.locator('.ct-tool-scope').evaluate(element => element.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: path.join(shotDir, 'desktop-02-permission-presets.png'), fullPage: true })

  // Create one: name it, describe its purpose, pick a group, and see the exact tools inside.
  await page.locator('.ct-preset-new').click()
  const builder = page.locator('.ct-preset-builder')
  await expect(builder).toBeVisible()
  const name = `E2E 临时方案 ${Date.now()}`
  createdPresetName = name
  await builder.locator('.ct-preset-builder-fields input').nth(0).fill(name)
  await builder.locator('.ct-preset-builder-fields input').nth(1).fill('只读代码和日志，定位问题，不改仓库')
  await builder.getByRole('button', { name: /^(Clear|清空)$/ }).click()
  await expect(builder.locator('.ct-preset-builder-actions button').last()).toBeDisabled()
  const readGroup = builder.locator('.ct-tool-grid-detail .ct-tool-group').filter({ hasText: /Read and inspect|读取与检索/ })
  await readGroup.locator('input[type=checkbox]').first().check()
  await expect(builder.getByText(/6 tools granted|已授权 6 个工具/)).toBeVisible()
  await readGroup.getByRole('button', { name: /Show 6 tools|展开 6 个工具/ }).click()
  await expect(readGroup.locator('.ct-tool-check')).toHaveCount(6)
  const shellGroup = builder.locator('.ct-tool-grid-detail .ct-tool-group').filter({ hasText: /Run commands|执行命令/ })
  await shellGroup.locator('input[type=checkbox]').first().check()
  await expect(builder.getByText(/11 tools granted|已授权 11 个工具/)).toBeVisible()
  await builder.scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(shotDir, 'desktop-03-permission-builder.png'), fullPage: true })
  await builder.getByRole('button', { name: /^(Save preset|保存方案)$/ }).click()
  await expect(page.getByText(new RegExp(`Permission preset “${name}” saved|权限方案「${name}」已保存`))).toBeVisible()

  const mine = page.locator('.ct-preset-card').filter({ hasText: name })
  await expect(mine).toBeVisible()
  await expect(mine.locator('.ct-preset-badge')).toHaveText(/Mine|我的/)
  await expect(mine).toHaveAttribute('data-active', 'true')
  await page.locator('.ct-preset-head').evaluate(element => element.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: path.join(shotDir, 'desktop-04-permission-saved.png'), fullPage: true })

  // Deleting a saved preset asks first; after the employee keeps its tools, the card is gone.
  await page.getByRole('button', { name: /^(Delete preset|删除方案)$/ }).click()
  await expect(page.getByText(new RegExp(`Permission preset “${name}” deleted|权限方案「${name}」已删除`))).toBeVisible()
  await expect(page.locator('.ct-preset-card').filter({ hasText: name })).toHaveCount(0)

  await page.setViewportSize({ width: 760, height: 900 })
  await page.locator('.dt-modal-body').evaluate(element => { element.scrollTop = 0 })
  const narrow = await modal.boundingBox()
  expect(narrow.width).toBeLessThanOrEqual(760)
  const columns = await page.locator('.ct-skill-browser').evaluate(element => getComputedStyle(element).gridTemplateColumns)
  expect(columns.split(' ')).toHaveLength(1)
  expect(await page.evaluate(() => document.elementsFromPoint(30, 30)[0]?.closest('.dt-waker-modal') !== null)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.locator('.ct-skill-browser').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(shotDir, 'narrow-01-skill-list.png'), fullPage: false })
  await page.locator('.ct-skill-detail').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(shotDir, 'narrow-02-skill-detail.png'), fullPage: false })
  await page.locator('.ct-tool-scope').evaluate(element => element.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: path.join(shotDir, 'narrow-03-permission-presets.png'), fullPage: false })

  expect(consoleErrors).toEqual([])
})
