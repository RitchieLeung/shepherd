import { test } from 'node:test'
import assert from 'node:assert/strict'
import { screenMessages, renderMarkdown } from '../public/chat.js'
import {
  codexScreen,
  agyScreen,
  pinnedTable,
  pinnedProse,
  filePrompt,
  fileRef,
  decoratedPrompt,
} from './table-screens.js'

const table = (html) =>
  [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) =>
    [...row.matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map(([, cell]) => cell),
  )

test('Codex keeps a one-row pinned question separate at EVERY scroll offset, including ordinary prose', () => {
  const [prompt, ...rows] = pinnedProse.split('\n')
  const editor = rows.splice(rows.findIndex((s) => s.startsWith('›')))
  const user = { role: 'user', text: prompt.slice(2) }
  for (let i = 0; i < rows.length; i++) {
    const tail = rows.slice(i)
    const screen = [prompt, ...tail, ...editor].join('\n')
    const messages = screenMessages(screen)
    assert.deepEqual(messages[0], user, 'viewport offset ' + i)
    if (!tail.some((l) => l.trim())) continue
    assert.deepEqual(
      messages.map((m) => m.role),
      ['user', 'assistant'],
    )
    assert.match(messages[1].text, /缓存上限和实际占用/)
  }
  const html = renderMarkdown(screenMessages(pinnedProse)[1].text, true)
  assert.match(html, /^<p>我核查了/)
  assert.equal((html.match(/<table>/g) || []).length, 2)
  assert.deepEqual(
    table(html).filter((r) => r[1]?.endsWith('MB')),
    [
      ['scripts/demo.mp4', '62 MB'],
      ['scripts/测试.mp4', '49 MB'],
    ],
  )
  assert.match(html, /<h3>3\. 默认缓存配置<\/h3>/)
  assert.match(html, /<li>先核对实际占用。<\/li>/)
  assert.doesNotMatch(html, /<pre>|━|─/)
})

test('a pinned Codex reply can start on prose, a list, or a code fence and survive a subsequent turn', () => {
  const editor = ['› Ask Codex to do anything', '  GPT-5 high · Context 39% used']
  for (const rows of [
    ['  普通段落，没有特殊标记。'],
    ['', '  • 列表第一项', '  • 第二项'],
    ['  ~~~text', '  › 这不是提问', '• 示例', '  ~~~'],
    ['  跨行的回', '  复内容。', '', '  再一个段落。'],
  ]) {
    for (const suffix of [
      [],
      ['  Worked for 3s • 10:00 AM'],
      ['• Working (3s • esc to interrupt)', '  └ Tip: hidden'],
      ['› 追问', '  第二行问题', '', '• 这是新的回答'],
    ]) {
      const parsed = screenMessages(['› 第一行 第二行…', ...rows, ...suffix, ...editor].join('\r\n'))
      assert.deepEqual(parsed[0], { role: 'user', text: '第一行 第二行…' })
      assert.equal(parsed[1].role, 'assistant')
      assert.doesNotMatch(parsed[1].text, /Working|hidden|Worked for/)
      if (suffix[0]?.startsWith('›'))
        assert.deepEqual(parsed.slice(-2), [
          { role: 'user', text: '追问\n第二行问题' },
          { role: 'assistant', text: '这是新的回答' },
        ])
    }
  }
})

test('full Codex prompts, pasted headings, and ambiguous history fragments keep their continuations', () => {
  const prompt = ['› 请检查下面的内容', '  ### 用户自己的标题', '', '  第二段']
  const editor = ['› Ask Codex to do anything', '  GPT-5 high · Context 39% used']
  for (const screen of [
    prompt,
    [...prompt, '', '• 这是答案', ...editor],
    [...prompt, '', '▸ Worked for 3s • 10:00 AM', '', '• 这是答案', ...editor],
    ['', ...prompt, ...editor],
    ['• 更早的回答', '', ...prompt, ...editor],
  ]) {
    const user = screenMessages(screen.join('\n')).find((m) => m.role === 'user')
    assert.equal(user.text, '请检查下面的内容\n### 用户自己的标题\n\n第二段')
  }
})

test('a pinned Codex question ends before a clipped reply starting on a table header, rule or row', () => {
  const [question, ...lines] = pinnedTable.split('\n')
  for (const offset of [0, 1, 2, 3]) {
    const messages = screenMessages([question, ...lines.slice(offset)].join('\n'))
    assert.deepEqual(messages[0], { role: 'user', text: '现在这几个功能可以交给大家试用了吗？' })
    assert.equal(messages.length, 2)
    assert.equal(messages[1].role, 'assistant')
    const html = renderMarkdown(messages[1].text, true)
    if (!offset) assert.deepEqual(table(html)[0], ['核心能力', '完成度'])
    assert.deepEqual(table(html).slice(-2), [
      ['工作状态、未读、待办', '✅'],
      ['独立部署并远程控制', '🟡 需要配置'],
    ])
    assert.doesNotMatch(html, /<pre>|━|─/)
    assert.match(html, /<\/table>\s*<h3>接下来的安排<\/h3>/)
    assert.match(html, /<li>先检查移动端的消息显示。<\/li>/)
  }
})

test('Codex keeps a pasted table inside a prompt when the reply marker or code fence is visible', () => {
  const [prompt, ...lines] = pinnedTable.split('\n')
  const grid = lines.slice(0, 7)
  for (const input of [
    [...grid, '', '• 正式回答'],
    ['  ~~~', ...grid, '  ~~~'],
  ]) {
    const messages = screenMessages([prompt, ...input].join('\n'))
    assert.equal(messages[0].role, 'user')
    assert.match(messages[0].text, /独立部署并远程控制/)
    if (input.at(-1).startsWith('•')) assert.deepEqual(messages[1], { role: 'assistant', text: '正式回答' })
  }
})

test('Codex puts the wrapped final character in the second column and ends before following prose', () => {
  const [answer] = screenMessages(codexScreen, 'Codex')
  const html = renderMarkdown(answer.text, true)
  const rows = table(html)
  assert.equal(rows.length, 3)
  assert.equal(rows[2][1], '退出或换号后，已打开的遥测页面未销毁，新账号可能看到旧账号的数据')
  assert.equal(rows[2][2], '🔴 代码确认，待实机验证')
  assert.doesNotMatch(html, /<pre>|━|─/)
  assert.match(html, /<\/table>\s*<p>下一步/)
})

test('Codex maps sparse continuations to fixed columns, including emoji and a literal pipe', () => {
  const html = renderMarkdown(
    [
      ' ID        描述            状态',
      '━━━━━━━━  ━━━━━━━━━━━━━━  ━━━━━━━━━━━━',
      ' A         🟢 通过 | ok    第一行',
      '           说明            第二行',
      '────────  ──────────────  ────────────',
      ' B         测试            正常',
      '后续段落不在表里。',
    ].join('\n'),
    true,
  )
  assert.deepEqual(table(html), [
    ['ID', '描述', '状态'],
    ['A', '🟢 通过 | ok说明', '第一行第二行'],
    ['B', '测试', '正常'],
  ])
  assert.match(html, /<\/table>\s*<p>后续段落/)
})

test('agy joins multiline cells and restarts rows even without an internal horizontal line', () => {
  const [answer] = screenMessages(agyScreen, 'Antigravity')
  const html = renderMarkdown(answer.text, true)
  assert.deepEqual(table(html), [
    ['问题', '诊断结论', '修改建议'],
    [
      '单素材分析卡顿（图片加载耗时过长）',
      '已确认两个原因：1. 大量事件逐条写入磁盘造成额外开销；2. 每次请求都要重新建立数据库连接，等待时间过长。高峰时段尤为明显。',
      '1. 将多个事件按批次写入，避免在主线程中等待磁盘。2. 为每个服务配置连接池。',
    ],
    [
      '视频生成缓慢',
      '依次处理多个片段，上传期间主线程等待。',
      '允许多个片段并发处理，同时限制并发数，避免占满带宽。',
    ],
  ])
  assert.doesNotMatch(html, /│|─|┼|<pre>/)
  assert.match(html, /<\/table>\s*<p>修改范围见下文/)
})

test('agy keeps ordinary short rows separate and respects explicit separators and blank cells', () => {
  const html = renderMarkdown(
    [
      ' 文件  │ 状态     │ 备注',
      '───────┼──────────┼──────────',
      ' a.md  │ 成功     │ A | B',
      ' b.md  │ 失败     │',
      '───────┼──────────┼──────────',
      ' c.md  │          │ 见日志',
      '       │          │ 及附件',
      '',
      '链接 https://example.org',
    ].join('\n'),
    true,
  )
  assert.deepEqual(table(html), [
    ['文件', '状态', '备注'],
    ['a.md', '成功', 'A | B'],
    ['b.md', '失败', ''],
    ['c.md', '', '见日志及附件'],
  ])
  assert.match(html, /href="https:\/\/example.org/)
})

test('terminal table detection leaves fenced examples, incomplete layouts, and original Markdown alone', () => {
  const code = ['~~~text', ' A     B', '━━━━  ━━━━', ' 1     2', ' X │ Y', '───┼───', ' x │ y', '~~~'].join(
    '\n',
  )
  const html = renderMarkdown(code, true)
  assert.doesNotMatch(html, /<table>/)
  assert.match(html, /━━━━  ━━━━/)
  assert.match(html, /───┼───/)
  assert.doesNotMatch(renderMarkdown(agyScreen), /<table>/)
  assert.doesNotMatch(renderMarkdown('A │ B\n───┼───\n没有单元格', true), /<table>/)
  const gfm = '| x | y |\n|---|---|\n| a | b |'
  assert.equal(renderMarkdown(gfm, true), renderMarkdown(gfm))
})

test('agy rejoins hard-wrapped file references and keeps word boundaries in English', () => {
  const html = renderMarkdown(
    [
      '位置         │ 说明',
      '─────────────┼─────────────────',
      ' server.py:4 │ Update service',
      ' 12-486      │ configuration',
      '             │ generation.pre',
      '             │ pare',
    ].join('\n'),
    true,
  )
  assert.deepEqual(table(html), [
    ['位置', '说明'],
    ['server.py:412-486', 'Update service configuration generation.prepare'],
  ])
})

test('short agy table rows are independent even when all columns are full', () => {
  const html = renderMarkdown(' 项目 │ 状态\n──────┼──────\n 网页 │ 完成\n 桌面 │ 完成', true)
  assert.deepEqual(table(html), [
    ['项目', '状态'],
    ['网页', '完成'],
    ['桌面', '完成'],
  ])
})

test('Codex scroll decoration before the pinned prompt does not turn a clipped reply into user text', () => {
  for (const prompt of [filePrompt + ' ' + fileRef, '这次检查的结果如何？']) {
    for (const extra of ['', '› 继续\n\n• 第二轮回复。\n']) {
      const screen = decoratedPrompt
        .replace(filePrompt + ' ' + fileRef, prompt)
        .replace('• Working', extra + '• Working')
      const messages = screenMessages(screen)
      assert.deepEqual(messages[0], { role: 'user', text: prompt })
      assert.equal(messages[1].role, 'assistant')
      const html = renderMarkdown(messages[1].text, true)
      assert.match(html, /<table>/)
      assert.match(html, /<h3>接下来的安排<\/h3>/)
      if (extra) assert.equal(messages.at(-2).text, '继续')
    }
  }
  assert.equal(screenMessages('• 文中的符号\n  ‹\n  仍是正文')[0].text, '文中的符号\n‹\n仍是正文')
})
