import test from 'node:test'
import assert from 'node:assert/strict'
import { agyPrompt, selectPrompt, codexQuestion, selectCodexAnswer } from '../src/herdr-prompt.js'
import { claudeQuestion, selectClaudeAnswer } from '../src/claude-question.js'
import { ask, multiple, review } from './claude-question.js'
import { agyForm, foldedCommand, toolPrompt } from './agy-prompt.js'

const rule = '─'.repeat(76)
import { pending, liveQuestion, blocking } from './codex-question.js'
test('Codex question queues belong to the live composer, not to chat, drafts or queued messages', () => {
  for (const text of [pending, pending.replace('shift+←', '⇧←')]) {
    assert.equal(codexQuestion(text, 'working').count, 1)
    assert.equal(codexQuestion(text, 'blocked'), undefined)
  }
  for (const text of [
    pending.replace('1 question', '0 questions'),
    pending.replace('Ask Codex to do anything', '草稿'),
    pending.replace('to answer', 'edit last queued message'),
    pending.replace('  ?', '  ↳'),
    pending.replace('shift+←', 'shift+→'),
    pending.replace('  ?', '  ↳ 排队\n  ?'),
    pending.replace('    shift', '    shift+← to answer\n    shift'),
  ])
    assert.equal(codexQuestion(text, 'working'), undefined)
})
test('Codex reads native asynchronous and blocking questions only at the bottom of a matching screen', () => {
  const menu = codexQuestion(liveQuestion, 'working')
  assert.equal(menu.detail, '需要在哪个环境验证？')
  assert.deepEqual(
    menu.choices.map((c) => c.label),
    ['本地模拟', '测试环境'],
  )
  assert.equal(menu.freeform, 2)
  assert.equal(
    codexQuestion(liveQuestion.replace('ctrl+]', '⌃]').replace('shift+→', '⇧→'), 'working').selected,
    0,
  )
  const free = liveQuestion.replace(/  › 1\.[\s\S]+?Other/, '  Type your answer')
  assert.equal(codexQuestion(free, 'working').freeform, 0)
  assert.equal(codexQuestion(free.replace('Type your answer', '其他草稿'), 'working'), undefined)
  const multi = codexQuestion(blocking, 'blocked')
  assert.equal(multi.count, 2)
  assert.equal(multi.choices.length, 2)
  assert.equal(multi.freeform, undefined)
  for (const text of [
    liveQuestion + '\n› Ask Codex to do anything',
    liveQuestion.replace('    2.', '  › 2.'),
    liveQuestion.replace('2.', '4.'),
    liveQuestion.replace('Other', '已输入内容'),
    liveQuestion.replace('shift+→ main prompt', ''),
    blocking,
  ])
    assert.equal(codexQuestion(text, 'working'), undefined)
  assert.equal(codexQuestion(liveQuestion, 'blocked'), undefined)
})
test('Codex answers tolerate streaming output but recheck selection, typed echo and question before Enter', async () => {
  const selected = liveQuestion.replace('  › 1.', '    1.').replace('    2.', '  › 2.')
  const other = liveQuestion.replace('  › 1.', '    1.').replace('    3.', '  › 3.')
  const prompt = codexQuestion(liveQuestion, 'working')
  for (const [choice, answer, frames, expect] of [
    [1, undefined, ['streaming\n' + selected], ['\x1b[B', '\r']],
    [
      2,
      '我再想想',
      [other, other.replace('Other', '我再想想')],
      ['\x1b[B\x1b[B', '\x1b[200~我再想想\x1b[201~', '\r'],
    ],
    [1, undefined, [selected.replace('验证', '发布')], ['\x1b[B']],
    [1, undefined, [pending], ['\x1b[B']],
    [
      2,
      '我再想想',
      [other, other.replace('Other', '已修改')],
      ['\x1b[B\x1b[B', '\x1b[200~我再想想\x1b[201~'],
    ],
    [2, '非法\n内容', [], []],
  ]) {
    const writes = []
    const act = selectCodexAnswer(
      prompt,
      choice,
      answer,
      (k) => writes.push(k),
      async () => frames.shift() || pending,
      () => {},
      new AbortController().signal,
    )
    if (expect.at(-1) === '\r') await act
    else await assert.rejects(act)
    assert.deepEqual(writes, expect)
  }
})
const command = [
  'Command',
  rule,
  '',
  'Requesting permission for:',
  '  ls src',
  '',
  'Run this command?',
  '  1. Yes, run command',
  '> 2. Yes, and always allow in this conversation for commands that',
  "start with 'ls'",
  "  3. Yes, and always allow for commands that start with 'ls'",
  '(Persist to settings.json)',
  '  4. No, cancel',
  '',
  '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command',
  'esc to cancel    Auto',
].join('\n')
const access = [
  'File access',
  rule,
  'Read: ./docs/guide.md',
  'Allow access to this file?',
  '> 1. Yes, allow access',
  '  2. No, deny access',
  '  ↑/↓ navigate · 1-2 select · enter confirm · esc deny',
  '\uee9c Neon High | Auto │ work',
  'Context ██░░░░░░░░ 21%',
].join('\n')
const question = [
  'Question',
  rule,
  'Question 1/1: 需要检查哪个',
  '  模块？',
  '> 1. 客户端',
  '  2. 服务端',
  '  3. Write-in...',
  ' ↑/↓ Navigate · enter Select · esc Skip',
  'esc to cancel   Auto',
].join('\n')

test('AGY reads the current prompt and exposes one-time decisions only, independent of option numbers', () => {
  const mcp = agyPrompt(toolPrompt())
  assert.equal(mcp.detail, 'issue_tracker/get_status')
  assert.equal(mcp.selected, 0)
  assert.deepEqual(
    mcp.choices.map((c) => c.index),
    [0, 3],
  )
  assert.deepEqual(
    agyPrompt(command).choices.map((c) => c.index),
    [0, 3],
  )
  assert.deepEqual(
    agyPrompt(access).choices.map((c) => c.index),
    [0, 1],
  )
  assert.equal(agyPrompt(command).selected, 1)
  const q = agyPrompt(question)
  assert.match(q.detail, /模块/)
  assert.deepEqual(
    q.choices.map((c) => c.label),
    ['客户端', '服务端'],
  )
})

test('never offer a decision from a transcript, a partial, ambiguous or modified permission dialog', () => {
  const m = toolPrompt()
  for (const text of [
    m + '\n' + rule + '\n> \n' + rule + '\n\uee9c Neon High\nContext █░ 10%',
    m + '\n> other',
    m.replace('MCP', ''),
    m.replace('issue_tracker/get_status\n', '\n'),
    m.replace('  4.', '> 4.'),
    m.replace('> 1.', '  1.'),
    m.replace('  4.', '  5.'),
    m.replace('Yes, allow tool call', 'Yes, always allow'),
    m.replace('No, deny tool call', 'No, always deny'),
    m.replace('Yes, allow tool call', 'Yes, allow tool call\nforever'),
    m.replace('↑/↓ Navigate', 'editing'),
    m.replace('Allow calling this tool?', 'Approve?'),
    access.replace('Read:', '\u202eRead:'),
    question.replace('1/1', '1/3'),
    command.replace('ls src', 'ls … (truncated)'),
    command.replace('ls src', ''),
  ])
    assert.equal(agyPrompt(text), undefined, text)
})

test('AGY moves only to the requested live item, re-reads focus, then sends a single return', async () => {
  const calls = []
  let screen = toolPrompt(0)
  const apply = (index) =>
    selectPrompt(
      screen,
      index,
      (key) => {
        calls.push(key)
        if (key === '\x1b[B'.repeat(3)) screen = toolPrompt(3)
      },
      async () => screen,
      () => calls.push('verified'),
    )
  await assert.rejects(apply(1))
  assert.deepEqual(calls, [])
  await apply(3)
  assert.deepEqual(calls, ['\x1b[B'.repeat(3), 'verified', '\r'])
  calls.length = 0
  await apply(3)
  assert.deepEqual(calls, ['verified', '\r'])
})

test('changed screen, target, focus or transport between selection and confirmation never receives Enter', async () => {
  for (const next of [
    toolPrompt(3, 'other/delete'),
    toolPrompt(3).replace('最新', '过往'),
    toolPrompt(3) + '\n> changed',
    null,
  ]) {
    const calls = []
    await assert.rejects(
      selectPrompt(
        toolPrompt(),
        3,
        (key) => calls.push(key),
        async () => {
          if (next == null) throw Error('lost')
          return next
        },
        () => calls.push('verified'),
      ),
    )
    assert.deepEqual(calls, ['\x1b[B'.repeat(3)])
  }
})

test('Claude separates wrapped questions, labels, descriptions and the final review', () => {
  const prompt = claudeQuestion('❯ earlier\n' + ask.replace('  要在哪里', '  │ 第一行\n  │ 要在哪里'))
  assert.equal(prompt?.detail, '第一行\n要在哪里验证这次改动？')
  assert.equal(prompt.start, 1)
  assert.deepEqual(prompt.choices[1], { index: 1, label: '测试环境', description: '只在测试环境中做验证。' })
  assert.equal(claudeQuestion(multiple).count, 2)
  assert.deepEqual(
    claudeQuestion(multiple.replace('[ ]', '[✔]').replace('测试   Submit', '测试 ✔   Submit')).checked,
    [0],
  )
  const wrapped = review
    .replaceAll('环境 ✔', '环境配置 ✔')
    .replace('环境:  测试环境', '环境配置:  只需要检查\n             测试环境')
    .replace('测试:  单元', '测试:      单元')
  assert.match(claudeQuestion(wrapped)?.detail || '', /只需要检查\s*测试环境/)
  const final = claudeQuestion(review)
  assert.equal(final.submitAll, true)
  assert.match(final.detail, /单元测试, 浏览器测试/)
  assert.deepEqual(
    final.choices.map((c) => c.index),
    [0],
  )
  for (const text of [
    ask + '\n❯ ',
    ask.replace('  Ask', '  Permission'),
    ask.replace('  ❯', '   '),
    ask.replace('    2.', '  ❯ 2.'),
    ask.replace('2.', '4.'),
    ask.replace('验证这次', '\u202e验证这次'),
    ask.replace('Type something else', '草稿'),
    ask.replace('enter to select', 'enter to allow'),
    multiple.replace('Next', 'Submit'),
    multiple.replace('[ ]', ''),
    review.replace('测试 ✔', '测试'),
    review.replace('环境:  测试环境', '环境:     Not answered'),
    review.replace('测试:  单元', '测试:  单元\n  确认发布：'),
    review.replace('  环境:  测试环境\n', ''),
    review.replace('Submit answers', 'Approve'),
  ])
    assert.equal(claudeQuestion(text), undefined, text)
})
test('Claude only sends Enter after exact single selection, write-in echo or verified final review', async () => {
  const other = ask
    .replace('  ❯ 1.', '    1.')
    .replace('    3.', '  ❯ 3.')
    .replace('enter to select', 'enter to submit · ctrl+g to edit in VS Code')
  const chosen = ask.replace('  ❯ 1.', '    1.').replace('    2.', '  ❯ 2.')
  const down = '\x1b[B',
    paste = '\x1b[200~其他方案\x1b[201~'
  for (const [screen, choice, answer, frames, expected] of [
    [ask, 1, undefined, [chosen], [down, '\r']],
    [
      ask,
      2,
      '其他方案',
      [other, other.replace('Type something else', '其他方\n       案')],
      [down + down, paste, '\r'],
    ],
    [ask, 2, '其他方案', [other, other.replace('Type something else', '改动')], [down + down, paste]],
    [ask, 1, undefined, [chosen.replace('隔离', '生产')], [down]],
    [review, 0, undefined, [review], ['\r']],
    [review, 0, undefined, [review.replace('单元测试', '已更改')], []],
    [review, 1, undefined, [], []],
    [ask, 2, '/invalid', [], []],
  ]) {
    const sent = []
    const act = selectClaudeAnswer(
      claudeQuestion(screen),
      choice,
      answer,
      (k) => sent.push(k),
      async () => frames.shift() || '',
      () => {},
    )
    if (expected.at(-1) === '\r') await act
    else await assert.rejects(act)
    assert.deepEqual(sent, expected)
  }
})
test('Claude verifies each checkbox and Next separately, refusing surprise toggles or a changed tab', async () => {
  const first = multiple.replace('测试   Submit', '测试 ✔   Submit').replace('[ ] 单元', '[✔] 单元')
  const second = first.replace('  ❯ 1.', '    1.').replace('    2.', '  ❯ 2.')
  const both = second.replace('[ ] 浏览器', '[✔] 浏览器')
  const next = both
    .replace('  ❯ 2.', '    2.')
    .replace('       Next', '  ❯    Next')
    .replace('←/→ to switch · space to toggle', 'enter to confirm')
  const down = '\x1b[B'
  for (const [frames, expected] of [
    [
      [first, second, both, next],
      [' ', down, ' ', down + down, '\r'],
    ],
    [[first.replace('[ ] 浏览器', '[✔] 浏览器')], [' ']],
    [[first.replace('环境 ✔   测试 ✔', '环境 ✔   测试')], [' ']],
    [[first.replace('环境 ✔   测试 ✔', '环境   测试')], [' ']],
    [
      [first, second.replace('环境 ✔', '代码 ✔')],
      [' ', down],
    ],
    [
      [first, second, both, next.replace('[✔]', '[ ]')],
      [' ', down, ' ', down + down],
    ],
  ]) {
    const sent = []
    const act = selectClaudeAnswer(
      claudeQuestion(multiple),
      [0, 1],
      undefined,
      (k) => sent.push(k),
      async () => frames.shift() || '',
      () => {},
    )
    if (expected.at(-1) === '\r') await act
    else await assert.rejects(act)
    assert.deepEqual(sent, expected)
  }
})

test('AGY keeps folded commands visible and rejectable, never allowing an unseen command', async () => {
  const source = foldedCommand()
  for (const text of [
    source,
    source.replace('⋯', '…'),
    source.slice(8),
    source.replace('expand command ·', 'expand command\n ·'),
  ]) {
    const p = agyPrompt(text)
    assert.equal(p?.hiddenLines, 2)
    assert.equal(p.expandable, true)
    assert.match(p.detail, /ROOT=\/tmp/)
    assert.deepEqual(p.choices, [{ index: 3, label: '拒绝本次' }])
  }
  const writes = []
  const select = (choice, after) =>
    selectPrompt(
      source,
      choice,
      (k) => writes.push(k),
      async () => after,
      () => writes.push('verified'),
    )
  for (const index of [0, 1, 2]) await assert.rejects(select(index, source))
  assert.deepEqual(writes, [])
  await select(3, foldedCommand(3))
  assert.deepEqual(writes, ['\x1b[B'.repeat(3), 'verified', '\r'])
  assert.deepEqual(
    agyPrompt(foldedCommand(0, true)).choices.map((c) => c.index),
    [0, 3],
  )
  for (const bad of [
    source.replace('No, cancel', 'No, always deny'),
    source.replace('2 lines hidden', 'truncated'),
    source.replace('ROOT=', '\u202eROOT='),
    source + '\n> draft',
    source.replace('Run this command?', 'Another question?'),
  ])
    assert.equal(agyPrompt(bad), undefined)
})

test('AGY paged questions preserve progress, wrapped answers and explicit navigation only', () => {
  const first = agyPrompt(agyForm().replace('并准备', '\n     并准备'))
  assert.equal(first?.number, 1)
  assert.equal(first.count, 2)
  assert.equal(first.next, true)
  assert.equal(first.previous, false)
  assert.match(first.detail, /版本升级/)
  assert.equal(first.choices.length, 3)
  assert.match(first.choices[0].label, /并准备发布 MR/)
  const second = agyPrompt(agyForm(2, 1))
  assert.equal(second.number, 2)
  assert.equal(second.previous, true)
  assert.equal(second.next, false)
  assert.equal(second.selected, 1)
  const middle = agyPrompt(agyForm().replace('1/2', '2/3').replace('→ Next', '← Prev · → Next'))
  assert.ok(middle.previous && middle.next)
  for (const bad of ['0/2', '3/2', '1/0', '1/200', '2/2'])
    assert.equal(agyPrompt(agyForm().replace('1/2', bad)), undefined)
  for (const bad of ['enter Select', 'esc Skip', 'Write-in...', 'Question 1/2:', '> 1.'])
    assert.equal(agyPrompt(agyForm().replace(bad, '')), undefined)
})
