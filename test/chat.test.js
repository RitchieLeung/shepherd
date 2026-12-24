import { test } from 'node:test'
import assert from 'node:assert/strict'
import { survey } from './agy-prompt.js'
import { readFileSync } from 'node:fs'
test('a Codex async question and its reply do not continue the preceding user prompt', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const sample = [
    '› 请验证改动。',
    '',
    '',
    '? 使用哪个环境？',
    '',
    '  • 本地',
    '  • 测试环境',
    '',
    '• 我先检查文件。',
    '',
    '↪ Re: 使用哪个环境？',
    '',
    '  测试环境',
    '',
    '• 已收到。',
    '› Ask Codex to do anything',
  ]
  assert.deepEqual(screenMessages(sample.join('\n')), [
    { role: 'user', text: '请验证改动。' },
    { role: 'assistant', text: '使用哪个环境？\n\n- 本地\n- 测试环境' },
    { role: 'assistant', text: '我先检查文件。' },
    { role: 'user', text: '测试环境' },
    { role: 'assistant', text: '已收到。' },
  ])
  assert.equal(
    screenMessages('› 问题\n  ? 输入提示\n  ↪ Re: 示例\n• 答案')[0].text,
    '问题\n? 输入提示\n↪ Re: 示例',
  )
})
test('a wrapped Codex screen becomes messages, with activity folded and terminal chrome removed', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    '› 你接通了吗\n\n• 可以了\n  还有两个测试。\n\n• Ran npm test\n  └ 54 tests passed\n\n• 结果正常。\n\n  Worked for 5s • 12:23\n› Ask Codex to do anything\n  GPT-5 · Context 10% used\n  ? for shortcuts',
  )
  assert.deepEqual(
    rows.map((m) => m.role),
    ['user', 'assistant', 'activity', 'assistant', 'status'],
  )
  assert.equal(rows[0].text, '你接通了吗')
  assert.match(rows[2].text, /54 tests/)
  assert.equal(rows.at(-1).text, '耗时 5 秒 · 12:23')
  assert.doesNotMatch(JSON.stringify(rows), /Worked for|Context 10%|Ask Codex|shortcuts/)
})
test('Codex hides the rotating tip under its working indicator without touching the answer or queue', async () => {
  const { screenMessages } = await import('../public/chat.js')
  for (const [state, tip, extra = ''] of [
    ['• Working', 'Use /agents to open the agent command center.'],
    ['• Implementing Codex UI filtering', 'A different tip from the same session.'],
    ['• Testing changes', 'Another tip.', ' · 1 background terminal running · /ps to view · /stop to close'],
    ['◦ Thinking', 'Another shortcut.'],
    ['· Exploring', 'Use /agents to open the\n         agent command center.'],
  ]) {
    const screen = [
      '› 哪些可以共用？',
      '▸ Worked for 25s • 7:10 PM',
      '• 三家 Agent 可以共用。',
      '',
      state + ' (1m 54s • esc to interrupt)' + extra,
      '  └ Tip: ' + tip,
      '',
      '• Queued follow-up inputs',
      '  ↳ 下一条',
      '    ⇧← edit last queued message',
      '› Ask Codex to do anything',
    ].join('\n')
    assert.deepEqual(screenMessages(screen), [
      { role: 'user', text: '哪些可以共用？' },
      { role: 'status', kind: 'worked', text: '耗时 25 秒 · 19:10' },
      { role: 'assistant', text: '三家 Agent 可以共用。' },
      { role: 'status', kind: 'queued', text: '待处理 · 下一条' },
    ])
  }
})

test('Codex tips in prompts, replies, tool output and fenced examples stay literal', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const tip = '└ Tip: Use /agents to open the agent command center.'
  const busy = '• Working (40s • esc to interrupt)'
  const example = ['~~~text', busy, '  ' + tip, '~~~']
  const rows = screenMessages(
    ['› ' + tip, '• 示例', '  ' + tip, ...example, '• Ran tests', '  ' + tip].join('\n'),
  )
  assert.deepEqual(rows, [
    { role: 'user', text: tip },
    { role: 'assistant', text: ['示例', tip, '~~~text', busy, tip, '~~~'].join('\n') },
    { role: 'activity', text: 'Ran tests\n' + tip },
  ])
  for (const agent of ['Antigravity', 'Claude Code']) {
    assert.ok(screenMessages(busy + '\n  ' + tip, agent).some((m) => m.text.includes(tip)))
  }
})

test('Codex timing and compaction are separate from the prompt, answer and next turn', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    [
      '› [Image #1] 上下文这里再加个压缩按钮吧',
      '',
      '',
      '▸ Worked for 10m 20s • 2:23 PM',
      '',
      '• 已上线，刷新牧羊人即可。',
      '',
      '  [查看效果](https://example.org/demo)',
      '',
      '• Context compacted · 1m 13s',
      '',
      '› 下一轮',
      '• 收到',
      '› Ask Codex to do anything',
    ].join('\r\n'),
    'Codex',
  )
  assert.deepEqual(rows, [
    { role: 'user', text: '[Image #1] 上下文这里再加个压缩按钮吧' },
    { role: 'status', kind: 'worked', text: '耗时 10 分 20 秒 · 14:23' },
    { role: 'assistant', text: '已上线，刷新牧羊人即可。\n\n[查看效果](https://example.org/demo)' },
    { role: 'status', kind: 'compacted', text: '上下文已压缩 · 1 分 13 秒' },
    { role: 'user', text: '下一轮' },
    { role: 'assistant', text: '收到' },
  ])
  for (const [when, expected] of [
    ['12:05 AM', '00:05'],
    ['12:30 PM', '12:30'],
    ['9:50', '09:50'],
  ]) {
    const stamp = '▸ Worked for 1h 3m 5s • ' + when
    assert.equal(screenMessages(stamp, 'Codex')[0].text, '耗时 1 小时 3 分 5 秒 · ' + expected)
  }
  assert.equal(screenMessages('• Context compacted', 'Codex')[0].text, '上下文已压缩')
})
test('Codex status parsing leaves quotes, code, tool output and other providers alone', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const stamp = '▸ Worked for 10m 20s • 2:23 PM'
  const compacted = '• Context compacted · 1m 13s'
  const code = ['~~~text', stamp, compacted, '~~~'].join('\n')
  const rows = screenMessages(
    [
      '› ' + stamp,
      '• Worked for 2 years here.',
      '  Worked for 3s on this.',
      '  ' + code,
      '• Ran tests',
      '  └ ' + compacted,
      '• Context compacted · failed',
      stamp + ' extra',
    ].join('\n'),
    'Codex',
  )
  assert.ok(rows.every((m) => m.role !== 'status'))
  assert.equal(rows[0].text, stamp)
  assert.equal(rows[1].text, 'Worked for 2 years here.\nWorked for 3s on this.\n' + code)
  assert.ok(rows[2].text.includes(compacted))
  for (const agent of ['Antigravity', 'Claude Code']) {
    assert.ok(screenMessages(stamp + '\n' + compacted, agent).every((m) => m.role !== 'status'))
  }
})
test('indented Codex bullets between status rows stay in the answer as a list', async () => {
  const { screenMessages, renderMarkdown } = await import('../public/chat.js')
  const rows = screenMessages(
    '› 结果呢\n▸ Worked for 5s • 10:30 AM\n• 完成\n\n  • 第一项\n  • 第二项\n\n• Context compacted · 3s',
    'Codex',
  )
  assert.deepEqual(
    rows.map((r) => r.role),
    ['user', 'status', 'assistant', 'status'],
  )
  assert.match(renderMarkdown(rows[2].text, true), /<li>第一项<\/li>\n<li>第二项<\/li>/)
})
test('Codex recaps join aligned wraps without swallowing the answer on either side', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    [
      '• 结果已核对。',
      '',
      '  打开正式环境看板',
      '',
      '  ↳ Recap: 演示项目报表已经修复，发到生',
      '           产环境。Release',
      '           checks passed.',
      '',
      '• 还有一项需要确认。',
      '',
      '  ↳ Recap: 第二条摘要。',
      '  下一段正常回复。',
      '› 继续',
      '› Ask Codex to do anything',
    ].join('\r\n'),
    'Codex',
  )
  assert.deepEqual(rows, [
    { role: 'assistant', text: '结果已核对。\n\n打开正式环境看板' },
    { role: 'recap', text: '演示项目报表已经修复，发到生产环境。Release checks passed.' },
    { role: 'assistant', text: '还有一项需要确认。' },
    { role: 'recap', text: '第二条摘要。' },
    { role: 'assistant', text: '下一段正常回复。' },
    { role: 'user', text: '继续' },
  ])
})
test('only native Codex recap rows outside code are folded', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const line = '  ↳ Recap: 摘要'
  const text = ['› ↳ Recap: 用户引用', '• Recap: 普通标题', '  ~~~', line, '  ~~~', '  └ ↳ Recap: 输出'].join(
    '\n',
  )
  const rows = screenMessages(text, 'Codex')
  assert.deepEqual(
    rows.map((r) => r.role),
    ['user', 'assistant'],
  )
  assert.ok(rows[1].text.includes('~~~\n↳ Recap: 摘要\n~~~'))
  for (const agent of ['Antigravity', 'Claude Code']) {
    assert.equal(screenMessages(line, agent)[0].role, 'assistant')
  }
})
test('rendered terminal column rulers reconstruct a real table', async () => {
  const { renderMarkdown } = await import('../public/chat.js')
  const html = renderMarkdown(
    '  名称        状态        耗时\n  ────────  ────────  ────────\n  手机端      正常        32 ms\n  ────────  ────────  ────────\n  远端        正常        70 ms\n  ────────  ────────  ────────',
    true,
  )
  assert.match(html, /<table>/)
  assert.match(html, /<td>手机端<\/td>/)
  assert.match(html, /<td>70 ms<\/td>/)
})
test('untrusted chats cannot execute HTML, inject controls, or fetch remote images', async () => {
  const { renderMarkdown } = await import('../public/chat.js')
  const html = renderMarkdown(
    '<button data-do="done">bad</button> [js](javascript:alert(1)) ![x](https://private.invalid/a.png) [ok](https://example.org)',
  )
  assert.doesNotMatch(html, /<button|<img|href="javascript:/i)
  assert.match(html, /href="https:\/\/example.org/)
  assert.match(html, /noopener/)
})
test('a pinned prompt followed by a clipped response still gets Markdown and table formatting', async () => {
  const { screenMessages, renderMarkdown } = await import('../public/chat.js')
  const rows = screenMessages(
    '› 检查两个项目\n  ### 项目状态\n\n   项目      结果\n  ━━━━━━   ━━━━━━\n   Core      成功\n  ──────   ──────\n   Web       成功\n\n› Ask Codex to do anything\n  GPT-5 · Context 10% used',
  )
  assert.deepEqual(
    rows.map((m) => m.role),
    ['user', 'assistant'],
  )
  const html = renderMarkdown(rows[1].text, true)
  assert.match(html, /<h3>项目状态<\/h3>/)
  assert.match(html, /<td>Core<\/td>/)
})

test('agy shows submitted prompts as user messages and keeps the live composer out of chat', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rule = '─'.repeat(90)
  const screen = [
    rule,
    '> 上一条跟进',
    '  还有一行',
    '',
    '○ 调用工具',
    '● 答复',
    '  • 第一项',
    '  • 第二项',
    rule,
    '> 私人草稿',
    rule,
    '\uee9c model │ work',
    'Context ██░░░░░░░░ 20%',
  ].join('\n')
  const rows = screenMessages(screen, 'Antigravity')
  assert.deepEqual(
    rows.map((m) => m.role),
    ['user', 'activity', 'assistant'],
  )
  assert.equal(rows[0].text, '上一条跟进\n还有一行')
  assert.match(rows.at(-1).text, /- 第一项/)
  assert.doesNotMatch(JSON.stringify(rows), /私人草稿|Context|model/)
  assert.equal(screenMessages('> 这是 Markdown 引用', 'Codex')[0].role, 'assistant')
})

const agyBar = '─'.repeat(40)
const agyTitle = agyBar + ' Conversation compacted ' + agyBar
const agyStats = '                674 steps summarized · context 332.3k → ~23.5k (3.4k summary) · took 31s'
const agyResult = {
  role: 'status',
  kind: 'compacted',
  text: '上下文已压缩 · 31 秒',
  detail: '332.3k → 约 23.5k · 汇总 674 步 · 摘要 3.4k',
}

test('agy separates an unmarked direct reply, its wrapped list and the next prompt', async () => {
  const { screenMessages, renderMarkdown } = await import('../public/chat.js')
  const turn = [
    agyBar,
    '> 这次 review',
    '  通过了吗？',
    '',
    '  是的，复审通过。',
    '',
    '  • 已修复 <script type="application/json"> 转义',
    '  和提交校验。',
    '  • CI 全绿 ✅。',
    '',
    '  要补充评论吗？',
  ]
  const expected = [
    { role: 'user', text: '这次 review\n通过了吗？' },
    {
      role: 'assistant',
      text: '是的，复审通过。\n\n- 已修复 <script type="application/json"> 转义\n和提交校验。\n- CI 全绿 ✅。\n\n要补充评论吗？',
    },
  ]
  const live = screenMessages(turn.join('\r\n'), 'Antigravity')
  assert.deepEqual(live, expected)
  const html = renderMarkdown(live[1].text, true)
  assert.equal(html.match(/<li>/g)?.length, 2)
  assert.match(html, /&lt;script/)
  assert.doesNotMatch(html, /<script/)
  const history = [...turn, '', agyBar, '> 补充评论', '  ', '  好的。']
  assert.deepEqual(screenMessages(history.join('\n'), 'Antigravity'), [
    ...expected,
    { role: 'user', text: '补充评论' },
    { role: 'assistant', text: '好的。' },
  ])
})

test('agy keeps the same roles when the prompt pins to the top and the gap scrolls away', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const answer = ['  已核对。', '', '  • 第一项', '  • 第二项', '', agyBar, '> 下一条']
  for (const gap of [[''], []]) {
    const screen = ['', agyBar, '> 检查了吗？', ...gap, ...answer].join('\n')
    assert.deepEqual(screenMessages(screen, 'Antigravity'), [
      { role: 'user', text: '检查了吗？' },
      { role: 'assistant', text: '已核对。\n\n- 第一项\n- 第二项' },
      { role: 'user', text: '下一条' },
    ])
  }
})

test('agy preserves paragraphs in a prompt before explicit replies, tools and live generation', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const prompt = ['> 检查以下内容', '', '  第一段', '', '  第二段']
  const editor = [agyBar, '>', agyBar, '\uee9c Neon High │ work │ Working', 'Context ░░░░░ 0%']
  for (const tail of [
    ['', '● 好的。'],
    ['', '○ Thought for 2s', '', '  好的。'],
    ['⣷  Generating...', ...editor],
  ]) {
    const rows = screenMessages([...prompt, ...tail].join('\n'), 'Antigravity')
    assert.deepEqual(rows[0], { role: 'user', text: '检查以下内容\n\n第一段\n\n第二段' })
  }
  const example = ['> 解释下列示例', '  ~~~text', '', '  第一段', '> 内部标记', '  ~~~', '', '  解释如下。']
  assert.deepEqual(screenMessages(example.join('\n'), 'Antigravity'), [
    { role: 'user', text: '解释下列示例\n~~~text\n\n第一段\n> 内部标记\n~~~' },
    { role: 'assistant', text: '解释如下。' },
  ])
})

test('agy shows a standalone compaction divider before a thought outside the user bubble', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    ['> 继续', '', agyTitle, '', '○ Thought for 2s', '', '  完成。'].join('\n'),
    'Antigravity',
  )
  assert.deepEqual(rows, [
    { role: 'user', text: '继续' },
    { role: 'status', kind: 'compacted', text: '上下文已压缩' },
    { role: 'activity', text: 'Thought for 2s' },
    { role: 'assistant', text: '完成。' },
  ])
})

test('agy merges only the matching /compact echo with its receipt and ends the user bubble', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const screen = [
    '  检查已完成。',
    '',
    '─'.repeat(60),
    '> /compact',
    '',
    agyTitle,
    agyStats,
    '',
    '  可以继续了。',
    '> 之后呢？',
    '● 已恢复。',
  ].join('\r\n')
  assert.deepEqual(screenMessages(screen, 'Antigravity'), [
    { role: 'assistant', text: '检查已完成。' },
    agyResult,
    { role: 'assistant', text: '可以继续了。' },
    { role: 'user', text: '之后呢？' },
    { role: 'assistant', text: '已恢复。' },
  ])
})

test('agy handles wrapped and automatic compactions without dropping ordinary prompts', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    [
      '> 解释 /compact',
      agyBar,
      'Conversation compacted',
      agyBar,
      '  674 steps summarized · context 332.3k →',
      '  ~23.5k (3.4k summary) · took 31s',
      agyTitle,
      '  1 step summarized · context 12k → 970 (312 summary) · took 1m 2s',
    ].join('\n'),
    'Antigravity',
  )
  assert.deepEqual(rows, [
    { role: 'user', text: '解释 /compact' },
    agyResult,
    { ...agyResult, text: '上下文已压缩 · 1 分 2 秒', detail: '12k → 970 · 汇总 1 步 · 摘要 312' },
  ])
})

test('agy keeps unconfirmed commands, errors, code samples and other providers intact', async () => {
  const { screenMessages } = await import('../public/chat.js')
  for (const tail of ['', '  Compact failed', agyTitle + '\n  Unexpected result']) {
    const rows = screenMessages('> /compact\n\n' + tail, 'Antigravity')
    assert.deepEqual(rows[0], { role: 'user', text: '/compact' })
    assert.ok(rows.every((row) => row.role !== 'status'))
    if (tail) assert.ok(rows.at(-1).text.includes(tail.trim().split('\n').at(-1).trim()))
  }
  const sample = ['> /compact', agyTitle, agyStats].join('\n')
  const literal = screenMessages('● ~~~text\n' + sample + '\n~~~', 'Antigravity')
  assert.equal(literal.length, 1)
  assert.equal(literal[0].role, 'assistant')
  assert.match(literal[0].text, /> \/compact[\s\S]+Conversation compacted[\s\S]+674 steps summarized/)
  for (const agent of ['Codex', 'Claude Code'])
    assert.ok(screenMessages(sample, agent).every((m) => m.role !== 'status'))
})

test('agy ends a collapsed command summary before the unmarked reply and its list', async () => {
  const { screenMessages, renderMarkdown } = await import('../public/chat.js')
  const rows = screenMessages(
    [
      '> 测试结果如何？',
      '',
      '● Ran 3 commands (1 failed) (ctrl+o to expand)',
      '',
      '  本轮验证结果',
      '',
      '  • 本机通过',
      '  • 远端需要重试',
      '',
      '  日志已保留。',
    ].join('\r\n'),
    'Antigravity',
  )
  assert.deepEqual(rows, [
    { role: 'user', text: '测试结果如何？' },
    { role: 'activity', text: 'Ran 3 commands (1 failed) (ctrl+o to expand)' },
    { role: 'assistant', text: '本轮验证结果\n\n- 本机通过\n- 远端需要重试\n\n日志已保留。' },
  ])
  assert.match(renderMarkdown(rows[2].text, true), /<li>本机通过<\/li>/)
})

test('agy separates each unmarked answer from thoughts and consecutive tool summaries', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    [
      '○ Thought for 14s, 683 tokens',
      '● Edited 2 files',
      '● Updated 2 tasks (ctrl+o to expand)',
      '  ',
      '  Checking the remaining items.',
      '',
      '● Ran 2 commands',
      '',
      '▸ Thought for 3s',
      '',
      '  • 已完成',
      '      • 子项',
      '',
      '> 下一轮',
      '○ Thought for 1s',
      '',
      '  已收到。',
    ].join('\n'),
    'Antigravity',
  )
  assert.deepEqual(
    rows.map((m) => m.role),
    [
      'activity',
      'activity',
      'activity',
      'assistant',
      'activity',
      'activity',
      'assistant',
      'user',
      'activity',
      'assistant',
    ],
  )
  assert.equal(rows[3].text, 'Checking the remaining items.')
  assert.equal(rows[6].text, '- 已完成\n    - 子项')
  assert.equal(rows[9].text, '已收到。')
})

test('agy keeps command output with its tool, without swallowing the following Markdown', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    '● Ran tests\n  └ 2 passed\n    1 skipped\n\n  ### 验证结果\n\n  已完成。\n\n● Ran another command',
    'Antigravity',
  )
  assert.deepEqual(rows, [
    { role: 'activity', text: 'Ran tests\n└ 2 passed\n  1 skipped' },
    { role: 'assistant', text: '### 验证结果\n\n已完成。' },
    { role: 'activity', text: 'Ran another command' },
  ])
})

test('agy distinguishes a closed tool from an expanded output tree across terminal spacing changes', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rows = screenMessages(
    '● Ran 2 commands (ctrl+o to expand)\n  第一段回复\n\n● Ran tests (ctrl+o to collapse)\n\n  └ 测试日志\n\n  最终回复',
    'Antigravity',
  )
  assert.deepEqual(rows, [
    { role: 'activity', text: 'Ran 2 commands (ctrl+o to expand)' },
    { role: 'assistant', text: '第一段回复' },
    { role: 'activity', text: 'Ran tests (ctrl+o to collapse)\n\n└ 测试日志' },
    { role: 'assistant', text: '最终回复' },
  ])
})

test('Claude user and assistant bubbles omit the trailing composer and status line', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rule = '─'.repeat(40)
  const screen = [
    '❯\u00a0问题',
    '● 回答',
    rule,
    '❯\u00a0',
    rule,
    '  ⏵⏵ auto mode on (shift+tab to cycle)',
  ].join('\n')
  assert.deepEqual(screenMessages(screen, 'Claude Code'), [
    { role: 'user', text: '问题' },
    { role: 'assistant', text: '回答' },
  ])
})

test('web URLs linkify in terminal answers without swallowing punctuation or code', async () => {
  const { renderMarkdown } = await import('../public/chat.js')
  const html = renderMarkdown(
    '文档见https://example.org/a?q=1&b=2#结果，或者 [官网](https://example.org)。\n\n`https://example.org/code`\n\n~~~\nhttps://example.org/skip\n~~~\n[脚本](javascript:alert(1)) [本机](/etc/passwd)',
    true,
  )
  assert.equal((html.match(/<a /g) || []).length, 2)
  assert.match(html, /href="https:\/\/example.org\/a\?q=1&amp;b=2#%E7%BB%93%E6%9E%9C"/)
  assert.match(html, /<\/a>，或者/)
  assert.match(html, /<code>https:\/\/example.org\/code<\/code>/)
  assert.doesNotMatch(html, /href="(javascript|\/etc)/i)
})
test('only a granted Markdown image target becomes a same-origin preview link', async () => {
  const { renderMarkdown } = await import('../public/chat.js')
  const path = '/Users/u/Documents/Codex/2026-12-18/demo/outputs/手机 效果.png'
  const token = 'a'.repeat(48)
  const source = '[查看手机效果](<' + path + '>)'
  const html = renderMarkdown(source, false, { [encodeURI(path)]: token })
  assert.match(html, new RegExp('<a href="/shepherd/api/preview/' + token + '"[^>]*>查看手机效果</a>'))
  assert.match(html, /noopener noreferrer/)
  assert.doesNotMatch(html, /Users/)
  for (const links of [undefined, {}, { [encodeURI(path)]: 'javascript:alert(1)' }])
    assert.doesNotMatch(renderMarkdown(source, false, links), /<a /)
})

test('agy effort receipts are separate from messages and stay literal inside code', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const raw = '> /effort\n  ⎿  Effort set to xhigh'
  const rows = screenMessages('● 上文\n\n' + raw + '\n\n> 下一条', 'Antigravity')
  assert.deepEqual(rows, [
    { role: 'assistant', text: '上文' },
    { role: 'status', kind: 'effort', text: '思考强度 · 超高 (xhigh)' },
    { role: 'user', text: '下一条' },
  ])
  for (const line of [
    "Effort isn't adjustable for the current model.",
    "Effort isn't adjustable for Orchestrator (Neon).",
    'Exited /effort command',
  ]) {
    const result = screenMessages('> /effort\n  ⎿  ' + line, 'Antigravity')
    assert.equal(result.length, 1)
    assert.equal(result[0].kind, 'effort')
  }
  for (const other of [
    '● ```\n' + raw + '\n```',
    raw + ' extra',
    raw.replace('xhigh', 'custom'),
    raw.replace('/effort', '/model'),
  ])
    assert.ok(screenMessages(other, 'Antigravity').every((m) => m.kind !== 'effort'))
})

test('a document label replaces only complete Shepherd paths, including soft wraps', async () => {
  const { displayAttachments } = await import('../public/attachments.js')
  const file = '/tmp/state/herdr-core/default/files/t1/shepherd-0029d321-4ad2-42c3-8d7a-dcc27d73a139.md'
  assert.equal(displayAttachments('请看\n附件「测试.md」：' + file), '请看\n📎 测试.md')
  assert.equal(
    displayAttachments('附件「测试.md」：' + file.replace('herdr-core', 'herdr-\ncore')),
    '📎 测试.md',
  )
  for (const other of [
    file,
    '附件「test」：/work/report.md',
    '附件「demo」：' + file + ' 这是示例',
    '附件「test」：' + file.slice(0, -14),
  ])
    assert.equal(displayAttachments(other), other)
})

test('Claude Code splits thoughts and timestamps from both sides of a turn without rendering the CLI', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const { claudeScreen } = await import('./claude-screen.js')
  assert.deepEqual(screenMessages(claudeScreen.replaceAll('\n', '\r\n'), 'Claude Code'), [
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'Hello! What can I help you with today?' },
    { role: 'status', kind: 'worked', text: '耗时 3 秒 · 11:19' },
    { role: 'user', text: 'who are you?' },
    { role: 'status', kind: 'thought', text: '思考 3 秒' },
    {
      role: 'assistant',
      text: "I'm Claude Code, a coding agent that runs in your terminal.\n\nI can help you read and edit files, run tests, and debug issues.",
    },
    { role: 'status', kind: 'worked', text: '耗时 6 秒 · 17:37' },
  ])
})

test('Claude Code handles native macOS replies, image echoes, collapsed reads and effort hints', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rule = '─'.repeat(80)
  const rows = screenMessages(
    [
      '❯ [Image #1]请查看',
      '  附件「说明.md」：文件名',
      '  ⎿  [Image #1]',
      '',
      '  Read 1 file',
      '',
      '⏺ 这是结果。',
      '',
      '  - 第一项',
      '  - 第二项',
      '',
      '✻ Cooked for 1m 2s · done 12:04 AM',
      '',
      '◐ medium · /effort'.padStart(80),
      rule,
      '❯ 草稿',
      rule,
      '  Context ██░░░░░░░░ 20%',
      '  ⏵⏵ auto mode on (shift+tab to cycle)',
    ].join('\n'),
    'Claude Code',
  )
  assert.deepEqual(rows, [
    { role: 'user', text: '[Image #1]请查看\n附件「说明.md」：文件名' },
    { role: 'activity', text: 'Read 1 file' },
    { role: 'assistant', text: '这是结果。\n\n- 第一项\n- 第二项' },
    { role: 'status', kind: 'worked', text: '耗时 1 分 2 秒 · 00:04' },
  ])
})

test('Claude Code only interprets native status rows outside code, quoted prompts and output', async () => {
  const { screenMessages, renderMarkdown } = await import('../public/chat.js')
  const text = [
    '❯ Thought for 3s',
    '  Thought for 4s about it',
    '',
    '● Read the following example.',
    '',
    '  ~~~text',
    '  Thought for 3s',
    '✻ Sautéed for 6s · done 5:37 PM',
    '❯ keep this literal',
    '⏺ still code',
    '  ~~~',
    '',
    '  Worked for 2 years.',
    '  ✻ Worked for 3s · done 25:01',
    '  ✔ Update installed · restart to apply',
    '  /changelog for details',
  ].join('\n')
  const rows = screenMessages(text, 'Claude Code')
  assert.deepEqual(
    rows.map((m) => m.role),
    ['user', 'assistant'],
  )
  assert.equal(rows[0].text, 'Thought for 3s\nThought for 4s about it')
  const html = renderMarkdown(rows[1].text, true)
  assert.match(html, /<pre><code[^>]*>Thought for 3s[\s\S]+❯ keep this literal[\s\S]+⏺ still code/)
  assert.match(html, /done 25:01[\s\S]+Update installed[\s\S]+changelog/)
  for (const name of ['Codex', 'Antigravity']) {
    assert.ok(
      screenMessages('  Thought for 3s\n✻ Sautéed for 6s · done 5:37 PM', name).every(
        (m) => m.role !== 'status',
      ),
    )
  }
})

test('Claude Code keeps native tools apart from the answer, including during streaming', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const pending = [
    '❯ 检查目录',
    '',
    '  Reading doc.md',
    '  ⎿  doc.md',
    '',
    '✽ Orchestrating… (1s · ↓ 100 tokens)',
  ]
  assert.deepEqual(screenMessages(pending.join('\n'), 'Claude Code'), [
    { role: 'user', text: '检查目录' },
    { role: 'activity', text: 'Reading doc.md\n⎿  doc.md' },
  ])
  const rows = screenMessages(
    [
      '❯ 检查目录',
      '',
      '  Ran 1 shell command',
      '',
      '⏺ Bash(pwd)',
      '  ⎿  /tmp/demo',
      '',
      '● Ran the test successfully.',
      '  • 文件已确认',
      '',
      '✻ Cogitated for 2s · done 17:40',
    ].join('\n'),
    'Claude Code',
  )
  assert.deepEqual(rows, [
    { role: 'user', text: '检查目录' },
    { role: 'activity', text: 'Ran 1 shell command' },
    { role: 'activity', text: 'Bash(pwd)\n⎿  /tmp/demo' },
    { role: 'assistant', text: 'Ran the test successfully.\n- 文件已确认' },
    { role: 'status', kind: 'worked', text: '耗时 2 秒 · 17:40' },
  ])
})

test('Claude Code keeps the native mode notice accessible, and does not hide a clipped answer or multiline prompt', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const { claudeScreen } = await import('./claude-screen.js')
  const banner = claudeScreen.split('  Updated:')[0]
  const notice = [
    "▎ Auto mode is now Claude Code's default permission mode.",
    '▎ Auto mode lets Claude handle permission prompts automatically.',
    '▎ https://code.claude.com/docs/en/permission-modes',
  ].join('\n')
  const rows = screenMessages(
    banner + notice + '\n\n❯ 检查\n  Read 1 file\n\n⏺ Checking directory\n  ⎿  $ pwd\n\n⏺ 完成',
    'Claude Code',
  )
  assert.deepEqual(
    rows.map((m) => m.role),
    ['activity', 'user', 'activity', 'assistant'],
  )
  assert.match(rows[0].text, /自动模式说明[\s\S]+permission-modes/)
  assert.equal(rows[1].text, '检查\nRead 1 file')
  assert.equal(rows[2].text, 'Checking directory\n⎿  $ pwd')
  const clipped = '  上一轮正文\n  /changelog for details\n\n❯ 继续'
  assert.equal(screenMessages(clipped, 'Claude Code')[0].text, '上一轮正文\n/changelog for details')
})

test('busy CLI queues render as pending messages, separate from tools and editor hints', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const rule = '─'.repeat(80)
  const codex = [
    '• Working (2s • esc to interrupt)',
    '• Queued follow-up inputs',
    '  ↳ 检查文档',
    '  ↳ 查看测试',
    '    ⇧← edit last queued message',
    '› Ask Codex to do anything',
    '  gpt-5 medium',
  ]
  const agy = [
    '> /config',
    '  ⎿  Exited /config command',
    '⢿  Generating...',
    '▸ 检查文档',
    '▸ 查看测试',
    rule,
    '>',
    rule,
    '\uee9c Neon High │ work │ Working',
    'Context ░░░░░ 0%',
  ]
  for (const [agent, lines] of [
    ['Codex', codex],
    ['Antigravity', agy],
  ]) {
    const msgs = screenMessages(lines.join('\n'), agent)
    assert.deepEqual(
      msgs.filter((m) => m.kind === 'queued').map((m) => m.text),
      ['待处理 · 检查文档', '待处理 · 查看测试'],
    )
    assert.doesNotMatch(JSON.stringify(msgs), /config|Queued|edit last/)
  }
  const cc = screenMessages('❯ 检查文档\n  ⎿  Queued · ctrl+enter to send now', 'Claude Code')
  assert.deepEqual(cc, [
    { role: 'user', text: '检查文档' },
    { role: 'status', kind: 'queued', text: '已排队' },
  ])
  assert.equal(screenMessages('▸ 检查文档', 'Antigravity')[0].role, 'activity')
})

test('agy excludes the bottom CLI survey and its status bars, preserving the preceding answer and quoted examples', async () => {
  const { screenMessages } = await import('../public/chat.js')
  assert.deepEqual(screenMessages(survey, 'Antigravity'), [
    { role: 'user', text: '帮忙检查改动。' },
    { role: 'assistant', text: '已完成检查，请确认下一步。' },
  ])
  for (const sample of [
    survey + '\n> 查看刚才的评价',
    survey.replace('[0] Skip', '[0] Send'),
    survey.split('\n').slice(0, -2).join('\n'),
  ]) {
    assert.match(
      screenMessages(sample, 'Antigravity')
        .map((m) => m.text)
        .join('\n'),
      /CLI experience/,
    )
  }
  assert.match(
    screenMessages(survey, 'Codex')
      .map((m) => m.text)
      .join('\n'),
    /CLI experience/,
  )
})

test('a full Shepherd file reference ends the prompt across providers even without a send receipt or reply marker', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const { displayAttachments } = await import('../public/attachments.js')
  const { filePrompt, fileRef } = await import('./table-screens.js')
  for (const [agent, mark] of [
    ['Codex', '›'],
    ['Antigravity', '>'],
    ['Claude Code', '❯'],
  ]) {
    for (const ref of [' ' + fileRef, '\n  ' + fileRef.replace('herdr-core', 'herdr-\n  core')]) {
      const prompt = mark + ' ' + filePrompt + ref
      const parsed = screenMessages(
        ['之前的答案', prompt, '  这是回答', '  ### 标题', mark + ' 继续'].join('\n'),
        agent,
      )
      assert.deepEqual(
        parsed.map((m) => m.role),
        ['assistant', 'user', 'assistant', 'user'],
        agent,
      )
      assert.equal(displayAttachments(parsed[1].text), filePrompt + '\n📎 消息.txt')
      assert.equal(parsed[2].text, '这是回答\n### 标题')
    }
    const second = fileRef.replaceAll('消息.txt', '补充.txt').replace('01234567', '01234568')
    assert.equal(
      displayAttachments(filePrompt + ' ' + fileRef + ' ' + second),
      filePrompt + '\n📎 消息.txt\n📎 补充.txt',
    )
    const example = ['检查这段示例', '~~~text', fileRef, '~~~', '这还是我写的'].join('\n')
    const copied = screenMessages(mark + ' ' + example.replaceAll('\n', '\n  '), agent)
    assert.deepEqual(copied, [{ role: 'user', text: example }])
    assert.equal(displayAttachments(copied[0].text), example)
    const receipt = screenMessages(
      ['上一回合', mark + ' 请检查', '  ### 我自己的标题', '  这是回答'].join('\n'),
      agent,
      2,
      1,
    )
    assert.deepEqual(receipt.slice(-2), [
      { role: 'user', text: '请检查\n### 我自己的标题' },
      { role: 'assistant', text: '这是回答' },
    ])
    const question = mark + ' [Image #1]请读\n  ' + fileRef + '\n  ' + second
    const parsed = screenMessages([question, '  答案'].join('\n'), agent)
    assert.equal(displayAttachments(parsed[0].text), '[Image #1]请读\n📎 消息.txt\n📎 补充.txt')
    assert.equal(parsed[1].text, '答案')
    for (const literal of [fileRef.slice(0, -12), fileRef + ' 只是样例', '附件「普通」：/tmp/example.txt']) {
      const messages = screenMessages([mark + ' ' + literal, '  仍是问题'].join('\n'), agent)
      assert.equal(messages.length, 1)
      assert.equal(displayAttachments(messages[0].text), literal + '\n仍是问题')
    }
  }
})

test('new conversations omit native startup artwork and the Claude reset echo without dropping replies', async () => {
  const { screenMessages } = await import('../public/chat.js')
  const { claudeScreen } = await import('./claude-screen.js')
  const bar = '─'.repeat(100)
  const agy = [
    '      ▄▀▀▄        Antigravity CLI 1.6.1',
    '     ▀▀▀▀▀▀       example@example.org',
    '    ▀▀▀▀▀▀▀▀      ~/work',
    '   ▄▀▀    ▀▀▄',
    '  ▄▀▀      ▀▀▄',
  ]
  for (const [agent, header, footer, marker] of [
    ['Antigravity', agy, [bar, '>', bar, '\uee9c Neon High │ work │ Idle', 'Context ░░░░░░░░░░ 0%'], '>'],
    [
      'Codex',
      ['  >_ OpenAI Codex (v0.179.0)', '     /tmp/work', '', '        ⡟⣿⣤⣿⣿⣷', '        ⡟⣿⣤⣿⣿⣷'],
      ['› Ask Codex to do anything', '  gpt-5 default'],
      '›',
    ],
    [
      'Claude Code',
      [claudeScreen.split('❯ hello')[0], '❯ /clear', ''],
      [bar, '❯ ', bar, '  ? for shortcuts'],
      '❯',
    ],
  ]) {
    assert.deepEqual(screenMessages([...header, ...footer].join('\n'), agent), [], agent)
    assert.deepEqual(screenMessages([...header, marker + ' 你好', '● 新对话', ...footer].join('\n'), agent), [
      { role: 'user', text: '你好' },
      { role: 'assistant', text: '新对话' },
    ])
  }
  assert.match(
    screenMessages(['● 保留示例', ...agy].join('\n'), 'Antigravity')[0].text,
    /example@example.org/,
  )
  assert.equal(screenMessages('❯ /clear\n  还有正文', 'Claude Code')[0].text, '/clear\n还有正文')
})
