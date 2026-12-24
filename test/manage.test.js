import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Board } from '../src/board.js'
import { handler } from '../src/http.js'
import { coreRows, HerdrMirror } from '../src/herdr.js'
import { paneIndex, sessionManager } from '../src/herdr-manage.js'

function fixture(t, { split = false, local = false, secondTab = false } = {}) {
  const board = new Board()
  t.after(() => board.close())
  const mirror = new HerdrMirror(board, 'core')
  const prefix = local ? '' : 'private/'
  const target = { id: 'p1', type: 'block', content: { terminal: 't1' } }
  const sibling = { id: 'p2', type: 'block', content: { terminal: 't2' } }
  const tab = {
    id: 'tb1',
    root: { type: 'row', children: [target, ...(split ? [{ type: 'column', children: [sibling] }] : [])] },
  }
  const space = { id: 'sp1', tabs: [tab, ...(secondTab ? [{ id: 'tb2', root: sibling }] : [])] }
  const doc = { version: 1, value: { spaces: [space] } }
  const raw = {
    address: prefix + 't1',
    created_ms: 9,
    pid: 10,
    state: 'live',
    reported: true,
    status: { app: 'codex', state: 'done' },
    turn: 4,
    status_ms: 200,
    labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tb1', where: '项目 / 1' },
    foreground: local ? { name: 'codex', pid: 11 } : null,
  }
  const rows = () => coreRows([raw])
  const routes = mirror.sync(rows())
  const id = [...routes.keys()][0]
  const calls = []
  const fx = { board, target, tab, space, raw, doc, routes, id, calls, connected: true }
  const manager = sessionManager({
    board,
    signal: new AbortController().signal,
    rowFor: (key) => fx.connected && routes.get(key),
    list: async () => {
      fx.onList?.()
      return rows()
    },
    layout: async (on) => {
      assert.equal(on, local ? undefined : 'private')
      return structuredClone(doc)
    },
    desktop: async (args) => {
      if (args[0] === 'ls')
        return {
          spaces: [
            {
              id: prefix + 'sp1',
              tabs: space.tabs.map((t) => ({
                id: prefix + t.id,
                terminals:
                  t === tab
                    ? [
                        { terminal: raw.address, pane: fx.override || prefix + 'p1' },
                        ...(split ? [{ terminal: prefix + 't2', pane: prefix + 'p2' }] : []),
                      ]
                    : [],
              })),
            },
          ],
        }
      calls.push(args)
      if (fx.fail) throw Error('private CLI diagnostic')
      if (fx.skip) return { ok: true }
      if (args[1] === 'pane.rename') target.title = JSON.parse(args[2]).name
      else {
        if (split) tab.root.children.shift()
        else space.tabs.shift()
        if (!space.tabs.length) doc.value.spaces = []
        raw.state = 'exited'
      }
      doc.version++
      return { ok: true }
    },
    exclusive: async (session, fn) => fn(),
    waitMs: 15,
  })
  fx.manager = manager
  fx.prepare = (op) => manager.prepare({ op, session: id })
  fx.apply = (op, grant, more = {}) =>
    manager.apply({
      op,
      session: id,
      ticket: grant.ticket,
      ...(op === 'delete' ? { confirm: grant.scope } : { name: '新名字' }),
      ...more,
    })
  return fx
}
test('pane titles come from matched layout blocks only, including nested remote splits', (t) => {
  const f = fixture(t, { split: true })
  f.target.title = '同名 & 验收'
  const panes = paneIndex(f.doc.value, 'private')
  assert.equal(panes.get('private/t1').pane, 'private/p1')
  assert.equal(panes.get('private/t1').title, '同名 & 验收')
  assert.equal(panes.get('private/t2').title, '')
  assert.equal(panes.get('private/t1').last, false)
  f.target.title = '/secret/path'
  assert.equal(paneIndex(f.doc.value, 'private').get('private/t1').title, '')
  f.tab.root.children.push({ ...f.target, id: 'duplicate' })
  assert.ok(!paneIndex(f.doc.value, 'private').get('private/t1'))
})
test('rename targets only the qualified pane, verifies, and supports restoring the workspace title', async (t) => {
  const f = fixture(t, { split: true })
  const grant = await f.prepare('rename')
  assert.doesNotMatch(JSON.stringify(grant), /private|sp1|tb1|p1/)
  await f.apply('rename', grant, { name: '  复核 & 测试  ' })
  assert.deepEqual(
    f.calls.map((a) => [a[1], JSON.parse(a[2])]),
    [['pane.rename', { pane: 'private/p1', name: '复核 & 测试' }]],
  )
  assert.equal(f.manager.title(f.routes.get(f.id)), '复核 & 测试')
  assert.equal((await f.prepare('rename')).name, '复核 & 测试')
  assert.doesNotMatch(JSON.stringify(f.board.state()), /复核 & 测试/)
  await f.apply('rename', await f.prepare('rename'), { name: '' })
  assert.equal(f.manager.title(f.routes.get(f.id)), '')
  assert.equal(f.board.state().tasks[0].status, 'open')
})
test('delete a single pane once with split, extra tab, or explicit last-space confirmation', async (t) => {
  for (const cfg of [{ split: true }, { secondTab: true, local: true }, {}]) {
    const f = fixture(t, cfg)
    const grant = await f.prepare('delete')
    const last = !cfg.split && !cfg.secondTab
    assert.equal(grant.scope, last ? 'space' : 'pane')
    await assert.rejects(f.apply('delete', grant, { confirm: last ? 'pane' : 'space' }))
    assert.equal(f.calls.length, 0)
    const g = await f.prepare('delete')
    const attempts = await Promise.allSettled([f.apply('delete', g), f.apply('delete', g)])
    assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1)
    assert.deepEqual(
      f.calls.map((a) => [a[1], JSON.parse(a[2])]),
      [
        last
          ? ['tab.close', { id: 'private/tb1', confirmed: true }]
          : ['pane.close', { pane: cfg.local ? 'p1' : 'private/p1' }],
      ],
    )
    assert.equal(f.board.agent(f.id).status, 'offline')
    assert.equal(f.board.state().tasks[0].status, 'open')
    assert.equal(f.board.state().events.filter((e) => e.type === 'removed').length, 1)
    if (cfg.split) assert.equal(f.tab.root.children[0].children[0].id, 'p2')
  }
})
test('stale layout, terminal, process, turn, name, request or session never falls back to focused pane', async (t) => {
  for (const mutate of [
    (f) => {
      f.raw.pid++
    },
    (f) => {
      f.raw.foreground.pid++
    },
    (f) => {
      f.raw.turn++
    },
    (f) => {
      f.raw.status.state = 'working'
    },
    (f) => {
      f.target.title = '已改名'
    },
    (f) => {
      f.target.id = 'p9'
    },
    (f) => {
      f.connected = false
    },
    (f) => {
      f.override = 'p2'
    },
    (f) => {
      f.tab.root.children.push({ type: 'block', id: 'p3', content: { mod: 'terminal' } })
    },
    (f) => {
      f.raw.labels['herdr.tab'] = 'tb2'
    },
    (f) => {
      f.raw.state = 'exited'
    },
  ]) {
    const f = fixture(t, { local: true })
    const g = await f.prepare('delete')
    mutate(f)
    await assert.rejects(f.apply('delete', g), { status: 409 })
    assert.equal(f.calls.length, 0)
  }
  const f = fixture(t)
  for (const bad of [
    { name: 'a/b' },
    { name: 'a\nb' },
    { name: '~title' },
    { name: ' '.repeat(60) },
    { name: ['x'] },
    { pane: 'p2' },
    { session: 'herdr:no' },
    { op: 'delete', confirm: 'space' },
  ]) {
    await assert.rejects(f.apply('rename', await f.prepare('rename'), bad))
  }
  assert.equal(f.calls.length, 0)
})
test('unconfirmed results never hide the agent, leak stderr, or retry', async (t) => {
  for (const mode of ['fail', 'skip']) {
    const f = fixture(t)
    f[mode] = true
    const g = await f.prepare('delete')
    await assert.rejects(f.apply('delete', g), (e) => e.status === 502 && !e.message.includes('private'))
    await assert.rejects(f.apply('delete', g), { status: 409 })
    assert.equal(f.calls.length, 1)
    assert.equal(f.board.agent(f.id).status, 'done')
  }
})
test('management endpoints require owner, opt-in, same origin, explicit click and a valid ticket', async (t) => {
  const { board, manager, id, calls } = fixture(t)
  const herdr = { sessions: {}, manager }
  const server = createServer(
    handler({ board, herdr, admit: (req) => (req.headers.cookie === 'owner' ? undefined : 401) }),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port + '/shepherd/api/'
  const post = (url, extra = {}, headers = {}) =>
    fetch(base + url, {
      method: 'POST',
      headers: { cookie: 'owner', 'X-Shepherd': '1', 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ op: 'delete', session: id, ...extra }),
    })
  for (const url of ['session/prepare', 'session/apply']) {
    assert.equal((await post(url, {}, { cookie: '' })).status, 401)
    assert.equal((await post(url, {}, { 'sec-fetch-site': 'same-site' })).status, 403)
    assert.equal((await post(url, {}, { 'X-Shepherd': '' })).status, 403)
  }
  const info = await (await post('session/prepare')).json()
  assert.ok(info.ticket)
  assert.equal((await post('session/apply', { ticket: info.ticket })).status, 400)
  assert.equal(calls.length, 0)
  delete herdr.manager
  assert.equal((await post('session/prepare')).status, 403)
})

test('the last tab cannot close a split that arrived while checking the process', async (t) => {
  const f = fixture(t)
  const g = await f.prepare('delete')
  assert.equal(g.scope, 'space')
  f.onList = () => {
    f.tab.root.children.push({ type: 'block', id: 'p4', content: { terminal: 't4' } })
    f.doc.version++
  }
  await assert.rejects(f.apply('delete', g), { status: 409 })
  assert.equal(f.calls.length, 0)
})

test('unnamed spaces do not override a stable project with the active tab directory', async (t) => {
  const f = fixture(t, { local: true })
  const row = f.routes.get(f.id)
  f.space.name = ''
  f.tab.name = ''
  row.location.project = 'tmp-task.Abc123'
  await f.prepare('rename')
  assert.equal(f.manager.project(row, 'client'), 'client')
  f.tab.name = '客户端 agy'
  await f.prepare('rename')
  assert.equal(f.manager.project(row, 'workspace'), '客户端 agy')
  f.space.name = '项目名'
  await f.prepare('rename')
  assert.equal(f.manager.project(row, 'workspace'), '项目名')
  f.target.title = '会话名'
  await f.prepare('rename')
  assert.equal(f.manager.title(row), '会话名')
  assert.deepEqual(f.calls, [])
})
