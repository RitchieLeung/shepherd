import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs'
import { sandbox, web } from './fixture.js'
import { chromium } from 'playwright'
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
test('authenticated image links come only from assistant Markdown in the Codex outputs directory', async (t) => {
  const { imagePreviews } = await import('../src/previews.js')
  const home = realpathSync(mkdtempSync('/tmp/shepherd-previews-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, '2026-12-18', 'work', 'outputs')
  mkdirSync(dir, { recursive: true })
  const pic = join(dir, '手机 效果.png')
  writeFileSync(pic, png)
  let now = 0
  const previews = imagePreviews(home, () => now)
  const link = (path) => '[效果](<' + path + '>)'
  const m = { role: 'assistant', text: link(pic) }
  previews.grant([m])
  const key = m.previews?.[encodeURI(pic)]
  assert.match(key, /^[a-f0-9]{48}$/)
  const again = { role: 'assistant', text: link(pic) }
  previews.grant([again])
  assert.deepEqual(again.previews, m.previews)
  const blocked = [
    { role: 'user', text: link(pic) },
    { role: 'assistant', text: '`' + link(pic) + '`' },
    { role: 'assistant', text: '~~~\n' + link(pic) + '\n~~~' },
    ...[
      '/etc/test.png',
      dir + '/../other.png',
      dir + '/file.html',
      dir + '/a.svg',
      dir + '/%2e%2E/a.png',
      dir + '/x%00.png',
      dir + '/nested%2F..%2Fprivate.png',
    ].map((path) => ({ role: 'assistant', text: link(path) })),
  ]
  previews.grant(blocked)
  assert.ok(blocked.every((m) => !m.previews))
  const get = (id = key) => previews.read(id)
  assert.equal(await get('1'.repeat(48)), undefined)
  assert.equal(await get(pic), undefined)
  assert.deepEqual(await get(), { type: 'image/png', data: png })
  const inline = { role: 'assistant', text: '!' + link(pic) }
  previews.grant([inline])
  assert.deepEqual(inline.previews, m.previews)
  const remote = { role: 'assistant', text: link(pic) }
  previews.grant([remote], true)
  assert.equal(remote.previews, undefined)
  writeFileSync(pic, '<html>bad</html>')
  assert.equal(await get(), undefined)
  rmSync(pic)
  const other = join(home, 'else.png')
  writeFileSync(other, png)
  symlinkSync(other, pic)
  assert.equal(await get(), undefined)
  rmSync(pic)
  writeFileSync(pic, png)
  now += 3600000
  assert.equal(await get(), undefined)
})

test('assistant links open on demand, with safe fallback and no navigation to local paths', async (t) => {
  const box = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code'])
    box.run('/bin/sh', '-c', `printf '\\033]7501;state=done:app=${app}\\007hello'; stty raw -echo; cat`)
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 390, height: 810 } })
  p.setDefaultTimeout(3000)
  const pic = '/Users/example/Documents/Codex/2026-12-18/job/outputs/桌面 效果.png'
  const text =
    '[查看桌面效果](<' +
    pic +
    '>) · [查看手机效果](/tmp/mobile.png)\n\n' +
    '[旧图](/old.png) ![截图](<' +
    pic +
    '>) [网页](https://example.org/) [危险](javascript:alert) [外部](//example.org)\n\n' +
    '`[不要解析](/tmp/a.png)`'
  const denied = (id, origin) =>
    fetch(base + 'preview', {
      method: 'POST',
      headers: { origin, 'x-live': '1' },
      body: JSON.stringify({ id }),
    })
  assert.equal((await denied(pic, 'https://other.invalid')).status, 403)
  assert.equal((await denied(pic, new URL(base).origin)).status, 404)
  const requests = []
  await p.route('**/action', (r) => {
    if (r.request().postDataJSON().op !== 'history') return r.continue()
    return r.fulfill({
      json: {
        key: 'example',
        items: [
          { id: '1', role: 'assistant', text, previews: { [encodeURI(pic)]: 'abc', '/old.png': 'expired' } },
        ],
      },
    })
  })
  await p.route('**/preview', (r) => {
    requests.push(r.request().postDataJSON())
    if (r.request().postDataJSON().id === 'expired') return r.fulfill({ status: 404 })
    return r.fulfill({ contentType: 'image/png', body: png })
  })
  await p.goto(base + 'panel')
  for (const app of ['Codex', 'Antigravity', 'Claude Code']) {
    await p.locator('.agent', { hasText: app }).click()
    const msg = p.locator('article.assistant')
    await msg.waitFor()
    assert.equal(await msg.locator('a').count(), 1)
    assert.equal(await msg.locator('a').getAttribute('href'), 'https://example.org/')
    assert.equal(await msg.locator('button').count(), 4)
    assert.equal(requests.length, 0)
    await msg.getByText('查看桌面效果', { exact: true }).click()
    await p.waitForFunction(() => document.querySelector('dialog img')?.naturalWidth === 1)
    assert.deepEqual(requests.splice(0), [{ id: 'abc' }])
    const zoom = p.getByRole('button', { name: '原图大小' })
    await zoom.click()
    assert.equal(await zoom.getAttribute('aria-pressed'), 'true')
    await p.keyboard.press('Escape')
    await msg.getByText('旧图', { exact: true }).click()
    await p
      .locator('dialog')
      .getByText(/图片不可用/)
      .waitFor()
    assert.deepEqual(requests.splice(0), [{ id: 'expired' }])
    await p.keyboard.press('Escape')
    await msg.getByText('查看手机效果', { exact: true }).click()
    await p.locator('dialog').getByText('/tmp/mobile.png', { exact: true }).waitFor()
    assert.equal(requests.length, 0)
    await p.getByRole('button', { name: '关闭预览' }).click()
    await p.locator('#back').click()
  }
})
