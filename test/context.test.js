import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contextPercent, contextReader } from '../src/herdr-context.js'
import { pending, liveQuestion } from './codex-question.js'
import { agyForm } from './agy-prompt.js'
import { ask } from './claude-question.js'
const rule = '─'.repeat(80)
const codex = (status) =>
  [
    '• Context 98% used',
    '› Ask Codex to do anything',
    '',
    '  GPT-6.3-Astra medium · ~/work · never · ' + status,
    '  ← for agents · ? for shortcuts',
  ].join('\n')
const agy = (line) => [rule, '>', rule, '\uee9c Neon Med | Auto │ work', line].join('\n')
const claude = (line) =>
  [rule, '❯\u00a0', rule, '  Opus │ workspace', line, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n')
const parse = (agent, screen) => contextPercent({ agent, cols: 80 }, screen)
test('Codex uses the current footer, including remaining, wrapped lines and the activity hint', () => {
  for (const [status, value] of [
    ['Context 0% used', 0],
    ['Context 100% used', 100],
    ['Context 61% used · Main [default]', 61],
    ['Context 73% left', 27],
    ['40% context left', 60],
    ['Context 4% remaining', 96],
    ['Context\n  22% used', 22],
  ]) {
    assert.equal(parse('Codex', codex(status)), value, status)
  }
  assert.equal(
    parse('Codex', codex('Context 19% used') + '\n  New activity · Earlier messages available. esc latest'),
    19,
  )
})
test('Antigravity and Claude use context only, never account quotas, task progress or previous messages', () => {
  const bar = '██░░░░░░░░'
  const quota = ' │ Usage █████████░ 93% (↻ 1h) | ███░░░░░░░ 30%'
  assert.equal(parse('Antigravity', agy('Context ' + bar + ' 23%' + quota)), 23)
  assert.equal(parse('Antigravity', agy('Context ' + bar + ' 0%')), 0)
  assert.equal(parse('Claude Code', claude('  Context ' + bar + ' 2%')), 2)
  assert.equal(parse('Claude Code', claude('  Context: 37% | 5h: 80%')), 37)
  assert.equal(parse('Claude Code', claude('  ctx 88% used')), 88)
  for (const [agent, body] of [
    ['Codex', codex('5h 88% · weekly 20% left')],
    ['Codex', codex('Context 101% used')],
    ['Codex', codex('Context -1% used')],
    ['Codex', codex('Context 1.2% used')],
    ['Codex', codex('Context 15% used · Context 30% used')],
    ['Codex', '• Context 70% used\n› Ask Codex to do anything\n  gpt-5 high'],
    ['Codex', '› Context 55% used\n  gpt-5 high · project'],
    ['Codex', '• gpt-5 high · Context 9% used'],
    ['Antigravity', agy('Usage ' + bar + ' 63%')],
    ['Antigravity', 'Context ' + bar + ' 36%'],
    ['Antigravity', '> Show context\nContext ' + bar + ' 30%' + quota],
    ['Claude Code', claude('  Usage 94%')],
    ['Claude Code', claude('  5% until auto-compact')],
    ['Claude Code', '❯ Context 45%\n  Context 25%'],
    ['Claude Code', claude('  Context: — | 5h: 45%')],
    ['Claude Code', claude('  Context 27% until auto-compact')],
    ['Claude Code', claude('  Context 103%')],
    ['Other', codex('Context 32% used')],
  ])
    assert.equal(parse(agent, body), undefined, body)
})
function fake() {
  const a = {
    agent: 'Codex',
    report: 'Codex',
    reported: true,
    address: 'private/t1',
    terminal_id: 'id1',
    completion_seq: 1,
    state_change_seq: 1,
    agent_status: 'idle',
    cols: 80,
  }
  const b = { ...a, address: 't1', terminal_id: 'id2', agent: 'Claude Code', report: 'Claude Code' }
  const routes = new Map([
    ['a', a],
    ['b', b],
    ['other', { ...a, agent: 'other' }],
  ])
  const seen = []
  const fx = { a, b, routes, seen, now: 1000, results: [a, b] }
  const { read, record } = contextReader({
    routes: () => routes,
    list: async () => fx.results,
    clock: () => fx.now,
    screen: async (row) => {
      seen.push(row.address)
      if (fx.fail === row.address) throw Error('private diagnostic')
      return {
        complete: !fx.partial,
        text:
          'private text\n' +
          (row === a ? codex('Context ' + (fx.used ?? 72) + '% used') : claude('  Context █░░░░ 18%')),
      }
    },
  })
  return { ...fx, fx, read, record }
}
test('dashboard reads are on demand, bounded and coalesced, with per-turn invalidation', async () => {
  const { a, b, seen, fx, read, routes } = fake()
  assert.deepEqual(seen, [])
  const [x, y] = await Promise.all([read(), read()])
  assert.deepEqual(x, { a: 72, b: 18 })
  assert.deepEqual(x, y)
  assert.equal(seen.length, 2)
  assert.doesNotMatch(JSON.stringify(x), /private|text|id1|t1/)
  fx.now += 4100
  await read()
  assert.equal(seen.length, 2)
  a.agent_status = 'working'
  a.completion_seq++
  fx.fail = a.address
  assert.deepEqual(await read(), { b: 18 })
  assert.equal(seen.length, 3)
  fx.now += 6000
  fx.fail = null
  assert.deepEqual(await read(), { a: 72, b: 18 })
  assert.equal(seen.length, 4)
  routes.delete('a')
  assert.deepEqual(await read(), { b: 18 })
  fx.now += 31000
  fx.partial = true
  assert.deepEqual(await read(), {})
})
test('a reused terminal, changed turn or a missing program report never receives the prior number', async () => {
  for (const patch of [
    { terminal_id: 'reused' },
    { agent: 'Antigravity' },
    { completion_seq: 4 },
    { agent_session: { value: 'replaced' } },
    { reported: false },
  ]) {
    const { fx, a, b, read } = fake()
    fx.results = [{ ...a, ...patch }, b]
    assert.deepEqual(await read(), { b: 18 })
  }
})

test('live chat can update the idle overview immediately, including compaction and zero', async () => {
  const { a, fx, read, seen, record } = fake()
  assert.deepEqual(await read(), { a: 72, b: 18 })
  fx.used = 12
  fx.now += 20000
  assert.deepEqual(await read(), { a: 12, b: 18 })
  record('a', a, 0)
  record('a', { ...a, terminal_id: 'different' }, 88)
  assert.deepEqual(await read(), { a: 0, b: 18 })
  assert.equal(seen.length, 4)
})

for (const [agent, text] of [
  ['Codex', pending],
  ['Antigravity', agyForm()],
  ['Claude Code', ask],
]) {
  test(
    agent + ' pending question is visible without opening the conversation, deduplicates and clears',
    async () => {
      const row = {
        ...fake().a,
        agent,
        report: agent,
        agent_status: agent === 'Codex' ? 'working' : 'blocked',
        reportKind: agent === 'Claude Code' ? 'question' : undefined,
      }
      const routes = new Map([['q', row]])
      let now = 5000,
        body = text
      const reader = contextReader({
        routes: () => routes,
        screen: async () => ({ complete: body !== null, text: body }),
        list: async () => [row],
        clock: () => now,
      })
      function state() {
        const snapshot = { agents: [{ id: 'q', project: 'client', name: agent }], notices: [] }
        reader.present(snapshot)
        return snapshot
      }
      await reader.watch()
      const result = state()
      assert.equal(result.agents[0].pendingQuestion, true)
      assert.equal(result.notices.length, 1)
      assert.equal(result.notices[0].session, 'q')
      assert.ok(!JSON.stringify(result).includes(text))
      reader.markRead()
      now += 5000
      body = null
      await reader.watch()
      assert.equal(state().notices[0].id, result.notices[0].id)
      now += 5000
      body = agent === 'Codex' ? liveQuestion : text
      await reader.watch()
      const opened = state()
      assert.equal(opened.notices[0].id, result.notices[0].id)
      assert.equal(opened.notices[0].seen, true)
      assert.equal(opened.agents[0].pendingQuestion, true)
      now += 5000
      body = 'quoted question example\n' + text + '\nordinary output'
      await reader.watch()
      assert.equal(state().notices.length, 0)
      assert.equal(state().agents[0].pendingQuestion, undefined)
      reader.record('q', row, 12, true)
      assert.equal(state().notices.length, 1)
      body = null
      for (let i = 0; i < 4; i++) {
        now += 5000
        await reader.watch()
      }
      assert.equal(state().notices.length, 0)
      reader.record('q', row, 12, true)
      row.completion_seq++
      assert.equal(state().notices.length, 0)
    },
  )
}
