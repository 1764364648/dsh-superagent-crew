const { test, expect } = require('@playwright/test')
const { mkdirSync } = require('node:fs')
const path = require('node:path')

const shotDir = path.join('D:\\dsh-superagent\\repo', 'shots', 'github-account')

test('binds the whole GitHub account and lists its repositories in the project form', async ({ page }) => {
  mkdirSync(shotDir, { recursive: true })
  await page.goto(process.env.DSH_URL, { waitUntil: 'domcontentloaded' })
  await page.getByText('Superagent', { exact: true }).click()

  await page.locator('#dt-tab-governance').click()
  await expect(page.getByText(/GitHub 仓库或本地路径（可选）|GitHub repository or local path/)).toBeVisible()
  const picker = page.getByRole('button', { name: /读取账号仓库|Read account repositories/ })
  await expect(picker).toBeEnabled()
  await picker.click()
  await expect.poll(() => page.locator('#github-repository-options option').count()).toBeGreaterThan(0)
  await page.screenshot({ path: path.join(shotDir, 'desktop-01-project-repository-picker.png'), fullPage: true })

  await page.locator('#dt-tab-settings').click()
  const github = page.locator('.dt-card').filter({ hasText: /GitHub/ }).first()
  await expect(github.getByLabel(/Default repository|默认监听的仓库/)).toHaveValue('')
  await expect(github).toContainText(/Current account @|当前账号 @/)
  await page.screenshot({ path: path.join(shotDir, 'desktop-02-account-binding.png'), fullPage: true })
})
