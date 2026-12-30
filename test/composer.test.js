import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { sandbox, web } from './fixture.js'
import { createBridge } from '../src/bridge.js'
import { setTimeout as delay } from 'node:timers/promises'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSVsAAAAASUVORK5CYII='
const apps = ['Codex', 'Antigravity', 'Claude Code']
async function setup(t, state) {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code']) {
    box.run(
      '/bin/sh',
      '-c',
      "stty raw -echo; printf '\\033]7501;state=" +
        state +
        ':app=' +
        app +
        "\\007\\033[?2004hterminal-only'; cat",
    )
  }
  const base = await web(t, box.socket),
    browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 390, height: 810 } })
  p.setDefaultTimeout(4000)
  await p.route('**/action', (r) =>
    r.request().postDataJSON().op === 'history'
      ? r.fulfill({ json: { key: 'key', items: [{ id: '1', role: 'assistant', text: '完成' }] } })
      : r.continue(),
  )
  await p.goto(base + 'panel')
  return p
}
for (const state of ['done', 'working']) {
  test('chat sends attachments once without opening the terminal when ' + state, async (t) => {
    const p = await setup(t, state)
    const requests = []
    p.on('request', (r) => {
      if (r.url().endsWith('/input')) requests.push(r.postDataJSON())
    })
    for (const app of apps) {
      await p.locator('.agent', { hasText: app }).click()
      await p.locator('article').waitFor()
      await p.locator('#draft').fill('两张图')
      const bytes = Buffer.from(
        await p.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]),
        'base64',
      )
      await p
        .locator('#file')
        .setInputFiles(
          ['one', 'two'].map((n) => ({ name: n + '.png', mimeType: 'image/png', buffer: bytes })),
        )
      await p.waitForFunction(() => document.images.length === 2)
      const send = p.locator('#send')
      assert.equal(await send.getAttribute('aria-label'), '发送')
      await send.click()
      await p.waitForFunction(() => document.images.length === 0)
      assert.equal(requests.length, 1)
      assert.equal(
        requests.shift().delivery,
        state === 'working' ? (app === 'Codex' ? 'steer' : 'queue') : 'send',
      )
      assert.equal(await p.locator('#keys').isVisible(), false)
      assert.equal(await p.locator('.echo').isVisible(), false)
      assert.equal(await p.locator('#notice').isVisible(), false)
      assert.equal(await p.locator('#ask').isVisible(), false)
      assert.equal(await p.locator('#draft').inputValue(), '')
      await p.locator('#back').click()
    }
  })
}
test('compact gives immediate feedback, preserves draft, does not open a terminal', async (t) => {
  const p = await setup(t, 'idle')
  for (const app of apps) {
    await p.locator('.agent', { hasText: app }).click()
    await p.locator('article').waitFor()
    await p.locator('#draft').fill('未发草稿')
    await p.locator('#context').click()
    await p.locator('#menu button', { hasText: '压缩上下文' }).click()
    await p.locator('#activity', { hasText: /压缩/ }).waitFor()
    await p.waitForFunction(
      () =>
        document.querySelector('.xterm-rows').textContent.includes('/compact') &&
        !document.querySelector('#add').disabled,
    )
    assert.equal(await p.locator('.echo').isVisible(), false)
    assert.equal(await p.locator('#keys').isVisible(), false)
    assert.equal(await p.locator('#draft').inputValue(), '未发草稿')
    await p.locator('#back').click()
  }
})
test('if Core becomes blocked during attachment paste, do not press Enter', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    "stty raw -echo; printf '\\033]7501;state=idle:app=codex\\007\\033[?2004h'; dd bs=1 count=1 2>/dev/null; printf '\\033]7501;state=blocked:app=codex:kind=question\\007'; cat",
  )
  await delay(200)
  const bridge = createBridge(box.socket)
  t.after(() => bridge.close())
  let r
  await bridge.open(
    {},
    (p) => (r = p.rows[0]),
    () => {},
  )
  const out = []
  const { ticket } = await bridge.open(
    { id: r.id, control: true },
    (p) => {
      if (p.data) out.push(Buffer.from(p.data, 'base64'))
    },
    () => {},
  )
  await assert.rejects(
    bridge.input({
      ticket,
      seq: 1,
      files: [png],
      caption: '先别发',
      expected: { state: r.state, turn: r.turn },
      delivery: 'send',
    }),
  )
  assert.ok(Buffer.concat(out).toString().includes('先别发'))
  assert.ok(!Buffer.concat(out).includes(13))
})

test('a completed turn accepts a normal reply without expanding a second composer', async (t) => {
  const p = await setup(t, 'done')
  const writes = []
  p.on('request', (r) => {
    if (r.url().endsWith('/input')) writes.push(r.postDataJSON())
  })
  for (const app of apps) {
    await p.locator('.agent', { hasText: app }).click()
    await p.locator('article').waitFor()
    await p.locator('#draft').fill('接着做')
    await p.locator('#send').click()
    await p.waitForFunction(() => !document.querySelector('#add').disabled)
    assert.equal(writes.length, 1)
    assert.equal(writes[0].caption, '接着做')
    assert.equal(writes.shift().delivery, 'send')
    assert.equal(await p.locator('#keys').isVisible(), false)
    assert.equal(await p.locator('.echo').isVisible(), false)
    await p.locator('#back').click()
  }
})
test('automatic compaction status disappears when the turn ends and the native receipt stays in history', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    "stty raw -echo; printf '\\033]7501;state=working:app=codex\\007\\033[?2004h• Compacting conversation (1s)\\r\\n'; dd bs=1 count=1 2>/dev/null; printf '\\033]7501;state=done:app=codex\\007'; cat",
  )
  const base = await web(t, box.socket),
    browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(4500)
  const items = [{ id: '1', role: 'assistant', text: '完成' }]
  await p.route('**/action', (r) =>
    r.request().postDataJSON().op === 'history' ? r.fulfill({ json: { key: 'key', items } }) : r.continue(),
  )
  await p.goto(base + 'panel')
  await p.locator('.agent').click()
  await p.locator('#activity', { hasText: '正在压缩上下文' }).waitFor()
  items.push({ id: '2', role: 'compact', text: '上下文已压缩 · 耗时 66 秒' })
  box.hc('keys', 't1', 'Enter')
  await p.locator('#activity').waitFor({ state: 'hidden' })
  await p.locator('.compaction', { hasText: '耗时 66 秒' }).waitFor()
  assert.equal(await p.locator('.echo').isVisible(), false)
})

for (const media of [false, true]) {
  test(
    'editing a completed turn returns to idle without losing submit: ' + (media ? 'image' : 'text'),
    async (t) => {
      const box = sandbox(t)
      for (const app of ['codex', 'antigravity', 'claude-code']) {
        box.run(
          'python3',
          '-I',
          '-c',
          String.raw`
import os, tty
tty.setraw(0)
with open("${box.dir}/${app}", "wb", buffering=0) as f:
    os.write(1, b"\033]7501;state=done:app=${app}\007\033[?2004h")
    f.write(os.read(0, 1))
    os.write(1, b"\033]7501;state=idle:app=${app}\007")
    while True:
        f.write(os.read(0, 4096))
`,
        )
      }
      const base = await web(t, box.socket),
        browser = await chromium.launch()
      t.after(() => browser.close())
      const p = await browser.newPage()
      p.setDefaultTimeout(4500)
      await p.goto(base + 'panel')
      for (const [i, app] of apps.entries()) {
        await p.locator('.agent', { hasText: app }).click()
        await p.locator('#empty').waitFor({ state: 'hidden' })
        await p.locator('#draft').fill('接着做')
        if (media) {
          const buffer = Buffer.from(
            await p.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]),
            'base64',
          )
          await p.locator('#file').setInputFiles({ name: 'one.png', mimeType: 'image/png', buffer })
          await p.waitForFunction(() => document.images.length === 1)
        }
        await p.locator('#draft').press('Enter')
        await p.waitForFunction(() => !document.querySelector('#add').disabled)
        assert.equal(await p.locator('#notice').innerText(), '')
        assert.equal(await p.locator('#draft').inputValue(), '')
        const path = box.dir + '/' + ['codex', 'antigravity', 'claude-code'][i]
        for (let n = 0; n < 30 && !readFileSync(path, 'utf8').includes('\r'); n++) await delay(30)
        const data = readFileSync(path, 'utf8')
        assert.equal(data.split('接着做').length, 2)
        assert.equal(data.split('\r').length, 2)
        assert.ok(data.endsWith('\r'))
        await p.locator('#back').click()
      }
    },
  )
}

test('a lost HTTP reply is recovered with a read and never another paste', async (t) => {
  const p = await setup(t, 'done')
  let writes = 0,
    reads = 0
  p.on('request', (r) => {
    if (r.url().endsWith('/action') && r.postDataJSON().op === 'receipt') reads++
  })
  await p.route('**/input', async (r) => {
    writes++
    assert.equal((await r.fetch()).status(), 204)
    await r.abort('failed')
  })
  await p.locator('.agent', { hasText: 'Codex' }).click()
  await p.locator('#draft').fill('一次即可')
  await p.locator('#send').click()
  await p.waitForFunction(() => !document.querySelector('#add').disabled)
  assert.equal(await p.locator('#draft').inputValue(), '')
  assert.equal(await p.locator('#notice').innerText(), '')
  assert.equal(writes, 1)
  assert.equal(reads, 1)
})

test('a question during a text send stops submission and distinguishes a pending paste', async (t) => {
  const box = sandbox(t)
  box.run(
    '/bin/sh',
    '-c',
    "stty raw -echo; printf '\\033]7501;state=done:app=codex\\007\\033[?2004h'; dd bs=1 count=1 2>/dev/null; printf '\\033]7501;state=blocked:app=codex:kind=question\\007'; cat > " +
      box.dir +
      '/received',
  )
  const base = await web(t, box.socket),
    browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(3500)
  await p.goto(base + 'panel')
  await p.locator('.agent').click()
  await p.locator('#draft').fill('等一下')
  await p.locator('#send').click()
  await p.waitForFunction(() => !document.querySelector('#add').disabled)
  assert.match(await p.locator('#notice').innerText(), /未按回车/)
  assert.equal(await p.locator('#draft').inputValue(), '等一下')
  assert.ok(!readFileSync(box.dir + '/received', 'utf8').includes('\r'))
})
