import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer as socketServer } from 'node:net'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { Board } from '../src/board.js'
import { connectHerdr } from '../src/herdr.js'
import { handler } from '../src/http.js'
import { ask, multiple, review } from './claude-question.js'
import { toolPrompt, survey } from './agy-prompt.js'
import { screenMessages } from '../public/chat.js'
import { pending as waiting, liveQuestion, blocking } from './codex-question.js'

const rule = '─'.repeat(100)
const agyScreen = (body = '>', footer = 'Context ██░░░░░░░░ 20% │ Usage █████████░ 90% (↻ 2h 20m)') =>
  ['回答正文', rule, body, rule, '\uee9c 1 good app | model │ work │ main', footer].join('\n')
async function setup(t, enabled = true, context = false, claude = false) {
  const dir = mkdtempSync('/tmp/sheph-api-')
  const core = dir + '/core.sock'
  const local = {
    address: 't1',
    created_ms: 111,
    pid: 33,
    cols: 100,
    rows: 40,
    state: 'live',
    turn: 6,
    status_ms: 300,
    foreground: { pid: 45, name: claude ? 'claude' : 'agy' },
    status: { state: 'idle', app: claude ? 'claude-code' : 'antigravity' },
    reported: true,
  }
  const remote = {
    ...local,
    address: 'private-host/t1',
    pid: 22,
    cols: undefined,
    rows: undefined,
    foreground: undefined,
    status: { state: 'idle', app: 'codex' },
  }
  const fx = {
    local,
    remote,
    localBody: agyScreen(),
    reads: [],
    sends: [],
    body: '这是 <b>正文</b>\n请继续吗？\n› Ask Codex to do anything\n  gpt-5 default · ~/project',
  }
  const service = socketServer((c) => {
    c.on('error', () => {})
    c.once('data', async (buf) => {
      const { id, method, params } = JSON.parse(buf)
      const ok = (result) => c.end(JSON.stringify({ id, jsonrpc: '2.0', result }) + '\n')
      const terminals = [local, remote]
      const term = terminals.find((x) => x.address === params.terminal)
      if (method === 'hello' && params.framed && fx.viewer) {
        c.write(JSON.stringify({ id, result: {} }) + '\n')
        let buffer = Buffer.alloc(0)
        c.on('data', (chunk) => {
          buffer = Buffer.concat([buffer, chunk])
          while (buffer.length >= 9) {
            const end = 9 + buffer.readUInt32LE(5)
            if (buffer.length < end) return
            const value = buffer.subarray(9, end).toString()
            if (!buffer.readUInt32LE()) {
              const attach = JSON.parse(value)
              const terminal = terminals.find((x) => x.address === attach.params.terminal)
              const data = Buffer.from(JSON.stringify({ id: attach.id, result: { channel: 1, terminal } }))
              const head = Buffer.alloc(9)
              head.writeUInt32LE(data.length, 5)
              c.write(Buffer.concat([head, data]))
            } else if (!buffer[4]) fx.viewer(value)
            buffer = buffer.subarray(end)
          }
        })
        return
      }
      if (method === 'terminal.list') {
        fx.listed = (fx.listed || 0) + 1
        return ok({ terminals: fx.listSnapshot ?? terminals })
      }
      if (method === 'events.subscribe') {
        fx.stream = c
        return c.write(JSON.stringify({ id, result: { terminals } }) + '\n')
      }
      if (!term) return c.destroy()
      if (method === 'terminal.get') return ok(term)
      if (method === 'terminal.read') {
        fx.reads.push(params)
        fx.onRead?.()
        if (params.lines && fx.holdHistory) await fx.holdHistory
        if (params.lines && fx.history) return ok(fx.history(params.lines))
        return ok({
          text: (params.lines ? '更早的正文\n' : '') + (term === remote ? fx.body : fx.localBody),
          how: params.lines ? 'history' : 'screen',
          complete: true,
        })
      }
      if (method === 'terminal.send') {
        fx.sends.push(params)
        if (fx.disconnect) return c.destroy()
        fx.onSend?.()
        await delay(25)
        return ok({
          turn: fx.deliveredTurn ?? term.turn,
          status: term.status.state,
          started: fx.started ?? true,
        })
      }
      c.destroy()
    })
  }).listen(core)
  await once(service, 'listening')
  const board = new Board()
  const link = connectHerdr(board, { core, sessions: enabled, context })
  const app = createServer(
    handler({ board, herdr: link, admit: (req) => (req.headers.cookie === 'owner' ? undefined : 401) }),
  ).listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(() => {
    app.close()
    link.close()
    service.close()
    board.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const base = 'http://127.0.0.1:' + app.address().port + '/shepherd/api/'
  for (let i = 0; !link.status.connected && i < 80; i++) await delay(20)
  const state = async () => (await fetch(base + 'state', { headers: { cookie: 'owner' } })).json()
  const { agents } = await state()
  const id = agents.find((a) => a.name === 'Codex').id
  const localID = agents.find((a) => a.name === (claude ? 'Claude Code' : 'Antigravity')).id
  const api = async (url, data, headers = {}) => {
    const r = await fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shepherd': '1', cookie: 'owner', ...headers },
      body: JSON.stringify({ session: id, ...data }),
    })
    return { code: r.status, ...(await r.json()) }
  }
  const screen = (d, h) => api('screen', d, h)
  const action = (op, d, h) => api('action', { op, ...d }, h)
  const take = async (session = id) => {
    const snap = await screen({ session })
    assert.equal(snap.code, 200)
    const taken = await action('take', { session, revision: snap.revision })
    assert.equal(taken.code, 200)
    assert.ok(taken.lease)
    const { revision } = await screen({ session, lease: taken.lease })
    return { session, lease: taken.lease, revision, text: '只运行检查' }
  }
  return { fx, screen, action, state, take, id, localID, board, api }
}
test('remote Codex questions require a live native cue and cannot be opened from a stale or recalled queue', async (t) => {
  const { fx, screen, action, state } = await setup(t)
  Object.assign(fx.remote, { cols: 100, rows: 40 })
  fx.body = waiting
  assert.equal((await screen()).interaction, undefined)
  fx.remote.status.state = 'working'
  const view = await screen()
  assert.equal(view.interaction.kind, 'queued')
  assert.equal(view.canFollowup, true)
  assert.equal(view.queue, undefined)
  assert.equal((await screen({ history: true })).interaction, undefined)
  const open = { choice: 'open', confirmed: true, revision: view.revision }
  for (const extra of [
    { confirmed: false },
    { choice: 0 },
    { choice: 'back' },
    { lease: 'fake' },
    { text: 'x' },
    { files: [{}] },
  ])
    assert.equal((await action('interact', { ...open, ...extra })).code, 409)
  fx.body = waiting
    .replace('  ? 1 question', '  ↳ 排队消息')
    .replace('shift+← to answer', '⇧← edit last queued message')
  const queued = await screen()
  assert.equal(queued.interaction, undefined)
  assert.equal(queued.queue.count, 1)
  assert.equal((await action('interact', open)).code, 409)
  fx.body = '• Working (1s • esc to interrupt)\n' + liveQuestion
  const active = await screen()
  assert.equal(active.interaction.kind, 'async')
  assert.equal(active.canFollowup, false)
  assert.equal(active.ready, false)
  assert.equal(active.interaction.identity, undefined)
  assert.equal(active.interaction.selected, undefined)
  fx.body = fx.body.replace('1s', '8s')
  assert.equal((await screen()).revision, active.revision)
  const input = { revision: active.revision, choice: 0, confirmed: true }
  for (const extra of [
    { choice: 'open' },
    { choice: 5 },
    { choice: 2 },
    { text: 'test' },
    { choice: 2, text: '!shell' },
    { choice: 2, text: 'two\nlines' },
  ])
    assert.equal((await action('interact', { ...input, ...extra })).code, 409)
  fx.body = liveQuestion.replace('本地模拟', '发布版本')
  assert.equal((await action('interact', input)).code, 409)
  fx.body = blocking
  fx.remote.status.state = 'blocked'
  fx.remote.status.kind = 'approval'
  assert.equal((await screen()).interaction, undefined)
  fx.remote.status.kind = 'question'
  assert.equal((await screen()).interaction.kind, 'blocking')
  fx.remote.reported = false
  assert.equal((await screen()).interaction, undefined)
  assert.doesNotMatch(JSON.stringify(await state()), /需要在哪个环境验证|本地模拟/)
  assert.deepEqual(fx.sends, [])
})
test('only a live, reported AGY block can offer an interaction, signed and distinct from replies or permissions', async (t) => {
  const { fx, screen, action, localID: session, state } = await setup(t)
  fx.localBody = toolPrompt()
  assert.equal((await screen({ session })).interaction, undefined)
  fx.local.status.state = 'blocked'
  const s = await screen({ session })
  assert.equal(s.ready, false)
  assert.equal(s.interaction.detail, 'issue_tracker/get_status')
  assert.equal((await screen({ session, history: true })).interaction, undefined)
  const input = { session, revision: s.revision, choice: 0, confirmed: true }
  assert.equal((await action('take', input)).code, 409)
  assert.equal((await action('interact', input, { cookie: '' })).code, 401)
  for (const bad of [
    { confirmed: false },
    { choice: 2 },
    { choice: '0' },
    { choice: -1 },
    { text: 'x' },
    { delivery: 'queue' },
    { images: [{}] },
  ])
    assert.ok((await action('interact', { ...input, ...bad })).code >= 400)
  fx.localBody = toolPrompt(1)
  assert.equal((await action('interact', input)).code, 409)
  fx.local.reported = false
  assert.equal((await screen({ session })).interaction, undefined)
  fx.local.reported = true
  fx.local.status.state = 'done'
  assert.equal((await action('interact', input)).code, 409)
  assert.ok(!JSON.stringify(await state()).includes('issue_tracker'))
  assert.deepEqual(fx.sends, [])
})
test('live screen is owner-only, explicit, bounded and absent from the board and event stream', async (t) => {
  const { fx, screen, state, board } = await setup(t)
  assert.equal(fx.reads.length, 0)
  assert.equal((await screen({}, { cookie: '' })).code, 401)
  assert.equal((await screen({}, { 'sec-fetch-site': 'cross-site' })).code, 403)
  assert.equal((await screen({}, { 'x-shepherd': '' })).code, 403)
  assert.equal((await screen({ session: 'private-host/t1' })).code, 409)
  const s = await screen({ terminal: 't1', lines: 9999999 })
  assert.equal(s.code, 200)
  assert.equal(s.text, fx.body)
  assert.equal(s.ready, true)
  assert.ok(s.revision)
  assert.deepEqual(fx.reads, [{ terminal: 'private-host/t1', lines: 0 }])
  const past = await screen({ history: true })
  assert.match(past.text, /更早的正文/)
  assert.equal(past.revision, undefined)
  assert.ok(fx.reads[1].lines > 0 && fx.reads[1].lines <= 1000)
  assert.doesNotMatch(JSON.stringify([await state(), board.state()]), /private-host|正文|继续吗/)
})
test('history pages reach past 500 lines and 160k characters, without repeated lines or a writable revision', async (t) => {
  const { fx, screen, localID, state } = await setup(t)
  const lines = Array.from({ length: 2915 }, (_, i) => '旧消息 ' + i + ' ' + '长'.repeat(125))
  fx.history = (n) => ({
    text: lines.slice(-n).join('\n') + '\n' + fx.localBody,
    how: 'history',
    complete: n <= lines.length,
  })
  let cursor,
    text = ''
  for (let i = 0; i < 12; i++) {
    const p = await screen({ session: localID, history: true, cursor })
    assert.equal(p.code, 200)
    assert.equal(p.ready, false)
    assert.equal(p.canCompact, false)
    assert.equal(p.revision, undefined)
    assert.ok(p.text.length <= 160000)
    text = p.historyPage.prepend ? p.text + text : p.text
    cursor = p.historyPage.next
    if (!cursor) break
  }
  assert.ok(!cursor)
  assert.equal(text.length, lines.join('\n').length + 1 + fx.localBody.length)
  assert.ok(text === lines.join('\n') + '\n' + fx.localBody)
  assert.ok(fx.reads.some((r) => r.lines > 500))
  assert.doesNotMatch(JSON.stringify(await state()), /旧消息/)
  assert.deepEqual(fx.sends, [])
})
test('history cursors are bound to the terminal, turn and previous content', async (t) => {
  const { fx, screen, localID } = await setup(t)
  let suffix = 'screen'
  fx.history = (n) => ({ how: 'history', complete: true, text: 'history\n'.repeat(n) + suffix })
  const first = await screen({ history: true })
  const cursor = first.historyPage.next
  assert.ok(cursor)
  for (const data of [
    { session: localID, cursor },
    { cursor: { ...cursor, lines: 9900000 } },
    { cursor: 'fake' },
  ])
    assert.equal((await screen({ history: true, ...data })).code, 409)
  assert.equal(fx.reads.length, 1)
  suffix = 'changed'
  assert.equal((await screen({ history: true, cursor })).code, 409)
  suffix = 'screen'
  fx.remote.turn++
  assert.equal((await screen({ history: true, cursor })).code, 409)
  assert.equal(fx.reads.length, 2)
})
test('full-screen history replaces each stitched window and reports unavailable or bounded history', async (t) => {
  const { fx, screen } = await setup(t)
  fx.remote.rows = 40
  fx.history = (n) => ({ how: 'stitched', complete: true, text: 'line\n'.repeat(n + 39) + 'screen' })
  let cursor
  for (let i = 0; i < 6; i++) {
    const p = await screen({ history: true, cursor })
    assert.equal(p.historyPage.prepend, false)
    cursor = p.historyPage.next
    if (!cursor) {
      assert.equal(p.historyPage.reason, 'limit')
      break
    }
  }
  assert.ok(!cursor)
  assert.equal(fx.reads.at(-1).lines, 1000)
  fx.history = () => ({ how: 'screen', why: 'working', complete: false, text: fx.body })
  assert.equal((await screen({ history: true })).historyPage.reason, 'working')
  fx.history = () => ({ how: 'stitched', complete: true, text: fx.body })
  assert.equal((await screen({ history: true })).historyPage.reason, 'start')
})
test('without an explicit opt-in owner cannot open screens or take Herdr sessions', async (t) => {
  const { fx, screen, action } = await setup(t, false)
  assert.equal((await screen()).code, 403)
  assert.equal((await action('take')).code, 403)
  assert.equal(fx.reads.length, 0)
})
test('one human reply uses the exact remote address and a guarded send, consumes control and leaves no plaintext', async (t) => {
  const { fx, take, state, action, id, board } = await setup(t)
  const msg = await take()
  assert.equal((await state()).agents.find((a) => a.id === id).lease, undefined)
  assert.equal((await action('reply', { ...msg, lease: 'expired' })).code, 409)
  assert.equal((await action('reply', msg, { cookie: 'guest' })).code, 401)
  for (const text of ['\u001b[201~', '\u0003', '   ', '/quit', '!sh', 'a\rb'])
    assert.equal((await action('reply', { ...msg, text })).code, 400)
  const responses = await Promise.all(
    [1, 2].map(() => action('reply', { ...msg, terminal: 't1', force: true })),
  )
  assert.deepEqual(responses.map((r) => r.code).sort(), [200, 409])
  assert.equal(responses.find((r) => r.code === 200).started, true)
  assert.equal((await action('reply', msg)).code, 409)
  assert.deepEqual(fx.sends, [{ terminal: 'private-host/t1', text: '只运行检查', if: 'idle' }])
  assert.equal(board.agent(id).control, 'auto')
  assert.doesNotMatch(JSON.stringify(board.state()), /只运行检查|正文|private-host/)
})
test('a submitted Codex question identifies its exact rows even when later answer bullets remain on screen', async (t) => {
  const { fx, take, screen, action, board } = await setup(t)
  const text = '核对这两类文件\n和依赖包的体积'
  const footer = '\n\n› Ask Codex to do anything\n  gpt-5 default · ~/project'
  const answer = '\n  开头已滚出屏幕。\n\n• 这是第二段回答。'
  const pinned = '› 核对这两类文件 和依赖包的体积'
  fx.body = pinned + answer + footer
  assert.equal((await screen()).echoedRows, undefined)
  assert.equal((await action('reply', { ...(await take()), text })).started, true)
  fx.remote.turn++
  for (const echo of [
    pinned,
    '› 核对这两类文件\n  和依赖包的体积',
    '› 核对这两类\n  文件\n\n  和依赖包的体积',
  ]) {
    fx.body = echo + answer + footer
    const data = await screen()
    assert.equal(data.echoedRows, echo.split('\n').length)
    const messages = screenMessages(data.text, 'Codex', data.echoedRows)
    assert.deepEqual(
      messages.map((m) => m.role),
      ['user', 'assistant', 'assistant'],
    )
    assert.equal(messages[0].text, echo.slice(2).replaceAll('\n  ', '\n'))
    assert.equal(messages[1].text, '开头已滚出屏幕。')
    assert.doesNotMatch(JSON.stringify(board.state()), /核对这两类文件|和依赖包的体积/)
  }
  assert.equal((await screen({ history: true })).echoedRows, undefined)
  fx.body = pinned.replace('文件', '素材') + answer + footer
  assert.equal((await screen()).echoedRows, undefined)
  fx.body = pinned + answer + footer
  fx.remote.turn++
  assert.equal((await screen()).echoedRows, undefined)
})

test('an unconfirmed send cannot establish a Codex prompt boundary', async (t) => {
  const { fx, take, action, screen } = await setup(t)
  fx.started = false
  const msg = await take()
  assert.equal((await action('reply', msg)).started, false)
  fx.body = '› ' + msg.text + '\n  还有一行\n• 结果\n› Ask Codex to do anything'
  assert.equal((await screen()).echoedRows, undefined)
})

test('changed screen, turn, occupant, or a foreground shell precludes delivery even before resync', async (t) => {
  const { fx, take, action, localID, screen } = await setup(t)
  const msg = await take(localID)
  fx.local.turn++
  assert.equal((await action('reply', msg)).code, 409)
  fx.local.turn--
  fx.local.foreground.pid++
  assert.equal((await action('reply', msg)).code, 409)
  fx.local.foreground = { pid: 33, name: 'zsh' }
  assert.equal((await screen({ session: localID })).code, 409)
  const another = await take()
  fx.body = '一次新对话'
  assert.equal((await action('reply', another)).code, 409)
  fx.onRead = () => fx.remote.pid++
  const switched = await screen()
  assert.equal(switched.code, 409)
  assert.equal(switched.text, undefined)
  assert.deepEqual(fx.sends, [])
})
test('ordinary terminal.send is conditional on idle and unrecognized done prompts stay read-only', async (t) => {
  const { fx, take, action, localID, screen } = await setup(t)
  const msg = await take(localID)
  assert.equal((await action('reply', msg)).code, 200)
  assert.deepEqual(fx.sends, [{ terminal: 't1', text: '只运行检查', if: 'idle' }])
  fx.local.status.state = 'done'
  fx.localBody = '没有可确认的输入框'
  const done = await screen({ session: localID })
  assert.equal(done.ready, false)
  assert.equal((await action('take', { session: localID, revision: done.revision })).code, 409)
  const pending = await take()
  for (const status of ['working', 'blocked', 'error', 'done']) {
    fx.remote.status.state = status
    const snap = await screen()
    assert.equal(snap.ready, false)
    assert.equal((await action('reply', { ...pending, revision: snap.revision, force: true })).code, 409)
  }
  assert.equal(fx.sends.length, 1)
})
test('release, explicit retake and ambiguous transport errors invalidate old sends', async (t) => {
  const { fx, take, action, screen } = await setup(t)
  const first = await take()
  assert.equal((await action('release', first)).code, 200)
  assert.equal((await action('reply', first)).code, 409)
  const second = await take()
  const { revision } = await screen()
  const next = await action('retake', { revision })
  assert.equal(next.code, 200)
  assert.equal((await action('reply', second)).code, 409)
  const msg = { ...second, lease: next.lease, revision: (await screen({ lease: next.lease })).revision }
  fx.disconnect = true
  const lost = await action('reply', msg)
  assert.equal(lost.code, 502)
  assert.match(lost.error, /核对/)
  assert.equal((await action('reply', msg)).code, 409)
  assert.equal(fx.sends.length, 1)
})

test('a late receipt from a later turn is not a delivery confirmation', async (t) => {
  const { fx, take, action } = await setup(t)
  const msg = await take()
  fx.deliveredTurn = 7
  const response = await action('reply', msg)
  assert.equal(response.code, 502)
  assert.equal(response.started, undefined)
  assert.equal((await action('reply', msg)).code, 409)
})
test('a truncated screen cannot be used as evidence for a reply', async (t) => {
  const { fx, screen, action } = await setup(t)
  fx.body = '多'.repeat(170000)
  const s = await screen()
  assert.equal(s.complete, false)
  assert.equal(s.ready, false)
  assert.equal((await action('take', { revision: s.revision })).code, 409)
})

test('a missing process report cannot unpin an already identified occupant', async (t) => {
  const { fx, localID, screen } = await setup(t)
  for (let i = 0; !fx.stream && i < 40; i++) await delay(15)
  const count = fx.listed
  fx.local.foreground = undefined
  fx.stream.write('{"jsonrpc":"2.0","method":"event","params":{}}\n')
  for (let i = 0; fx.listed === count && i < 40; i++) await delay(15)
  assert.ok(fx.listed > count)
  await delay(15)
  fx.local.foreground = { name: 'agy', pid: 55 }
  const old = await screen({ session: localID })
  assert.equal(old.code, 409)
  assert.equal(old.text, undefined)
})
test('a history read cannot overlap a send or another scroll on the same terminal', async (t) => {
  const { fx, take, screen, action } = await setup(t)
  const msg = await take()
  const deferred = Promise.withResolvers()
  fx.holdHistory = deferred.promise
  const first = screen({ history: true })
  for (let i = 0; !fx.reads.some((r) => r.lines) && i < 40; i++) await delay(10)
  assert.ok(fx.reads.some((r) => r.lines))
  try {
    assert.equal((await action('reply', msg)).code, 409)
    assert.equal((await screen({ history: true })).code, 409)
    assert.equal(fx.sends.length, 0)
  } finally {
    deferred.resolve()
    assert.equal((await first).code, 200)
  }
  assert.equal((await action('reply', msg)).code, 200)
})

test('Codex commands are scoped to the right session, literal and single-line', async (t) => {
  const { action, take, fx, localID } = await setup(t)
  const msg = await take()
  for (const text of [
    '/status\n/delete',
    '/permissions',
    '/status\nfoo',
    '/unknown',
    '/mcp login host',
    '/quit',
    '/model\u001b',
    '!whoami',
    './local.png',
    '~/photo.jpeg',
    '"~/image.webp"',
    'test.png',
  ])
    assert.equal((await action('reply', { ...msg, text })).code, 400)
  const delivered = await action('reply', { ...msg, text: '/status' })
  assert.equal(delivered.code, 200)
  assert.equal(delivered.command, '/status')
  assert.deepEqual(fx.sends, [{ terminal: 'private-host/t1', text: '/status', if: 'idle' }])
  const other = await take(localID)
  assert.equal((await action('reply', { ...other, text: '/status' })).code, 400)
})
test('the one-shot lease returned on take is bound to what the user reviewed before taking', async (t) => {
  const { screen, action, fx } = await setup(t)
  const original = await screen()
  const held = await action('take', { revision: original.revision })
  assert.equal(typeof held.revision, 'string')
  assert.notEqual(held.revision, original.revision)
  assert.equal((await screen({ lease: held.lease })).revision, held.revision)
  fx.body = 'new turn'
  assert.equal(
    (await action('reply', { lease: held.lease, revision: held.revision, text: '继续' })).code,
    409,
  )
  assert.deepEqual(fx.sends, [])
})
test('invalid attachments never fall back to sending the caption alone', async (t) => {
  const { action, take, fx } = await setup(t)
  const msg = await take()
  for (const images of [
    [{ data: 'PGh0bWw+', type: 'image/png' }],
    ['/etc/file.png'],
    ['abc'],
    [null],
    {},
    [1, 2, 3, 4, 5],
  ]) {
    assert.equal((await action('reply', { ...msg, images })).code, 400)
  }
  assert.deepEqual(fx.sends, [])
})
test('a Codex native status overlay is not a composer', async (t) => {
  const { screen, fx, action } = await setup(t)
  fx.body =
    ' >_ Session status     v0.177.4\n  Overview   Configuration   Session\n Limits: none\n←/→ tabs · ↑/↓/j/k select · c copy all · esc close'
  const status = await screen()
  assert.equal(status.ready, false)
  assert.ok(status.overlay)
  assert.equal((await action('take', { revision: status.revision })).code, 409)
  assert.equal((await action('dismiss', { revision: 'stale' })).code, 409)
})

test('only an identified Codex with the empty native prompt can continue a done turn', async (t) => {
  const { fx, screen } = await setup(t)
  fx.remote.status.state = 'done'
  fx.body = '• 完成\n› Ask Codex to do anything\n  gpt-5 default'
  assert.equal((await screen()).ready, false)
  fx.remote.foreground = { name: 'codex', pid: 789 }
  fx.remote.cols = 90
  fx.remote.rows = 40
  assert.equal((await screen()).ready, true)
  fx.body = '• 完成\n› 我的未发草稿\n  gpt-5 default'
  assert.equal((await screen()).ready, false)
  fx.remote.status.state = 'idle'
  assert.equal((await screen()).ready, false)
})
test('native input is unavailable without a verified foreground or a live Codex report and footer', async (t) => {
  const { screen, fx, action, take } = await setup(t)
  fx.body = '› Ask Codex to do anything\n  gpt-5 default · ~/project'
  const response = await screen()
  assert.equal(response.canAttach, false)
  const msg = await take()
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  assert.equal((await action('reply', { ...msg, images: [image] })).code, 409)
  fx.remote.cols = 150
  fx.remote.rows = 50
  assert.equal((await screen()).canAttach, true)
  fx.remote.status.state = 'done'
  assert.equal((await screen()).ready, true)
  fx.remote.reported = false
  assert.equal((await screen()).ready, false)
  fx.remote.status.state = 'idle'
  assert.equal((await screen()).canAttach, false)
  fx.remote.reported = true
  fx.body = '› Ask Codex to do anything\n  another draft\n  gpt-5 default · ~/project'
  assert.equal((await screen()).canAttach, false)
  fx.body = '>_ Session status\n  Overview   Configuration   Session\nesc close'
  const overlay = await screen()
  assert.equal(overlay.canDismiss, false)
  assert.equal((await action('dismiss', { revision: overlay.revision })).code, 409)
})
test('a done Codex can acknowledge the first paste by becoming idle once, within the same turn', async () => {
  const { pasteTransition } = await import('../src/herdr-session.js')
  const a = { agent_status: 'done', completion_seq: 2, state_change_seq: 12, agent_session: { value: 'pid' } }
  const b = { ...a, agent_status: 'idle', state_change_seq: 14 }
  assert.ok(pasteTransition(a, b))
  for (const row of [
    { ...b, completion_seq: 3 },
    { ...b, agent_status: 'working' },
    { ...b, agent_status: 'blocked' },
    { ...b, agent_session: undefined },
    { ...b, state_change_seq: 9 },
  ])
    assert.equal(pasteTransition(a, row), false)
  assert.equal(pasteTransition(b, { ...b, state_change_seq: 15 }), false)
})

test('a completed Antigravity turn can be continued with text and images from a verified empty input', async (t) => {
  const { fx, screen, action, localID, take } = await setup(t)
  const read = () => screen({ session: localID })
  fx.local.status.state = 'done'
  const ready = await read()
  assert.equal(ready.ready, true)
  assert.equal(ready.canAttach, true)
  assert.equal(ready.canModel, true)
  assert.equal((await screen({ session: localID, history: true })).ready, false)
  const msg = await take(localID)
  assert.equal((await action('reply', { ...msg, text: '/status' })).code, 400)
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  assert.equal((await action('reply', { ...msg, text: '/model', images: [png] })).code, 400)
  assert.equal((await action('model', { ...msg, choice: 'open' })).code, 409)
  fx.localBody = agyScreen('> 用户尚未发出的内容')
  assert.equal((await action('reply', msg)).code, 409)
  assert.deepEqual(fx.sends, [])
  fx.localBody = agyScreen()
  for (const status of ['working', 'blocked', 'error', 'unknown']) {
    fx.local.status.state = status
    assert.equal((await read()).ready, false)
  }
  for (const status of ['idle', 'done']) {
    fx.local.status.state = status
    for (const body of [
      agyScreen('> 终端草稿'),
      agyScreen('>\n  下一行'),
      agyScreen('> /model'),
      agyScreen('> 1. Continue with Google'),
      agyScreen('>', 'Enter to confirm'),
      agyScreen() + '\nProceed?',
      agyScreen().replace(rule, '─'.repeat(80)),
    ]) {
      fx.localBody = body
      assert.equal((await read()).ready, false, body)
    }
    fx.localBody = agyScreen()
    assert.equal((await read()).ready, true)
  }
  fx.local.foreground = { pid: 811, name: 'sh' }
  assert.equal((await read()).code, 409)
})

test('model actions reject stale screens, foreign menus and running or occupied terminals', async (t) => {
  const { fx, screen, action, localID } = await setup(t)
  const model = async (rev, choice = 'open') => action('model', { session: localID, revision: rev, choice })
  const first = await screen({ session: localID })
  assert.equal(first.model, '1 good app')
  assert.equal((await model('stale')).code, 409)
  assert.equal((await model(first.revision, 'Gemini Neon')).code, 409)
  for (const value of ['> 草稿', '> /model']) {
    fx.localBody = agyScreen(value)
    const live = await screen({ session: localID })
    assert.equal(live.canModel, false)
    assert.equal((await model(live.revision)).code, 409)
  }
  fx.localBody = agyScreen()
  fx.local.status.state = 'working'
  const busy = await screen({ session: localID })
  assert.equal(busy.canModel, false)
  assert.equal((await model(busy.revision)).code, 409)
  assert.deepEqual(fx.sends, [])
})
test('a failed native menu request cannot claim a menu opened at the terminal', async (t) => {
  const { fx, screen, action } = await setup(t)
  Object.assign(fx.remote, { cols: 100, rows: 40 })
  const start = await screen()
  assert.ok(start.canModel)
  const result = await action('model', { choice: 'open', revision: start.revision })
  assert.ok(result.code >= 400)
  fx.body =
    '  Select Model and Effort\n\n› 1. GPT-6.3-Astra (current)  General\n  2. GPT-6.1 Terra            Description\n↓\n  enter select · esc back'
  const external = await screen()
  assert.ok(external.overlay)
  assert.equal(external.canDismiss, false)
  assert.equal(external.modelMenu, undefined)
})
test('a stuck Codex command can only resume the model selector, never submit a reply', async (t) => {
  const { screen, fx, action } = await setup(t)
  Object.assign(fx.remote, { cols: 100, rows: 40 })
  fx.body =
    '› /model  choose what model and reasoning effort to use\n\n› /model\n\n  GPT-6.3-Astra high · ~/example\n  New activity · Earlier messages available. esc latest'
  const pending = await screen()
  assert.equal(pending.canModel, true)
  assert.equal(pending.resumeModel, true)
  assert.equal(pending.ready, false)
  assert.equal((await action('take', { revision: pending.revision })).code, 409)
  fx.body = fx.body.replace('› /model\n', '› /model 客户草稿\n')
  assert.equal((await screen()).canModel, false)
  assert.equal((await action('model', { choice: 'open', revision: pending.revision })).code, 409)
  assert.equal(fx.sends.length, 0)
})
test('agy command hints and server agree on a separate, limited command set', async () => {
  const { commandsFor, commandFor } = await import('../public/commands.js')
  const agent = 'Antigravity'
  for (const c of ['/usage', '/context', '/model', '/effort', '/help']) {
    assert.ok(commandsFor(agent).some((item) => item.name === c))
    assert.ok(commandFor(c, agent))
  }
  for (const c of [
    '/model foo',
    '/effort high',
    '/effort\n/exit',
    '/usage now',
    '/mcp',
    '/status',
    '/help\n/quit',
    '/login',
    '/permissions',
    '/quit',
  ])
    assert.equal(commandFor(c, agent), undefined)
  for (const agent of ['Codex', 'Claude Code']) assert.equal(commandFor('/effort', agent), undefined)
  assert.equal(commandFor('/usage', 'Codex'), undefined)
})

test('confirmed follow-up reads the previous result even after work starts, preserving independent tasks', async (t) => {
  const { fx, take, action, board, id, localID } = await setup(t)
  const stop = (session, key) => board.ingest({ session, type: 'stop', id: key, title: '上轮结果' })
  stop(id, 'first')
  const first = board.state().tasks[0]
  stop(localID, 'other')
  const manual = board.action({ op: 'create', session: id, title: '人工待办' })
  const approval = board.newTask(id, 'approval', '人工审批', '', { blocked: true })
  const msg = await take()
  fx.onSend = () => board.ingest({ session: id, type: 'start', id: 'started' })
  const sent = await action('reply', msg)
  assert.ok(sent.ok && sent.started)
  assert.equal(board.task(first.id).status, 'done')
  assert.equal(board.task(first.id).reason, '已回复本轮结果')
  assert.equal(board.task(manual).status, 'open')
  assert.equal(board.task(approval).status, 'open')
  assert.equal(board.state().tasks.find((a) => a.session === localID).status, 'open')
  stop(id, 'second')
  const next = board.state().tasks.find((a) => a.session === id && a.kind === 'review' && a.status === 'open')
  assert.ok(next)
  assert.notEqual(next.id, first.id)
  assert.equal(next.count, 1)
  assert.doesNotMatch(JSON.stringify(board.state()), /只运行检查/)
})

test('commands, unconfirmed delivery and transport failures leave unread results open', async (t) => {
  const { fx, take, action, board, id } = await setup(t)
  board.ingest({ session: id, type: 'stop', id: 'prior' })
  const result = board.state().tasks[0]
  const command = await action('reply', { ...(await take()), text: '/status' })
  assert.equal(command.started, true)
  assert.equal(board.task(result.id).status, 'open')
  fx.started = false
  assert.equal((await action('reply', await take())).started, false)
  assert.equal(board.task(result.id).status, 'open')
  fx.disconnect = true
  assert.equal((await action('reply', await take())).code, 502)
  assert.deepEqual(board.task(result.id), result)
})

test('a fast new completion or manual edit during send survives the earlier reply receipt', async (t) => {
  const { fx, take, action, board, id } = await setup(t)
  board.ingest({ session: id, type: 'stop', id: 'prior' })
  const first = board.state().tasks[0]
  fx.onSend = () => board.ingest({ session: id, type: 'stop', id: 'newer' })
  assert.ok((await action('reply', await take())).started)
  const latest = board.task(first.id)
  assert.equal(latest.status, 'open')
  assert.equal(latest.count, 2)
  fx.onSend = () => board.action({ op: 'promote', id: latest.id, rev: latest.rev, title: '跟进' })
  assert.ok((await action('reply', await take())).started)
  assert.equal(board.task(first.id).status, 'open')
  assert.equal(board.task(first.id).kind, 'manual')
})

test('an unsynced turn cannot mark a different result read', async (t) => {
  const { fx, take, action, board, id } = await setup(t)
  board.ingest({ session: id, type: 'stop', id: 'prior' })
  const first = board.state().tasks[0]
  fx.listSnapshot = structuredClone([fx.local, fx.remote])
  fx.remote.turn++
  assert.ok((await action('reply', await take())).started)
  assert.equal(board.task(first.id).status, 'open')
})

test('Claude on a remote shell can continue a completed turn only with verified process and empty prompt', async (t) => {
  const { fx, screen, state, action } = await setup(t)
  fx.local.status = { app: 'claude-code', state: 'done' }
  fx.local.foreground = { name: 'claude', pid: 352 }
  fx.localBody = ['● 回复正文', rule, '❯\u00a0', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n')
  fx.stream.write('{"jsonrpc":"2.0","method":"event","params":{"kind":"status"}}\n')
  let session
  for (let i = 0; i < 50 && !session; i++) {
    await delay(20)
    session = (await state()).agents.find((a) => a.name === 'Claude Code')?.id
  }
  assert.ok(session)
  const view = await screen({ session })
  assert.equal(view.ready, true)
  assert.equal(view.canAttach, true)
  assert.equal(view.permissionMode, 'auto')
  assert.equal(view.canCompact, true)
  assert.equal(view.canModel, false)
  assert.equal((await action('model', { session, revision: view.revision, choice: 'open' })).code, 409)
  fx.localBody = fx.localBody.replace('❯', '❯ draft')
  assert.equal((await screen({ session })).ready, false)
  fx.local.status.state = 'idle'
  assert.equal((await screen({ session })).ready, false)
  const draft = fx.localBody
  fx.localBody = 'Settings\n  Esc to cancel'
  const modal = await screen({ session })
  assert.equal(modal.resumeMenu, 'terminal')
  const claimed = await action('menu', {
    session,
    choice: 'resume',
    confirmed: true,
    revision: modal.revision,
  })
  const owned = await screen({ session, menuToken: claimed.menuToken })
  assert.ok(owned.canDismiss && !owned.ready && !owned.canPermissions)
  assert.deepEqual(owned.menuActions, [])
  fx.localBody = draft
  assert.equal(
    (await action('dismiss', { session, menuToken: claimed.menuToken, revision: owned.revision })).code,
    409,
  )
  fx.local.foreground = { name: 'zsh', pid: 392 }
  assert.equal((await screen({ session })).code, 409)
  assert.equal(fx.sends.length, 0)
})

test('context summary is an explicit signed owner read, with no bodies, history or writes', async (t) => {
  const { fx, api, screen, localID, id, state, board } = await setup(t, true, true)
  fx.body += ' · Context 47% used'
  const send = (headers, data) => api('context', { session: undefined, ...data }, headers)
  assert.equal((await state()).canContext, true)
  assert.equal((await send({ cookie: '' })).code, 401)
  assert.equal((await send({ 'x-shepherd': '' })).code, 403)
  assert.equal((await send({ 'sec-fetch-site': 'cross-site' })).code, 403)
  assert.equal((await send({}, { terminal: 't1' })).code, 400)
  assert.equal(fx.reads.length, 0)
  const before = board.state()
  const summary = await send()
  assert.deepEqual(summary, { code: 200, usage: { [localID]: 20, [id]: 47 } })
  assert.equal(fx.reads.length, 2)
  assert.ok(fx.reads.every((r) => r.lines === 0))
  assert.deepEqual(board.state(), before)
  fx.localBody = agyScreen('>', 'Context ░░░░░░░░░░ 0%')
  assert.equal((await screen({ session: localID })).contextUsed, 0)
  assert.equal((await send()).usage[localID], 0)
  assert.equal(fx.reads.length, 3)
  assert.equal((await screen({ history: true, session: localID })).contextUsed, undefined)
  assert.deepEqual(fx.sends, [])
  const off = await setup(t)
  assert.equal((await off.api('context', {})).code, 403)
  assert.equal(off.fx.reads.length, 0)
})

test('compact is a fixed command for all three supported agents, never a prompt or an automatic read receipt', async (t) => {
  const { commandFor } = await import('../public/commands.js')
  for (const agent of ['Claude Code', 'Antigravity', 'Codex']) {
    assert.equal(commandFor('/compact', agent)?.name, '/compact')
    for (const text of ['/compact then run', '/compact\n/exit', '/autocompact', '/clear'])
      assert.equal(commandFor(text, agent), undefined)
  }
  assert.equal(commandFor('/compact', 'Other'), undefined)
  assert.equal(commandFor('/status', 'Claude Code'), undefined)
  const { screen, action, take, id, localID, fx, board } = await setup(t)
  fx.remote.cols = 100
  fx.remote.rows = 40
  assert.equal((await screen()).canCompact, true)
  assert.equal((await screen({ session: localID })).canCompact, true)
  assert.equal((await screen({ history: true })).canCompact, false)
  fx.remote.status.state = 'working'
  assert.equal((await screen()).canCompact, false)
  fx.remote.status.state = 'idle'
  const body = fx.body
  fx.body = body.replace('Ask Codex to do anything', '尚未发送的文字')
  assert.equal((await screen()).canCompact, false)
  fx.body = body
  board.ingest({ session: id, type: 'stop', id: 'needs-review', title: '上一轮结果' })
  const first = board.unreadResult(id)
  const msg = { ...(await take()), text: '/compact' }
  assert.equal((await screen()).canCompact, false)
  assert.equal((await screen({ lease: msg.lease })).canCompact, true)
  fx.body = 'other ' + body
  assert.equal((await action('reply', msg)).code, 409)
  assert.equal(fx.sends.length, 0)
  fx.body = body
  const data = await action('reply', msg)
  assert.equal(data.command, '/compact')
  assert.deepEqual(fx.sends, [{ terminal: 'private-host/t1', text: '/compact', if: 'idle' }])
  assert.equal(board.task(first.id).status, 'open')
})

test('agy effort only opens through its verified menu, never as a raw reply or through a lease', async (t) => {
  const { fx, screen, action, localID: session, take } = await setup(t)
  const read = () => screen({ session })
  assert.equal((await read()).canEffort, true)
  assert.ok(!(await screen()).canEffort)
  const picked = await take(session)
  assert.equal((await action('reply', { ...picked, text: '/effort' })).code, 400)
  assert.equal((await action('model', { ...picked, choice: 'openEffort' })).code, 409)
  await action('release', picked)
  fx.localBody = agyScreen('> /effort').replace(
    '\uee9c',
    '> /effort   Set the reasoning effort\n\n  ↑/↓ Navigate · enter Select · tab Complete\n\uee9c',
  )
  const pending = await read()
  assert.equal(pending.resumeEffort, true)
  assert.equal(pending.canEffort, true)
  assert.equal(pending.ready, false)
  assert.equal(pending.canModel, false)
  assert.equal((await action('model', { session, choice: 'open', revision: pending.revision })).code, 409)
  fx.localBody = agyScreen('> 草稿')
  assert.equal((await read()).canEffort, false)
  fx.localBody = agyScreen()
  fx.local.status.state = 'working'
  assert.equal((await read()).canEffort, false)
  assert.deepEqual(fx.sends, [])
})

test('permissions reject stale views, arbitrary actions, replies and unowned native menus', async (t) => {
  const { screen, fx, action, take, id, localID } = await setup(t)
  Object.assign(fx.remote, { cols: 100, rows: 40 })
  const s = await screen()
  assert.ok(s.canPermissions)
  assert.equal((await action('permissions', { choice: 'open', revision: 'old' })).code, 409)
  for (const choice of ['Full Access', 'nextMode', 'cancel', 'x'])
    assert.equal((await action('permissions', { choice, revision: s.revision })).code, 409)
  const local = await screen({ session: localID })
  assert.ok(local.canPermissions)
  const taken = await take(localID)
  assert.ok(!(await screen({ session: localID, lease: taken.lease })).canPermissions)
  assert.equal((await action('permissions', { ...taken, choice: 'nextMode' })).code, 409)
  assert.equal(
    (await action('reply', { ...taken, text: '/compact', files: [{ name: 'file.md', data: 'YWJj' }] })).code,
    400,
  )
  assert.equal(
    (await action('reply', { ...taken, text: 'test', files: [{ name: '../danger', data: 'YWJj' }] })).code,
    400,
  )
  fx.body =
    '  Update Model Permissions\n› 1. Read Only (current)  Read workspace files, with approval required for edits or internet access\n  enter select · esc back'
  const external = await screen()
  assert.ok(external.overlay && !external.modelMenu && !external.canPermissions)
  assert.equal(
    (await action('permissions', { session: id, choice: 'cancel', revision: external.revision })).code,
    409,
  )
  assert.equal(fx.sends.length, 0)
})

test('working follow-ups bind the native input and turn but tolerate new output and never use idle send', async (t) => {
  const { fx, screen, localID: session, action } = await setup(t)
  fx.local.status.state = 'working'
  const snap = await screen({ session })
  assert.equal(snap.canFollowup, true)
  assert.equal(snap.ready, false)
  assert.equal(snap.canCompact, false)
  assert.equal(snap.canPermissions, false)
  fx.localBody = '最新进度\n' + fx.localBody
  assert.equal((await screen({ session })).revision, snap.revision)
  const take = { session, revision: snap.revision }
  assert.equal((await action('take', take)).code, 409)
  assert.equal((await action('take', { ...take, delivery: 'force' })).code, 400)
  const ticket = await action('take', { ...take, delivery: 'queue' })
  assert.equal(ticket.code, 200)
  const reply = { session, revision: ticket.revision, lease: ticket.lease, text: '请继续' }
  assert.equal((await action('reply', reply)).code, 409)
  assert.equal((await action('reply', { ...reply, delivery: 'queue', text: '/compact' })).code, 409)
  assert.equal((await action('reply', { ...reply, delivery: 'steer', text: '!pwd' })).code, 400)
  fx.localBody = agyScreen('> 草稿')
  assert.equal((await screen({ session })).canFollowup, false)
  assert.equal((await action('reply', { ...reply, delivery: 'queue' })).code, 409)
  fx.localBody = agyScreen()
  fx.local.turn++
  assert.equal((await action('reply', { ...reply, delivery: 'steer' })).code, 409)
  fx.local.status.state = 'idle'
  const idle = await screen({ session, lease: ticket.lease })
  assert.equal((await action('reply', { ...reply, revision: idle.revision, delivery: 'queue' })).code, 409)
  assert.equal(fx.sends.length, 0)
})

test('remote Codex follow-ups require an OSC report, an empty editor and a stable model and turn', async (t) => {
  const { fx, screen, action } = await setup(t)
  Object.assign(fx.remote, { cols: 120, rows: 44 })
  fx.remote.status.state = 'working'
  const initial = await screen()
  assert.equal(initial.canFollowup, true)
  const original = fx.body
  for (const body of [
    original.replace('gpt-5 default', 'gpt-5 high'),
    original + '\n  esc to cancel',
    original.replace('Ask Codex to do anything', '外部草稿'),
  ]) {
    fx.body = body
    assert.notEqual((await screen()).revision, initial.revision)
    assert.equal((await action('take', { revision: initial.revision, delivery: 'steer' })).code, 409)
  }
  fx.body = original
  for (const state of ['blocked', 'error', 'done', 'idle']) {
    fx.remote.status.state = state
    assert.equal((await screen()).canFollowup, false)
  }
  fx.remote.status.state = 'working'
  fx.remote.reported = false
  assert.ok(!(await screen()).canFollowup)
  assert.equal(fx.sends.length, 0)
})

test('prioritizing a native queue requires its own current receipt and never accepts new input', async (t) => {
  const { fx, screen, action } = await setup(t)
  Object.assign(fx.remote, { cols: 120, rows: 44 })
  fx.remote.status.state = 'working'
  const empty = await screen()
  assert.equal(empty.queue, undefined)
  const request = { delivery: 'promote', revision: empty.revision }
  assert.equal((await action('take', request)).code, 409)
  const original = fx.body
  fx.body = original.replace(
    '› Ask Codex',
    '• Queued follow-up inputs\n  ↳ 排队消息\n    ⇧← edit last queued message\n\n› Ask Codex',
  )
  const queued = await screen()
  assert.equal(queued.revision, empty.revision)
  assert.ok(queued.queue.proof)
  assert.equal(queued.queue.count, 1)
  assert.equal((await action('take', { ...request, queueProof: 'wrong' })).code, 409)
  const ticket = await action('take', { ...request, queueProof: queued.queue.proof })
  assert.equal(ticket.code, 200)
  const reply = {
    delivery: 'promote',
    queueProof: queued.queue.proof,
    lease: ticket.lease,
    revision: ticket.revision,
  }
  assert.equal((await action('reply', { ...reply, text: '新草稿' })).code, 400)
  fx.body = fx.body.replace('排队消息', '已被替换')
  assert.equal((await action('reply', reply)).code, 409)
  assert.equal((await screen()).manual, false)
  fx.body = original
  assert.equal((await action('reply', reply)).code, 409)
  assert.equal(fx.sends.length, 0)
})

test('Claude Code questions require a live reported question and the exact choices and checked state', async (t) => {
  const { fx, screen, state, action } = await setup(t)
  Object.assign(fx.remote, {
    cols: 100,
    rows: 40,
    foreground: { name: '2.1.341', argv: ['claude'], pid: 352 },
    status: { app: 'claude-code', state: 'blocked', kind: 'question' },
  })
  fx.body = ask
  fx.stream.write('{"jsonrpc":"2.0","method":"event","params":{"kind":"status"}}\n')
  let session
  for (let i = 0; i < 50 && !session; i++) {
    await delay(20)
    session = (await state()).agents.find((a) => a.name === 'Claude Code')?.id
  }
  assert.ok(session)
  const current = () => screen({ session })
  const view = await current()
  assert.equal(view.interaction?.detail, '要在哪里验证这次改动？')
  assert.equal(view.interaction.freeform, 2)
  assert.equal(view.ready, false)
  assert.equal(view.canFollowup, false)
  assert.equal(view.interaction.identity, undefined)
  assert.equal((await screen({ session, history: true })).interaction, undefined)
  const submit = (revision, data) => action('interact', { session, revision, confirmed: true, ...data })
  for (const data of [
    { choice: 0, confirmed: false },
    { choice: 2, text: '/cmd' },
    { choice: 2, text: 'a\nb' },
    { choice: 0, text: 'b' },
    { choice: [0] },
    { choice: 3 },
    { choice: 'open' },
  ])
    assert.equal((await submit(view.revision, data)).code, 409)
  fx.body = ask.replace('测试环境', '生产环境')
  assert.equal((await submit(view.revision, { choice: 1 })).code, 409)
  fx.body = multiple
  const multi = await current()
  assert.equal(multi.interaction.multiple, true)
  for (const choice of [1, [], [0, 0], [0, 3], [1, '0'], [2]])
    assert.equal((await submit(multi.revision, { choice })).code, 409)
  fx.body = multiple.replace('[ ]', '[✔]').replace('测试   Submit', '测试 ✔   Submit')
  assert.equal((await submit(multi.revision, { choice: [1] })).code, 409)
  fx.body = review
  const last = await current()
  assert.equal(last.interaction.submitAll, true)
  assert.equal((await submit(last.revision, { choice: 1 })).code, 409)
  fx.remote.status.kind = 'permission'
  assert.equal((await current()).interaction, undefined)
  fx.remote.status.kind = 'question'
  fx.remote.status.state = 'working'
  assert.equal((await current()).interaction, undefined)
  fx.remote.status.state = 'blocked'
  fx.remote.reported = false
  assert.equal((await current()).interaction, undefined)
  assert.deepEqual(fx.sends, [])
})

test('agy CLI survey offers skip only, keeps the model and context, and never grants ordinary input', async (t) => {
  const { fx, screen, action, localID: session, state, api } = await setup(t, true, true)
  fx.localBody = survey
  assert.equal((await api('context', { session: undefined })).usage[session], 22)
  fx.local.status.state = 'done'
  const view = await screen({ session })
  assert.equal(view.canSkipSurvey, true)
  assert.equal(view.draft, false)
  assert.equal(view.model, 'Neon High')
  assert.equal(view.contextUsed, 22)
  assert.equal(view.ready, false)
  assert.equal(view.canFollowup, false)
  assert.equal(view.canModel, false)
  assert.equal(view.canCompact, false)
  assert.equal(view.canPermissions, false)
  assert.ok(!(await screen({ session, history: true })).canSkipSurvey)
  const skip = { session, revision: view.revision, choice: 'skip', confirmed: true }
  assert.equal((await action('take', skip)).code, 409)
  assert.equal((await action('interact', skip, { cookie: '' })).code, 401)
  for (const bad of [
    { choice: 'open' },
    { choice: '0' },
    { choice: 0 },
    { choice: 1 },
    { choice: 3 },
    { confirmed: false },
    { text: '先别发送' },
    { images: ['x'] },
    { files: [{}] },
    { lease: 'other' },
    { delivery: 'queue' },
  ])
    assert.ok((await action('interact', { ...skip, ...bad })).code >= 400)
  fx.localBody = survey.replace('23m', '22m')
  assert.equal((await screen({ session })).revision, view.revision)
  fx.localBody = survey.replace('下一步', '新回答')
  assert.equal((await action('interact', skip)).code, 409)
  fx.localBody = survey
  fx.local.status.state = 'idle'
  assert.equal((await screen({ session })).canSkipSurvey, true)
  assert.equal((await screen({ session })).ready, false)
  for (const bad of [
    survey.replace('Idle', 'Working'),
    survey.replace('Skip', 'Send'),
    survey.replace('Good', 'Yes'),
    survey.replace('[0]', '[4]'),
    survey.replace(" How's", "> How's"),
    survey.replace('Context', 'Budget'),
    survey + '\n> 新草稿',
    agyScreen('> 草稿'),
  ]) {
    fx.localBody = bad
    assert.ok(!(await screen({ session })).canSkipSurvey)
    assert.equal((await action('interact', skip)).code, 409)
  }
  fx.localBody = survey
  for (const status of ['blocked', 'working', 'error']) {
    fx.local.status.state = status
    assert.ok(!(await screen({ session })).canSkipSurvey)
  }
  fx.local.status.state = 'done'
  fx.local.reported = false
  assert.ok(!(await screen({ session })).canSkipSurvey)
  assert.doesNotMatch(JSON.stringify(await state()), /CLI experience/)
  assert.deepEqual(fx.sends, [])
})

test('menu recovery signs ownership, never sends a key on adoption and survives reload', async (t) => {
  const { fx, screen, action } = await setup(t)
  Object.assign(fx.remote, { cols: 120, rows: 40 })
  fx.body = [
    '  Update Model Permissions',
    '› 1. Ask for approval  Read and edit workspace files and run commands, with approval required for internet access or edits outside the workspace',
    '  2. Read Only  Read workspace files, with approval required for edits or internet access',
    '  enter select · esc back',
  ].join('\n')
  const first = await screen()
  assert.equal(first.resumeMenu, 'permissions')
  assert.ok(!first.modelMenu && !first.canDismiss && !first.ready)
  const claim = { choice: 'resume', revision: first.revision, confirmed: true }
  for (const extra of [
    { confirmed: false },
    { revision: 'stale' },
    { text: 'x' },
    { images: ['x'] },
    { choice: 'enter' },
  ])
    assert.equal((await action('menu', { ...claim, ...extra })).code, 409)
  const res = await action('menu', claim)
  assert.ok(res.ok && res.menuToken)
  const mine = await screen({ menuToken: res.menuToken })
  assert.equal(mine.modelMenu.kind, 'permissions')
  assert.equal(mine.resumeMenu, undefined)
  assert.equal((await action('menu', claim)).code, 409)
  const other = await screen()
  assert.ok(!other.modelMenu && !other.canDismiss && other.resumeMenu)
  const again = await action('menu', { ...claim, revision: other.revision })
  assert.ok(again.menuToken && again.menuToken !== res.menuToken)
  assert.equal((await screen({ menuToken: res.menuToken })).modelMenu, undefined)
  assert.equal(
    (await action('permissions', { revision: mine.revision, menuToken: res.menuToken, choice: 'cancel' }))
      .code,
    409,
  )
  assert.equal((await screen({ history: true })).resumeMenu, undefined)
  fx.remote.status.state = 'working'
  assert.equal((await screen()).resumeMenu, undefined)
  assert.deepEqual(fx.sends, [])
})

test('only live menus offer bounded navigation, including q-only diff and agy footer', async (t) => {
  const { fx, screen, action, localID } = await setup(t)
  Object.assign(fx.remote, { cols: 120, rows: 40 })
  fx.body = '── 100% ─\n ↑/↓ to scroll · pgup/pgdn to page · home/end to jump\n q close'
  const diff = await screen()
  assert.equal(diff.resumeMenu, 'terminal')
  const { menuToken } = await action('menu', { choice: 'resume', revision: diff.revision, confirmed: true })
  const view = await screen({ menuToken })
  assert.ok(view.canDismiss && view.menuActions.includes('pageDown'))
  for (const choice of ['enter', 'select', 'q', '__proto__', 'constructor', 'submit'])
    assert.equal(
      (await action('menu', { menuToken, choice, revision: view.revision, confirmed: true })).code,
      409,
    )
  fx.body = 'a reply\n q close'
  assert.ok(!(await screen()).overlay)
  fx.localBody = agyScreen().replace('\uee9c', 'Keyboard: ↑/↓ Navigate  esc Go Back\n\n\uee9c')
  assert.equal((await screen({ session: localID })).resumeMenu, 'terminal')
  fx.localBody = agyScreen('> my draft')
  assert.equal((await screen({ session: localID })).resumeMenu, undefined)
  assert.deepEqual(fx.sends, [])
})

for (const name of ['Codex', 'Antigravity', 'Claude Code']) {
  test(
    name + ' can finish a late verified plain echo only in the sending tab, once, without a second paste',
    async (t) => {
      const { fx, screen, action, take, id, localID } = await setup(t, true, false, name === 'Claude Code')
      const remote = name === 'Codex'
      const session = remote ? id : localID
      const term = remote ? fx.remote : fx.local
      Object.assign(term, { rows: 40, cols: 100 })
      term.status.state = 'done'
      const paint = (body = '') => {
        if (remote)
          fx.body = [
            '• 完成',
            '› ' + (body || 'Ask Codex to do anything'),
            '',
            '  GPT-6.3-Astra medium · ~/work · never · Context 12% used',
          ].join('\n')
        else
          fx.localBody =
            name === 'Antigravity'
              ? agyScreen('> ' + body)
              : [rule, '❯\u00a0' + body, rule, '  ? for shortcuts'].join('\n')
      }
      paint()
      const sent = []
      fx.viewer = (value) => sent.push(value)
      const msg = await take(session)
      const failed = await action('reply', msg)
      assert.equal(failed.code, 409)
      assert.deepEqual(sent, ['\x1b[200~' + msg.text + '\x1b[201~'])
      const read = () => screen({ session, lease: msg.lease })
      assert.equal((await read()).waitingEcho, true)
      if (remote) {
        term.status.state = 'idle'
        term.status_ms++
      }
      paint(msg.text + '改过')
      assert.equal((await read()).resumeReply, undefined)
      assert.equal(
        (await action('reply', { ...msg, resume: true, revision: (await read()).revision })).code,
        409,
      )
      paint(msg.text)
      assert.equal((await screen({ session })).resumeReply, undefined)
      const view = await read()
      assert.equal(view.ready, false)
      assert.equal(view.resumeReply, msg.text)
      const retry = { ...msg, resume: true, revision: view.revision }
      for (const invalid of [
        { lease: 'other' },
        { text: '其他消息' },
        { delivery: 'steer' },
        { revision: 'stale' },
      ]) {
        assert.notEqual((await action('reply', { ...retry, ...invalid })).code, 200)
      }
      assert.equal(sent.length, 1)
      const accepted = await action('reply', retry)
      assert.equal(accepted.code, 200, accepted.error)
      assert.deepEqual(sent, ['\x1b[200~' + msg.text + '\x1b[201~', '\r'])
      assert.equal((await action('reply', retry)).code, 409)
      assert.equal((await read()).resumeReply, undefined)
      assert.equal(sent.length, 2)
    },
  )
}

test('delayed remote echo is read again without repeating the paste or submit key', async (t) => {
  const { fx, take, action } = await setup(t)
  Object.assign(fx.remote, { cols: 120, rows: 40 })
  fx.remote.status.state = 'done'
  const msg = await take()
  const sent = []
  fx.viewer = (value) => {
    sent.push(value)
    if (sent.length === 1)
      setTimeout(() => {
        fx.body = fx.body.replace('Ask Codex to do anything', msg.text)
      }, 2350)
  }
  assert.equal((await action('reply', msg)).code, 200)
  assert.deepEqual(sent, ['\x1b[200~' + msg.text + '\x1b[201~', '\r'])
})
