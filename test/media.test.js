import test from 'node:test'
import assert from 'node:assert/strict'
import * as media from '../src/herdr-media.js'
const footer = '  GPT-6.3-Astra medium · ~/code · never · Context 40% used'
const hint = '  ← for agents · ? for shortcuts'
const blank = '› Ask Codex to do anything'
test('the entire native input up to the actual model footer must match', () => {
  const original = blank + '\n\n' + footer + '\n' + hint
  assert.equal(media.emptyComposer(original), true)
  for (const line of ['another draft', '  unseen line', 'another\n  line', '  gpt-5 default']) {
    assert.equal(media.emptyComposer(blank + '\n' + line + '\n' + footer), false)
  }
  const check = (s) => media.matchesComposer(original, '› ' + s + '\n\n' + footer, '[Image #1] 说明')
  assert.equal(check('[Image #1] 说明'), true)
  const warning = '                       ⚠ 1 warning · f2 to view'
  assert.ok(
    media.matchesComposer(original + warning, '› [Image #1]\n\n' + footer + '\n' + warning, '[Image #1]'),
  )
  assert.equal(check('[Image #1] \n  说明'), true)
  assert.equal(check('[Image #1] 说明\n  another draft'), false)
  assert.equal(check('[Image #1] 说明\n  gpt-5 default'), false)
  assert.equal(media.matchesComposer(original, '› [Image #1] 说明', '[Image #1] 说明'), false)
})
test('6 MiB limit is based on bytes and excludes the URL prefix', () => {
  const png = Buffer.alloc(6 * 1024 * 1024)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png)
  const url = (b) => 'data:image/png;base64,' + b.toString('base64')
  assert.equal(media.imageFiles([url(png)])[0].bytes, png.length)
  assert.throws(() => media.imageFiles([url(Buffer.concat([png, Buffer.alloc(1)]))]))
})
test('Antigravity checks the full echoed message, both input rules and the original session footer', () => {
  const rule = '─'.repeat(70)
  const screen = (draft, model = 'model') =>
    [rule, draft, rule, '\uee9c ' + model + ' │ work', 'Context █░░░░░░░░░ 10%'].join('\n')
  const original = screen('>')
  const check = (draft, model) =>
    media.matchesAgyComposer(original, screen(draft, model), '请检查\n下一行', 70)
  assert.equal(check('> 请检查\n  下一行'), true)
  assert.equal(check('> 请检查\n  下一行\n  额外内容'), false)
  assert.equal(check('> 请检查\n  下一行', 'other'), false)
  assert.equal(check('> 请检查'), false)
  assert.equal(check('> 请检查\n> 下一行'), false)
  assert.equal(
    media.emptyAgyComposer(screen('> Plan mode: research & plan only (shift+tab to cycle)'), 70),
    true,
  )
  assert.equal(media.emptyAgyComposer(screen('> Plan mode: 未发的正文'), 70), false)
})
test('agy native media must have the exact count, a matching footer and a clean starting composer', () => {
  const rule = '─'.repeat(90)
  const placeholder = 'Auto mode: edits & safe commands auto-approved (shift+tab to cycle)'
  const paint = (n, body = placeholder) =>
    [
      n
        ? '  ▸ 📎 ' +
          n +
          ' media attached' +
          (n === 1 ? ' (file, 68 B, image/png)' : '') +
          '  (ctrl+o to expand)'
        : 'previous chat',
      rule,
      '> ' + body,
      rule,
      '\uee9c 4 Neon Med | Auto │ work',
      'Context ░░░░░░░░░░ 0%',
    ].join('\n')
  const initial = paint(0)
  assert.ok(media.emptyAgyComposer(initial, 90))
  assert.equal(media.emptyAgyComposer(paint(1), 90), false)
  assert.ok(media.matchesAgyComposer(initial, paint(1), '', 90, 1))
  assert.ok(media.matchesAgyComposer(initial, paint(2, '看图'), '看图', 90, 2))
  for (const s of [paint(0, '看图'), paint(1, '看图'), paint(3, '看图'), paint(2, '看图!')])
    assert.equal(media.matchesAgyComposer(initial, s, '看图', 90, 2), false)
  assert.equal(
    media.matchesAgyComposer(initial, paint(1).replace('image/png', 'video/mov'), '', 90, 1),
    false,
  )
  assert.equal(media.matchesAgyComposer(initial, paint(1).replace('1 media', '10 media'), '', 90, 1), false)
  assert.equal(media.matchesAgyComposer(initial, paint(1, '看图'), '看图', 90), false)
})
test('Codex decorative animation around an empty prompt does not invalidate its revision or hide text', () => {
  const animated = (dot, extra = '') =>
    [
      '• Model changed to gpt-6.3-astra medium for this session only',
      '',
      dot + '    ' + dot,
      '›' + dot + 'Ask Codex to do anything   ' + dot + extra,
      ' ' + dot + '    ' + dot,
      footer,
      hint,
    ].join('\n')
  const first = media.stableScreen(animated('⠁'), 'Codex')
  assert.ok(media.emptyComposer(first))
  assert.equal(first, media.stableScreen(animated('⢀'), 'Codex'))
  assert.ok(!media.emptyComposer(media.stableScreen(animated('⠁', '文字'), 'Codex')))
  assert.equal(media.stableScreen(animated('⠁'), 'Antigravity'), animated('⠁'))
  assert.equal(media.stableScreen('› ⠁\n' + footer, 'Codex'), '› ⠁\n' + footer)
})
test('agy will not send over an expanded attachment already present in the original terminal', () => {
  const rule = '─'.repeat(100)
  const base = [
    '  ▾ 📎 1 Media(s) attached',
    '    1. file · 68 B · image/png',
    '  (ctrl+o to collapse)',
    rule,
    '>',
    rule,
    '\uee9c Neon Med │ work',
    'Context ██░░░░░░░░ 20%',
  ].join('\n')
  assert.equal(media.emptyAgyComposer(base, 100), false)
})
test('a command is never accepted if another operator changed whitespace', () => {
  const original = blank + '\n' + footer
  for (const sample of ['/mo del', '/mo\n  del', ' /model'])
    assert.equal(media.matchesComposer(original, '› ' + sample + '\n' + footer, '/model'), false)
  assert.ok(media.matchesComposer(original, '› /model\n\n' + footer, '/model'))
})
test('an expanded long list of existing agy attachments blocks new input', () => {
  const rule = '─'.repeat(100)
  const screen = [
    '  ▾ 📎 8 Media(s) attached',
    ...Array.from({ length: 8 }, (_, i) => '    ' + (i + 1) + '. file · 68 B · image/png'),
    rule,
    '>',
    rule,
    '\uee9c Neon Med │ work',
    'Context ██░░░░░░░░ 20%',
  ].join('\n')
  assert.equal(media.emptyAgyComposer(screen, 100), false)
})
test('changing Codex status hints leave the original model, context, and exact command bound', () => {
  const before = [blank, footer, hint].join('\n')
  const current = [
    '› /model  choose what model and reasoning effort to use',
    '',
    '› /model',
    '',
    footer,
    '  New activity · Earlier messages available. esc latest',
  ].join('\n')
  assert.equal(media.matchesComposer(before, current, '/model'), true)
  assert.equal(media.matchesComposer(before, current.replace('medium', 'high'), '/model'), false)
  assert.equal(media.matchesComposer(before, current + '\nextra', '/model'), false)
})
test('agy command suggestions match the entire fixed editor and selected option', () => {
  const rule = '─'.repeat(100),
    foot = '\uee9c Neon Med │ work\nContext ██░░░░░░░░ 20%'
  const original = [rule, '>', rule, foot].join('\n')
  const typed = [
    rule,
    '> /usage',
    rule,
    '> /usage  View model quota usage',
    '',
    '  ↑/↓ Navigate · enter Select · tab Complete',
    foot,
  ].join('\n')
  assert.ok(media.matchesAgyCommand(original, typed, '/usage', 100))
  for (const other of [
    typed.replace('> /usage\n', '> /usage more\n'),
    typed.replace('> /usage  ', '  /usage  '),
    typed.replace('Neon', 'Carbon'),
    typed.replace('> /usage  ', '> /help  '),
    typed.replace('> /usage\n', '> /us\n  age\n'),
  ])
    assert.equal(media.matchesAgyCommand(original, other, '/usage', 100), false)
})

test('Claude requires its empty prompt between full-width dividers and matching pasted content', () => {
  const rule = '─'.repeat(80)
  const screen = (input, footer = '  ⏵⏵ auto mode on (shift+tab to cycle)') =>
    [rule, '❯\u00a0' + input, rule, footer].join('\n')
  const original = screen(
    '',
    '  model | project\n  ░░░ 20%\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents',
  )
  assert.equal(media.emptyClaudeComposer(original, 80), true)
  assert.equal(media.emptyClaudeComposer(screen('', '  ? for shortcuts'), 80), true)
  for (const s of [
    screen('msg'),
    screen('\n  msg'),
    screen('', '  Enter to confirm'),
    screen('', '  ? for shortcuts\n  Enter to confirm'),
    screen('', ''),
    screen('', '  text'),
    screen('').slice(1),
  ])
    assert.equal(media.emptyClaudeComposer(s, 80), false)
  const echo = (draft) =>
    media.matchesClaudeComposer(
      original,
      screen(draft, '  model | project\n  ░░░ 20%\n  ⏵⏵ auto mode on (shift+tab to cycle)'),
      '请检查\n下一行',
      80,
    )
  assert.equal(echo('请检查\n  下一行'), true)
  assert.equal(echo('请检查\n  下一行\n  别的草稿'), false)
  assert.equal(echo('[Pasted text #1]'), false)
  assert.equal(media.matchesClaudeComposer(original, screen('请检查'), '请检查', 80), false)
})

test('Claude authorization mode is pinned through paste, including changes to keyboard help', () => {
  const rule = '─'.repeat(40)
  const screen = (text, mode) =>
    [rule, '❯\u00a0' + text, rule, '  ' + mode + ' (shift+tab to cycle)'].join('\n')
  const plan = screen('', '⏸ plan mode on')
  assert.equal(media.matchesClaudeComposer(plan, screen('go', '⏵⏵ auto mode on'), 'go', 40), false)
  assert.equal(media.emptyClaudeComposer(screen('', 'Enter to confirm'), 40), false)
  assert.equal(media.matchesClaudeComposer(plan, screen('go', '⏸ plan mode on'), 'go', 40), true)
})

test('compact verifies agy and Claude selected commands before Enter', () => {
  const bar = '─'.repeat(100)
  const foot = '\uee9c Neon Med │ work\nContext ██░░░░░░░░ 20%'
  const original = [bar, '>', bar, foot].join('\n')
  const suggestion =
    '> /compact  Compact the conversation now (summarize history to free up the context window).'
  const agy = [
    bar,
    '> /compact',
    bar,
    suggestion,
    '',
    '  ↑/↓ Navigate · enter Select · tab Complete',
    foot,
  ].join('\n')
  assert.ok(media.matchesAgyCommand(original, agy, '/compact', 100))
  assert.ok(!media.matchesAgyCommand(original, agy.replace(suggestion, '   No matches'), '/compact', 100))
  const claude = (value) =>
    [bar, '❯\u00a0' + value, bar, '  Context █░░░ 20%', '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n')
  const menu = [
    '  ❯ /compact      Free up context by summarizing the conversation so far',
    '    /autocompact  Set how full the context gets before auto-summarizing',
    claude('/compact'),
  ].join('\n')
  const check = (next) => media.matchesClaudeComposer(claude(''), next, '/compact', 100)
  assert.ok(check(menu))
  assert.ok(!check(menu.replace('❯ /compact', '  /compact').replace('  /autocompact', '❯ /autocompact')))
  assert.ok(!check(claude('/compact')))
  assert.ok(!check(menu.replace('20%', '30%')))
})

test('agy /effort requires the exact highlighted native command, even with similar skill suggestions', () => {
  const rule = '─'.repeat(100)
  const footer = '\uee9c Neon High | Pro | Auto │ work\nContext ██░░░░░░░░ 20%'
  const original = [rule, '>', rule, footer].join('\n')
  const typed = [
    rule,
    '> /effort',
    rule,
    '> /effort         Set the reasoning effort',
    '  /other   Another suggestion',
    '',
    '  ↑/↓ Navigate · enter Select · tab Complete',
    footer,
  ].join('\n')
  assert.ok(media.matchesAgyCommand(original, typed, '/effort', 100))
  for (const other of [
    typed.replace('> /effort\n', '> /effort high\n'),
    typed.replace('> /effort   ', '  /effort   '),
    typed.replace('reasoning effort', 'default model'),
    typed.replace('Neon', 'Carbon'),
  ])
    assert.equal(media.matchesAgyCommand(original, other, '/effort', 100), false)
})

test('document uploads use server-generated paths, keep visible names and share attachment limits', async () => {
  const doc = { name: '会议 01.md', data: Buffer.from('# Hello').toString('base64') }
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const batch = media.attachmentFiles([png], [doc])
  assert.equal(batch.length, 2)
  assert.match(batch[1].name, /^shepherd-[a-f0-9-]+\.md$/)
  assert.equal(batch[1].bytes, 7)
  const receive = async (method, { name, data, terminal }) => {
    assert.equal(method, 'terminal.put')
    assert.equal(terminal, 'remote/t2')
    return { bytes: Buffer.from(data, 'base64').length, path: '/tmp/files/t2/' + name }
  }
  const result = await media.putAttachments(receive, 'remote/t2', batch, '请看')
  assert.deepEqual(result.paths, ['/tmp/files/t2/' + batch[0].name])
  assert.equal(result.text, '请看\n附件「会议 01.md」：/tmp/files/t2/' + batch[1].name)
  await assert.rejects(
    media.putAttachments(async () => ({ bytes: 7, path: '/etc/file' }), 't2', [batch[1]], ''),
  )
  for (const files of [
    [doc, doc, doc],
    {},
    [null],
    [{ ...doc, data: 'bad' }],
    [{ ...doc, data: Buffer.alloc(6 * 1024 * 1024).toString('base64') }],
    ...['../../test.txt', '\n/run.md', 'x.png', 'image.svg', '/tmp/a.pdf', 'x\u0000.md'].map((name) => [
      { ...doc, name },
    ]),
  ])
    assert.throws(() => media.attachmentFiles([png], files))
})

test('busy Codex echo tolerates the queue hint and a changing context meter only during generation', () => {
  const before = [blank, footer, hint].join('\n')
  const after = ['› 继续检查', footer.replace('40%', '41%'), '  tab to queue message'].join('\n')
  assert.ok(media.matchesComposer(before, after, '继续检查', true))
  assert.ok(!media.matchesComposer(before, after, '继续检查'))
  assert.ok(!media.matchesComposer(before, after.replace('medium', 'high'), '继续检查', true))
  assert.ok(!media.matchesComposer(before, after.replace('继续', '别'), '继续检查', true))
})
test('busy Claude distinguishes queue placeholders and interrupt hints from drafts and dialogs', () => {
  const rule = '─'.repeat(90)
  const screen = (input, help) => [rule, '❯\u00a0' + input, rule, '  ⏸ manual mode on' + help].join('\n')
  const empty = screen('', ' · esc to interrupt · ← for agents')
  const placeholder = empty.replace('❯\u00a0', '❯\u00a0Press up to edit queued messages')
  const queued = '❯ 先检查\n  ⎿  Queued · ctrl+enter to send now\n' + placeholder
  assert.ok(media.emptyClaudeComposer(empty, 90, true))
  assert.ok(!media.emptyClaudeComposer(empty, 90))
  assert.ok(!media.emptyClaudeComposer(placeholder, 90, true))
  assert.ok(media.emptyClaudeComposer(queued, 90, true))
  assert.ok(media.matchesClaudeComposer(queued, screen('补充说明', ''), '补充说明', 90, true))
  assert.ok(!media.emptyClaudeComposer(empty.replace('interrupt', 'confirm'), 90, true))
  assert.ok(!media.emptyClaudeComposer(empty.replace('❯', '❯ 草稿'), 90, true))
})
test('native queue and steer map to opposite keys, including the two agy preferences', () => {
  const keys = (agent, mode) => ['queue', 'steer'].map((delivery) => media.deliveryKey(agent, delivery, mode))
  assert.deepEqual(keys('Codex'), ['\t', '\r'])
  assert.deepEqual(keys('Claude Code'), ['\r', '\x1b[13;5u'])
  assert.deepEqual(keys('Antigravity', 'Queue'), ['\r', '\x1bm'])
  assert.deepEqual(keys('Antigravity', 'Send Immediately'), ['\x1bm', '\r'])
  assert.throws(() => keys('Antigravity'))
  assert.throws(() => media.deliveryKey('Codex', 'force'))
})
test('agy queue setting must come from the active panel with an empty search and matching footer', () => {
  const rule = '─'.repeat(124)
  const footer = ['\uee9c Neon High │ work │ Working', 'Context █░░░░░░░░░ 10%']
  const original = [rule, '>', rule, ...footer].join('\n')
  const panel = [
    rule,
    '>',
    rule,
    'Settings',
    '',
    '  Search:',
    '  ─────',
    '> Agent Mode    default',
    '  Queued Messages    Queue',
    'Keyboard: ↑/↓ Navigate  ←/→ Change  enter Select  esc Clear Search/Exit',
    '',
    ...footer,
  ].join('\n')
  const read = (text) => media.agySettings(text, original, 124)
  assert.equal(read(panel)?.mode, 'Queue')
  assert.equal(read(panel.replace('    Queue\n', '    Send Immediately\n'))?.mode, 'Send Immediately')
  assert.equal(read(panel.replace('  Search:', '  Search: other')), undefined)
  assert.equal(read(panel.replace('Neon', 'Other')), undefined)
  assert.equal(read(panel.replace('Keyboard:', 'Other:')), undefined)
  assert.equal(read(panel.replace('    Queue\n', '    other\n'))?.mode, undefined)
})

test('queue actions are scoped to live native receipts adjacent to an empty prompt', () => {
  const rule = '─'.repeat(100)
  const read = (agent, lines) =>
    media.pendingInputs(lines.join('\n'), { agent, cols: 100, agent_status: 'working' })
  const cx = [
    '• Queued follow-up inputs',
    '  ↳ 第一条',
    '  ↳ 第二条',
    '    ⇧← edit last queued message',
    '',
    blank,
    footer,
    hint,
  ]
  assert.deepEqual(read('Codex', cx), ['第一条', '第二条'])
  assert.equal(read('Codex', cx.slice(1)), undefined)
  assert.equal(read('Codex', [...cx, '• 新回答', blank, footer, hint]), undefined)
  assert.equal(
    read(
      'Codex',
      cx.map((l) => (l === blank ? '› draft' : l)),
    ),
    undefined,
  )
  const cc = [
    '❯ hello',
    '  ⎿  Queued · ctrl+enter to send now',
    '✳ Working…',
    rule,
    '❯\u00a0Press up to edit queued messages',
    rule,
    '  ⏸ manual mode on · esc to interrupt',
  ]
  assert.deepEqual(read('Claude Code', cc), ['hello'])
  assert.equal(
    read(
      'Claude Code',
      cc.filter((l) => !l.includes('Queued')),
    ),
    undefined,
  )
  assert.equal(
    read(
      'Claude Code',
      cc.map((l) => (l.includes('Press up') ? '❯\u00a0' : l)),
    ),
    undefined,
  )
  const agy = [
    '⣯  Generating...',
    '▸ 排队中',
    rule,
    '>',
    rule,
    '\uee9c Neon High │ work │ Working',
    'Context █░░░░░░░░░ 10%',
  ]
  assert.deepEqual(read('Antigravity', agy), ['排队中'])
  for (const line of [
    '▸ Ran tests (ctrl+o to expand)',
    '▸ 📎 1 media attached',
    '普通回复',
    '▸ /compact',
    '▸ !echo test',
  ]) {
    assert.equal(
      read(
        'Antigravity',
        agy.map((l) => (l === '▸ 排队中' ? line : l)),
      ),
      undefined,
    )
  }
  assert.equal(
    read(
      'Antigravity',
      agy.map((l) => l.replace('Working', 'Idle')),
    ),
    undefined,
  )
})

test('long pastes stay inline without losing a newline, indentation or a surrogate pair', () => {
  const json = JSON.stringify(
    Object.fromEntries(Array.from({ length: 25 }, (_, i) => ['field' + i, 'value'])),
    null,
    2,
  )
  const text = json + '\n\n' + 'a'.repeat(767) + '😀中文'.repeat(250)
  for (const agent of ['Antigravity', 'Claude Code', 'Codex']) {
    const row = { agent, cols: 235, rows: 52 }
    const parts = media.pasteBatches(text, row).flat()
    assert.ok(parts.length > 1)
    assert.equal(parts.join(''), text)
    for (const part of parts) {
      assert.ok(part.isWellFormed() && part.length <= 768)
      assert.ok(part.split('\n').length <= (agent === 'Claude Code' ? 3 : 8))
      assert.ok(!part.endsWith('\n'))
    }
    assert.deepEqual(media.pasteBatches('/compact', row), [['/compact']])
    assert.throws(() => media.pasteBatches('x\n'.repeat(64) + 'end', row), { status: 422 })
    assert.throws(() => media.pasteBatches('字'.repeat(3000), { ...row, cols: 80, rows: 24 }), {
      status: 422,
    })
  }
})

test('a folded label or a missing newline is not proof of an intact paste', () => {
  const rule = '─'.repeat(90)
  const agy = (s) => [rule, '> ' + s, rule, '\uee9c Neon Med │ work', 'Context ██░░░░░░░░ 20%'].join('\n')
  const cc = (s) => [rule, '❯\u00a0' + s, rule, '  ? for shortcuts'].join('\n')
  const codex = (s) => ['› ' + s, '', footer, hint].join('\n')
  const text = '第一行\n第二行\n第三行'
  for (const verify of [
    (s) => media.matchesAgyComposer(agy(''), agy(s), text, 90),
    (s) => media.matchesClaudeComposer(cc(''), cc(s), text, 90),
    (s) => media.matchesComposer(codex('Ask Codex to do anything'), codex(s), text),
  ]) {
    assert.ok(verify('第一行\n  第二行\n  第三行'))
    for (const bad of ['第一行第二行\n  第三行', '[Pasted text #1 +3 lines]', '第一行\n  第二行\n  第三行!'])
      assert.equal(verify(bad), false)
  }
})

test('scrolling editors require previously verified rows and matching overlap for this paste', () => {
  const rule = '─'.repeat(90)
  const lines = Array.from({ length: 27 }, (_, i) => '第' + i + '行')
  const agy = (items, hidden = 0) =>
    [
      rule,
      ...(hidden ? ['> ↑ ' + hidden + ' more lines'] : []),
      ...items.map((s, i) => (hidden || i ? '  ' : '> ') + s),
      rule,
      '\uee9c Neon Med │ work',
      'Context ██░░░░░░░░ 20%',
    ].join('\n')
  const cc = (items, hidden = 0) =>
    [
      hidden ? ('─── ↑ ' + hidden + ' more ').padEnd(90, '─') : rule,
      ...items.map((s, i) => (hidden || i ? '  ' : '❯\u00a0') + s),
      rule,
      '  ? for shortcuts',
    ].join('\n')
  for (const [screen, match, n] of [
    [agy, media.matchesAgyComposer, 1],
    [cc, media.matchesClaudeComposer, 6],
  ]) {
    const before = screen([''])
    const verify = (input, parts, proof) =>
      match(before, input, parts.join('\n'), 90, screen === cc ? false : 0, proof)
    const proof = {}
    const last = screen(lines.slice(n), n)
    assert.equal(verify(last, lines, proof), false)
    const prefix = lines.slice(0, 15)
    assert.equal(verify(screen(prefix), prefix, proof), true)
    assert.equal(verify(last.replace('第9行', '改动'), lines, proof), false)
    assert.equal(verify(screen(lines.slice(15), 15), lines, proof), false)
    assert.equal(verify(last, lines, proof), true)
    assert.equal(verify(last, lines, {}), false)
  }
})

test('plain replies tolerate a changing usage meter but retain model, access and input checks', () => {
  const msg = '已经执行了大半，只重试还没完成的部分'
  const before = [blank, '', footer, hint].join('\n')
  const after = ['› ' + msg, '', footer.replace('40%', '41%')].join('\n')
  assert.ok(media.matchesComposer(before, after, msg))
  for (const bad of [
    after.replace('never', 'on-request'),
    after.replace('medium', 'high'),
    after.replace('code', 'demo'),
    after.replace('只', ''),
    after + '\n  Enter to confirm',
  ]) {
    assert.equal(media.matchesComposer(before, bad, msg), false)
  }
  const rule = '─'.repeat(80)
  const cc = (s, n) =>
    [rule, '❯\u00a0' + s, rule, '  Context ████░░░░░░ ' + n + '%', '  ? for shortcuts'].join('\n')
  assert.ok(media.matchesClaudeComposer(cc('', 40), cc(msg, 41), msg, 80))
  const agy = (s, n) =>
    [rule, '> ' + s, rule, '\uee9c Neon Med │ work', 'Context █░░░░░░░░░ ' + n + '%'].join('\n')
  assert.ok(media.matchesAgyComposer(agy('', 40), agy(msg, 41), msg, 80))
})

test('reset requires the selected built-in and the exact editor, not a similarly named command', () => {
  const rule = '─'.repeat(100)
  const agy = [rule, '>', rule, '\uee9c model │ work', 'Context █░░░░░░░░░ 10%'].join('\n')
  const after = agy
    .replace('>', '> /clear')
    .replace(
      '\uee9c',
      '> /clear  Clear conversation and start a new one\n\n  ↑/↓ Navigate · enter Select · tab Complete\n\uee9c',
    )
  assert.ok(media.matchesAgyCommand(agy, after, '/clear', 100))
  assert.ok(!media.matchesAgyCommand(agy, after.replace('Clear conversation', 'Custom skill'), '/clear', 100))
  const cc = [rule, '❯ ', rule, '  ? for shortcuts'].join('\n')
  const hint =
    '  ❯ /clear        Start a new session with empty context; loops carry over, and the old one stays in /resume'
  const typed = cc.replace('❯ ', '❯ /clear')
  assert.ok(media.matchesClaudeComposer(cc, hint + '\n' + typed, '/clear', 100))
  for (const invalid of [
    typed,
    hint.replace('/clear', '/clear-history') + '\n' + typed,
    hint + '\n' + typed.replace('/clear', '/clear now'),
  ])
    assert.ok(!media.matchesClaudeComposer(cc, invalid, '/clear', 100))
  const codex = '› Ask Codex to do anything\n  gpt-5 default'
  const editor = codex.replace('Ask Codex to do anything', '/clear')
  const selected = '› /clear  clear the terminal and start a new chat\n\n'
  assert.ok(media.matchesComposer(codex, selected + editor, '/clear'))
  for (const next of [
    editor,
    selected.replace('clear the terminal', 'skill') + editor,
    selected + editor.replace('/clear', '/clear more'),
  ])
    assert.ok(!media.matchesComposer(codex, next, '/clear'))
})

test('Codex scrolled compositor switches from enter/esc to esc alone after a verified paste', () => {
  for (const prefix of ['', 'New activity · '])
    for (const warning of ['', '   ⚠ 2 warnings · f2 to view']) {
      const cue = '   ' + prefix + '↓ Back to bottom · esc'
      const initial = [
        cue,
        '',
        blank,
        '',
        footer,
        '  ' + prefix + 'enter/esc latest · ? shortcuts' + warning,
      ].join('\n')
      const echo = [cue, '', '› 要发送的正文', '', footer, '  ' + prefix + 'esc latest' + warning].join('\n')
      assert.ok(media.matchesComposer(initial, echo, '要发送的正文'))
      for (const other of [
        echo.replace('medium', 'high'),
        echo.replace('正文', '正文和旧草稿'),
        echo + '\n  needs confirmation',
        echo.replace('esc latest', 'esc latest confirm'),
      ])
        assert.equal(media.matchesComposer(initial, other, '要发送的正文'), false)
    }
})
