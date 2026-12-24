import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, appendFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import * as herdr from '../src/herdr.js'
import { pinnedTable } from './table-screens.js'
import { transcript, transcriptPage } from '../src/transcript.js'
const id = '019b88dd-c322-72fe-99a7-012345678abc'
const codex = {
  address: 't1',
  state: 'live',
  pid: 123,
  created_ms: 4,
  foreground: { name: 'codex', pid: 419, argv: ['codex', 'resume', id], cwd: '/work/shepherd' },
  status: { app: 'codex', state: 'idle' },
}
test('only the foreground local Codex resume target can supply Markdown history', () => {
  const extract = (t) => herdr.coreRows([t])[0].thread
  assert.equal(extract(codex), id)
  assert.equal(extract({ ...codex, address: 'machine/t1' }), undefined)
  assert.equal(extract({ ...codex, foreground: { ...codex.foreground, argv: ['codex', id] } }), undefined)
  assert.equal(extract({ ...codex, foreground: { ...codex.foreground, name: 'sh' } }), undefined)
})
function localHistory(t) {
  const home = mkdtempSync('/tmp/shepherd-log-')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const folder = join(home, 'sessions')
  mkdirSync(folder)
  const file = join(folder, 'rollout-2026-12-18T01-01-01-' + id + '.jsonl')
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, rollout_path TEXT)')
  db.prepare('INSERT INTO threads values(?,?,?)').run(id, '/work/shepherd', file)
  db.close()
  const message = (type, text) =>
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type,
          content: [
            { type: type === 'AgentMessage' ? 'Text' : 'text', text },
            { type: 'input_image', url: 'PRIVATE' },
          ],
        },
      },
    }) + '\n'
  return { home, file, message }
}

test('local Codex restores the original table when only a pinned question and a unique answer suffix fit', async (t) => {
  const { home, file, message } = localHistory(t)
  const row = herdr.coreRows([codex])[0]
  const question = '现在这几个功能可以交给大家试用了吗？'
  const answer = [
    '可以先试用，下面列出目前能用的功能，以及还需要配置的地方。',
    '',
    '| 核心能力 | 完成度 |',
    '| --- | --- |',
    '| 多 Agent、多机器统一管理 | ✅ |',
    '| 工作状态、未读、待办 | ✅ |',
    '| 独立部署并远程控制 | 🟡 需要配置 |',
    '',
    '### 接下来的安排',
    '',
    '- 先检查移动端的消息显示。',
    '- 然后验证网络中断后能否继续收到回复。',
    '',
    '试用期间请记录每次需要回到终端的原因。',
  ].join('\n')
  const log = message('UserMessage', question) + message('AgentMessage', answer)
  writeFileSync(file, log)
  const expected = [
    { role: 'user', text: question },
    { role: 'assistant', text: answer },
  ]
  const [prompt, ...lines] = pinnedTable.split('\n')
  for (const offset of [0, 3, 8]) {
    const clipped = [prompt, ...lines.slice(offset)].join('\n')
    assert.deepEqual(await transcript(row, clipped, home), expected)
    assert.deepEqual(await transcript(row, ' '.repeat(232) + '‹\n' + clipped, home), expected)
  }
  for (const mismatch of [
    pinnedTable.replace(question, '另一个会话，能不能开始试用？'),
    pinnedTable.replace('需要配置', '无需配置'),
    pinnedTable.replace('Ask Codex to do anything', '草稿'),
    [prompt, ...lines.slice(12)].join('\n'),
    '• 之前的对话\n' + pinnedTable,
  ])
    assert.equal(await transcript(row, mismatch, home), undefined)
  assert.equal(await transcript({ ...row, agent_status: 'working' }, pinnedTable, home), undefined)
  for (const previous of [
    message('UserMessage', question),
    message('AgentMessage', answer.slice(answer.indexOf('| 核心能力'))),
  ]) {
    writeFileSync(file, previous + log)
    assert.equal(await transcript(row, pinnedTable, home), undefined)
  }
})

test('chat projects visible user and assistant items only, scoped and anchored to this screen', async (t) => {
  const { home, file, message } = localHistory(t)
  writeFileSync(
    file,
    message('UserMessage', '现在结果怎么样？') +
      message('Reasoning', 'PRIVATE') +
      message('CommandExecution', 'PRIVATE') +
      message(
        'AgentMessage',
        '**全部通过**，可以继续了。移动端与远端的回执均已核实，终端的历史和当前消息也一致。',
      ),
  )
  const row = herdr.coreRows([codex])[0]
  const shown =
    '• 全部通过，可以继续了。移动端与远端的回执均已核实，终端的历史和当前消息也一致。\n› Ask Codex to do anything'
  const chats = await transcript(row, shown, home)
  assert.deepEqual(
    chats.map((m) => [m.role, m.text]),
    [
      ['user', '现在结果怎么样？'],
      ['assistant', '**全部通过**，可以继续了。移动端与远端的回执均已核实，终端的历史和当前消息也一致。'],
    ],
  )
  assert.doesNotMatch(JSON.stringify(chats), /PRIVATE/)
  const saved = message('UserMessage', '现在结果怎么样？') + message('AgentMessage', chats[1].text)
  const earlier = Array.from({ length: 151 }, (_, i) =>
    message(i % 2 ? 'AgentMessage' : 'UserMessage', '以前的消息 ' + i),
  ).join('')
  writeFileSync(file, earlier + message('Reasoning', 'PRIVATE' + 'x'.repeat(5 * 1024 * 1024)) + saved)
  const tail = await transcriptPage(row, shown, undefined, home)
  assert.deepEqual(tail.messages, chats)
  assert.ok(tail.before > 0)
  assert.equal(await transcriptPage(row, '别的会话', tail.before, home), undefined)
  assert.equal(await transcriptPage({ ...row, remote: true }, shown, tail.before, home), undefined)
  const older = await transcriptPage(row, shown, tail.before, home)
  const first = await transcriptPage(row, shown, older.before, home)
  assert.equal(first.before, 0)
  assert.deepEqual(
    [...first.messages, ...older.messages].map((m) => m.text),
    Array.from({ length: 151 }, (_, i) => '以前的消息 ' + i),
  )
  writeFileSync(file, saved)
  assert.equal(await transcript({ ...row, cwd: '/elsewhere' }, shown, home), undefined)
  assert.equal(await transcript(row, '• 完全不同的会话', home), undefined)
  assert.equal(
    await transcript(row, shown.replace('› Ask Codex', '› 新的问题\n• 新会话的内容\n› Ask Codex'), home),
    undefined,
  )
  assert.equal(await transcript(row, '› ' + shown.slice(2).split('\n')[0], home), undefined)
  assert.equal(await transcript(row, '• 全部通过，可以继续了。', home), undefined)
  assert.equal(
    await transcript(
      row,
      '• 全部通过，可以继续了。移动端与远端的回执均已核实，终端的历史和当前消息也一致。\n• 正在另一个会话里回答新问题。\n› Ask Codex to do anything',
      home,
    ),
    undefined,
  )
  const full =
    '可以，已经上线到 [DSH 牧羊人](https://example.org/shepherd/)，刷新就能看到。\n\n数据直接取自各家 CLI 状态栏，与账号额度、未读状态相互独立。\n\n[查看桌面效果](</Users/me/桌面 效果.png>) · [查看手机效果](/Users/me/手机.png)'
  const labels =
    '• 可以，已经上线到 DSH 牧羊人，刷新就能看到。\n  数据直接取自各家 CLI 状态栏，与账号额度、未读状态相互独立。\n  查看桌面效果 · 查看手机效果\n› Ask Codex to do anything'
  appendFileSync(file, message('AgentMessage', full))
  assert.equal((await transcript(row, labels, home))?.at(-1).text, full)
  assert.equal(await transcript(row, labels.replace('查看手机效果', '查看其他效果'), home), undefined)
  assert.equal(
    await transcript(row, '› 上轮内容\n' + labels.replace('可以，已经上线到', '不能访问'), home),
    undefined,
  )
  const request = '可以给我两张预览图片的链接吗？'
  appendFileSync(file, message('UserMessage', request))
  const linked = '[查看桌面效果](</Users/me/桌面 效果.png>) · [查看手机效果](/Users/me/手机.png)'
  appendFileSync(file, message('AgentMessage', linked))
  const compact = '› ' + request + '\n• 查看桌面效果 · 查看手机效果\n› Ask Codex to do anything'
  assert.equal((await transcript(row, compact, home))?.at(-1).text, linked)
  assert.equal(await transcript(row, compact.replace(request, '另一个问题'), home), undefined)
  const statusScreen = compact
    .replace('• 查看桌面', '▸ Worked for 10m 20s • 2:23 PM\n\n• 查看桌面')
    .replace('› Ask Codex', '• Context compacted · 1m 13s\n› Ask Codex')
  const withStatus = await transcript(row, statusScreen, home)
  assert.deepEqual(withStatus?.slice(-4), [
    { role: 'user', text: request },
    { role: 'status', kind: 'worked', text: '耗时 10 分 20 秒 · 14:23' },
    { role: 'assistant', text: linked },
    { role: 'status', kind: 'compacted', text: '上下文已压缩 · 1 分 13 秒' },
  ])
  assert.equal(await transcript(row, statusScreen.replace(request, '另一个问题'), home), undefined)
  assert.equal(await transcript(row, statusScreen.replace('1m 13s', '1m 13s\n• 其他回复'), home), undefined)
  assert.equal(await transcript(row, statusScreen.replace('1m 13s', '1m 13s - 其他回复'), home), undefined)
  const recap = '  ↳ Recap: 两张预览图都已生\n           成，验证通过。'
  for (const screen of [compact, statusScreen]) {
    const withRecap = screen.replace('› Ask Codex', '\n' + recap + '\n\n› Ask Codex')
    const rows = await transcript(row, withRecap, home)
    assert.deepEqual(rows?.at(-1), { role: 'recap', text: '两张预览图都已生成，验证通过。' })
    assert.deepEqual(rows.slice(0, -1), await transcript(row, screen, home))
    assert.equal(await transcript(row, withRecap.replace(request, '其他问题'), home), undefined)
    assert.equal(
      await transcript(row, withRecap.replace('› Ask Codex', '• 新回答\n› Ask Codex'), home),
      undefined,
    )
    assert.equal(await transcript(row, withRecap.replace('           成', '  成'), home), undefined)
  }
  const question = '[Image #1] 我能在牧羊人里面打开这两张图片吗？'
  const answer = '我会先检查你这条回复里的图片链接能不能在本机和远端的浏览器里面直接打开。'
  appendFileSync(file, message('UserMessage', question) + message('AgentMessage', answer))
  const active = { ...row, agent_status: 'working' }
  const live =
    '› ' +
    question +
    '\n• ' +
    answer +
    '\n    ▸ 7 tool calls · Ran echo next\n\n• Working (3s • esc to interrupt)\n  └ Tip: hello\n› Ask Codex to do anything'
  const running = await transcript(active, live, home)
  const pending = live.replace(
    '› Ask Codex',
    '• Queued follow-up inputs\n  ↳ 先看手机端\n    还要测窄屏\n    ⇧← edit last queued message\n› Ask Codex',
  )
  const queued = await transcript(active, pending, home)
  assert.deepEqual(queued?.at(-1), {
    role: 'status',
    kind: 'queued',
    text: '待处理 · 先看手机端\n还要测窄屏',
  })
  assert.deepEqual(queued.slice(0, -1), running)
  const previous = statusScreen.slice(0, statusScreen.indexOf('› Ask Codex'))
  const withHistory = await transcript(active, previous + live, home)
  assert.deepEqual(withHistory.slice(-7, -3), withStatus.slice(-4))
  assert.equal(withHistory.at(-1).role, 'activity')
  assert.ok(running?.some((m) => m.text === linked))
  assert.ok(
    (await transcript(active, live.replace('Ran echo', 'Running echo'), home))?.some(
      (m) => m.text === linked,
    ),
  )
  assert.equal(await transcript(active, live.replace(question, '某个不相关的问题'), home), undefined)
  assert.equal(await transcript(active, live.replace('    ▸', '• 不相关的新对话\n    ▸'), home), undefined)
  assert.equal(await transcript(row, live, home), undefined)
  appendFileSync(file, message('UserMessage', '含图片消息').replace('PRIVATE', 'x'.repeat(320000)))
  assert.equal(await transcript(row, shown, home), undefined)
  appendFileSync(
    file,
    message('AgentMessage', '上一行已经通过，接着做测试。所有区域都已核对，包括手机端的历史消息和表格。'),
  )
  assert.equal(
    (
      await transcript(
        row,
        '• 上一行已经通过，接着做测试。所有区域都已核对，包括手机端的历史消息和表格。',
        home,
      )
    ).at(-1).text,
    '上一行已经通过，接着做测试。所有区域都已核对，包括手机端的历史消息和表格。',
  )
})

test('a resumed Codex -C or --cd session is bound only to the confirmed working directory', () => {
  const extract = (args) =>
    herdr.coreRows([{ ...codex, foreground: { ...codex.foreground, argv: ['codex', 'resume', ...args] } }])[0]
      .thread
  for (const flag of ['-C', '--cd']) {
    assert.equal(extract([flag, '/work/shepherd', id]), id)
    assert.equal(extract([flag, '/different', id]), undefined)
  }
  assert.equal(extract(['--model', '/work/shepherd', id]), undefined)
  assert.equal(extract(['--last', id]), undefined)
})

test('explicit resume checks two distinct replies while scrolled or working with collapsed tools', async (t) => {
  const { home, file, message } = localHistory(t)
  const row = herdr.coreRows([codex])[0]
  const first =
    'The first delivery was verified against the complete local history including the previous set of checks.'
  const second =
    'The second response is a separate one with sufficient visible content to identify the resumed conversation.'
  const question = '继续上次的工作'
  const log =
    message('AgentMessage', first) + message('UserMessage', question) + message('AgentMessage', second)
  writeFileSync(file, log)
  const old =
    '• ' +
    first +
    '\n› ' +
    question +
    '\n• ' +
    second.slice(0, 85) +
    '\n› /model  choose what model and reasoning effort to use\n\n› /model\n  gpt-5 high · ~/example\n  New activity · Earlier messages available. esc latest'
  const read = (screen) => transcriptPage(row, screen, undefined, home, undefined, true)
  assert.equal((await read(old))?.messages.at(-1).text, second)
  for (const screen of [
    old.replace(first, 'different'),
    old.replace(question, '新的提问'),
    old.replace('second', 'other'),
    old.replace('› /model  choose', '› new prompt  choose'),
  ])
    assert.equal(await read(screen), undefined)
  writeFileSync(file, message('AgentMessage', first) + log)
  assert.equal(await read(old), undefined)
  writeFileSync(
    file,
    message('UserMessage', question) + message('AgentMessage', first) + message('AgentMessage', second),
  )
  const active = { ...row, agent_status: 'working' }
  const busy =
    '• ' +
    first +
    '\n    ▸ Ran foo\n• ' +
    second +
    '\n    ▸ Running example\n\n• Working (3s • esc to interrupt)\n  └ Tip: hello\n› Ask Codex to do anything\n  gpt-5 high · ~/example'
  assert.deepEqual((await transcript(active, busy, home))?.at(-1), {
    role: 'activity',
    text: 'Running example',
  })
  assert.equal(
    await transcript(
      active,
      busy.replace('Running example', 'Running example\n• Unsaved continuation'),
      home,
    ),
    undefined,
  )
  assert.equal(await transcript(active, busy.replace(first, 'different'), home), undefined)
})

test('working resume follows a short question only between two verified replies and within the same file turn', async (t) => {
  const { home, file, message } = localHistory(t)
  const row = { ...herdr.coreRows([codex])[0], agent_status: 'working' }
  const first =
    'Previous response containing enough distinct visible content to verify which session is active.'
  const next = 'The next progress message just before a tool call.'
  const log =
    message('AgentMessage', first) + message('UserMessage', '继续吧') + message('AgentMessage', next)
  writeFileSync(file, log)
  const screen =
    '• ' +
    first +
    '\n› 继续吧\n• ' +
    next +
    '\n    ▸ Running example\n\n• Working (3s • esc to interrupt)\n› Ask Codex to do anything\n  gpt-5 high · ~/example'
  const read = (s, pin) => transcriptPage(row, s, undefined, home, pin?.binding, !!pin, pin?.source)
  const page = await read(screen)
  assert.equal(page?.messages.at(-1).role, 'activity')
  assert.ok(page.source)
  for (const invalid of [
    screen.replace(first, 'unrelated'),
    screen.replace('继续吧', '其他'),
    screen.replace(next, next + ' more'),
  ])
    assert.equal(await read(invalid), undefined)
  appendFileSync(file, message('AgentMessage', '新的进展'))
  assert.equal((await read('历史画面', page))?.messages.at(-1).text, '新的进展')
  appendFileSync(file, log)
  assert.equal(await read('历史画面', page), undefined)
  assert.equal(await read(screen), undefined)
})

test('active resume binds by exact indexed turn, file offset and live start without any terminal paint', async (t) => {
  const { home, file, message } = localHistory(t)
  const started = 1780000000123
  const row = {
    ...herdr.coreRows([codex])[0],
    agent_status: 'working',
    state_change_seq: started - 35,
    reported: true,
  }
  const db = new DatabaseSync(join(home, 'thread_history_1.sqlite'))
  t.after(() => db.close())
  db.exec(
    'create table thread_turns(thread_id text,turn_id text,rollout_byte_offset integer,started_at integer,status text,rollout_ordinal integer)',
  )
  const add = db.prepare('insert into thread_turns values(?,?,?,?,?,1)')
  add.run(id, 'turn', 0, Math.floor(started / 1000), 'inProgress')
  const log =
    JSON.stringify({
      timestamp: new Date(started).toISOString(),
      type: 'event_msg',
      payload: { type: 'task_started', turn_id: 'turn' },
    }) +
    '\n' +
    message('UserMessage', '继续吧') +
    message('AgentMessage', '第二段原始进度')
  writeFileSync(file, log)
  const read = (r) => transcriptPage(r, '', undefined, home, undefined, false, undefined, undefined, true)
  assert.equal((await read(row))?.messages.at(-1).text, '第二段原始进度')
  assert.equal(await read({ ...row, state_change_seq: started + 1000 }), undefined)
  writeFileSync(file, log.replace('"turn"', '"other"'))
  assert.equal(await read(row), undefined)
  writeFileSync(file, log)
  add.run('another', 'other', 0, Math.floor(started / 1000), 'inProgress')
  assert.equal(await read(row), undefined)
})

test('verified Codex resume advances from a previous binding after completion with no visible text', async (t) => {
  const { home, file, message } = localHistory(t)
  const row = {
    ...herdr.coreRows([codex])[0],
    reported: true,
    agent_status: 'idle',
    state_change_seq: 1780000999123,
  }
  const db = new DatabaseSync(join(home, 'thread_history_1.sqlite'))
  t.after(() => db.close())
  db.exec(
    'create table thread_turns(thread_id text,turn_id text,rollout_byte_offset integer,completed_at integer,status text,rollout_end_byte_offset integer)',
  )
  const previous =
    message('UserMessage', '上一条问题，足够长用来核对') +
    message(
      'AgentMessage',
      '上一轮的完整原始回复，已经核对完成。这是一段足够长的原始回答，包含多项说明和步骤。',
    )
  writeFileSync(file, previous)
  const saved = await transcriptPage(
    row,
    '› 上一条问题，足够长用来核对\n• 上一轮的完整原始回复，已经核对完成。这是一段足够长的原始回答，包含多项说明和步骤。\n› Ask Codex to do anything',
    undefined,
    home,
  )
  assert.ok(saved?.locator)
  const end = 1780000000123
  const event = (type) =>
    JSON.stringify({
      type: 'event_msg',
      timestamp: new Date(end).toISOString(),
      payload: { type, turn_id: 'turn' },
    }) + '\n'
  const log =
    previous +
    event('task_started') +
    message('UserMessage', '继续') +
    message('AgentMessage', '新的完整回复') +
    event('task_complete')
  writeFileSync(file, log)
  const add = db.prepare('insert into thread_turns values(?,?,?,?,?,?)')
  add.run(
    id,
    'turn',
    Buffer.byteLength(previous),
    Math.floor(end / 1000),
    'completed',
    Buffer.byteLength(log),
  )
  const read = (at, pin = saved) =>
    transcriptPage(row, '', undefined, home, undefined, false, undefined, { ...pin, advance: true }, true, at)
  assert.equal((await read(end + 25))?.messages.at(-1).text, '新的完整回复')
  assert.equal(await read(end + 700), undefined)
  assert.equal(await read(end, { ...saved, locator: 'f'.repeat(64) }), undefined)
  const damage = log.replace('"turn"', '"fake"')
  writeFileSync(file, damage)
  assert.equal(await read(end), undefined)
  writeFileSync(file, log + event('task_started'))
  assert.equal(await read(end), undefined)
  writeFileSync(file, log)
  add.run('another', 'other', 0, Math.floor(end / 1000), 'completed', 200)
  assert.equal(await read(end), undefined)
})
