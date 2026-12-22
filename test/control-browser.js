import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { startControl } from '../src/server.js'

const dir = mkdtempSync(join(tmpdir(), 'shepherd-browser-'))
const server = startControl(dir, 0, { SHEPHERD_HERDR_CORE_SOCKET: join(dir, 'empty.sock') })
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/shepherd/'
const browser = await chromium.launch()
const errors = []
const shot = async (page, name) => {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.SCREENSHOTS) await page.screenshot({ path: join(process.env.SCREENSHOTS, name + '.png') })
}
try {
  const devices = []
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 568 : 844 },
      locale: 'zh-CN',
    })
    devices.push(page)
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(5000)
    await page.goto(base + '?view=agents')
    const field = page.getByLabel('一次性配对码')
    await field.waitFor()
    await shot(page, 'pair-' + width)
    const help = page.getByText('如何用手机访问？', { exact: true })
    await help.click()
    const guide = page.locator('details[open]')
    assert.match(await guide.innerText(), /Tailscale Serve.*\.ts\.net/s)
    assert.match(await guide.innerText(), /Cloudflare Tunnel.*自备域名/s)
    await shot(page, 'pair-remote-' + width)
    await help.click()
    await field.fill('WRNG-WRNG-WRNG')
    await field.press('Enter')
    await page.getByRole('alert').filter({ hasText: '无效' }).waitFor()
    const code = execFileSync(process.execPath, ['src/server.js', '--pair'], {
      env: { ...process.env, SHEPHERD_DIR: dir },
      encoding: 'utf8',
    }).match(/[A-Z2-9]{4}(-[A-Z2-9]{4}){2}/)[0]
    await field.fill(code.toLowerCase())
    await page.getByRole('button', { name: '进入工作台' }).click()
    await page.locator(':is(#header, #content) h1:visible').waitFor()
    assert.equal(page.url(), base + '?view=agents')
    await page.reload()
    await page.locator(':is(#header, #content) h1:visible').waitFor()
    assert.equal(
      (await page.context().cookies()).filter((c) => c.httpOnly && c.sameSite === 'Strict').length,
      1,
    )
    assert.equal(await page.evaluate(() => document.cookie), '')
    await page.getByText('未连上指定的 Herdr 服务').waitFor()
    const retry = page.waitForResponse((r) => r.url() === base + 'api/herdr/retry')
    await page.getByRole('button', { name: '重新检测' }).click()
    assert.equal((await retry).status(), 200)
    await page.getByRole('button', { name: '先用待办' }).click()
    await page.getByRole('button', { name: '新建待办' }).first().waitFor()
    await page.locator('nav:visible [data-id=agents]').first().click()
    let phase = 'ready'
    let approvals = 0
    let plans = 0
    let finish
    const waitForInstall = new Promise((resolve) => {
      finish = resolve
    })
    await page.route('**/api/state*', async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      json.herdr = {
        source: 'desktop',
        issue: phase ? 'missing' : undefined,
        connected: !phase,
        count: 0,
        remote: 0,
      }
      json.coreInstall = phase
      await route.fulfill({ response, json })
    })
    await page.route('**/api/herdr/install/prepare', (route) => {
      assert.deepEqual(route.request().postDataJSON(), {})
      return route.fulfill({
        json: { version: '0.1.23', target: 'macos-aarch64', ticket: 'plan-' + ++plans },
      })
    })
    await page.route('**/api/herdr/install', async (route) => {
      assert.deepEqual(route.request().postDataJSON(), { ticket: 'plan-' + plans, confirm: true })
      if (++approvals === 1)
        return route.fulfill({ status: 502, json: { error: '安装包校验失败，已停止安装。' } })
      phase = 'downloading'
      await waitForInstall
      phase = undefined
      return route.fulfill({ json: { connected: true } })
    })
    await page.reload()
    const install = page.getByRole('button', { name: '安装 Herdr Core', exact: true })
    const confirm = page.getByRole('button', { name: '确认安装并启动' })
    await install.waitFor()
    await shot(page, 'core-setup-' + width)
    await install.click()
    await confirm.waitFor()
    await page.getByText(/releases\.herdr\.dev/).waitFor()
    await shot(page, 'core-approve-' + width)
    await page.getByRole('button', { name: '取消' }).click()
    assert.equal(approvals, 0)
    await install.click()
    await confirm.click()
    await page
      .getByText(/安装包校验失败/)
      .first()
      .waitFor()
    assert.equal(approvals, 1)
    await install.click()
    await confirm.click()
    await page
      .locator('.herdr-setup')
      .getByText(/正在下载/)
      .waitFor()
    assert.equal(await install.count(), 0)
    finish()
    await page.getByText('还没有运行中的 Agent').waitFor()
    assert.equal(plans, 3)
    assert.equal(approvals, 2)
    await page.unroute('**/api/state*')
    // Exercise installation hints independently of the test host's actual apps.
    for (const issue of ['missing', 'stopped', 'permission', 'socket', 'connection', 'empty']) {
      await page.route('**/api/state*', async (route) => {
        const response = await route.fetch()
        const json = await response.json()
        json.herdr = { source: 'desktop', issue, connected: issue === 'empty', count: 0, remote: 0 }
        await route.fulfill({ response, json })
      })
      await page.reload()
      await page.locator('.herdr-setup').waitFor()
      const download = page.getByRole('link', { name: '下载 Herdr' })
      assert.equal(await download.count(), issue === 'missing' ? 1 : 0)
      if (issue === 'missing')
        assert.equal(await download.getAttribute('href'), 'https://herdr.dev/download/')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (issue === 'missing' || issue === 'stopped') await shot(page, 'herdr-' + issue + '-' + width)
      await page.unroute('**/api/state*')
    }
    await page.getByRole('button', { name: '偏好设置' }).first().click()
    await page.getByRole('button', { name: '已配对设备' }).click()
    await page.getByText('退出当前设备').waitFor()
    await shot(page, 'devices-' + width)
  }
  const [desktop, phone, narrow] = devices
  await narrow.getByText('退出当前设备').click()
  await narrow.getByLabel('一次性配对码').waitFor()
  assert.equal((await narrow.request.get(base + 'api/state')).status(), 401)
  assert.equal((await desktop.request.get(base + 'api/state')).status(), 200)
  await phone.getByText('退出所有设备').click()
  await phone.getByRole('button', { name: '确认退出' }).click()
  await phone.getByLabel('一次性配对码').waitFor()
  await desktop.evaluate(() => window.dispatchEvent(new Event('focus')))
  await desktop.getByLabel('一次性配对码').waitFor()
  assert.equal((await desktop.request.get(base + 'api/state')).status(), 401)
  assert.deepEqual(errors, [])
  console.log('Control pairing, reload, logout and revocation at 320, 390 and 1440 passed')
} finally {
  await browser.close()
  server.close()
  await once(server, 'close')
  rmSync(dir, { recursive: true, force: true })
}
