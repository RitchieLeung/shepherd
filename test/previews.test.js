import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs'
import { handler } from '../src/http.js'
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
  const server = createServer(
    handler({
      board: {},
      admit: (req) => (req.headers.cookie === 'owner' ? undefined : 401),
      herdr: { sessions: { preview: previews.read } },
    }),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port + '/shepherd/api/preview/'
  const get = (k = key) => fetch(base + k, { headers: { cookie: 'owner' } })
  assert.equal((await fetch(base + key)).status, 401)
  assert.equal((await get('1'.repeat(48))).status, 404)
  assert.equal((await get(encodeURIComponent(pic))).status, 404)
  const res = await get()
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/png')
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), png)
  writeFileSync(pic, '<html>bad</html>')
  assert.equal((await get()).status, 404)
  rmSync(pic)
  const other = join(home, 'else.png')
  writeFileSync(other, png)
  symlinkSync(other, pic)
  assert.equal((await get()).status, 404)
  rmSync(pic)
  writeFileSync(pic, png)
  now += 3600000
  assert.equal((await get()).status, 404)
})
