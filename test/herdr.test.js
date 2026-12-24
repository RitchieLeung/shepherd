import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Board } from '../src/board.js'
import { handler } from '../src/http.js'
import { createServer } from 'node:http'
import { once } from 'node:events'
import * as api from '../src/herdr.js'

const row = (agent_status, seq, extra = {}) => ({
  pane_id: 'w5:p2',
  terminal_id: 'term-1',
  tab_id: 'w5:t1',
  agent: 'codex',
  cwd: '/super-secret/checks',
  agent_status,
  state_change_seq: seq,
  terminal_title: 'the private prompt',
  tokens: { tag: 'private token' },
  agent_session: { source: 'hook', kind: 'id', agent: 'codex', value: 'original-id' },
  ...extra,
})
function setup(t) {
  const board = new Board()
  t.after(() => board.close())
  assert.equal(typeof api.HerdrMirror, 'function', 'Herdr status projection must be available')
  return { board, m: new api.HerdrMirror(board, '/tmp/sock') }
}
test('Herdr sync stores minimal metadata, leaves initial idle and unknown alone, ignores UI focus', (t) => {
  const { board, m } = setup(t)
  m.sync([row('idle', 1, { completion_seq: 1 })])
  assert.equal(board.state().tasks.length, 0)
  assert.equal(board.state().agents[0].project, 'checks')
  m.sync([row('unknown', 2)])
  assert.equal(board.state().agents[0].status, 'unknown')
  m.sync([row('working', 3)])
  m.sync([row('done', 4, { completion_seq: 4 })])
  m.sync([row('idle', 5, { completion_seq: 4 })])
  assert.equal(board.state().tasks.length, 1)
  assert.equal(board.state().tasks[0].count, 1)
  assert.doesNotMatch(JSON.stringify(board.state()), /private|super-secret|original-id/)
  const task = board.state().tasks[0]
  board.action({ op: 'done', id: task.id, rev: task.rev })
  m.disconnect()
  new api.HerdrMirror(board, '/tmp/sock').sync([row('idle', 5, { completion_seq: 4 })])
  assert.equal(board.state().tasks.length, 1)
  assert.equal(board.state().completedCount, 1)
})
test('Herdr catches completions between samples and merges stops, retaining a snooze after reconnect', (t) => {
  const { board, m } = setup(t)
  m.sync([row('done', 1, { completion_seq: 1 })])
  const task = board.state().tasks[0]
  assert.ok(task)
  board.action({ op: 'snooze', id: task.id, rev: task.rev, until: Date.now() + 60000 })
  m.sync([row('idle', 3, { completion_seq: 3 })])
  m.disconnect()
  assert.equal(board.state().agents[0].status, 'offline')
  m.sync([row('idle', 3, { completion_seq: 3 })])
  assert.equal(board.state().agents[0].status, 'idle')
  assert.equal(board.task(task.id).count, 2)
  assert.equal(board.task(task.id).status, 'later')
  m.sync([row('working', 4)])
  m.disconnect()
  m.sync([row('idle', 5)])
  assert.equal(board.task(task.id).count, 3)
})
test('Herdr blocked needs a human, never infers a reply or clears old tasks on replacement', (t) => {
  const { board, m } = setup(t)
  board.ingest({ session: 'elsewhere', id: 'start', type: 'start' })
  m.sync([row('blocked', 1)])
  const id = board.state().tasks[0].session
  m.sync([row('blocked', 1)])
  m.sync([row('working', 2)])
  m.sync([row('blocked', 3)])
  assert.equal(board.state().tasks.length, 1)
  assert.equal(board.state().tasks[0].blocked, 1)
  assert.equal(board.agent(id).status, 'blocked')
  m.sync([
    row('working', 4, { agent_session: { source: 'hook', kind: 'id', agent: 'codex', value: 'new-id' } }),
  ])
  assert.equal(board.agent(id).status, 'offline')
  assert.equal(board.state().tasks[0].status, 'open')
  assert.equal(board.state().agents.filter((a) => a.status === 'working').length, 2)
  m.sync([])
  assert.equal(board.agent('elsewhere').status, 'working')
  assert.equal(board.state().agents.filter((a) => a.status === 'offline').length, 2)
  assert.equal(
    board.state().events.some((e) => e.human),
    false,
  )
})
test('Herdr moving a terminal preserves identity, changing terminals without native identity isolates tasks', (t) => {
  const { board, m } = setup(t)
  m.sync([row('working', 1, { agent_session: null })])
  const id = board.state().agents[0].id
  m.sync([row('idle', 2, { agent_session: null, pane_id: 'w8:p3' })])
  assert.equal(board.state().tasks[0].session, id)
  assert.match(board.agent(id).pane, /w8:p3/)
  m.sync([row('idle', 3, { agent_session: null, pane_id: 'w8:p3', terminal_id: 'another' })])
  assert.equal(board.agent(id).status, 'offline')
  assert.equal(board.state().tasks.length, 1)
})
test('DSH reply switch cannot turn a mirrored Herdr session into a writable one', async (t) => {
  const board = new Board()
  t.after(() => board.close())
  board.ingest({ type: 'attached', id: '1', session: 'herdr:abc' })
  const http = createServer(handler({ board, send: () => {}, admit: () => undefined })).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => http.close())
  const post = async (input) =>
    (
      await fetch('http://127.0.0.1:' + http.address().port + '/shepherd/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-shepherd': '1' },
        body: JSON.stringify(input),
      })
    ).status
  assert.equal(await post({ op: 'take', session: 'herdr:abc' }), 403)
  board.action({ op: 'take', session: 'herdr:abc' })
  assert.equal(
    await post({
      op: 'reply',
      session: 'herdr:abc',
      lease: board.agent('herdr:abc').lease,
      text: 'should be denied',
    }),
    403,
  )
})

import { createServer as unixServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from '../src/server.js'

async function until(fn, timeout = 2000) {
  const end = Date.now() + timeout
  do {
    if (await fn()) return
    await delay(20)
  } while (Date.now() < end)
  assert.fail('timed out waiting for the expected state')
}
test('local dashboard subscribes, resyncs on a change, reconnects, never reads pane text or touches demo', async (t) => {
  const dir = mkdtempSync('/tmp/shph-unit-')
  const socket = dir + '/api.sock',
    methods = new Set()
  let stream,
    rows = [row('working', 1)],
    offline = false
  const service = unixServer((c) => {
    c.on('error', () => {})
    c.once('data', (data) => {
      const { id, method, params } = JSON.parse(data)
      methods.add(method)
      if (offline) return c.destroy()
      if (method === 'events.subscribe') {
        if (params.subscriptions.some((s) => s.type === 'pane.agent_status_changed' && s.pane_id === 'w5:p2'))
          stream = c
        c.write(JSON.stringify({ id, result: { type: 'subscription_started' } }) + '\n')
      } else if (method === 'agent.list') {
        const line = JSON.stringify({ id, result: { type: 'agent_list', agents: rows } }) + '\n'
        c.write(line.slice(0, 15))
        c.end(line.slice(15))
      } else c.end()
    })
  }).listen(socket)
  await once(service, 'listening')
  const app = start(dir, 0, socket)
  await once(app, 'listening')
  const base = 'http://127.0.0.1:' + app.address().port + '/shepherd/'
  const state = async (mode = '') => (await fetch(base + mode + 'api/state')).json()
  t.after(async () => {
    await new Promise((resolve) => app.close(resolve))
    stream?.destroy()
    service.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await until(async () => stream && (await state()).herdr?.connected)
  assert.equal((await state()).agents[0].status, 'working')
  assert.equal((await state('demo/')).herdr, undefined)
  rows = [row('blocked', 2)]
  stream.write('{"event":"pane.agent_status_changed","data":{}}\n')
  await until(async () => (await state()).tasks.length === 1, 1500)
  const first = (await state()).tasks[0].id
  offline = true
  stream.destroy()
  await until(async () => !(await state()).herdr.connected)
  assert.equal((await state()).agents[0].status, 'offline')
  offline = false
  await until(async () => (await state()).herdr.connected, 6500)
  assert.equal((await state()).tasks[0].id, first)
  assert.equal((await state()).tasks[0].count, 1)
  assert.deepEqual([...methods].sort(), ['agent.list', 'events.subscribe'])
})

test('desktop JSON-RPC projects only live agent reports, masks remote hosts and keeps t1 identities separate', (t) => {
  const { board, m } = setup(t)
  const terminal = {
    address: 't1',
    created_ms: 12,
    pid: 17,
    state: 'live',
    status: { app: 'codex', state: 'idle', msg: 'hidden' },
    turn: 3,
    cwd: '/private/checks',
    title: 'sensitive',
    argv: ['hidden'],
    foreground: { name: 'codex', argv: ['sensitive'] },
  }
  const remote = {
    ...terminal,
    address: 'privatehost/t1',
    status: { state: 'done', app: 'antigravity' },
    status_ms: Date.now() - 2000,
  }
  assert.equal(typeof api.coreRows, 'function')
  const rows = api.coreRows([
    terminal,
    remote,
    { ...terminal, address: 't4', state: 'finished' },
    { ...terminal, address: 't5', status: null, foreground: { name: 'zsh' } },
  ])
  m.sync(rows)
  const s = board.state()
  assert.equal(s.agents.length, 2)
  assert.equal(s.tasks.length, 1)
  assert.equal(s.tasks[0].created, remote.status_ms)
  assert.equal(board.agent(s.tasks[0].session).status, 'done')
  assert.doesNotMatch(JSON.stringify(s), /private|hidden|sensitive/)
  assert.equal(s.agents.find((a) => a.id === s.tasks[0].session).name, 'Antigravity')
  m.sync(api.coreRows([{ ...terminal, status: { app: 'codex', state: 'error' }, turn: 4 }, remote]))
  assert.equal(board.state().tasks.length, 2)
  assert.match(board.state().tasks.find((t) => t.blocked).title, /异常/)
  m.sync(api.coreRows([{ ...terminal, status: { app: 'codex', state: 'error' }, turn: 4 }, remote]))
  assert.equal(board.state().tasks.length, 2)
})
test('desktop subscription is authoritative on reconnect and updates without an Agent read', async (t) => {
  const dir = mkdtempSync('/tmp/shph-core-')
  const path = dir + '/test.sock',
    calls = []
  let stream,
    row = {
      address: 't7',
      created_ms: 45,
      pid: 42,
      state: 'live',
      turn: 7,
      status: { app: 'codex', state: 'working' },
    }
  const srv = unixServer((c) => {
    c.on('error', () => {})
    c.once('data', (buf) => {
      const { jsonrpc, id, method } = JSON.parse(buf)
      calls.push([jsonrpc, method])
      const line = JSON.stringify({ jsonrpc: '2.0', id, result: { seq: 1, terminals: [row] } }) + '\n'
      if (method === 'events.subscribe') {
        stream = c
        c.write(line)
      } else if (method === 'terminal.list') c.end(line)
      else c.destroy()
    })
  }).listen(path)
  await once(srv, 'listening')
  const b = new Board()
  let link
  t.after(() => {
    link?.close()
    b.close()
    stream?.destroy()
    srv.close()
    rmSync(dir, { recursive: true, force: true })
  })
  link = api.connectHerdr(b, { core: path })
  await until(() => link?.status.connected && stream)
  assert.equal(b.state().agents[0].status, 'working')
  row = { ...row, turn: 8, status: { app: 'codex', state: 'idle' } }
  stream.write('{"jsonrpc":"2.0","method":"event","params":{"seq":2,"kind":"status"}}\n')
  await until(() => b.state().tasks.length === 1)
  assert.equal(b.state().tasks[0].count, 1)
  assert.ok(calls.every(([v, m]) => v === '2.0' && ['terminal.list', 'events.subscribe'].includes(m)))
})

test('terminal labels are never copied into stored status or events', (t) => {
  const { board, m } = setup(t)
  m.sync([row('blocked', 1, { name: 'secret-prompt' })])
  assert.doesNotMatch(JSON.stringify(board.state()), /secret-prompt/)
})
test('changing shell occupants never revives an old review, but a transient foreground tool preserves identity', (t) => {
  const { board, m } = setup(t)
  const terminal = {
    address: 't1',
    created_ms: 18,
    pid: 15,
    state: 'live',
    turn: 4,
    foreground: { name: 'codex', pid: 22 },
    status: { app: 'codex', state: 'done' },
  }
  m.sync(api.coreRows([terminal]))
  const original = board.state().tasks[0].session
  m.sync(api.coreRows([{ ...terminal, foreground: { name: 'node', pid: 33 } }]))
  assert.equal(board.state().agents.length, 1)
  m.sync(api.coreRows([{ ...terminal, status: null, foreground: { name: 'zsh', pid: 15 } }]))
  m.sync(api.coreRows([{ ...terminal, foreground: { name: 'codex', pid: 44 } }]))
  assert.equal(board.agent(original).status, 'offline')
  assert.equal(board.state().tasks.length, 2)
})
test('a blocked item promoted by a project keyword merges a new error but keeps manual notes', (t) => {
  const { board, m } = setup(t)
  const project = { cwd: '/repo/deploy' }
  m.sync([row('blocked', 1, project)])
  m.sync([row('working', 2, project)])
  m.sync([row('error', 3, project)])
  assert.equal(board.state().tasks.length, 1)
  const task = board.state().tasks[0]
  assert.match(task.title, /异常/)
  assert.match(task.detail, /异常/)
  board.action({ op: 'edit', id: task.id, rev: task.rev, title: 'handwritten', detail: 'manual note' })
  m.sync([row('blocked', 4, project)])
  assert.equal(board.task(task.id).detail, 'manual note')
  assert.equal(board.task(task.id).count, 3)
})
test('unclassified samples do not replay a known completion and missing sequence still recognizes done', (t) => {
  const { board, m } = setup(t)
  m.sync([row('done', 1, { completion_seq: 1 })])
  m.sync([row('unknown', 2)])
  m.sync([row('done', 3, { completion_seq: 1 })])
  assert.equal(board.state().tasks[0].count, 1)
  m.sync([row('idle', 4)])
  m.sync([row('done', 5)])
  assert.equal(board.state().tasks[0].count, 2)
})

test('a late foreground PID keeps the original desktop task and a home folder does not expose its account', (t) => {
  const { board, m } = setup(t)
  const term = {
    address: 't2',
    created_ms: 18,
    pid: 12,
    state: 'live',
    turn: 2,
    cwd: '/home/privateaccount',
    status: { app: 'codex', state: 'done' },
  }
  m.sync(api.coreRows([term]))
  const id = board.state().tasks[0].session
  m.sync(api.coreRows([{ ...term, foreground: { name: 'codex', pid: 123 } }]))
  m.disconnect()
  new api.HerdrMirror(board, '/tmp/sock').sync(api.coreRows([term]))
  assert.equal(board.agent(id).status, 'done')
  assert.equal(board.state().agents.length, 1)
  assert.equal(board.state().tasks.length, 1)
  assert.doesNotMatch(JSON.stringify(board.state()), /privateaccount/)
})

test('desktop spaces override folders in the live board without changing identity, storage or hand-written tasks', async (t) => {
  const dir = mkdtempSync('/tmp/shph-names-')
  const path = dir + '/test.sock'
  const board = new Board()
  const term = (address, space, tab, where, state = 'idle') => ({
    address,
    created_ms: 44,
    pid: 25,
    state: 'live',
    turn: 9,
    cwd: '/home/private-user',
    title: 'private-prompt',
    labels: { 'herdr.space': space, 'herdr.tab': tab, where, note: 'private-label' },
    status: { app: 'codex', state },
  })
  const rows = [
    term('remote-box/t1', 'sp-hidden', 't-hidden', '检索&索引 / 1', 'done'),
    term('remote-box/t3', 'sp-hidden', 't-other', '检索&索引 / 2'),
    { ...term('remote-box/t2', 'sp-next', 't-third', '文档 / 后台 / 1'), cwd: '/srv/old-repo' },
    { ...term('t1', 'sp-hidden', 't-hidden', '本地设计 / 验收'), cwd: '/srv/local' },
    term('t4', null, null, 'private-label / 1'),
    term('t5', 'sp-hidden', 't-hidden', '/home/private-user / 1'),
    term('t6', 'sp-hidden', 't-hidden', 'private-label'),
    term('t7', 'sp-hidden', 't-hidden', null),
  ]
  let stream
  const server = unixServer((c) => {
    c.on('error', () => {})
    c.once('data', (data) => {
      const { id, method } = JSON.parse(data)
      const line = JSON.stringify({ jsonrpc: '2.0', id, result: { seq: 1, terminals: rows } }) + '\n'
      if (method === 'events.subscribe') {
        stream = c
        c.write(line)
      } else if (method === 'terminal.list') c.end(line)
      else c.destroy()
    })
  }).listen(path)
  await once(server, 'listening')
  const herdr = api.connectHerdr(board, { core: path })
  const http = createServer(handler({ board, herdr, admit: () => undefined })).listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => {
    http.close()
    herdr.close()
    stream?.destroy()
    server.close()
    board.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const state = async () =>
    (await fetch('http://127.0.0.1:' + http.address().port + '/shepherd/api/state')).json()
  await until(() => stream && herdr.status.connected)
  const initial = await state()
  const remote = initial.agents.filter((a) => a.pane.startsWith('herdr:远端'))
  const first = remote.find((a) => a.pane.endsWith(' · t1'))
  assert.equal(first.project, '检索&索引')
  assert.equal(first.tab, '1')
  assert.equal(remote.find((a) => a.pane.endsWith(' · t3')).tab, '2')
  assert.equal(remote.find((a) => a.pane.endsWith(' · t2')).project, '文档 / 后台')
  const local = initial.agents.find((a) => a.pane === 'herdr:本机 · t1')
  assert.equal(local.project, '本地设计')
  assert.equal(local.tab, '验收')
  assert.equal(initial.agents.filter((a) => a.project === '主目录').length, 4)
  assert.equal(initial.tasks[0].title, '主目录 · Codex 本轮结束，待核对')
  assert.equal(initial.tasks[0].displayTitle, '检索&索引 · Codex 本轮结束，待核对')
  assert.doesNotMatch(JSON.stringify(initial), /private-|remote-box|sp-hidden|t-hidden|t-third/)
  const manual = board.action({ op: 'create', session: first.id, title: '主目录 · 个人记录' })
  const before = board.state()
  rows[0].labels.where = '新名称 / 方案'
  stream.write('{"jsonrpc":"2.0","method":"event","params":{"kind":"labels"}}\n')
  await until(async () => (await state()).agents.some((a) => a.project === '新名称'))
  const renamed = await state()
  assert.equal(renamed.agents.find((a) => a.id === first.id).tab, '方案')
  assert.equal(renamed.tasks.find((task) => task.id === manual).title, '主目录 · 个人记录')
  assert.equal(
    renamed.tasks.find((task) => task.id === initial.tasks[0].id).displayTitle,
    '新名称 · Codex 本轮结束，待核对',
  )
  assert.deepEqual(board.state(), before)
  assert.doesNotMatch(JSON.stringify(before), /检索|新名称|文档|本地设计|private-|sp-hidden/)
  const original = renamed.tasks.find((task) => task.id === initial.tasks[0].id)
  board.action({
    op: 'edit',
    id: original.id,
    rev: original.rev,
    title: original.title,
    detail: '补充说明',
    priority: true,
  })
  assert.doesNotMatch(JSON.stringify(board.state()), /新名称|检索&索引/)
  delete rows[0].labels.where
  stream.write('{"jsonrpc":"2.0","method":"event","params":{"kind":"labels"}}\n')
  await until(async () => (await state()).agents.find((a) => a.id === first.id)?.project === '主目录')
})

function claudeTerminal(state, turn = 0, pid = 51) {
  return {
    address: 'private-host/t13',
    state: 'live',
    created_ms: 17,
    pid: 19,
    foreground: { name: 'claude', pid },
    cwd: '/home/hidden',
    status: state ? { app: 'claude-code', state } : null,
    turn,
    reported: !!state,
    status_ms: 100 + turn,
    labels: { 'herdr.space': 's', 'herdr.tab': 'b', where: '展示名称 / 1' },
  }
}
test('Claude foreground and claude-code status are the same session through startup and the first reply', (t) => {
  const { board, m } = setup(t)
  const observe = (state, turn = 0, pid) => m.sync(api.coreRows([claudeTerminal(state, turn, pid)]))
  const [id] = observe().keys()
  for (const state of ['blocked', undefined, 'idle', 'working']) {
    assert.deepEqual([...observe(state).keys()], [id])
    assert.equal(board.unreadResult(id), undefined)
  }
  const row = observe('done', 1).get(id)
  assert.equal(row.agent, 'Claude Code')
  assert.equal(row.report, 'Claude Code')
  assert.ok(row.owner)
  assert.equal(board.state().agents.length, 1)
  assert.equal(board.unreadResult(id).count, 1)
  observe('idle', 1)
  assert.equal(board.unreadResult(id).count, 1)
  observe('idle', 1, 77)
  assert.equal(board.agent(id).status, 'offline')
  assert.equal(board.state().agents.length, 2)
})
test('repair a v0.6.3 split only for the live matching Claude process, retaining tasks, history and read receipts', (t) => {
  const { board, m } = setup(t)
  const [stub] = api.coreRows([claudeTerminal()])
  const [canonical] = m.sync([stub]).keys()
  const [live] = api.coreRows([claudeTerminal('done', 1)])
  const legacy = { ...live, agent: 'Agent', agent_session: undefined, report: undefined }
  const [old] = m.sync([{ ...legacy, agent_status: 'blocked', completion_seq: 0 }]).keys()
  m.sync([legacy])
  const note = board.action({ op: 'create', title: '私人记录 · Agent 示例', session: old })
  const unread = board.unreadResult(old)
  const total = board.one('select count(*) as n from events').n
  m.disconnect()
  const routes = new api.HerdrMirror(board, '/tmp/sock').sync([live])
  assert.deepEqual([...routes.keys()], [canonical])
  assert.equal(board.state().agents.length, 1)
  assert.equal(board.agent(canonical).name, 'Claude Code')
  assert.equal(board.task(note).session, canonical)
  assert.equal(board.task(note).title, '私人记录 · Agent 示例')
  assert.equal(board.unreadResult(canonical).id, unread.id)
  assert.equal(board.unreadResult(canonical).rev, unread.rev)
  assert.match(board.unreadResult(canonical).title, /Claude Code/)
  assert.ok(board.one('select count(*) as n from events where session=?', canonical).n >= total)
  assert.equal(board.state().tasks.length, 3)
  board.action({ op: 'seen', id: unread.id, rev: unread.rev, session: canonical })
  m.disconnect()
  m.sync([live])
  assert.equal(board.unreadResult(canonical), undefined)
  assert.equal(board.state().agents.length, 1)
})
test('an older unknown generic application is not merged into a new Claude process', (t) => {
  const { board, m } = setup(t)
  const [row] = api.coreRows([claudeTerminal('done', 1)])
  const [old] = m
    .sync([{ ...row, agent: 'Agent', agent_session: undefined, report: undefined, state_change_seq: 10 }])
    .keys()
  m.sync(api.coreRows([claudeTerminal('idle', 1, 55)]))
  assert.equal(board.agent(old).status, 'offline')
  assert.ok(board.unreadResult(old))
})

test("local Claude's versioned executable is bound only with Claude argv and a matching report", () => {
  const row = claudeTerminal('idle')
  row.address = 't7'
  row.foreground = { name: '2.1.341', pid: 54, argv: ['/usr/local/bin/claude'] }
  assert.equal(api.coreRows([row])[0].agent_session?.kind, 'process')
  row.foreground.argv = ['other']
  assert.equal(api.coreRows([row])[0].agent_session, undefined)
})

test('on reconnect the legacy Claude report may precede PID proof and a note on the startup row stays intact', (t) => {
  const { board, m } = setup(t)
  const [stub] = api.coreRows([claudeTerminal()])
  const [canonical] = m.sync([stub]).keys()
  const note = board.action({ op: 'create', title: '先记一个待办', session: canonical })
  const [live] = api.coreRows([claudeTerminal('done', 1)])
  const [legacy] = m.sync([{ ...live, agent: 'Agent', report: undefined, agent_session: undefined }]).keys()
  const result = board.unreadResult(legacy)
  m.disconnect()
  const restart = new api.HerdrMirror(board, '/tmp/sock')
  restart.sync([{ ...live, foreground: undefined, agent_session: undefined }])
  assert.equal(board.state().tasks.filter((t) => t.kind === 'review').length, 1)
  restart.sync([live])
  assert.equal(board.state().agents.length, 1)
  assert.equal(board.unreadResult(canonical).id, result.id)
  assert.equal(board.task(note).session, canonical)
  assert.equal(board.task(note).title, '先记一个待办')
})
test('a legacy Claude report received before any foreground sample does not duplicate an already read result', (t) => {
  const { board, m } = setup(t)
  const [live] = api.coreRows([claudeTerminal('done', 1)])
  const [old] = m.sync([{ ...live, agent: 'Agent', report: undefined, agent_session: undefined }]).keys()
  const result = board.unreadResult(old)
  board.action({ op: 'seen', session: old, id: result.id, rev: result.rev })
  m.disconnect()
  const [canonical] = m.sync([live]).keys()
  assert.equal(board.state().agents.length, 1)
  assert.equal(board.agent(canonical).name, 'Claude Code')
  assert.equal(board.task(result.id).status, 'done')
  assert.equal(board.unreadResult(canonical), undefined)
})

test('quota reports are distinct from failures across agents and do not create blocking tasks', (t) => {
  const { board, m } = setup(t)
  for (const [app, msg] of [
    [
      'antigravity',
      'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h46m37s.',
    ],
    ['codex', "You've hit your usage limit. Try again at 7:58 PM."],
    ['claude-code', "You've hit your session limit · resets 7pm (Asia/Shanghai)"],
  ]) {
    const term = {
      address: app,
      state: 'live',
      pid: 33,
      created_ms: 11,
      status_ms: 2500,
      turn: 1,
      reported: true,
    }
    const report = (msg, state = 'error') => api.coreRows([{ ...term, status: { app, state, msg } }])
    const rows = report(msg)
    assert.equal(rows[0].agent_status, 'quota')
    assert.ok(!JSON.stringify(rows).includes(msg))
    m.sync(rows)
    assert.equal(board.state().tasks.length, 0)
    assert.equal(report('Error: disk quota exceeded')[0].agent_status, 'error')
    assert.equal(report('network timeout')[0].agent_status, 'error')
    assert.equal(report(msg, 'working')[0].agent_status, 'working')
    assert.equal(report(msg, 'blocked')[0].agent_status, 'blocked')
  }
})

test('only the old unedited failure from the same quota report is resolved', (t) => {
  const { board, m } = setup(t)
  for (const [i, manual] of [false, true].entries()) {
    const term = {
      address: 't' + i,
      state: 'live',
      pid: 11,
      created_ms: 1,
      status_ms: 3000,
      turn: 3,
      reported: true,
    }
    const report = (msg) => api.coreRows([{ ...term, status: { app: 'agy', state: 'error', msg } }])
    const [id] = m.sync(report('unknown')).keys()
    const item = board.state().tasks.find((t) => t.session === id)
    if (manual) board.action({ op: 'edit', id: item.id, rev: item.rev, title: '保留' })
    const rows = report('Individual quota reached. Resets in 1h46m37s.')
    assert.equal(rows[0].quotaReset, 6400000)
    m.sync(rows)
    assert.equal(board.task(item.id).status, manual ? 'open' : 'done')
    assert.equal(board.agent(id).status, 'quota')
    assert.equal(board.state().tasks.filter((t) => t.session === id).length, 1)
  }
})
