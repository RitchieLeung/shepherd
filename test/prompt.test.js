import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { sandbox, web } from './fixture.js'

async function open(t, box, width = 390) {
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width, height: 740 }, hasTouch: true })
  page.setDefaultTimeout(4000)
  const writes = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().endsWith('/input')) writes.push(r.postDataJSON().text)
  })
  await page.route('**/action', (r) =>
    r.request().postDataJSON().op === 'history'
      ? r.fulfill({ json: { key: 'k', items: [{ id: 'm', role: 'assistant', text: '已有对话' }] } })
      : r.continue(),
  )
  await page.goto(base + 'panel')
  await page.locator('.agent').click()
  await page.locator('article').waitFor()
  return { page, writes, errors }
}
for (const [app, kind, width] of [
  ['codex', 'question', 1120],
  ['antigravity', 'permission', 360],
  ['claude-code', 'auth', 390],
]) {
  test(app + ' blocks chat while a native prompt is live and restores text and files on exit', async (t) => {
    const box = sandbox(t)
    box.run(
      '/bin/sh',
      '-c',
      String.raw`stty raw -echo
    printf '\033]7501;state=working:app=${app}\007\033[?2004hhello'
    dd bs=1 count=1 2>/dev/null >/dev/null
    printf '\033[2J\033[H\033]7501;state=blocked:app=${app}:kind=${kind}\007\033[7m第一项\033[0m\r\n第二项'
    dd bs=1 count=3 2>/dev/null >/dev/null
    printf '\033[H第一项\r\n\033[7m第二项\033[0m'
    dd bs=1 count=1 2>/dev/null >/dev/null
    printf '\033]7501;state=working:app=${app}\007'
    cat`,
    )
    const { page: p, writes, errors } = await open(t, box, width)
    await p.locator('#draft').fill('保留的草稿')
    await p
      .locator('#file')
      .setInputFiles({ name: 'demo.txt', mimeType: 'text/plain', buffer: Buffer.from('ok') })
    await p.locator('#previews button').waitFor()
    box.hc('keys', 't1', 'Enter')
    await p.locator('#ask').waitFor()
    assert.equal(await p.locator('#draft').isVisible(), false)
    await p.locator('#ask .highlight', { hasText: '第一项' }).waitFor()
    assert.equal(await p.locator('.echo').isVisible(), false)
    await p.locator('#ask').getByText('第二项').click()
    await p.locator('#send').evaluate((b) => b.click())
    const b = (name) => p.locator('#ask').getByRole('button', { name, exact: true })
    assert.equal(await b('Tab').isVisible(), false)
    await b('更多按键').click()
    await b('Tab').waitFor()
    assert.equal(
      await p.evaluate(
        () =>
          document.body.scrollWidth <= innerWidth &&
          document.querySelector('#ask').getBoundingClientRect().bottom <= innerHeight,
      ),
      true,
    )
    await b('更多按键').click()
    assert.deepEqual(writes, [])
    await b('↓').click()
    await p.locator('#ask .highlight', { hasText: '第二项' }).waitFor()
    await b('Enter').click()
    await p.locator('#draft').waitFor()
    assert.deepEqual(writes, ['\x1b[B', '\r'])
    assert.equal(await p.locator('#draft').inputValue(), '保留的草稿')
    assert.equal(await p.locator('#previews button').isVisible(), true)
    assert.equal(await p.locator('#ask').isVisible(), false)
    assert.equal(await p.locator('#keys').isVisible(), false)
    assert.deepEqual(errors, [])
  })
}
test('SGR mouse click maps a reflowed character to native cells, no wheel or automatic Enter', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    String.raw`stty raw -echo;printf '\033]7501;state=blocked:app=codex:kind=question\007\033[?1000h\033[?1006h\033[2J\033[H\r\n中abcdefghijklmnopqrstuvwxyz0123456789ABCD!';dd bs=1 count=20 2>/dev/null > ${box.dir}/click;printf '\033[?1000l\r\nreceived';cat`,
  )
  const { page: p, writes, errors } = await open(t, box, 360)
  const target = p.locator('#ask').getByText('!', { exact: true })
  await target.hover()
  await p.mouse.wheel(0, -120)
  assert.deepEqual(writes, [])
  await target.tap()
  await p.locator('#promptScreen').getByText('received').waitFor()
  assert.equal(readFileSync(box.dir + '/click', 'utf8'), '\x1b[<0;43;2M\x1b[<0;43;2m')
  assert.equal(await p.locator('#mouseHint').isVisible(), false)
  assert.deepEqual(writes, ['\x1b[<0;43;2M\x1b[<0;43;2m'])
  assert.deepEqual(errors, [])
})

test('literal write-in and subsequent prompt stay separate from navigation and chat', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    String.raw`stty raw -echo;printf '\033]7501;state=blocked:app=antigravity:kind=question\007First prompt'
 dd bs=1 count=1 > ${box.dir}/answer 2>/dev/null
 printf '\033[2J\033[H\033]7501;state=blocked:app=antigravity:kind=permission\007Next prompt'
 cat`,
  )
  const { page: p, writes } = await open(t, box, 320)
  await p.locator('#promptScreen').getByText('First prompt').waitFor()
  await p.locator('#moreKeys').click()
  await p.locator('#answer').fill('A')
  await p.locator('#typeAnswer').click()
  await p.locator('#promptScreen').getByText('Next prompt').waitFor()
  assert.equal(readFileSync(box.dir + '/answer', 'utf8'), 'A')
  assert.deepEqual(writes, ['A'])
  assert.equal(await p.locator('#extras').isVisible(), false)
  assert.equal(await p.locator('#draft').isVisible(), false)
})

test('a delayed Enter cannot land on a different kind of prompt in the same turn', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    String.raw`stty raw -echo;printf '\033]7501;state=blocked:app=codex:kind=question\007First prompt'
 dd bs=1 count=1 >/dev/null 2>/dev/null
 printf '\033[2J\033[H\033]7501;state=blocked:app=codex:kind=permission\007Next prompt'
 cat > ${box.dir}/answer`,
  )
  const { page: p, writes } = await open(t, box)
  await p.locator('#promptScreen').getByText('First prompt').waitFor()
  await p.route('**/input', async (route) => {
    box.hc('keys', 't1', 'Enter')
    await p.locator('#promptScreen').getByText('Next prompt').waitFor()
    await route.continue()
  })
  const result = p.waitForResponse((r) => r.url().endsWith('/input'))
  await p.locator('#ask').getByRole('button', { name: 'Enter', exact: true }).click()
  assert.equal((await result).ok(), false)
  assert.equal(readFileSync(box.dir + '/answer', 'utf8'), '')
  assert.equal(writes.length, 1)
})

test('a startup prompt can precede the root status and hands off to the same session', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    String.raw`stty raw -echo;printf '\033]7501;state=blocked:id=startup/trust:app=claude-code:kind=permission\007Startup prompt'
 dd bs=1 count=1 >/dev/null 2>/dev/null
 printf '\033]7501;state=idle:app=claude-code\007'
 cat`,
  )
  const { page: p, writes } = await open(t, box)
  await p.locator('#promptScreen').getByText('Startup prompt').waitFor()
  await p.locator('#ask').getByRole('button', { name: 'Esc', exact: true }).click()
  await p.locator('#draft').waitFor()
  assert.deepEqual(writes, ['\x1b'])
})
for (const app of ['codex', 'antigravity', 'claude-code'])
  test(app + ' rejects a delayed Enter after a same-kind redraw', async (t) => {
    const box = sandbox(t)
    box.run(
      '/bin/sh',
      '-c',
      String.raw`stty raw -echo;printf '\033]7501;state=blocked:app=${app}:kind=question\007First prompt'
 dd bs=1 count=1 >/dev/null 2>/dev/null
 printf '\033[2J\033[H\033]7501;state=blocked:app=${app}:kind=question\007Next prompt'
 cat > ${box.dir}/answer`,
    )
    const { page: p, writes } = await open(t, box)
    await p.locator('#promptScreen').getByText('First prompt').waitFor()
    await p.route('**/input', async (route) => {
      box.hc('keys', 't1', 'Enter')
      await p.locator('#promptScreen').getByText('Next prompt').waitFor()
      await route.continue()
    })
    const result = p.waitForResponse((r) => r.url().endsWith('/input'))
    await p.locator('#ask').getByRole('button', { name: 'Enter', exact: true }).click()
    assert.equal((await result).ok(), false)
    assert.equal(readFileSync(box.dir + '/answer', 'utf8'), '')
    assert.equal(writes.length, 1)
    await p.unroute('**/input')
    await p.locator('#notice').waitFor()
    const nextResponse = p.waitForResponse((r) => r.url().endsWith('/input'))
    await p.locator('#ask').getByRole('button', { name: 'Esc', exact: true }).click()
    assert.equal((await nextResponse).ok(), true)
    for (let i = 0; i < 30 && !readFileSync(box.dir + '/answer').length; i++) await p.waitForTimeout(20)
    assert.equal(readFileSync(box.dir + '/answer', 'utf8'), '\x1b')
  })

for (const [app, command] of [
  ['codex', '/new'],
  ['antigravity', '/clear'],
  ['claude-code', '/clear'],
]) {
  test(
    app + ' reset handles late native menus without blocked, retaining the same viewer and draft',
    async (t) => {
      const box = sandbox(t)
      box.run(
        '/bin/sh',
        '-c',
        String.raw`stty raw -echo
 printf '\033]7501;state=done:app=${app}\007\033[?2004hfirst'
 dd bs=1 count=${command.length + 1} > ${box.dir}/cmd 2>/dev/null
 printf '\033]7501;state=idle:app=${app}\007'
 sleep 1.4
 printf '\033[?25l\033[2J\033[H\033[7mUnmarked choice\033[0m'
 dd bs=1 count=1 > ${box.dir}/picked 2>/dev/null
 printf '\033[2J\033[H\033]7501;state=blocked:app=${app}:kind=question\007Another step'
 dd bs=1 count=1 >> ${box.dir}/picked 2>/dev/null
 printf '\033[?25h\033[2J\033[H\033]7501;state=idle:app=${app}\007ready'
 cat`,
      )
      const { page: p, errors } = await open(t, box, 360)
      let attaches = 0
      p.on('request', (r) => {
        if (r.url().endsWith('/stream') && r.postDataJSON().id && !r.postDataJSON().control) attaches++
      })
      await p.locator('#draft').fill('保留')
      await p.locator('#add').click()
      await p.locator('#menu button', { hasText: '重置会话' }).click()
      await p.locator('dialog .danger').click()
      const screen = p.locator('#promptScreen')
      await screen.getByText('Unmarked choice').waitFor()
      assert.equal(readFileSync(box.dir + '/cmd', 'utf8'), command + '\r')
      assert.equal(readFileSync(box.dir + '/picked', 'utf8'), '')
      assert.equal(await p.locator('#compose').isVisible(), false)
      await p.locator('#ask').getByRole('button', { name: 'Enter', exact: true }).click()
      await screen.getByText('Another step').waitFor()
      await p.locator('#promptTitle', { hasText: '等待回答' }).waitFor()
      assert.equal(await p.locator('#dismissPrompt').isVisible(), false)
      await p.locator('#ask').getByRole('button', { name: 'Esc', exact: true }).click()
      await p.locator('#draft').waitFor()
      assert.equal(await p.locator('#draft').inputValue(), '保留')
      assert.equal(await p.locator('#keys').isVisible(), false)
      assert.equal(readFileSync(box.dir + '/picked', 'utf8'), '\r\x1b')
      assert.equal(attaches, 0)
      assert.deepEqual(errors, [])
    },
  )
}
test('unreported menus reject a stale Enter, allow dismiss without typing', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    String.raw`stty raw -echo
 printf '\033]7501;state=idle:app=codex\007\033[?2004h\033[?25lChoice A'
 dd bs=1 count=1 >/dev/null 2>/dev/null
 printf '\033[2J\033[HChoice B'
 cat >${box.dir}/result`,
  )
  const { page: p, writes } = await open(t, box)
  const panel = p.locator('#promptScreen')
  await panel.getByText('Choice A').waitFor()
  await p.route('**/input', async (route) => {
    box.hc('keys', 't1', 'Enter')
    await panel.getByText('Choice B').waitFor()
    await route.continue()
  })
  const response = p.waitForResponse((r) => r.url().endsWith('/input'))
  await p.locator('#ask').getByRole('button', { name: 'Enter', exact: true }).click()
  assert.equal((await response).ok(), false)
  await p.locator('#dismissPrompt').click()
  await p.locator('#draft').waitFor()
  assert.equal(writes.length, 1)
  assert.equal(readFileSync(box.dir + '/result', 'utf8'), '')
})
test('split synchronized redraws leave chat alone, a new empty conversation retires the old messages', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    String.raw`stty raw -echo
 printf '\033]7501;state=idle:app=antigravity\007\033[?2004hfirst'
 dd bs=1 count=7 >/dev/null 2>/dev/null
 printf '\033[?2026h\033[?25lnew screen'
 sleep 0.4
 printf '\033[?25h\033[?2026lready'
 cat`,
  )
  const { page: p } = await open(t, box)
  await p.evaluate(() => {
    window.sawMenu = false
    new MutationObserver(() => {
      if (!document.querySelector('#ask').hidden) window.sawMenu = true
    }).observe(document.querySelector('#ask'), { attributes: true })
  })
  await p.locator('#draft').fill('/clear')
  await p.locator('#draft').press('Enter')
  await p.waitForFunction(() => document.querySelector('.xterm-rows').textContent.includes('ready'))
  await p.route('**/action', (r) =>
    r.request().postDataJSON().op === 'history'
      ? r.fulfill({ json: { key: 'new', items: [] } })
      : r.continue(),
  )
  await p.locator('#refresh').click()
  await p.locator('article').waitFor({ state: 'detached' })
  assert.equal(await p.locator('#keys').isVisible(), false)
  assert.equal(await p.evaluate(() => window.sawMenu), false)
})
