const { test, expect } = require('@playwright/test')
const { mkdirSync } = require('node:fs')
const path = require('node:path')

const repo = 'D:\\dsh-superagent\\repo'
const validFolder = path.join(repo, '.tmp', 'ui-strict-skill')
const badFolder = path.join(repo, '.tmp', 'ui-strict-bad')
const shotDir = path.join(repo, 'shots', 'skill-strict')

test('imports a compliant skill and rejects a non-standard folder in the workforce panel', async ({ page }) => {
  const consoleErrors = []
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', error => consoleErrors.push(error.message))
  page.on('dialog', dialog => dialog.accept())
  mkdirSync(shotDir, { recursive: true })

  await page.goto(process.env.DSH_URL, { waitUntil: 'domcontentloaded' })
  await page.getByText('Superagent', { exact: true }).click()
  await page.locator('#dt-tab-execution').click()
  await page.getByRole('tab', { name: 'Wakers' }).click()
  await page.getByRole('button', { name: 'New Waker' }).click()

  const upload = page.locator('input[type=file][webkitdirectory]')
  await expect(upload).toHaveCount(1)
  await expect(page.getByText('Import a skill folder from this PC', { exact: true })).toBeVisible()

  await upload.setInputFiles(validFolder)
  await expect(page.getByText(/Imported ui-strict-skill with 2 files/)).toBeVisible()
  await expect(page.locator('.ct-skill-chip-name').filter({ hasText: 'ui-strict-skill' })).toHaveCount(1)
  await page.screenshot({ path: path.join(shotDir, 'desktop-01-imported.png'), fullPage: true })

  await upload.setInputFiles(badFolder)
  await expect(page.getByText(/Skill name must use lowercase letters/)).toBeVisible()
  await expect(page.locator('.ct-skill-chip-name').filter({ hasText: 'Ui-Strict-Bad' })).toHaveCount(0)
  await page.screenshot({ path: path.join(shotDir, 'desktop-02-rejected.png'), fullPage: true })

  const unexpectedErrors = consoleErrors.filter(message => !/status of (400|409)/.test(message))
  expect(unexpectedErrors).toEqual([])
})
