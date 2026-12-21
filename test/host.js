// Isolated Cordis + DSH HTTP services. No profile, credentials on disk, or live Agent.
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import * as plugin from '../src/plugin.js'
const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim()
const requireDSH = createRequire(join(root, '@deepseek-ai/dsh/package.json'))
const load = (name) => import(requireDSH.resolve('@deepseek-ai/' + name))
const { Context } = await load('cordis')
const { WebServer } = await load('dsh-host-webserver')
const connection = await load('dsh-client-connection')
const dir = mkdtempSync(join(tmpdir(), 'shepherd-host-'))
const ctx = new Context()
const session = { id: 'synthetic', header: { createdAt: 12, cwd: '/test/fixture' } }
const messages = []
const agent = {
  id: session.id,
  session,
  followup(m) {
    messages.push(m)
  },
}
ctx.provide('credentials', { modifyRecord: (_key, fn) => fn(undefined) })
ctx.provide('agents', { list: () => [agent], get: (id) => (id === session.id ? agent : undefined) })
for (const key of [
  'SHEPHERD_HERDR_CORE_SOCKET',
  'SHEPHERD_HERDR_SOCKET',
  'SHEPHERD_MODEL_URL',
  'SHEPHERD_MODEL',
  'SHEPHERD_MODEL_KEY',
  'SHEPHERD_ALLOW_REPLY',
])
  delete process.env[key]
const desktop = process.env.SHEPHERD_TEST_CORE
if (desktop) process.env.SHEPHERD_HERDR_CORE_SOCKET = desktop
process.env.SHEPHERD_DSH_DB = join(dir, 'test.sqlite')
try {
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(connection)
  const origin = ctx.webServer.getOrigin()
  const base = origin + '/shepherd/'
  const url = base + 'api/state'
  ctx.webServer.register({
    kind: 'exact',
    path: '/',
    handler: (req, res) => {
      if (ctx.connection.authorizeIndex(req, res)) res.end()
    },
  })
  const login = await fetch(ctx.connection.authenticatedUrl(origin), { redirect: 'manual' })
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const get = async () => {
    const r = await fetch(url, { headers: { cookie } })
    assert.equal(r.status, 200)
    return r.json()
  }
  const post = async (data) =>
    fetch(base + 'api/action', {
      method: 'POST',
      headers: { cookie, origin, 'Content-Type': 'application/json', 'X-Shepherd': '1' },
      body: JSON.stringify(data),
    })
  const mounted = await ctx.plugin(plugin)
  assert.equal((await fetch(url)).status, 401)
  assert.equal((await fetch(url, { headers: { cookie, origin: 'https://other.invalid' } })).status, 403)
  assert.equal((await fetch(base, { headers: { cookie } })).status, 200)
  const checkDesktop = async () => {
    const end = Date.now() + 5000
    while (Date.now() < end) {
      const s = await get()
      if (s.herdr?.connected) {
        const rows = s.agents.filter((a) => a.id.startsWith('herdr:') && a.status !== 'offline')
        assert.ok(rows.length > 0)
        assert.equal(rows.length, s.herdr.count)
        assert.equal((await post({ op: 'take', session: rows[0].id })).status, 403)
        console.log('DSH owner sees ' + rows.length + ' Herdr agents, take disabled')
        return
      }
      await delay(50)
    }
    assert.fail('No desktop sync')
  }
  if (desktop) await checkDesktop()
  else assert.equal((await get()).agents.length, 1)
  assert.equal((await post({ op: 'take', session: agent.id })).status, 403)
  const emit = (type, seq, data) => ctx.emit('session/event', session, { type, seq, data, time: Date.now() })
  emit('turn/start', 1, { turn: 1 })
  emit('assistant/message', 2, { message: { content: [{ type: 'text', text: '继续吗？' }] } })
  emit('turn/end', 3, { reason: { kind: 'completed' } })
  const item = (await get()).tasks.find((t) => t.session === agent.id)
  assert.equal(item.detail, '继续吗？')
  await mounted.dispose()
  assert.equal((await fetch(url, { headers: { cookie } })).status, 404)
  process.env.SHEPHERD_ALLOW_REPLY = '1'
  const again = await ctx.plugin(plugin)
  if (desktop) await checkDesktop()
  assert.equal((await get()).tasks.find((t) => t.session === agent.id).id, item.id)
  assert.equal((await post({ op: 'take', session: agent.id })).status, 200)
  const lease = (await get()).agents.find((a) => a.id === agent.id).lease
  const msg = { op: 'reply', session: agent.id, lease, text: '只运行检查' }
  assert.equal((await post(msg)).status, 200)
  assert.equal(messages[0].content[0].text, '只运行检查')
  ctx.emit('agent/disposed', { agent })
  assert.equal((await post(msg)).status, 409)
  assert.equal(messages.length, 1)
  await again.dispose()
  if (desktop) delete process.env.SHEPHERD_HERDR_CORE_SOCKET
  const only = await ctx.plugin(plugin, {
    database: join(dir, 'herdr-only.sqlite'),
    herdrOnly: true,
    herdrCoreSocket: desktop,
  })
  const restricted = await get()
  assert.equal(restricted.canReply, false)
  assert.ok(!restricted.agents.some((a) => a.id === session.id))
  if (desktop) await checkDesktop()
  await only.dispose()
  console.log(
    'DSH host integration passed (isolated Cordis, HTTP, signed cookie, events, reload, reply gate)',
  )
} finally {
  await ctx.fiber.dispose()
  rmSync(dir, { recursive: true, force: true })
}
