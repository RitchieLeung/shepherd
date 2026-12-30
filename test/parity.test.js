import test from 'node:test'
import assert from 'node:assert/strict'
import { sandbox, web } from './fixture.js'
import { chromium } from 'playwright'
import { stage, stats, commands, submissionKey } from '../public/model.js'

test('Core turn semantics and display-only context across providers', () => {
  for (const app of ['Codex', 'Antigravity', 'Claude Code']) {
    const r = { app, turn: 6, seen: 5, state: 'idle' }
    assert.equal(stage(r), 'unread')
    assert.equal(stage({ ...r, seen: 6 }), 'idle')
    assert.equal(stage({ ...r, state: 'blocked' }), 'attention')
    assert.equal(stage({ ...r, state: 'working' }), 'working')
    assert.ok(commands(app).some((x) => x[0] === 'model'))
  }
  assert.equal(stats('Context █░ 13% | Usage 0%').usage, 13)
  assert.equal(stats('Context 84% left').usage, 16)
  assert.equal(stats('Usage 50%').usage, undefined)
})
test('board, unread, task lifecycle, independent drafts, / menu and keyboard on all three', async (t) => {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code'])
    box.run(
      '/bin/sh',
      '-c',
      `printf '\\033]7501;state=idle:app=${app}\\007Pick anything 甲乙'; stty raw -echo; cat`,
    )
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 390, height: 820 } })
  p.setDefaultTimeout(5000)
  const errors = [],
    inputs = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('request', (r) => {
    if (r.url().endsWith('/input')) inputs.push(r.postDataJSON())
  })
  await p.goto(base + 'panel')
  const click = (s) => p.locator(s).first().click()
  for (const app of ['Codex', 'Antigravity', 'Claude Code']) {
    await p.locator('.agent', { hasText: app }).click()
    await p
      .locator('#reader')
      .getByText(/Pick anything/)
      .first()
      .waitFor()
    await p.locator('#draft').fill('/mo')
    await p.locator('#hints button').first().waitFor()
    await p.locator('#draft').fill('草稿' + app)
    await click('#back')
  }
  assert.equal(inputs.length, 0)
  await p.locator('.agent', { hasText: 'Codex' }).click()
  assert.equal(await p.locator('#draft').inputValue(), '草稿Codex')
  await click('#todo')
  await p.locator('dialog input').fill('检查测试')
  await click('dialog .primary')
  await click('#back')
  await click('#bottom [data-page=inbox]')
  await p.locator('#groups .entry', { hasText: '检查测试' }).waitFor()
  await click('.entry .finish')
  await click('#bottom [data-page=done]')
  await p.locator('#groups .entry', { hasText: '检查测试' }).waitFor()
  await p.reload()
  await click('#bottom [data-page=done]')
  await p.locator('#groups .entry', { hasText: '检查测试' }).waitFor()
  assert.deepEqual(errors, [])
})
test(
  'message goes through Core once, change of turn or blocked state refuses delivery',
  { timeout: 30000 },
  async (t) => {
    const box = sandbox(t)
    box.run(
      '/bin/sh',
      '-c',
      "printf '\\033]7501;state=working:app=codex\\007\\033]7501;state=idle:app=codex\\007\\033[?2004hhi'; stty raw -echo; cat",
    )
    const base = await web(t, box.socket)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const p = await browser.newPage()
    const writes = []
    p.on('request', (r) => {
      if (r.url().endsWith('/action') && r.postDataJSON().op === 'message') writes.push(r.postDataJSON())
    })
    await p.goto(base + 'panel')
    await p.locator('.agent').click()
    const draft = p.locator('#draft')
    await draft.fill('第一行')
    await draft.press('Shift+Enter')
    await draft.pressSequentially('test')
    await draft.press('Enter')
    await p.waitForFunction(() => document.querySelector('#reader').textContent.includes('第一行'))
    await p.waitForFunction(() => document.querySelector('#draft').value === '')
    assert.equal(writes.length, 1)
    assert.equal(writes[0].text, '第一行\ntest')
    const response = await p.evaluate(
      async (b) =>
        (
          await fetch('action', {
            method: 'POST',
            headers: { 'X-Live': '1' },
            body: JSON.stringify({ ...b, requestId: undefined, turn: 31 }),
          })
        ).status,
      writes[0],
    )
    assert.equal(response, 409)
  },
)

test('structured chat renders Markdown, holds position when prepending, keeps per-session labels and drops active HTML', async (t) => {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code']) {
    box.run(
      '/bin/sh',
      '-c',
      "printf '\\033]7501;state=done:app=" + app + "\\007\\033[?2004hhello'; stty raw -echo; cat",
    )
  }
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(5000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/action', async (r) => {
    const b = r.request().postDataJSON()
    if (b.op !== 'history') return r.continue()
    const items = Array.from({ length: 24 }, (_, i) => ({
      id: String((b.before ? 0 : 24) + i),
      role: i % 2 ? 'assistant' : 'user',
      text:
        i % 2
          ? '**检查结果**\n\n| 场景 | 结果 |\n| --- | --- |\n| 对话 | 正常 |\n\n[查看详情](https://example.org/) <script>throw Error()</script>'
          : '检查一下',
    }))
    return r.fulfill({ json: { key: b.id, before: b.before ? null : 24, items } })
  })
  await p.goto(base + 'panel')
  for (const app of ['Codex', 'Antigravity', 'Claude Code']) {
    await p.locator('.agent', { hasText: app }).click()
    await p.locator('article table').first().waitFor()
    assert.equal(await p.locator('article script').count(), 0)
    assert.equal(await p.locator('article.user').count(), 12)
    assert.equal(await p.locator('article a').first().getAttribute('href'), 'https://example.org/')
    await p.locator('.earlier').click()
    await p.waitForFunction(() => document.querySelectorAll('article').length === 48)
    assert.ok(await p.locator('#reader').evaluate((e) => e.scrollTop > 100))
    await p.locator('#tail').click()
    await p.locator('#tail').waitFor({ state: 'hidden' })
    await p.locator('#back').click()
  }
  assert.deepEqual(errors, [])
})

test('three CLI working modes match native Enter default and alternate keys with no automatic retries', async (t) => {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code'])
    box.run(
      '/bin/sh',
      '-c',
      "printf '\\033]7501;state=working:app=" + app + "\\007\\033[?2004hgo'; stty raw -echo; cat",
    )
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(5000)
  const keys = []
  p.on('request', (r) => {
    if (r.url().endsWith('/input')) keys.push(r.postDataJSON())
  })
  await p.goto(base + 'panel')
  for (const [app, normal, alternate] of [
    ['Codex', '\r', '\t'],
    ['Claude Code', '\r', '\x1b[13;5u'],
    ['Antigravity', '\r', '\x1bm'],
  ]) {
    await p.locator('.agent', { hasText: app }).click()
    await p.locator('#empty').waitFor({ state: 'hidden' })
    for (const [key, expected] of [
      ['Enter', normal],
      ['Control+Enter', alternate],
    ]) {
      await p.locator('#draft').fill('下一条')
      await p.locator('#draft').press(key)
      await p.waitForFunction(() => !document.querySelector('#draft').value)
      assert.equal(keys.length, 1)
      assert.equal(keys[0].caption, '下一条')
      assert.equal(submissionKey(app, keys.shift().delivery), expected)
    }
    await p.locator('#back').click()
  }
})

test('history refresh failures never append terminal chrome to chat, even during retries', async (t) => {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code'])
    box.run(
      '/bin/sh',
      '-c',
      "printf '\\033]7501;state=idle:app=" + app + "\\007terminal-only'; stty raw -echo; cat",
    )
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(4500)
  let fail = false
  await p.route('**/action', async (r) => {
    const b = r.request().postDataJSON()
    if (b.op !== 'history') return r.continue()
    if (fail) return r.fulfill({ body: 'null', contentType: 'application/json' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    return r.fulfill({ json: { key: b.id, items: [{ id: '1', role: 'assistant', text: '已核对的回复' }] } })
  })
  await p.goto(base + 'panel')
  for (const app of ['Codex', 'Antigravity', 'Claude Code']) {
    await p.locator('.agent', { hasText: app }).click()
    await p.locator('#empty').waitFor({ state: 'hidden' })
    await p.waitForTimeout(140)
    assert.equal(await p.locator('.echo').isVisible(), false)
    await p.locator('article').waitFor()
    fail = true
    await p.locator('#refresh').click()
    await p.locator('.source').waitFor()
    assert.equal(await p.locator('.echo').isVisible(), false)
    assert.equal((await p.locator('article').textContent()).trim(), '已核对的回复')
    await p.locator('#keysToggle').click()
    await p.locator('.echo').waitFor()
    await p.locator('#keysToggle').click()
    fail = false
    await p.locator('#refresh').click()
    await p.locator('.source').waitFor({ state: 'hidden' })
    assert.equal(await p.locator('article').count(), 1)
    await p.locator('#back').click()
  }
})
