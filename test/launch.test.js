import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Board } from '../src/board.js'
import { handler } from '../src/http.js'
import { coreRows } from '../src/herdr.js'
import * as adapter from '../src/herdr-launch.js'

function fixture() {
  const list = [
    {
      id: 'private/sp1',
      machine: 'private',
      name: '任务&分析',
      folder: '/srv/private',
      active: true,
      tabs: [{ id: 'private/tb1', active: true, terminals: [{ terminal: 'private/t1' }] }],
    },
    {
      id: 'sp2',
      machine: '',
      name: '本机工作区',
      folder: '',
      tabs: [{ id: 'tb2', active: true, terminals: [{ terminal: 't3' }] }],
    },
  ]
  const cores = [
    { address: 'private/t1', state: 'live', labels: { 'herdr.space': 'sp1', 'herdr.tab': 'tb1' } },
    { address: 't3', state: 'live', labels: { 'herdr.space': 'sp2', 'herdr.tab': 'tb2' } },
  ]
  const panes = new Map([
    ['private/t1', { space: 'private/sp1', tab: 'private/tb1', spaceName: '任务&分析' }],
    ['t3', { space: 'sp2', tab: 'tb2', spaceName: '本机工作区' }],
  ])
  const routes = new Map()
  const calls = []
  let connected = true
  const fx = {
    list,
    panes,
    cores,
    calls,
    routes,
    disconnect() {
      connected = false
    },
    result: { space: 'private/sp1', tab: 'private/tb5', terminal: 'private/t5' },
  }
  const launcher = adapter.workspaceLauncher({
    connected: () => connected,
    signal: new AbortController().signal,
    terminals: async () => cores,
    panes: async () => panes,
    agents: coreRows,
    desktop: async (args) => {
      if (args[0] === 'ls') return { spaces: list }
      calls.push(args)
      if (fx.timeout) throw Error('private error with terminal bytes')
      return fx.result
    },
    routes: () => routes,
    waitMs: 10,
  })
  return { ...fx, fx, launcher }
}
test('workspaces use safe names and opaque choices bound to the connected core', async () => {
  const { launcher, list, cores } = fixture()
  list.push({ ...list[0], id: 'private/other', name: 'unknown' })
  const { spaces, ticket } = await launcher.spaces()
  assert.equal(spaces.length, 2)
  assert.equal(spaces[0].name, '任务&分析')
  assert.equal(spaces[0].active, true)
  assert.match(spaces[0].host, /^远端 [0-9a-f]{4}$/)
  assert.equal(spaces[1].host, '本机')
  assert.doesNotMatch(JSON.stringify({ spaces, ticket }), /private|sp1|tb1|srv/)
  cores[0].labels['herdr.space'] = 'other-id'
  assert.equal((await launcher.spaces()).spaces.length, 1)
})
test('launch only the selected agent, keep desktop focus and open exactly the returned terminal, tab and space', async () => {
  const { launcher, calls, routes } = fixture()
  const { spaces, ticket } = await launcher.spaces()
  const data = { ticket, space: spaces[0].id, agent: 'Claude Code', name: '走查' }
  routes.set('earlier', {
    address: 'private/t1',
    spaceId: 'private/sp1',
    tabId: 'private/tb1',
    agent: 'Claude Code',
    report: 'Claude Code',
  })
  const launch = launcher.launch(data)
  routes.set('expected', {
    address: 'private/t5',
    spaceId: 'private/sp1',
    tabId: 'private/tb5',
    agent: 'Claude Code',
    report: 'Claude Code',
  })
  assert.deepEqual(await launch, { session: 'expected' })
  await assert.rejects(launcher.launch(data), { status: 409 })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].slice(0, 2), ['do', 'tab.new'])
  assert.deepEqual(JSON.parse(calls[0][2]), {
    space: 'private/sp1',
    name: '走查',
    argv: ['claude'],
    folder: '/srv/private',
    focus: false,
  })
})
test('workspace launches cannot pass user-controlled programs, folders, tasks or stale choices', async () => {
  const { launcher, calls, list } = fixture()
  for (const bad of [
    { agent: 'bash' },
    { agent: ['Codex'] },
    { agent: 'constructor' },
    { name: 'a\nb' },
    { name: 'a / b' },
    { space: 'private/sp1' },
    { task: 'do it' },
    { argv: ['sh'] },
    { folder: '/tmp' },
  ]) {
    const { spaces, ticket } = await launcher.spaces()
    await assert.rejects(launcher.launch({ ticket, space: spaces[0].id, agent: 'Codex', ...bad }))
  }
  const { spaces, ticket } = await launcher.spaces()
  list[0].folder = '/different'
  await assert.rejects(launcher.launch({ ticket, space: spaces[0].id, agent: 'Codex' }), { status: 409 })
  assert.equal(calls.length, 0)
})
test('an uncertain launch is not repeated, and matching just the terminal is insufficient', async () => {
  for (const bad of [
    { agent: 'Codex' },
    { tabId: 'private/tb6' },
    { spaceId: 'other' },
    { address: 't5' },
    { timeout: true },
    { report: undefined },
  ]) {
    const { launcher, fx, routes, calls } = fixture()
    const { spaces, ticket } = await launcher.spaces()
    routes.set('wrong', {
      address: 'private/t5',
      spaceId: 'private/sp1',
      tabId: 'private/tb5',
      agent: 'Antigravity',
      report: 'Antigravity',
      ...bad,
    })
    fx.timeout = bad.timeout
    const data = { ticket, space: spaces[0].id, agent: 'Antigravity' }
    await assert.rejects(launcher.launch(data), (e) => e.status === 502 && !e.message.includes('private'))
    await assert.rejects(launcher.launch(data), { status: 409 })
    assert.equal(calls.length, 1)
    assert.deepEqual(JSON.parse(calls[0][2]).argv, ['agy'])
  }
})
test('the same request in flight can create only one tab and cannot reuse an existing terminal', async () => {
  const { launcher, calls, fx } = fixture()
  fx.result = { space: 'sp2', tab: 'tb2', terminal: 't3' }
  const { spaces, ticket } = await launcher.spaces()
  const data = { ticket, space: spaces[1].id, agent: 'Codex' }
  const attempts = await Promise.allSettled([launcher.launch(data), launcher.launch(data)])
  assert.deepEqual(
    attempts.map((r) => r.reason?.status),
    [502, 409],
  )
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0][2]), { space: 'sp2', argv: ['codex'], focus: false })
})
test('launch endpoints require same-origin owner, opt-in and an active connection', async (t) => {
  const { launcher, disconnect, calls } = fixture()
  const board = new Board(),
    herdr = { sessions: {}, launcher }
  const app = createServer(
    handler({ board, herdr, admit: (req) => (req.headers.cookie === 'owner' ? undefined : 401) }),
  ).listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.close()
    board.close()
  })
  const base = 'http://127.0.0.1:' + app.address().port + '/shepherd/'
  const post = (end, body = {}, headers = {}) =>
    fetch(base + end, {
      method: 'POST',
      headers: { cookie: 'owner', 'X-Shepherd': '1', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  const info = async () => (await fetch(base + 'api/state', { headers: { cookie: 'owner' } })).json()
  assert.equal((await info()).canLaunch, true)
  for (const name of ['workspaces', 'launch']) {
    assert.equal((await post('api/' + name, {}, { cookie: '' })).status, 401)
    assert.equal((await post('api/' + name, {}, { 'sec-fetch-site': 'cross-site' })).status, 403)
    assert.equal((await post('api/' + name, {}, { 'X-Shepherd': '' })).status, 403)
  }
  const { spaces, ticket } = await (await post('api/workspaces')).json()
  disconnect()
  assert.equal((await post('api/launch', { ticket, space: spaces[0].id, agent: 'Codex' })).status, 409)
  assert.equal(calls.length, 0)
  const restricted = createServer(handler({ board, herdr: { sessions: {} }, admit: () => undefined })).listen(
    0,
    '127.0.0.1',
  )
  await once(restricted, 'listening')
  t.after(() => restricted.close())
  const r = await fetch('http://127.0.0.1:' + restricted.address().port + '/shepherd/api/launch', {
    method: 'POST',
  })
  assert.equal(r.status, 403)
})

test('a verified startup update on the exact new Codex tab resolves before the first CLI report', async () => {
  const { launcher, routes, calls } = fixture()
  const { spaces, ticket } = await launcher.spaces()
  routes.set('updating', {
    agent: 'Codex',
    address: 'private/t5',
    spaceId: 'private/sp1',
    tabId: 'private/tb5',
    update: true,
  })
  assert.deepEqual(await launcher.launch({ ticket, space: spaces[0].id, agent: 'Codex' }), {
    session: 'updating',
  })
  assert.equal(calls.length, 1)
})

function unnamed(app = 'codex') {
  const f = fixture()
  f.list[1].name = 'task-scope.Tx5'
  f.list[1].folder = '/private/previous'
  f.panes.get('t3').spaceName = ''
  Object.assign(f.cores[1], {
    pid: 12,
    reported: true,
    status: { app, state: 'working' },
    foreground: { name: app, pid: 21, cwd: '/private/client' },
  })
  return f
}

for (const [agent, app] of [
  ['Codex', 'codex'],
  ['Antigravity', 'agy'],
  ['Claude Code', 'claude'],
]) {
  test(
    agent + ' launches in the displayed project even when a sibling changes the generated space label',
    async () => {
      const { list, launcher, fx, routes, calls } = unnamed(app)
      const { ticket, spaces } = await launcher.spaces()
      assert.deepEqual(
        spaces.map((s) => s.name),
        ['任务&分析', 'client'],
      )
      assert.doesNotMatch(JSON.stringify(spaces), /private|task-scope|previous/)
      list[1].name = 'other-name'
      fx.result = { space: 'sp2', tab: 'tb9', terminal: 't9' }
      routes.set('new', { address: 't9', tabId: 'tb9', spaceId: 'sp2', agent, report: agent })
      assert.deepEqual(await launcher.launch({ ticket, space: spaces[1].id, agent }), { session: 'new' })
      assert.deepEqual(JSON.parse(calls[0][2]), {
        space: 'sp2',
        folder: '/private/client',
        argv: [app],
        focus: false,
      })
    },
  )
}
test('different directories in a space are distinct, duplicate tabs collapse and stale paths cannot launch', async () => {
  const { list, cores, panes, launcher, calls } = unnamed()
  list[1].tabs[0].active = false
  for (const [terminal, cwd] of [
    ['t4', '/private/workspace'],
    ['t5', '/private/client'],
  ]) {
    const tab = 'tab' + terminal
    list[1].tabs.push({ id: tab, active: terminal === 't4', terminals: [{ terminal }] })
    panes.set(terminal, { space: 'sp2', tab, spaceName: '', tabName: terminal === 't4' ? '客户端 agy' : '' })
    cores.push({
      ...cores[1],
      address: terminal,
      labels: { 'herdr.space': 'sp2', 'herdr.tab': tab },
      foreground: { name: 'agy', pid: 42, cwd },
      status: { app: 'antigravity', state: 'idle' },
    })
  }
  const { ticket, spaces } = await launcher.spaces()
  assert.deepEqual(
    spaces.map((s) => s.name),
    ['任务&分析', 'client', '客户端 agy（workspace）'],
  )
  cores[2].foreground.cwd = '/another/workspace'
  await assert.rejects(launcher.launch({ ticket, space: spaces[2].id, agent: 'Codex' }), { status: 409 })
  assert.equal(calls.length, 0)
})
test('unverified foreground tools cannot supply a launch folder or label', async () => {
  const { cores, launcher } = unnamed()
  cores[1].foreground.name = 'git'
  assert.equal((await launcher.spaces()).spaces[1].name, 'previous')
})

test('unnamed space without a configured folder follows the active terminal, not a generated label', async () => {
  const { cores, list, launcher } = unnamed()
  list[1].folder = ''
  cores[1].cwd = '/private/fallback'
  delete cores[1].foreground
  assert.equal((await launcher.spaces()).spaces[1].name, 'fallback')
})
