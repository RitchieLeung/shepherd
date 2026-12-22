import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

const run = promisify(execFile)
test('managed CLI keeps the paired board running without Herdr, reports recovery and only stops its own service', async (t) => {
  const dir = mkdtempSync('/tmp/shepherd-cli-')
  const socket = join(dir, 'delayed.sock')
  const env = { HOME: dir, PATH: process.env.PATH, PORT: '0', SHEPHERD_HERDR_CORE_SOCKET: socket }
  const cli = async (...args) =>
    (
      await run(process.execPath, [import.meta.dirname + '/../shepherd', ...args], {
        cwd: dir,
        env,
        timeout: 10000,
      })
    ).stdout
  const calls = []
  const core = createServer((c) => {
    c.on('error', () => {})
    c.once('data', (raw) => {
      const { id, method } = JSON.parse(raw)
      calls.push(method)
      const line = JSON.stringify({ id, result: { terminals: [] } }) + '\n'
      if (method === 'events.subscribe') c.write(line)
      else c.end(line)
    })
  })
  t.after(async () => {
    await cli('stop').catch(() => {})
    if (core.listening) core.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.match(await cli('status'), /未运行/)
  await assert.rejects(cli('pair'))
  const first = await cli('start')
  assert.match(first, /未连上指定/)
  assert.match(first, /仅本机.*Tailscale Serve.*Cloudflare Tunnel/)
  assert.doesNotMatch(first, /delayed.sock|[A-Z2-9]{4}(-[A-Z2-9]{4}){2}/)
  const base = first.match(/http:\/\/127\.0\.0\.1:\d+\/shepherd\//)[0]
  assert.ok((await cli('start')).includes(base))
  assert.ok((await cli('status')).includes(base))
  assert.equal((await fetch(base + 'api/state')).status, 401)
  const code = (await cli('pair')).match(/[A-Z2-9]{4}(-[A-Z2-9]{4}){2}/)[0]
  const headers = { origin: new URL(base).origin, 'content-type': 'application/json', 'x-shepherd': '1' }
  const login = await fetch(base + 'api/pair', { method: 'POST', headers, body: JSON.stringify({ code }) })
  assert.equal(login.status, 200)
  headers.cookie = login.headers.get('set-cookie').split(';')[0]
  core.listen(socket)
  await once(core, 'listening')
  const check = await fetch(base + 'api/herdr/retry', { method: 'POST', headers, body: '{}' })
  assert.equal(check.status, 200)
  assert.match(await cli('status'), /Herdr 已连接/)
  assert.equal((await fetch(base + 'api/state', { headers })).status, 200)
  assert.match(await cli('stop'), /已停止/)
  assert.match(await cli('status'), /未运行/)
  await assert.rejects(fetch(base + 'api/state'))
  assert.ok(core.listening)
  const previousCalls = calls.length
  const local = await cli('start', '--local')
  assert.match(local, /演示空间/)
  assert.doesNotMatch(local, /Tailscale|Cloudflare/)
  const demo = local.match(/http:\/\/127\.0\.0\.1:\d+\/shepherd\/demo\//)[0]
  assert.equal((await (await fetch(demo + 'api/state')).json()).mode, 'demo')
  await delay(100)
  assert.equal(calls.length, previousCalls)
  await assert.rejects(cli('pair'))
  assert.match(await cli('stop'), /已停止/)
  assert.match(await cli('stop'), /未运行/)
  env.SHEPHERD_ORIGIN = 'https://desktop.example.ts.net'
  const remote = await cli('start')
  assert.ok(remote.includes(env.SHEPHERD_ORIGIN + '/shepherd/'))
  assert.doesNotMatch(remote, /仅本机|Tailscale|Cloudflare/)
})

test('CLI refuses a port occupied by an unrelated service and leaves it running', async (t) => {
  const dir = mkdtempSync('/tmp/shepherd-cli-')
  const other = createServer().listen(0, '127.0.0.1')
  await once(other, 'listening')
  const env = {
    HOME: dir,
    PATH: process.env.PATH,
    PORT: String(other.address().port),
    SHEPHERD_HERDR_CORE_SOCKET: join(dir, 'none.sock'),
  }
  const cli = async (cmd) =>
    run(process.execPath, [import.meta.dirname + '/../shepherd', cmd], { cwd: dir, env, timeout: 10000 })
  t.after(() => {
    other.close()
    rmSync(dir, { force: true, recursive: true })
  })
  await assert.rejects(cli('start'), /端口/)
  await cli('stop')
  assert.ok(other.listening)
})
