import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { sandbox, web } from './fixture.js'
async function scenario(t, menu = false) {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    "stty raw -echo; printf '\\033]7501;state=done:app=codex\\007\\033[?2004h" +
      (menu ? '\\033[?25l' : '') +
      "connected'; cat",
  )
  const base = await web(t, box.socket),
    browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(6500)
  await p.addInitScript(() => {
    const real = window.fetch
    window.views = []
    window.controls = []
    window.writes = 0
    window.fetch = async (path, params) => {
      if (path === 'input') window.writes++
      if (path === 'stream' && JSON.parse(params.body).id) {
        const c = new AbortController()
        const control = JSON.parse(params.body).control
        ;(control ? window.controls : window.views).push(c)
        if (control && window.stall)
          return new Promise((_, reject) => params.signal.addEventListener('abort', () => reject(Error())))
        params = { ...params, signal: AbortSignal.any([params.signal, c.signal]) }
      }
      return real(path, params)
    }
  })
  await p.route('**/action', (r) =>
    r.request().postDataJSON().op === 'history'
      ? r.fulfill({
          json: {
            key: 'history',
            items: Array.from({ length: 36 }, (_, i) => ({
              id: String(i),
              role: 'assistant',
              text: 'answer ' + i,
            })),
          },
        })
      : r.continue(),
  )
  await p.clock.install()
  await p.goto(base + 'panel')
  await p.locator('.agent').click()
  await p.locator('#empty').waitFor({ state: 'hidden' })
  await p.locator('article').first().waitFor()
  await p.locator('#draft').fill('leave this draft')
  return p
}
test('observer disconnect recovers where I was reading, without writing', async (t) => {
  const p = await scenario(t)
  await p.evaluate(() => {
    document.querySelector('#reader').scrollTop = 125
    window.views.at(-1).abort()
  })
  await p.waitForFunction(() => window.views.length >= 2 && !document.querySelector('#send').disabled)
  assert.equal(await p.locator('#reader').evaluate((e) => e.scrollTop), 125)
  assert.equal(await p.locator('#draft').inputValue(), 'leave this draft')
  assert.equal(await p.evaluate(() => window.writes), 0)
})
test('viewer recovers from a lost control session without silently taking control again', async (t) => {
  const p = await scenario(t)
  await p.locator('#raw').click()
  await p.locator('#control').click()
  await p.locator('#control.active').waitFor()
  await p.evaluate(() => window.views.at(-1).abort())
  await p.waitForFunction(() => window.views.length >= 2 && !document.querySelector('#send').disabled)
  assert.deepEqual(await p.evaluate(() => [window.writes, window.controls.length]), [0, 1])
  assert.equal(await p.locator('#draft').inputValue(), 'leave this draft')
  assert.equal(await p.locator('#raw').getAttribute('aria-pressed'), 'true')
  assert.equal(await p.locator('#control').isEnabled(), true)
})
test('a hung writer handshake eventually releases the composer without sending', async (t) => {
  const p = await scenario(t)
  await p.evaluate(() => (window.stall = true))
  await p.locator('#send').click()
  await p.waitForFunction(() => window.controls.length === 1)
  await p.clock.fastForward(60000)
  await p.waitForFunction(() => !document.querySelector('#add').disabled)
  assert.equal(await p.locator('#draft').inputValue(), 'leave this draft')
  assert.equal(await p.evaluate(() => window.writes), 0)
})
test('navigation while the response is in flight cannot restore an already sent draft', async (t) => {
  const p = await scenario(t)
  let finish, submitted
  const received = new Promise((resolve) => (submitted = resolve))
  const hold = new Promise((resolve) => (finish = resolve))
  await p.route('**/input', async (r) => {
    const response = await r.fetch()
    submitted(response.status())
    await hold
    await r.fulfill({ response }).catch(() => {})
  })
  await p.locator('#send').click()
  assert.equal(await received, 204)
  await p.locator('#pages [data-page=agents]').click()
  finish()
  await p.waitForFunction(
    () => !document.querySelector('#add').disabled || !document.querySelector('#board').hidden,
  )
  if (await p.locator('#board').isVisible()) await p.locator('.agent').click()
  assert.equal(await p.locator('#draft').inputValue(), '')
  assert.equal(await p.evaluate(() => window.writes), 1)
})
test('a silent event stream is replaced without replaying writes', async (t) => {
  const p = await scenario(t)
  await p.clock.fastForward(60000)
  await p.waitForFunction(() => window.views.length === 2 && !document.querySelector('#send').disabled)
  assert.equal(await p.locator('#draft').inputValue(), 'leave this draft')
  assert.equal(await p.evaluate(() => window.writes), 0)
})
test('a background tab releases its idle writer and resumes read-only', async (t) => {
  const p = await scenario(t)
  await p.setViewportSize({ width: 390, height: 790 })
  await p.locator('#raw').click()
  await p.locator('#control').click()
  await p.locator('#control.active').waitFor()
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await p.locator('#control.active').waitFor({ state: 'hidden', timeout: 2500 })
  await p.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  assert.deepEqual(await p.evaluate(() => [window.writes, window.controls.length]), [0, 1])
  assert.equal(await p.locator('#draft').inputValue(), 'leave this draft')
})
test('a native menu is restored after observer reconnect without replaying its command', async (t) => {
  const p = await scenario(t, true)
  await p.locator('#ask').waitFor()
  await p.evaluate(() => window.views.at(-1).abort())
  await p.waitForFunction(() => window.views.length === 2 && document.querySelector('#network').hidden)
  await p.locator('#promptScreen', { hasText: 'connected' }).waitFor()
  assert.equal(await p.evaluate(() => window.writes), 0)
})
