import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Board } from '../src/board.js'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shepherd-'))
  let now = Date.UTC(2026, 11, 18, 1),
    n = 0,
    b
  const restart = () => {
    b?.close()
    b = new Board(join(dir, 'board.sqlite'), () => now)
    return b
  }
  restart()
  t.after(() => {
    b.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    get board() {
      return b
    },
    restart,
    tick(ms) {
      now += ms
    },
    get now() {
      return now
    },
    add(type, data = {}) {
      return b.ingest({
        id: 'evt' + ++n,
        session: 'one',
        name: 'Codex',
        project: 'test',
        pane: 'A',
        type,
        ...data,
      })
    },
    tasks() {
      return b.state().tasks
    },
    act(op, task, values = {}) {
      return b.action({ op, id: task.id, rev: task.rev, ...values })
    },
  }
}

test('repeated stops group by session, preserving every distinct event and a snooze across restart', (t) => {
  const f = fixture(t)
  f.add('stop', { id: 'e1', text: '检查完成' })
  f.add('stop', { id: 'e1' })
  const [a] = f.tasks()
  assert.equal(a.kind, 'review')
  f.act('snooze', a, { until: f.now + 60000 })
  f.add('stop', { text: '已停止' })
  assert.equal(f.tasks().length, 1)
  assert.equal(f.tasks()[0].count, 2)
  assert.equal(f.board.state().events.filter((e) => e.type === 'stop').length, 2)
  f.restart()
  assert.equal(f.tasks()[0].status, 'later')
  f.tick(61000)
  f.restart()
  assert.equal(f.tasks()[0].status, 'open')
  assert.equal(f.tasks()[0].id, a.id)
  assert.equal(f.board.state().events.filter((e) => e.type === 'wake').length, 1)
})

test('automatic activity alone cannot clear a stop, a human response and resumed work can, undo survives', (t) => {
  const f = fixture(t)
  f.add('stop')
  f.add('answer', { human: false, text: '自动注入' })
  f.add('start')
  assert.equal(f.tasks()[0].status, 'open')
  f.add('answer', { human: true, text: '继续' })
  assert.equal(f.tasks()[0].status, 'done')
  assert.match(f.tasks()[0].reason, /人工/)
  f.act('reopen', f.tasks()[0])
  f.add('start')
  assert.equal(f.tasks()[0].status, 'open')
})

test('three questions and two grounded answers keep the third, manual and approval tasks open', (t) => {
  const f = fixture(t)
  for (const text of ['数据库？', '兼容？', '改接口？']) f.add('question', { text })
  f.add('approval', { text: '上线？' })
  f.board.action({ op: 'create', title: '我自己的事', session: 'one' })
  f.add('answer', { human: true, text: '使用 SQLite，保持兼容' })
  f.add('start')
  const input = f.board.context('one')
  const decisions = f
    .tasks()
    .map((task) => ({
      id: task.id,
      confidence: 0.99,
      quote: task.title === '改接口？' ? '修改接口' : task.title === '兼容？' ? '保持兼容' : '使用 SQLite',
    }))
  f.board.assess(input, { resolved: decisions })
  assert.deepEqual(
    f
      .tasks()
      .filter((x) => x.status !== 'done')
      .map((x) => x.title)
      .sort(),
    ['上线？', '我自己的事', '改接口？'].sort(),
  )
  assert.equal(f.tasks().filter((x) => x.reason?.includes('模型')).length, 2)
})

test('a stale model answer, low confidence, or program input never closes a question', (t) => {
  const f = fixture(t)
  f.add('question', { text: '哪种格式？' })
  const id = f.tasks()[0].id
  const propose = (snapshot, confidence = 1) =>
    f.board.assess(snapshot, { resolved: [{ id, confidence, quote: 'JSON' }] })
  f.add('answer', { human: false, text: 'JSON' })
  propose(f.board.context('one'))
  f.add('answer', { human: true, text: 'JSON' })
  const snap = f.board.context('one')
  propose(snap, 0.6)
  f.add('note', { text: '有变化' })
  propose(snap)
  assert.equal(f.tasks()[0].status, 'open')
})
test('a reused pane invalidates the old target, keeps its tasks and does not transfer control', (t) => {
  const f = fixture(t)
  f.add('stop')
  f.board.action({ op: 'take', session: 'one' })
  f.add('start', { session: 'two' })
  assert.throws(() => f.board.target('one'), /离线|失效/)
  assert.equal(f.board.state().agents.find((a) => a.id === 'two').control, 'auto')
  assert.equal(f.tasks()[0].session, 'one')
  f.add('detach', { session: 'one' })
  assert.equal(f.board.state().agents.find((a) => a.id === 'two').status, 'working')
})
test('control is session-specific and a stale tab cannot deliver after release', (t) => {
  const f = fixture(t)
  f.add('start')
  f.add('start', { session: 'two', pane: 'B' })
  f.board.action({ op: 'take', session: 'one' })
  const a = f.board.state().agents.find((a) => a.id === 'one')
  assert.equal(f.board.target('one', a.lease).id, 'one')
  assert.throws(() => f.board.target('two', a.lease), /接管/)
  f.board.action({ op: 'release', session: 'one', lease: a.lease })
  f.board.action({ op: 'take', session: 'one' })
  assert.throws(() => f.board.target('one', a.lease), /接管/)
})
test('untrusted edits, stale updates and invalid snoozes cannot discard work', (t) => {
  const f = fixture(t)
  assert.throws(() => f.board.action({ op: 'create', title: '   ' }))
  f.board.action({ op: 'create', title: '回看日志' })
  const a = f.tasks()[0]
  assert.throws(() => f.act('snooze', a, { until: f.now - 1 }))
  f.act('done', a)
  assert.throws(() => f.act('snooze', a, { until: f.now + 60000 }), /更新/)
  assert.equal(f.tasks()[0].status, 'done')
})
test('quiet reviews stay out of alerts, blocked escalates, quiet hours defer alerts and digest is durable', (t) => {
  const f = fixture(t)
  f.add('stop')
  f.add('waiting', { text: '接口回执', blocked: true })
  assert.equal(f.board.state().notices.length, 0)
  f.board.action({
    op: 'settings',
    settings: { quietUntil: f.now + 40 * 60000, threshold: 30, interval: 60 },
  })
  f.tick(31 * 60000)
  assert.equal(f.board.state().notices.length, 0)
  f.tick(10 * 60000)
  assert.equal(f.board.state().notices.length, 1)
  f.tick(21 * 60000)
  assert.equal(f.board.state().notices.filter((n) => n.kind === 'digest').length, 1)
  f.restart()
  assert.equal(f.board.state().notices.length, 2)
  f.board.action({ op: 'read' })
  assert.ok(f.board.state().notices.every((n) => n.seen))
})

test('an older unanswered question cannot suppress the next review', (t) => {
  const f = fixture(t)
  f.add('question', { text: '使用什么格式？' })
  f.add('start')
  f.add('stop', { text: '还需要修改别的配置吗？' })
  assert.equal(f.tasks().filter((t) => t.kind === 'review').length, 1)
})
test('a later stop does not erase evidence that the earlier review needs an answer', (t) => {
  const f = fixture(t)
  f.add('stop', { text: '同意生产部署吗？' })
  f.add('stop', { text: '已完成构建' })
  f.add('answer', { human: true, text: '继续整理文档' })
  f.add('start')
  assert.equal(f.tasks()[0].status, 'open')
})
test('an unmarked deployment question is protected even when a model claims it was answered', (t) => {
  const f = fixture(t)
  f.add('question', { text: '可以删除生产数据吗？' })
  f.add('answer', { human: true, text: '保留数据' })
  f.board.assess(f.board.context('one'), {
    resolved: [{ id: f.tasks()[0].id, quote: '保留数据', confidence: 1 }],
  })
  assert.equal(f.tasks()[0].status, 'open')
})
test('partial extraction keeps review evidence and repeating the same question does not create duplicates', (t) => {
  const f = fixture(t)
  for (let i = 0; i < 2; i++) {
    f.add('stop', { text: '选哪种格式？兼容旧版吗？' })
    f.board.assess(f.board.context('one'), { questions: ['选哪种格式？'] })
  }
  assert.deepEqual(
    f
      .tasks()
      .filter((t) => t.status === 'open')
      .map((t) => t.kind)
      .sort(),
    ['question', 'review'],
  )
})
test('idempotency keys are scoped to their source session', (t) => {
  const f = fixture(t)
  f.add('stop', { id: '42' })
  f.add('stop', { id: '42', session: 'other', pane: 'other' })
  assert.equal(f.tasks().length, 2)
})
test('manually edited review notes are not overwritten by later stops', (t) => {
  const f = fixture(t)
  f.add('stop', { text: '第一次' })
  f.act('edit', f.tasks()[0], { title: '确认环境', detail: '保留我的说明' })
  f.add('stop', { text: '第二次' })
  assert.ok(f.tasks().some((t) => t.detail === '保留我的说明'))
})

test('ambiguous duplicate quotes are not enough to close unrelated questions', (t) => {
  const f = fixture(t)
  f.add('question', { text: '输出哪种格式？' })
  f.add('question', { text: '要上线了吗？' })
  f.add('question', { text: '是否需要兼容？' })
  f.add('answer', { human: true, text: 'JSON' })
  const resolved = f
    .tasks()
    .filter((t) => t.kind === 'question')
    .map((t) => ({ id: t.id, confidence: 1, quote: 'JSON' }))
  f.board.assess(f.board.context('one'), { resolved })
  assert.equal(f.tasks().filter((t) => t.status === 'done').length, 0)
})
test('restoring a past review while another is active keeps only one automatically grouped review', (t) => {
  const f = fixture(t)
  f.add('stop', { text: '第一条' })
  f.act('done', f.tasks()[0])
  const old = f.tasks()[0]
  f.add('stop', { text: '第二条' })
  f.act('reopen', old)
  f.add('stop', { text: '第三条' })
  assert.equal(f.tasks().filter((t) => t.kind === 'review').length, 1)
  assert.equal(f.tasks().find((t) => t.id === old.id).detail, '第一条')
  assert.equal(f.tasks().find((t) => t.kind === 'review').count, 2)
})
test('a quoted fragment of a report cannot cause a model promotion', (t) => {
  const f = fixture(t)
  f.add('stop', { text: '已完成所有测试，等待下一轮。' })
  f.board.assess(f.board.context('one'), { questions: ['所有测试'] })
  assert.deepEqual(
    f.tasks().map((t) => [t.kind, t.status]),
    [['review', 'open']],
  )
})

test('structured question preserves context and recognizes approvals beyond the title', (t) => {
  const f = fixture(t)
  const text = '说明'.repeat(150) + '可以删除吗？'
  f.add('question', { text })
  assert.equal(f.tasks()[0].kind, 'approval')
  assert.equal(f.tasks()[0].detail, text)
})
test('truncated output keeps its tail and is never closed from incomplete evidence', (t) => {
  const f = fixture(t)
  f.add('stop', { text: 'x'.repeat(4000) + '选哪个？' + 'y'.repeat(4000) + '最后一行' })
  f.add('answer', { human: true, text: '继续' })
  f.add('start')
  const [t1] = f.tasks()
  assert.ok(t1.detail.endsWith('最后一行'))
  assert.equal(t1.status, 'open')
})

test('older history is reachable, preserves the original evidence, and stays restorable', (t) => {
  const f = fixture(t)
  let oldest
  for (let i = 0; i < 110; i++) {
    f.tick(3)
    f.add('stop', { text: 'report ' + i })
    const task = f.tasks().find((t) => t.status === 'open')
    if (!i) oldest = task.id
    f.act('done', task)
  }
  const window = f.board.state({ archive: 1, events: 2 })
  assert.equal(window.completedCount, 110)
  assert.equal(window.eventCount, 220)
  assert.equal(window.events.at(-1).text, 'report 0')
  const past = window.tasks.find((t) => t.id === oldest)
  assert.equal(past.status, 'done')
  assert.equal(f.board.history(oldest).at(-1).text, 'report 0')
  f.act('reopen', past)
  assert.ok(f.tasks().some((t) => t.id === oldest && t.status === 'open'))
})
