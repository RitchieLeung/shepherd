import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { start, startControl } from '../src/server.js'
import { issueCode } from '../src/control.js'

async function setup(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shepherd-control-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const socket = join(dir, 'missing.sock')
  let now = Date.now()
  const launch = async () => {
    const server = startControl(dir, 0, { SHEPHERD_HERDR_CORE_SOCKET: socket, ...env }, () => now)
    await once(server, 'listening')
    t.after(() => server.close())
    return server
  }
  const server = await launch()
  const port = server.address().port
  const host = env.SHEPHERD_ORIGIN ? new URL(env.SHEPHERD_ORIGIN).host : '127.0.0.1:' + port
  const origin = env.SHEPHERD_ORIGIN || 'http://' + host
  const call = (path, body, cookie, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/shepherd/' + path,
          method: body ? 'POST' : 'GET',
          headers: {
            host,
            ...(env.SHEPHERD_ORIGIN && { 'x-forwarded-proto': 'https' }),
            ...(cookie && { cookie }),
            ...(body && { origin, 'x-shepherd': '1', 'content-type': 'application/json' }),
            ...headers,
          },
        },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (part) => (text += part))
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              text,
              headers: res.headers,
              cookie: res.headers['set-cookie']?.[0]?.split(';')[0],
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  const code = () => issueCode(dir, now)
  const pair = (value = code(), headers) => call('api/pair', { code: value }, undefined, headers)
  return { dir, server, call, pair, code, advance: (ms) => (now += ms) }
}

test('standalone control gates the entire board before pairing, including previews, demo, history and writes', async (t) => {
  const { call, pair, code, server } = await setup(t)
  assert.equal(server.address().address, '127.0.0.1')
  const secret = code()
  const gate = await call('')
  assert.equal(gate.status, 200)
  assert.match(gate.text, /配对码/)
  assert.ok(!gate.text.includes(secret))
  assert.equal(gate.headers['cache-control'], 'no-store')
  for (const path of [
    'api/state',
    'api/history',
    'api/conversation',
    'api/preview/' + 'a'.repeat(48),
    'demo/api/state',
    'app.js',
  ]) {
    assert.equal((await call(path)).status, 401, path)
  }
  for (const path of [
    'screen',
    'action',
    'context',
    'launch',
    'workspaces',
    'session/prepare',
    'session/apply',
    'herdr/retry',
    'herdr/install/prepare',
    'herdr/install',
    'logout',
  ])
    assert.equal((await call('api/' + path, { op: 'create', title: 'denied' })).status, 401, path)
  assert.equal((await call('?code=' + secret)).text, gate.text)
  const login = await pair(secret.toLowerCase().replaceAll('-', ' '))
  assert.equal(login.status, 200)
  assert.match(login.headers['set-cookie'][0], /HttpOnly/)
  assert.match(login.headers['set-cookie'][0], /SameSite=Strict/)
  assert.ok(login.cookie && !login.text.includes(login.cookie.split('=')[1]))
  const { cookie } = login
  const snapshot = JSON.parse((await call('api/state', null, cookie)).text)
  assert.equal(snapshot.mode, 'control')
  assert.equal(snapshot.coreInstall, undefined)
  assert.equal((await call('api/herdr/install/prepare', {}, cookie)).status, 403)
  assert.equal((await call('api/herdr/install', { confirm: true }, cookie)).status, 403)
  assert.ok(snapshot.herdrSessions)
  assert.ok(!snapshot.canReply && !snapshot.canLaunch && !snapshot.canManage && !snapshot.canContext)
  assert.equal(snapshot.tasks.length, 0)
  assert.equal((await call('demo/api/state', null, cookie)).status, 404)
  assert.equal((await call('api/action', { op: 'create', title: 'allowed' }, cookie)).status, 200)
  assert.equal((await call('api/action', { op: 'reply', session: 'plain', text: 'hi' }, cookie)).status, 403)
  assert.equal((await call('api/launch', {}, cookie)).status, 403)
  assert.equal((await call('api/session/apply', {}, cookie)).status, 403)
  assert.equal((await call('api/context', {}, cookie)).status, 403)
  assert.equal((await call('api/state', null, cookie + '; ' + cookie)).status, 401)
})

test('pairing codes rotate, expire, are single use even for concurrent submissions and never stored in plaintext', async (t) => {
  const { call, pair, advance, code, dir } = await setup(t)
  const original = code()
  const current = code()
  assert.equal((await pair(original)).status, 401)
  advance(600001)
  assert.equal((await pair(current)).status, 401)
  const fresh = code()
  const attempts = await Promise.all([pair(fresh), pair(fresh)])
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 401])
  const cookie = attempts.find((r) => r.cookie).cookie
  for (const file of readdirSync(dir)) {
    const data = readFileSync(join(dir, file))
    for (const value of [fresh, fresh.replaceAll('-', ''), cookie.split('=')[1]])
      assert.ok(!data.includes(value))
  }
  advance(86400001)
  assert.equal((await call('api/state', null, cookie)).status, 401)
})

test('request checks precede pairing and mutations, and failed codes have a bounded retry rate', async (t) => {
  const { call, pair, advance, code } = await setup(t)
  const fresh = code()
  for (const headers of [
    { host: 'other.example' },
    { origin: 'null' },
    { origin: '' },
    { origin: 'https://other.example' },
    { 'x-shepherd': '' },
    { 'sec-fetch-site': 'cross-site' },
    { 'x-forwarded-proto': 'https' },
  ])
    assert.equal((await pair(fresh, headers)).status, 403)
  assert.equal((await pair(fresh, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await pair('x'.repeat(1500))).status, 413)
  for (let i = 0; i < 5; i++) assert.equal((await pair('wrong')).status, 401)
  assert.equal((await pair(fresh)).status, 429)
  advance(60001)
  const { cookie } = await pair(fresh)
  assert.ok(cookie)
  assert.equal((await call('api/logout', {}, cookie, { origin: 'https://other.example' })).status, 403)
  assert.equal((await call('api/state', null, cookie)).status, 200)
})

test('paired devices can sign out independently or revoke all sessions and outstanding codes', async (t) => {
  const { call, pair, code } = await setup(t)
  const a = (await pair()).cookie,
    b = (await pair()).cookie
  const state = async (cookie) => call('api/state', null, cookie)
  assert.equal(JSON.parse((await state(a)).text).access.devices, 2)
  const out = await call('api/logout', {}, a)
  assert.equal(out.status, 200)
  assert.match(out.headers['set-cookie'][0], /Max-Age=0/)
  assert.equal((await state(a)).status, 401)
  assert.equal((await state(b)).status, 200)
  const c = (await pair()).cookie,
    pending = code()
  assert.equal((await call('api/logout', { all: true }, b)).status, 200)
  assert.equal((await state(b)).status, 401)
  assert.equal((await state(c)).status, 401)
  assert.equal((await pair(pending)).status, 401)
})

test('HTTPS proxy mode pins one origin, requires trusted proxy headers and sets a secure host-only cookie', async (t) => {
  const { call, pair, code } = await setup(t, {
    SHEPHERD_ORIGIN: 'https://shepherd.example:8443',
    SHEPHERD_HERDR_CONTEXT: '1',
    SHEPHERD_HERDR_MANAGE: '1',
    SHEPHERD_HERDR_LAUNCH: '1',
  })
  const fresh = code()
  for (const headers of [
    { 'x-forwarded-proto': '' },
    { 'x-forwarded-proto': 'http' },
    { 'x-forwarded-proto': 'https,http' },
    { host: 'other.example', 'x-forwarded-host': 'shepherd.example:8443' },
    { origin: 'http://shepherd.example:8443' },
    { origin: 'https://shepherd.example' },
  ])
    assert.equal((await pair(fresh, headers)).status, 403)
  const login = await pair(fresh)
  assert.equal(login.status, 200)
  assert.match(login.cookie, /^__Host-/)
  assert.match(login.headers['set-cookie'][0], /; Secure/)
  assert.match(login.headers['set-cookie'][0], /Path=\//)
  assert.doesNotMatch(login.headers['set-cookie'][0], /Domain/i)
  const state = JSON.parse((await call('api/state', null, login.cookie)).text)
  assert.ok(state.canLaunch && state.canManage && state.canContext)
  assert.equal((await call('api/state', null, login.cookie, { host: '127.0.0.1:4317' })).status, 403)
})

test('control fails closed on ambiguous origins and legacy sockets, and normal startup stays read-only', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shepherd-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const origin of [
    'http://example.org',
    'https://user@example.org',
    'https://example.org/shepherd/',
    'https://example.org/?q',
    '*',
    'null',
  ])
    assert.throws(() => startControl(dir, 0, { SHEPHERD_ORIGIN: origin }), /SHEPHERD_ORIGIN/)
  assert.throws(() => startControl(dir, 0, { SHEPHERD_HERDR_SOCKET: '/legacy.sock' }), /Desktop/)
  const server = start(dir, 0, { core: join(dir, 'missing.sock'), sessions: true, manage: true })
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port + '/shepherd/'
  assert.equal((await fetch(base + 'api/state').then((r) => r.json())).herdrSessions, false)
  assert.equal((await fetch(base + 'api/pair', { method: 'POST' })).status, 404)
})

test('signing out while an upload is in progress stops the pending write before dispatch', async (t) => {
  const { server, call, pair } = await setup(t)
  const { cookie } = await pair()
  const port = server.address().port
  const req = request({
    hostname: '127.0.0.1',
    port,
    method: 'POST',
    path: '/shepherd/api/action',
    headers: {
      origin: 'http://127.0.0.1:' + port,
      'x-shepherd': '1',
      'content-type': 'application/json',
      cookie,
    },
  })
  const response = once(req, 'response')
  const received = once(server, 'request')
  req.write('{"op":"create",')
  await received
  assert.equal((await call('api/logout', {}, cookie)).status, 200)
  req.end('"title":"late"}')
  const [res] = await response
  res.resume()
  assert.equal(res.statusCode, 401)
  const state = await call('api/state', null, (await pair()).cookie)
  assert.equal(JSON.parse(state.text).tasks.length, 0)
})

test('restart invalidates devices and pending codes while retaining the local board', async (t) => {
  const { dir, server, call, pair, code } = await setup(t)
  const { cookie } = await pair()
  await call('api/action', { op: 'create', title: 'preserve' }, cookie)
  const pending = code()
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  assert.throws(code)
  const next = startControl(dir, port, { SHEPHERD_HERDR_CORE_SOCKET: join(dir, 'missing.sock') })
  await once(next, 'listening')
  t.after(() => next.close())
  assert.equal((await call('api/state', null, cookie)).status, 401)
  assert.equal((await pair(pending)).status, 401)
  const state = await call('api/state', null, (await pair()).cookie)
  assert.equal(JSON.parse(state.text).tasks[0].title, 'preserve')
})
