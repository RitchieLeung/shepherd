import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from '../src/server.js'
import { coreSocket, connectionIssue } from '../src/herdr-health.js'
import { herdrHelp } from '../public/dashboard.js'

test('Core endpoint follows the session runtime and state defaults without scanning other users', () => {
  assert.equal(
    coreSocket('/home/a', { XDG_RUNTIME_DIR: '/run/a', HC_SESSION: 'dev' }),
    '/run/a/herdr-core/dev.sock',
  )
  assert.equal(coreSocket('/home/a', {}, '/run/user/101'), '/run/user/101/herdr-core/default.sock')
  assert.equal(
    coreSocket('/home/a', { XDG_STATE_HOME: '/data' }, ''),
    '/data/herdr-core/default/default.sock',
  )
  assert.equal(coreSocket('/home/a', {}, ''), '/home/a/.local/state/herdr-core/default/default.sock')
  assert.throws(() => coreSocket('/home/a', { HC_SESSION: '../unsafe' }))
})

test('diagnose a missing default socket without guessing that every failure means an uninstalled app', () => {
  const home = '/private/home'
  const path = coreSocket(home)
  const diagnose = (code, found, socket = path) =>
    connectionIssue(code, socket, true, {
      home,
      paths: '/bin:/opt/tools',
      executable: (candidate) => candidate === found,
    })
  assert.equal(diagnose('ENOENT'), 'missing')
  assert.equal(diagnose('ENOENT', home + '/.local/bin/herdr-app'), 'stopped')
  assert.equal(diagnose('ENOENT', '/Applications/Herdr.app/Contents/MacOS/Herdr'), 'stopped')
  assert.equal(diagnose('ENOENT', home + '/Applications/Herdr.app/Contents/MacOS/Herdr'), 'stopped')
  assert.equal(diagnose('ENOENT', '/opt/tools/herdr-core'), 'coreStopped')
  assert.equal(diagnose('ECONNREFUSED'), 'stopped')
  assert.equal(diagnose('ENOENT', null, '/other.sock'), 'socket')
  assert.equal(diagnose('ECONNREFUSED', null, '/other.sock'), 'socket')
  assert.equal(diagnose('EPERM'), 'permission')
  assert.equal(diagnose('EACCES'), 'permission')
  assert.equal(diagnose('ETIMEDOUT'), 'connection')
  assert.equal(diagnose(undefined), 'connection')
  assert.equal(connectionIssue('ENOENT', '/legacy.sock', false), 'legacy')
  assert.match(herdrHelp({ issue: 'missing' }).title, /未检测到/)
  assert.match(herdrHelp({ issue: 'stopped' }).message, /打开 Herdr/)
  assert.match(herdrHelp({ issue: 'coreStopped' }).message, /herdr-core server start/)
  assert.match(herdrHelp({ issue: 'socket' }).message, /SHEPHERD_HERDR_CORE_SOCKET/)
  assert.match(herdrHelp({ connected: true, count: 0 }).message, /Codex/)
})

async function until(condition) {
  const end = Date.now() + 7000
  while (Date.now() < end) {
    if (await condition()) return
    await delay(30)
  }
  assert.fail('timed out waiting for Herdr')
}

test('offline board remains usable, detects a late Core, reconnects after shutdown, preserves data and exposes no machine details', async (t) => {
  const dir = mkdtempSync('/tmp/shepherd-late-')
  const core = dir + '/private-name.sock'
  const app = start(dir, 0, { core })
  await once(app, 'listening')
  const origin = 'http://127.0.0.1:' + app.address().port
  const base = origin + '/shepherd/'
  const get = async (prefix = '') => (await fetch(base + prefix + 'api/state')).json()
  const post = (path, body = {}, headers = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-shepherd': '1', origin, ...headers },
      body: JSON.stringify(body),
    })
  let stream
  const calls = []
  let terminals = []
  const service = createServer((c) => {
    c.on('error', () => {})
    c.once('data', (raw) => {
      const { id, method } = JSON.parse(raw)
      calls.push(method)
      const line = JSON.stringify({ id, result: { terminals } }) + '\n'
      if (method === 'events.subscribe') {
        stream = c
        c.write(line)
      } else c.end(line)
    })
  })
  t.after(async () => {
    stream?.destroy()
    if (service.listening) service.close()
    await new Promise((resolve) => app.close(resolve))
    rmSync(dir, { force: true, recursive: true })
  })
  await until(async () => (await get()).herdr.issue === 'socket')
  assert.ok(!JSON.stringify(await get()).includes('private-name'))
  assert.equal((await post('api/action', { op: 'create', title: '独立待办' })).status, 200)
  assert.equal((await get('demo/')).herdr, undefined)
  assert.equal((await post('demo/api/herdr/retry')).status, 403)
  for (const prefix of ['', 'demo/']) {
    assert.equal((await post(prefix + 'api/herdr/install/prepare')).status, 403)
    assert.equal((await post(prefix + 'api/herdr/install', { confirm: true })).status, 403)
  }
  assert.equal((await post('api/herdr/retry', { path: '/tmp/fake.sock' })).status, 400)
  assert.equal((await post('api/herdr/retry', {}, { origin: 'https://elsewhere.invalid' })).status, 403)
  service.listen(core)
  await once(service, 'listening')
  assert.equal((await post('api/herdr/retry')).status, 200)
  await until(async () => stream && (await get()).herdr.connected)
  assert.equal((await get()).herdr.issue, undefined)
  assert.equal((await get()).herdr.count, 0)
  stream.destroy()
  await new Promise((resolve) => service.close(resolve))
  await until(async () => !(await get()).herdr.connected)
  terminals = [
    { address: 't1', state: 'live', status: { app: 'codex', state: 'idle' }, pid: 12, created_ms: 1 },
  ]
  service.listen(core)
  await once(service, 'listening')
  await until(async () => (await get()).herdr.count === 1)
  const state = await get()
  assert.equal(state.tasks[0].title, '独立待办')
  assert.equal(state.agents[0].name, 'Codex')
  assert.deepEqual([...new Set(calls)].sort(), ['events.subscribe', 'terminal.list'])
})
