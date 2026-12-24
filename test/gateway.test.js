import { Board } from '../src/board.js'
import { conversations } from '../src/conversation.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { realpathSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gatewayPage } from '../src/herdr-gateway.js'

const id = '019bb6c0-913a-419d-aabb-91970fdcb813'
const other = '019bb6c0-913a-419d-aabb-91970fdcb814'
const question = '请帮我看一下这个表格的第一行是什么'
const answer = '已经核对过所有内容，第一行是一条可以正常展示的完整用户记录，第二行属于另外一个项目。'
const visible = [
  { role: 'user', text: question },
  { role: 'assistant', text: answer },
]
const codexScreen = '› ' + question + '\n• ' + answer + '\n› Ask Codex to do anything'
const row = (agent) => ({
  agent,
  report: agent,
  reported: true,
  agent_status: 'done',
  address: 'node-a/t4',
  remote: true,
  rootPid: 33,
  agentPid: 42,
  cwd: '/project',
})

function setup(t, writer = false, linux = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'shepherd-native-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  function dir(name) {
    const p = join(home, name)
    mkdirSync(p, { recursive: true })
    return p
  }
  const rpc = async (method, p) => {
    assert.equal(method, 'machine.exec')
    assert.equal(p.on, 'node-a')
    assert.equal(p.line, undefined)
    assert.ok(p.argv.includes('-I'))
    assert.ok(!JSON.stringify(p).includes(question))
    // Only the OS process inventory is synthetic. Run the shipped reader against real files.
    const source = linux
      ? p.argv
          .at(-1)
          .replaceAll('Path("/proc")', '(HOME / "proc")')
          .replace('HOME = Path.home()', 'sys.platform = "linux"\nHOME = Path.home()')
      : p.argv.at(-1).replace(
          'if __name__ == "__main__":',
          `
def process(request): return (42, "/project", ["${home}/.gemini/antigravity-cli/presence/${id}.lock"] + ${writer ? `["${home}/.codex/thread-writer-locks/${id}.lock","${home}/.codex/sessions/rollout-${id}.jsonl"]` : '[]'})
if __name__ == "__main__":`,
        )
    const result = spawnSync('python3', [...p.argv.slice(1, -1), source], {
      env: { ...process.env, HOME: home },
      input: Buffer.from(p.input, 'base64'),
    })
    if (result.status !== 0) throw Error('reader failure')
    assert.doesNotMatch(result.stdout.toString(), /PRIVATE/)
    return { code: 0, stdout: result.stdout.toString('base64') }
  }
  return { rpc, dir }
}
function item(role, text) {
  const user = role === 'user'
  return (
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: user ? 'UserMessage' : 'AgentMessage',
          content: [{ type: user ? 'text' : 'Text', text }],
        },
      },
    }) + '\n'
  )
}
test('remote Codex matches the visible response, rejects ambiguous same-directory threads and paginates', async (t) => {
  const { dir, rpc } = setup(t)
  const folder = dir('.codex/sessions')
  const db = new DatabaseSync(join(dir('.codex'), 'state_5.sqlite'))
  t.after(() => db.close())
  db.exec('create table threads(id text,cwd text,rollout_path text,source text,archived integer)')
  const add = (key, text) => {
    const path = join(folder, 'rollout-' + key + '.jsonl')
    db.prepare('insert into threads values(?,?,?,?,?)').run(key, '/project', path, 'cli', 0)
    writeFileSync(path, text)
    return path
  }
  const long = answer + '这部分已经滚出屏幕。' + '还需要检查更早的记录是否会被错误覆盖。'.repeat(7) + answer
  const log = item('user', question) + item('assistant', answer)
  add(id, Array.from({ length: 96 }, (_, i) => item('user', 'early ' + i)).join('') + log)
  const second = add(other, item('assistant', 'PRIVATE other window'))
  const current = await gatewayPage(row('Codex'), codexScreen, undefined, rpc)
  assert.deepEqual(current?.messages.slice(-2), visible)
  assert.ok(current.before > 0)
  const busy = codexScreen.replace('› Ask', '• Working (5s • esc to interrupt)\n\n› Ask')
  assert.deepEqual(
    (await gatewayPage({ ...row('Codex'), agent_status: 'working' }, busy, undefined, rpc))?.messages.slice(
      -2,
    ),
    visible,
  )
  const previous = await gatewayPage(row('Codex'), codexScreen, current.before, rpc)
  assert.equal(previous.binding, current.binding)
  assert.equal(previous.before, 0)
  assert.equal(previous.messages.length + current.messages.length, 98)
  writeFileSync(second, log)
  assert.equal(await gatewayPage(row('Codex'), codexScreen, undefined, rpc), undefined)
  writeFileSync(second, item('user', question) + item('assistant', '另一条独立的回复'))
  writeFileSync(join(folder, 'rollout-' + id + '.jsonl'), item('user', question) + item('assistant', long))
  const upper =
    '› ' +
    question +
    '\n• ' +
    long.slice(0, 130) +
    '\n   New activity · ↓ Back to bottom · esc\n\n› Ask Codex to do anything\n  New activity · enter/esc latest · ? shortcuts'
  assert.equal((await gatewayPage(row('Codex'), upper, undefined, rpc))?.messages.at(-1).text, long)
  assert.equal(
    await gatewayPage(
      row('Codex'),
      upper.replace(question, '不同的问题也必须要正确核对才行'),
      undefined,
      rpc,
    ),
    undefined,
  )
  writeFileSync(second, item('user', question) + item('assistant', long))
  assert.equal(await gatewayPage(row('Codex'), upper, undefined, rpc), undefined)
  writeFileSync(second, item('user', question) + item('assistant', long) + item('user', '后续的问题'))
  assert.equal(await gatewayPage(row('Codex'), upper, undefined, rpc), undefined)
  writeFileSync(second, item('user', question) + item('assistant', '另一条独立的回复'))
  const expandedQuestion = question.repeat(9)
  const response = Array.from({ length: 25 }, (_, i) => '这是第' + i + '行，展示了一个较长的结果').join('\n')
  writeFileSync(
    join(folder, 'rollout-' + id + '.jsonl'),
    item('user', expandedQuestion) + item('assistant', response),
  )
  const cropped =
    ' '.repeat(125) +
    '‹\n› ' +
    expandedQuestion.slice(0, 92) +
    '…\n  ' +
    response.slice(-250).replaceAll('\n', '\n  ') +
    '\n› Ask Codex to do anything\n  gpt-5 default · ~/project'
  assert.equal((await gatewayPage(row('Codex'), cropped, undefined, rpc))?.messages.at(-1).text, response)
  assert.equal(
    await gatewayPage(row('Codex'), cropped.replace(question, '一个不同的开头'), undefined, rpc),
    undefined,
  )
  const sticky =
    cropped.split('\n').slice(0, 2).join('\n') +
    '\n  ' +
    response.slice(20, 250).replaceAll('\n', '\n  ') +
    '\n   ↓ Back to bottom · esc\n\n› Ask Codex to do anything\n  gpt-5 default · ~/project'
  assert.equal((await gatewayPage(row('Codex'), sticky, undefined, rpc))?.messages.at(-1).text, response)
  assert.equal(
    await gatewayPage(row('Codex'), sticky.replace(question, '另一个问题'), undefined, rpc),
    undefined,
  )
  writeFileSync(join(folder, 'rollout-' + id + '.jsonl'), item('user', question) + item('assistant', long))
  const clipped =
    '› ' +
    question +
    '\n  表格折行 ' +
    long.slice(48) +
    '\n› Ask Codex to do anything\n  gpt-5 default · ~/project'
  assert.equal((await gatewayPage(row('Codex'), clipped, undefined, rpc))?.messages.at(-1).text, long)
  assert.equal(
    await gatewayPage(row('Codex'), clipped.replace(question, '另一条消息'), undefined, rpc),
    undefined,
  )
})
test('Claude Code requires matching PID, directory, session and only returns presented text', async (t) => {
  const { dir, rpc } = setup(t)
  const index = join(dir('.claude/sessions'), '42.json')
  const project = dir('.claude/projects/-project')
  const path = join(project, id + '.jsonl')
  const meta = { pid: 42, sessionId: id, cwd: '/project' }
  writeFileSync(index, JSON.stringify(meta))
  const line = (role, content, extra = {}) =>
    JSON.stringify({ type: role, sessionId: id, message: { role, content }, ...extra }) + '\n'
  writeFileSync(
    path,
    line('user', 'PRIVATE', { isMeta: true }) +
      line('user', 'PRIVATE', { isSidechain: true }) +
      line('user', question) +
      line('user', [{ type: 'tool_result', content: 'PRIVATE' }]) +
      line('assistant', [
        { type: 'thinking', text: 'PRIVATE' },
        { type: 'text', text: answer },
      ]),
  )
  const screen = '❯ ' + question + '\n⏺ ' + answer
  const read = () => gatewayPage(row('Claude Code'), screen, undefined, rpc)
  assert.deepEqual((await read())?.messages, visible)
  assert.equal(
    await gatewayPage(row('Claude Code'), '❯ unrelated\n⏺ wrong window', undefined, rpc),
    undefined,
  )
  const old = [
    '❯ Earlier',
    '  Old text   Jump to bottom · fn+↓ to scroll',
    '─'.repeat(100),
    '❯ ',
    '─'.repeat(100),
    '  ? for shortcuts',
  ].join('\n')
  for (const agent_status of ['done', 'working']) {
    assert.deepEqual(
      (await gatewayPage({ ...row('Claude Code'), agent_status }, old, undefined, rpc))?.messages,
      visible,
    )
  }
  for (const replacement of [{ pid: 12 }, { cwd: '/other' }, { sessionId: other }]) {
    writeFileSync(index, JSON.stringify({ ...meta, ...replacement }))
    assert.equal(await read(), undefined)
  }
  writeFileSync(index, JSON.stringify({ ...meta, sessionId: other }))
  symlinkSync(path, join(project, other + '.jsonl'))
  assert.equal(await read(), undefined)
})
test('agy extracts typed visible fields, ignores reasoning and tool steps, reads beyond a clipped prompt', async (t) => {
  const { dir, rpc } = setup(t)
  const db = new DatabaseSync(join(dir('.gemini/antigravity-cli/conversations'), id + '.db'))
  db.exec(
    'create table trajectory_meta(cascade_id text);create table steps(idx integer primary key,step_type integer,status integer,step_payload blob,step_format integer)',
  )
  db.prepare('insert into trajectory_meta values(?)').run(id)
  function num(n) {
    return n < 128 ? [n] : [128 + (n % 128), ...num(n >> 7)]
  }
  function field(k, v) {
    const b = Buffer.from(v)
    return [...num(k * 8 + 2), ...num(b.length), ...b]
  }
  const add = (i, k, content) =>
    db
      .prepare('insert into steps values(?,?,3,?,0)')
      .run(i, k, Buffer.from([8, k, 32, 3, ...field(k === 14 ? 19 : 20, content)]))
  add(1, 15, field(1, '这是更早的一段已经滚动过去的历史记录，需要保持网页端独立显示当前的最新消息。'))
  add(5, 14, field(2, question))
  add(7, 15, [...field(3, 'PRIVATE'), ...field(7, 'PRIVATE')])
  add(8, 15, [...field(1, answer), ...field(3, 'PRIVATE'), ...field(8, answer)])
  t.after(() => db.close())
  const screen = '> ' + question + '\n' + answer
  const result = await gatewayPage(row('Antigravity'), screen, undefined, rpc)
  assert.deepEqual(result?.messages.slice(-2), visible)
  assert.equal(result.before, 0)
  const rendered = screen.replace('完整用户', '表格单元格 完整用户')
  assert.deepEqual(
    (await gatewayPage(row('Antigravity'), rendered, undefined, rpc))?.messages.slice(-2),
    visible,
  )
  for (const agent_status of ['done', 'working']) {
    const earlier = '这是更早的一段已经滚动过去的历史记录，需要保持网页端独立显示当前的最新消息。'
    assert.deepEqual(
      (await gatewayPage({ ...row('Antigravity'), agent_status }, earlier, undefined, rpc))?.messages.slice(
        -2,
      ),
      visible,
    )
  }
  assert.equal(await gatewayPage(row('Antigravity'), '无关内容', undefined, rpc), undefined)
  const suffix = Array.from({ length: 12 }, (_, i) => '最后一个表格行的补充说明和结论' + i).join('。')
  const message = '开头' + answer.repeat(10) + suffix
  add(9, 15, field(1, message))
  const text = '  表格被终端重新折行了\n  ' + suffix
  assert.equal((await gatewayPage(row('Antigravity'), text, undefined, rpc))?.messages.at(-1).text, message)
  assert.equal(await gatewayPage(row('Antigravity'), text + '不是同一条回复', undefined, rpc), undefined)
})
test('missing support or malformed gateway data falls back without affecting terminal controls', async () => {
  for (const failure of [
    null,
    { code: 1 },
    { code: 0, truncated: true, stdout: 'AAAA' },
    { code: 0, stdout: Buffer.from('{"messages":[{"role":"tool","text":"PRIVATE"}]}').toString('base64') },
  ]) {
    assert.equal(await gatewayPage(row('Codex'), codexScreen, undefined, async () => failure), undefined)
  }
})

test('Codex cold scroll is independent of the visible reply with a matching writer lock and open log', async (t) => {
  const { dir, rpc } = setup(t, true)
  const folder = dir('.codex/sessions')
  const path = join(folder, 'rollout-' + id + '.jsonl')
  const log = item('user', question) + item('assistant', answer)
  writeFileSync(path, log)
  const old =
    '› Earlier\n• Old text\n     ↓ Back to bottom · esc\n\n› Ask Codex to do anything\n  enter/esc latest · ? shortcuts'
  for (const agent_status of ['done', 'working']) {
    const screen =
      agent_status === 'done'
        ? old.replace('↓ Back', 'New activity · ↓ Back').replace('enter/esc', 'New activity · enter/esc')
        : old
    const read = () => gatewayPage({ ...row('Codex'), agent_status }, screen, undefined, rpc)
    assert.deepEqual((await read())?.messages, visible)
    writeFileSync(path, log + item('user', '继续核对剩余的材料') + item('assistant', '第二轮的新增内容'))
    assert.equal((await read())?.messages.at(-1).text, '第二轮的新增内容')
    writeFileSync(path, log)
  }
})

test('a scrolled Codex daemon can identify a unique interior reply segment but rejects a fork', async (t) => {
  const { dir, rpc } = setup(t)
  const folder = dir('.codex/sessions')
  const db = new DatabaseSync(join(dir('.codex'), 'state_5.sqlite'))
  t.after(() => db.close())
  db.exec('create table threads(id text,cwd text,rollout_path text,source text,archived integer)')
  const middle = Array.from(
    { length: 9 },
    (_, i) => '  This distinct example in the middle of a long response is number ' + i + ' here.',
  ).join('\n')
  const response = 'An earlier part of the reply\n' + middle + '\nThis is the last paragraph'
  const add = (key, extra = '') => {
    const path = join(folder, 'rollout-' + key + '.jsonl')
    db.prepare('insert into threads values(?,?,?,?,?)').run(key, '/project', path, 'cli', 0)
    writeFileSync(path, item('user', question) + item('assistant', response) + extra)
  }
  add(id)
  const screen =
    middle + '\n    ↓ Back to bottom · esc\n\n› Ask Codex to do anything\n  enter/esc latest · ? shortcuts'
  const read = () => gatewayPage(row('Codex'), screen, undefined, rpc)
  assert.equal((await read())?.messages.at(-1).text, response)
  add(other, item('user', 'later'))
  assert.equal(await read(), undefined)
})

test('shared Codex daemon follows the exact working turn across tool output, appends and scrolls', async (t) => {
  const { dir, rpc } = setup(t)
  const folder = dir('.codex/sessions')
  const db = new DatabaseSync(join(dir('.codex'), 'state_5.sqlite'))
  t.after(() => db.close())
  db.exec('create table threads(id text,cwd text,rollout_path text,source text,archived integer)')
  const add = (key, log) => {
    const path = join(folder, 'rollout-' + key + '.jsonl')
    db.prepare('insert into threads values(?,?,?,?,?)').run(key, '/project', path, 'cli', 0)
    writeFileSync(path, log)
    return path
  }
  const first =
    'This is the first progress update before a long sequence of operations, tied to the current question.'
  const log = item('user', question) + item('assistant', first) + item('assistant', '记录第二段')
  const path = add(id, log)
  const view =
    '› ' +
    question +
    '\n• ' +
    first +
    '\n  ▸ Ran command\n• 记录第二段\n  ▸ Running command\n• Working (5s • esc to interrupt)\n\n› Ask Codex to do anything\n  gpt-5 default · ~/project'
  const working = { ...row('Codex'), agent_status: 'working' }
  const read = (s = view, pin) => gatewayPage(working, s, undefined, rpc, pin)
  const current = await read()
  assert.equal(current?.messages.at(-1).text, '记录第二段')
  assert.equal(await read(view.replace(question, '其他问题同样可能包含这段进度信息')), undefined)
  writeFileSync(path, log + item('assistant', '第三段已写入'))
  const old =
    '› earlier\n• history\n     ↓ Back to bottom · esc\n\n› Ask Codex to do anything\n  enter/esc latest · ? shortcuts'
  assert.equal((await read(old, current))?.messages.at(-1).text, '第三段已写入')
  add(other, log + item('user', 'other tab'))
  assert.equal(await read(), undefined)
  assert.equal(await read(old, current), undefined)
})

test('shared daemon persists opaque turn ownership, reopens after restart and rejects a replaced log', async (t) => {
  const { dir, rpc } = setup(t)
  const path = join(dir('.codex/sessions'), 'rollout-' + id + '.jsonl')
  const db = new DatabaseSync(join(dir('.codex'), 'state_5.sqlite'))
  const board = new Board()
  t.after(() => {
    db.close()
    board.close()
  })
  db.exec('create table threads(id text,cwd text,rollout_path text,source text,archived integer)')
  db.prepare('insert into threads values(?,?,?,?,?)').run(id, '/project', path, 'cli', 0)
  const log = item('user', question) + item('assistant', answer)
  writeFileSync(path, log)
  const target = { ...row('Codex'), terminal_id: 'window', completion_seq: 4 }
  let paints = 0
  const create = () =>
    conversations({
      board,
      route: () => target,
      inspect: async () => target,
      previews: {},
      sign: () => 'signed',
      rpc: async (m, p) => {
        if (m === 'terminal.read') {
          if (paints++) throw Error('no display')
          return { text: codexScreen, complete: true }
        }
        return rpc(m, p)
      },
    })
  const session = 'herdr:test'
  const first = await create().read({ session })
  assert.deepEqual(first.messages, visible)
  assert.equal(paints, 1)
  const stored = JSON.stringify(board.all('select * from native_bindings'))
  for (const privateValue of [path, question, answer, id]) assert.equal(stored.includes(privateValue), false)
  writeFileSync(path, log + item('assistant', '追加进度'))
  const after = create()
  const update = await after.read({ session })
  assert.equal(update.messages.at(-1).text, '追加进度')
  assert.equal(paints, 1)
  writeFileSync(path, log + item('user', '新提问') + item('assistant', '另一个回合'))
  assert.equal((await after.read({ session })).state, 'syncing')
  // A repaint is not a new binding. Only the correct terminal counter
  // and the exact completed turn in the same log can advance the source.
  target.agent_status = 'idle'
  target.completion_seq = 6
  const stop = 1798098783247
  target.state_change_seq = stop + 600000
  const event = (type) =>
    JSON.stringify({
      type: 'event_msg',
      timestamp: new Date(stop).toISOString(),
      payload: { type, turn_id: 'turn6' },
    }) + '\n'
  const content =
    log +
    event('task_started') +
    item('user', '继续') +
    item('assistant', '第六轮回复') +
    event('task_complete')
  writeFileSync(path, content)
  const history = new DatabaseSync(join(dir('.codex'), 'thread_history_1.sqlite'))
  t.after(() => history.close())
  history.exec(
    'create table thread_turns(thread_id text,turn_id text,rollout_byte_offset integer,status text,rollout_end_byte_offset integer,completed_at integer)',
  )
  history
    .prepare("insert into thread_turns values(?,?,?,'completed',?,?)")
    .run(id, 'turn6', Buffer.byteLength(log), Buffer.byteLength(content), Math.floor(stop / 1000))
  board.db.exec('CREATE TABLE herdr_sync (id TEXT PRIMARY KEY,status TEXT,completion INTEGER,change INTEGER)')
  board.run('INSERT INTO herdr_sync VALUES(?,?,?,?)', session, 'idle', 5, target.state_change_seq)
  board.log(session, 'stop', '', null, 'event', false, stop + 25)
  assert.equal((await after.read({ session })).state, 'syncing')
  board.run('update herdr_sync set completion=6')
  const beforePaints = paints
  assert.equal((await after.read({ session })).messages?.at(-1).text, '第六轮回复')
  assert.equal((await create().read({ session })).messages?.at(-1).text, '第六轮回复')
  assert.equal(paints, beforePaints)
  target.agentPid++
  assert.equal((await after.read({ session })).state, 'syncing')
  target.agentPid--
  after.forget(session)
  assert.equal(board.all('select * from native_bindings').length, 0)
  assert.equal((await create().read({ session })).state, 'syncing')
})

test('Linux Codex resume locates a different project without trusting argv or the parent directory alone', async (t) => {
  const { dir, rpc } = setup(t, false, true)
  const proc = dir('proc/42')
  const root = dir('proc/33')
  writeFileSync(join(root, 'comm'), 'sh')
  writeFileSync(join(dir('proc/33/task/33'), 'children'), '42')
  writeFileSync(join(proc, 'comm'), 'codex')
  writeFileSync(join(proc, 'stat'), '42 (codex) S ' + '1 '.repeat(24))
  symlinkSync('/home/example', join(proc, 'cwd'))
  dir('proc/42/fd')
  const cmd = (...args) => writeFileSync(join(proc, 'cmdline'), ['/bin/codex', ...args, ''].join('\0'))
  const folder = dir('.codex/sessions')
  const db = new DatabaseSync(join(dir('.codex'), 'state_5.sqlite'))
  t.after(() => db.close())
  db.exec('create table threads(id text,cwd text,rollout_path text,source text,archived integer)')
  function add(key, cwd, log) {
    const path = join(folder, 'rollout-' + key + '.jsonl')
    db.prepare("insert into threads values(?,?,?,'cli',0)").run(key, cwd, path)
    writeFileSync(path, log)
  }
  const log = item('user', question) + item('assistant', answer)
  add(id, '/original/project', log)
  const target = { ...row('Codex'), agentPid: undefined, agent_status: 'idle', cwd: '/home/example' }
  const open = (text, saved) => gatewayPage(target, text, undefined, rpc, undefined, { saved })
  cmd('resume', id)
  assert.equal(await open(''), undefined)
  assert.equal(await open(codexScreen.replace(answer, 'unrelated response')), undefined)
  const proof = await open(codexScreen)
  assert.deepEqual(proof?.messages, visible)
  assert.equal(proof.direct, false)
  assert.deepEqual((await open('', proof))?.messages, visible)
  for (const args of [
    ['resume', other],
    ['resume', '--last', id],
    ['exec', id],
    ['resume', id, 'unrelated'],
  ]) {
    cmd(...args)
    assert.equal(await open(codexScreen), undefined)
    assert.equal(await open('', proof), undefined)
  }
  cmd('resume', '--cd', '/original/project', id)
  assert.deepEqual((await open(codexScreen))?.messages, visible)
  add(other, '/home/example', log)
  assert.equal(await open(codexScreen), undefined)
  db.exec('update threads set archived=1')
  assert.equal(await open('', proof), undefined)
})
