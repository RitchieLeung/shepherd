import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Board } from '../src/board.js'
import { HerdrMirror } from '../src/herdr.js'
import * as ui from '../public/dashboard.js'

function setup(t) {
  let now = 10000
  const db = new Board(':memory:', () => now)
  t.after(() => db.close())
  const mirror = new HerdrMirror(db, '/tmp/example')
  const observe = (agent_status, completion_seq = 1) => {
    mirror.sync([
      {
        agent_status,
        completion_seq,
        state_change_seq: ++now,
        pane_id: 't1',
        terminal_id: 'demo',
        agent: 'Antigravity',
      },
    ])
    return db.state().agents[0].id
  }
  const view = (herdrSessions = true) => ui.organizeSessions({ ...db.state(), herdrSessions })
  return {
    db,
    mirror,
    observe,
    view,
    advance: () => {
      now += 60001
    },
  }
}
test('one Herdr session changes groups on follow-up, with only the latest stop to read', (t) => {
  const { db, observe, view } = setup(t)
  const id = observe('idle')
  const stage = () => view().byId.get(id).stage
  assert.equal(stage(), 'idle')
  observe('working')
  assert.equal(stage(), 'working')
  observe('done', 2)
  const first = view().byId.get(id).review
  assert.equal(stage(), 'unread')
  assert.equal(view().inbox.length, 0)
  assert.equal(view(false).inbox.length, 0)
  assert.equal(view(false).byId.get(id).related[0].id, first.id)
  observe('working', 2)
  assert.equal(stage(), 'working')
  assert.equal(view().byId.get(id).review, undefined)
  assert.equal(view().inbox.length, 0)
  observe('idle', 3)
  const newest = view().byId.get(id).review
  assert.equal(stage(), 'unread')
  assert.throws(() => db.action({ op: 'done', id: first.id, rev: first.rev }), /更新/)
  db.action({ op: 'done', id: newest.id, rev: newest.rev })
  assert.equal(stage(), 'idle')
  assert.equal(view().inbox.length, 0)
  observe('done', 4)
  assert.equal(stage(), 'unread')
})
test('intervention stays explicit, while offline records, edited and deferred work remain reachable', (t) => {
  const { db, mirror, observe, view, advance } = setup(t)
  const id = observe('done')
  const r = view().byId.get(id).review
  db.action({ op: 'snooze', id: r.id, rev: r.rev, until: 70000 })
  assert.equal(view().byId.get(id).stage, 'idle')
  assert.equal(view().inbox[0].status, 'later')
  advance()
  assert.equal(view().byId.get(id).stage, 'unread')
  mirror.disconnect()
  assert.equal(view().byId.get(id).stage, 'offline')
  assert.equal(view().inbox[0].id, r.id)
  observe('done')
  db.action({ op: 'edit', id: r.id, rev: db.task(r.id).rev, title: '请保留' })
  observe('blocked')
  assert.equal(view().byId.get(id).stage, 'attention')
  assert.equal(view().inbox.length, 2)
  observe('error')
  assert.equal(view().byId.get(id).stage, 'attention')
  observe('working')
  assert.equal(view().byId.get(id).stage, 'working')
  assert.equal(view().inbox.length, 2)
  assert.equal(db.task(r.id).title, '请保留')
  assert.equal(view().inbox.find((t) => t.blocked).status, 'open')
  observe('unknown')
  assert.equal(view().byId.get(id).stage, 'attention')
})
test('saving a result as a task makes it independent of future turns and approvals', (t) => {
  const { db, observe, view } = setup(t)
  const id = observe('done')
  const r = view().byId.get(id).review
  db.action({ op: 'promote', id: r.id, rev: r.rev, title: '周五跟进' })
  db.ingest({ session: id, id: 'ask', type: 'approval', text: '是否允许？' })
  observe('working')
  observe('done', 2)
  const entry = view().byId.get(id)
  assert.equal(entry.stage, 'unread')
  assert.notEqual(entry.review.id, r.id)
  db.action({ op: 'done', id: entry.review.id, rev: entry.review.rev })
  assert.deepEqual(
    view()
      .inbox.map((t) => t.kind)
      .sort(),
    ['approval', 'manual'],
  )
  assert.equal(view().byId.get(id).stage, 'idle')
})

test('an edited or restored Herdr review cannot absorb a new result', (t) => {
  const { db, observe, view } = setup(t)
  const id = observe('done')
  const first = view().byId.get(id).review
  db.action({ op: 'edit', id: first.id, rev: first.rev, title: '人工跟进记录' })
  observe('working')
  observe('done', 2)
  const next = view().byId.get(id).review
  assert.ok(next, 'a new stop must be visible alongside the edited task')
  assert.notEqual(next.id, first.id)
  assert.equal(view().inbox[0].title, '人工跟进记录')
  db.action({ op: 'done', id: next.id, rev: next.rev })
  db.action({ op: 'reopen', id: next.id, rev: db.task(next.id).rev })
  observe('done', 3)
  assert.equal(view().inbox.length, 2)
  assert.equal(view().byId.get(id).stage, 'unread')
  assert.notEqual(view().byId.get(id).review.id, next.id)
})

test('read receipts identify the exact unmodified result and never resolve decisions or a running turn', (t) => {
  const { db, observe, view } = setup(t)
  const session = observe('done')
  const { id, rev } = view().byId.get(session).review
  const receipt = { op: 'seen', session, id, rev }
  assert.throws(() => db.action({ ...receipt, session: 'herdr:another' }), { status: 409 })
  observe('working')
  assert.throws(() => db.action(receipt), { status: 409 })
  observe('done', 2)
  assert.throws(() => db.action(receipt), { status: 409 })
  const current = db.task(id)
  db.action({ ...receipt, rev: current.rev })
  assert.equal(db.task(id).reason, '已查看本轮结果')
  const manual = db.action({ op: 'create', session, title: '保留' })
  db.ingest({ id: 'decision', type: 'approval', session, text: '确认？' })
  for (const r of view().inbox)
    assert.throws(() => db.action({ ...receipt, id: r.id, rev: r.rev }), { status: 409 })
  assert.equal(db.task(manual).status, 'open')
  assert.equal(view().inbox.length, 2)
})

test('initial unknown status does not hide the first done report or replay it once read', (t) => {
  const { db, observe, view } = setup(t)
  const session = observe('unknown', 0)
  observe('done', 0)
  const item = view().byId.get(session).review
  assert.ok(item)
  db.action({ op: 'seen', session, id: item.id, rev: item.rev })
  observe('unknown', 0)
  observe('done', 0)
  assert.equal(view().byId.get(session).stage, 'idle')
})
