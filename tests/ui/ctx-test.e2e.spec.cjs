const { test } = require('@playwright/test')
test('context governor masks large old observations in a real session', async ({ page }) => {
  test.setTimeout(240000)
  await page.goto('http://127.0.0.1:18082/?token=RcJCJlUCK9lg1obSepnMZwb_HY4Crrf3-UfInzOOWgQ')
  await page.waitForTimeout(2500)
  await page.getByText('New Session', { exact: true }).first().click()
  await page.waitForTimeout(800)
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.click()
  await editor.fill('请严格分 8 次调用 pwsh 工具，每次单独调用，输出一个 20000 个字符的字符串，内容是该数字加 20000 个 x，依次 1 到 8，不要合并命令。最后只回复 done。')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(180000)
  console.log((await page.locator('body').innerText()).slice(-800))
  await page.screenshot({ path: 'D:/dsh-superagent/repo/.tmp/ctx-test-mask2.png', fullPage: true })
})









