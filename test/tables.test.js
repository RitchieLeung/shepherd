import { test } from 'node:test'
import assert from 'node:assert/strict'
import { screenMessages, renderMarkdown } from '../public/chat.js'
import { codexScreen, agyScreen } from './table-screens.js'

const table = (html) =>
  [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) =>
    [...row.matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map(([, cell]) => cell),
  )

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
