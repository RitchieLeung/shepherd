import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Board } from '../src/board.js'
import { handler } from '../src/http.js'
import { dshEvent, deliver } from '../src/plugin.js'
import { analyze } from '../src/analysis.js'

async function listen(t, callback) {
  const server = createServer(callback).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}
const post = (base, action, headers = {}) =>
  fetch(base + '/shepherd/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shepherd': '1', origin: base, ...headers },
    body: JSON.stringify(action),
  })
test('local board rejects cross-origin data and posts, creates a task and keeps example data separate', async (t) => {
  const board = new Board(),
    demo = new Board()
  t.after(() => {
    board.close()
    demo.close()
  })
  const base = await listen(t, handler({ board, demo }))
  const state = base + '/shepherd/api/state'
  assert.equal((await fetch(state, { headers: { origin: 'https://elsewhere.invalid' } })).status, 403)
  assert.equal(
    (await post(base, { op: 'create', title: 'a' }, { origin: 'https://elsewhere.invalid' })).status,
    403,
  )
  assert.equal((await post(base, { op: 'create', title: 'a' }, { 'X-Shepherd': '' })).status, 403)
  assert.equal((await post(base, { op: 'create', title: 'a' })).status, 200)
  assert.equal((await (await fetch(state)).json()).tasks.length, 1)
  assert.equal((await (await fetch(base + '/shepherd/demo/api/state')).json()).tasks.length, 0)
  assert.equal((await fetch(base + '/shepherd/.data/board.sqlite')).status, 404)
  assert.equal((await post(base, { op: 'reply', text: 'hi', session: 'one' })).status, 403)
})
test('DSH rejection applies equally to assets, reads and writes, demo unavailable in host mode', async (t) => {
  const board = new Board()
  t.after(() => board.close())
  const base = await listen(
    t,
    handler({ board, admit: (req) => (req.headers.cookie === 'ok' ? undefined : 401) }),
  )
  for (const path of ['/', '/app.js', '/api/state'])
    assert.equal((await fetch(base + '/shepherd' + path)).status, 401)
  assert.equal((await post(base, { op: 'create', title: 'x' })).status, 401)
  assert.equal((await fetch(base + '/shepherd/api/state', { headers: { cookie: 'ok' } })).status, 200)
  assert.equal((await fetch(base + '/shepherd/demo/api/state', { headers: { cookie: 'ok' } })).status, 404)
  assert.equal(board.state().tasks.length, 0)
})
test('DSH projection only handles visible text and distinguishes program input', () => {
  const s = { id: 'abc', header: { cwd: '/path/to/repo', createdAt: 127 } }
  const m = {
    type: 'assistant/message',
    seq: 3,
    data: {
      message: {
        content: [
          { type: 'reasoning', text: 'private' },
          { type: 'text', text: 'hello' },
        ],
      },
    },
  }
  assert.equal(dshEvent(s, m).text, 'hello')
  assert.equal(
    dshEvent(s, { type: 'user/message', data: { source: { kind: 'agent' }, content: [] } }).human,
    false,
  )
  assert.equal(
    dshEvent(s, { type: 'turn/end', seq: 4, data: { reason: { kind: 'blocked' } } }, 'hello').blocked,
    true,
  )
  assert.equal(dshEvent(s, { type: 'tool/result' }), null)
})
test('DSH delivery requires the same live ordinary session instance and explicit human control', () => {
  const b = new Board()
  const session = { id: 'aa', header: { createdAt: 100 } }
  let message
  const a = {
    id: 'aa',
    session,
    followup(m) {
      message = m
    },
  }
  const api = { get: () => a }
  b.ingest({ id: 'e1', type: 'attached', session: 'aa', pane: 'aa' })
  b.action({ op: 'take', session: 'aa' })
  const data = { session: 'aa', lease: b.agent('aa').lease, text: 'hello' }
  assert.throws(() => deliver(b, api, new Map(), data))
  const live = new Map([['aa', a]])
  deliver(b, api, live, data)
  assert.equal(message.content[0].text, 'hello')
  assert.throws(() => deliver(b, { get: () => ({ ...a }) }, live, data))
  session.header.parentSession = 'other'
  assert.throws(() => deliver(b, api, live, data))
  b.close()
})
test('local model may only promote verbatim questions, with sensitive ones human-only', async (t) => {
  const board = new Board()
  t.after(() => board.close())
  board.ingest({ id: 'e', session: 's', type: 'stop', text: '使用什么格式？可以部署到生产吗？' })
  const base = await listen(t, (req, res) => {
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({ questions: ['使用什么格式？', '可以部署到生产吗？', '凭空捏造'] }),
            },
          },
        ],
      }),
    )
  })
  await analyze(board, 's', { url: base, model: 'test' })
  assert.deepEqual(
    board
      .state()
      .tasks.filter((t) => t.status === 'open')
      .map((t) => t.kind)
      .sort(),
    ['approval', 'question'],
  )
})
test('model outage leaves a recoverable review and diagnostic without recording secrets', async (t) => {
  const board = new Board()
  t.after(() => board.close())
  board.ingest({ id: 'e', session: 's', type: 'stop', text: '继续吗？' })
  const base = await listen(t, (_, res) => {
    res.writeHead(500)
    res.end('private')
  })
  await analyze(board, 's', { url: base, model: 'test' })
  assert.equal(board.state().tasks[0].status, 'open')
  assert.ok(board.state().events.some((e) => e.type === 'modelError' && !e.text.includes('private')))
})

test('non-owner connections cannot see or change other sessions', async () => {
  const { ownerRejection } = await import('../src/plugin.js')
  assert.equal(ownerRejection({ peer: { principal: { kind: 'guest' } } }), 403)
  assert.equal(ownerRejection({ peer: { principal: { kind: 'owner' } } }), undefined)
  assert.equal(ownerRejection({ rejection: 401 }), 401)
})

test('multiple visible assistant outputs and empty tool steps do not erase an earlier question', async () => {
  const { turnOutput } = await import('../src/plugin.js')
  let text = turnOutput('', '改接口吗？')
  text = turnOutput(text, '编译通过')
  text = turnOutput(text, '')
  assert.equal(text, '改接口吗？\n编译通过')
})
test('a simultaneous digest and urgent decision produce both notifications once', async () => {
  const { newNotices } = await import('../public/notices.js')
  const before = [{ id: 'old' }],
    after = [{ id: 'digest' }, { id: 'urgent' }, { id: 'old' }, { id: 'read', seen: 1 }]
  assert.deepEqual(
    newNotices(before, after).map((n) => n.id),
    ['digest', 'urgent'],
  )
  assert.deepEqual(newNotices(after, after), [])
  assert.deepEqual(newNotices(null, after), [])
})

test('older sessions retain their own recent messages after other sessions flood the global feed', async (t) => {
  const board = new Board()
  t.after(() => board.close())
  board.ingest({ id: 'one', session: 'quiet', type: 'note', text: '还需要我确认' })
  for (let n = 0; n < 105; n++)
    board.ingest({ id: String(n), session: 'busy', type: 'note', text: '无关消息' })
  const base = await listen(t, handler({ board }))
  const res = await fetch(base + '/shepherd/api/conversation?session=quiet')
  assert.equal(res.status, 200)
  assert.deepEqual(
    (await res.json()).map((x) => x.text),
    ['还需要我确认'],
  )
})
