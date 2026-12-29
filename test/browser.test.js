import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { sandbox, web } from './fixture.js'

test(
  'DSH panel reads unknown menus, hands input back and follows Core events on mobile and desktop',
  { timeout: 35000 },
  async (t) => {
    const box = sandbox(t)
    box.lab('antigravity')
    const base = await web(t, box.socket)
    const post = (headers) => fetch(base + 'stream', { method: 'POST', headers, body: '{}' })
    assert.equal((await post({})).status, 403)
    assert.equal((await post({ 'x-live': '1', origin: 'https://bad.invalid' })).status, 403)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 390, height: 805 } })
    page.setDefaultTimeout(5600)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(base + 'panel')
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.locator('.agent').first().click()
    await page
      .locator('.xterm-rows')
      .getByText(/Pick anything/)
      .first()
      .waitFor({ state: 'attached' })
    assert.equal(await page.locator('#draft').isVisible(), false)
    await page
      .locator('#promptScreen')
      .getByText(/Pick anything/)
      .waitFor()
    await button('终端').click()
    await button('接管输入').click()
    await button('适配').click({ timeout: 1400 })
    await page.waitForFunction(() => document.querySelector('.xterm-screen').clientWidth <= innerWidth)
    assert.ok(JSON.parse(box.hc('get', 't1', '--json')).cols <= 60)
    await page.locator('#draft').fill('再来')
    await page.locator('#draft').press('Enter')
    await page.waitForFunction(() => document.querySelector('.xterm-rows').textContent.includes('再来'))
    await button('退出接管').click()
    await button('对话').click()
    await page.locator('#promptScreen').getByText(/再来/).first().waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    box.lab('claude-code')
    await page.setViewportSize({ width: 1440, height: 920 })
    await page.locator('.session', { hasText: 'Claude Code' }).click()
    await page
      .locator('#promptScreen')
      .getByText(/Pick anything/)
      .first()
      .waitFor()
    assert.equal(await page.locator('#draft').isVisible(), false)
    await page
      .locator('#promptScreen')
      .getByText(/Pick anything/)
      .waitFor()
    assert.deepEqual(errors, [])
  },
)

test('scrolling a mouse-enabled terminal never types into the shared CLI', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    `printf '\\033]7501;state=working:app=codex\\007\\033[?1000h\\033[?1006hhello'; stty raw -echo; cat`,
  )
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(4000)
  const writes = []
  p.on('request', (r) => {
    if (r.url().endsWith('/input')) writes.push(r.postDataJSON())
  })
  await p.goto(base + 'panel')
  await p.locator('.agent').first().click()
  await p.locator('#raw').click()
  await p.locator('#control').click()
  await p.locator('#control.active').waitFor()
  await p.locator('#draft').waitFor()
  await p.waitForTimeout(250)
  const rect = await p.locator('#viewport').boundingBox()
  await p.mouse.move(rect.x + 50, rect.y + 60)
  await p.mouse.wheel(0, -150)
  await p.waitForTimeout(220)
  assert.equal(writes.length, 0)
  await p.locator('.xterm-helper-textarea').focus()
  await p.keyboard.press('x')
  await p.waitForTimeout(250)
  assert.equal(writes.map((w) => w.text).join(''), 'x')
})
