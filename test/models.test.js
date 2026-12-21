import assert from 'node:assert/strict'
import test from 'node:test'
import * as models from '../src/herdr-models.js'
const rule = '─'.repeat(80)
const codex = { agent: 'Codex', cols: 80 }
const agy = { agent: 'Antigravity', cols: 80 }
const footer = '\uee9c 4 Neon Med | Pro | Auto │ work\nContext ██░░░░░░░░ 20%'
const codexMenu =
  '  Select Model and Effort\n\n› 1. GPT-6.3-Astra (current)  General\n  2. GPT-6.1 Terra            Description\n↓\n  enter select · esc back'
const agyMenu = [
  rule,
  '>',
  rule,
  'Switch Model',
  '',
  '  Search:',
  '         ────────────────────',
  '',
  '> Gemini Neon       (current)',
  '  Gemini Carbon',
  '',
  '  Effort  ◂ ○━━━━◉ ▸',
  'Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back',
  '',
  footer,
].join('\n')
const reason =
  '  Select Reasoning Level for GPT-6.1 Terra\n\n  1. Low (default)    Fast\n› 2. Medium           Balanced\n  3. Extra high       Slow\n\n  enter default · s session · esc back'
const sessionEffort = [
  '  Select Reasoning Level for GPT-6.3-Astra',
  '',
  '  1. Low                   Fast responses with lighter reasoning',
  '  2. Medium (default)      Balances speed and reasoning depth for everyday tasks',
  '  3. High                  Greater reasoning depth for complex problems',
  '› 4. Extra high (current)  Extra high reasoning depth for complex problems',
  '  5. Persistent            Keep working on long-running tasks',
  '  6. More reasoning…       Max and Ultra consume usage limits faster',
  '',
  '  enter session · esc back',
].join('\n')
const moreEffort = sessionEffort
  .replace('› 4.', '  4.')
  .replace('  6.', '› 6.')
  .replace('enter session', 'enter select')
const advanced = [
  '  Advanced Reasoning',
  '  ⚠ Consumes usage limits faster',
  '',
  '› 1. Max    For difficult problems',
  '  2. Ultra  For demanding work',
  '',
  '  enter session · esc back',
].join('\n')
test('Codex uses the highlighted row’s session shortcut and never sets the default effort', async () => {
  const writes = []
  const choose = (screen, choice, next = screen) =>
    models.useMenu({
      screen,
      choice,
      row: codex,
      write: (key) => writes.push(key),
      current: async () => next,
    })
  const picker = models.parseMenu(sessionEffort, codex)
  assert.equal(picker?.kind, 'effort')
  assert.equal(picker.model, 'GPT-6.3-Astra')
  assert.equal(picker.items[picker.selected].name, 'Extra high')
  assert.ok(picker.items[picker.selected].current)
  await choose(sessionEffort, 'Extra high')
  await choose(reason, 'Medium')
  await choose(advanced, 'Max')
  await choose(advanced.replace('enter session', 'enter default · s session'), 'Max')
  assert.deepEqual(writes, ['\r', 's', '\r', 's'])
  for (const other of [
    sessionEffort.replace('enter session', 'enter select'),
    sessionEffort.replace('enter session', 'enter default'),
    sessionEffort.replace('enter session', 'enter confirm'),
    sessionEffort.replace('› 4.', '  4.'),
    sessionEffort + '\n  Approve?',
    codexMenu.replace('enter select', 'enter session'),
    advanced.replace('enter session', 'enter select'),
  ])
    assert.equal(models.parseMenu(other, codex), undefined)
})
test('More reasoning changes the footer while navigating, including on the way back', async () => {
  const writes = []
  const choose = (screen, choice, next) =>
    models.useMenu({
      screen,
      choice,
      row: codex,
      write: (key) => writes.push(key),
      current: async () => next,
    })
  await choose(sessionEffort, 'More reasoning…', moreEffort)
  await choose(advanced, 'back')
  await choose(moreEffort, 'Extra high', sessionEffort)
  await choose(moreEffort, 'Extra high', sessionEffort.replace('enter session', 'enter default · s session'))
  const up = '\x1b[A'.repeat(2)
  assert.deepEqual(writes, ['\x1b[B'.repeat(2), '\r', '\x1b', up, '\r', up, 's'])
  writes.length = 0
  await assert.rejects(
    choose(moreEffort, 'Extra high', sessionEffort.replace('enter session', 'enter default')),
  )
  assert.deepEqual(writes, [up])
})
test('read only genuine, complete native pickers with one highlighted option', () => {
  const menu = models.parseMenu(codexMenu, codex)
  assert.deepEqual(
    menu.items.map((x) => x.name),
    ['GPT-6.3-Astra', 'GPT-6.1 Terra'],
  )
  assert.equal(menu.items[0].current, true)
  assert.equal(menu.selected, 0)
  assert.ok(menu.more)
  assert.equal(models.parseMenu(reason, codex).kind, 'effort')
  assert.equal(models.parseMenu(reason, codex).selected, 1)
  assert.equal(models.parseMenu(agyMenu, agy).items[1].name, 'Gemini Carbon')
  for (const s of [
    codexMenu.replace('›', ' '),
    codexMenu.replace('  2.', '› 2.'),
    codexMenu + '\nApprove?',
    codexMenu.replace('Select Model and Effort', 'Select Agent'),
    codexMenu.replace('GPT-6.1 Terra', 'GPT-6.3-Astra'),
    reason.replace('s session · ', ''),
  ])
    assert.equal(models.parseMenu(s, codex), undefined)
  for (const s of [
    agyMenu.replace('Switch Model', 'Switch Agent'),
    agyMenu.replace('Search:', 'Search: edit'),
    agyMenu.replace('> Gemini', '  Gemini'),
    agyMenu.replace('enter Select', 'enter Confirm'),
    agyMenu.replace(rule, '-'),
  ])
    assert.equal(models.parseMenu(s, agy), undefined)
})
test('only native rows can be chosen, rechecking focus before confirmation', async () => {
  const writes = []
  const choose = (choice, next, screen = codexMenu, row = codex) =>
    models.useMenu({
      row,
      screen,
      choice,
      write: (k) => writes.push(k),
      current: async () => next,
      signal: new AbortController().signal,
    })
  await assert.rejects(choose('unknown', codexMenu))
  assert.deepEqual(writes, [])
  await assert.rejects(choose('GPT-6.1 Terra', 'Approve?'))
  assert.deepEqual(writes, ['\x1b[B'])
  writes.length = 0
  const moved = codexMenu.replace('› 1.', '  1.').replace('  2.', '› 2.')
  await choose('GPT-6.1 Terra', moved)
  assert.deepEqual(writes, ['\x1b[B', '\r'])
  writes.length = 0
  await choose('Medium', reason, reason)
  assert.deepEqual(writes, ['s'])
  writes.length = 0
  await choose('Gemini Neon', agyMenu, agyMenu, agy)
  assert.deepEqual(writes, ['\r'])
})
test('agy planner and executor controls are excluded from model names', () => {
  const picker = agyMenu
    .replace('Gemini Neon', 'Orchestrator')
    .replace(
      '  Effort  ◂ ○━━━━◉ ▸',
      '▸ Planner   ◂ [Gemini Neon] ▸  1 of 3   Effort  ●━━◉──○  high\n  Executor    Gemini Helium   1 of 4   Effort  ●━━◉──○  high',
    )
  assert.deepEqual(
    models.parseMenu(picker, agy)?.items.map((x) => x.name),
    ['Orchestrator', 'Gemini Carbon'],
  )
})
const codexHint = '› /model  choose what model and reasoning effort to use'
const activity = '  New activity · Earlier messages available.  esc latest'
const status = '  GPT-6.3-Astra high · ~/example · never · Context 64% used'
const stuck = [codexHint, '', '› /model', '', status, activity].join('\n')
test('Codex model-prefixed command hint still requires the exact highlighted command and empty arguments', () => {
  const hint = '› /model  gpt-5 · choose model and reasoning effort'
  const waiting = stuck.replace(codexHint, hint)
  assert.ok(models.pendingModel(waiting, codex))
  assert.ok(models.pendingModel(waiting.replace('gpt-5', 'GPT-6.3-Astra'), codex))
  for (const other of [
    waiting.replace('› /model\n', '› /model draft\n'),
    waiting.replace(hint, hint.slice(2)),
    waiting.replace('gpt-5', 'custom text'),
    waiting.replace('effort', 'effort and more'),
    waiting + '\nProceed?',
  ])
    assert.equal(models.pendingModel(other, codex), false)
})
test('Codex recognizes the exact waiting /model command with a new activity notice, without mistaking drafts', () => {
  assert.ok(models.pendingModel(stuck, codex))
  for (const other of [
    stuck.replace(codexHint, ''),
    stuck.replace('› /model\n', '› /model more\n'),
    stuck.replace('› /model\n', '› /mo del\n'),
    stuck + '\nProceed?',
    stuck.replace('› /model\n', '› /model\n  Another line\n'),
  ])
    assert.equal(models.pendingModel(other, codex), false)
  assert.equal(models.parseMenu(codexMenu + '\n' + activity, codex)?.kind, 'model')
})
test('agy identifies the exact pending model suggestion with a live editor', () => {
  const typed = [
    rule,
    '> /model',
    rule,
    '> /model       Set a model, or run a single prompt on another model',
    '',
    '  ↑/↓ Navigate · enter Select · tab Complete',
    footer,
  ].join('\n')
  assert.ok(models.pendingModel(typed, agy))
  assert.equal(models.pendingModel(typed.replace('> /model\n', '> /model extra\n'), agy), false)
  assert.equal(models.pendingModel(typed.replace('> /model       ', '  /model       '), agy), false)
})
test('a preview contains only visible model names, with effort variants combined', () => {
  assert.deepEqual(
    models.previewNames(
      'Antigravity',
      'gemini-neon-high\tGemini Neon (High)\ngemini-neon-low\tGemini Neon (Low)\nclaude-5\tClaude Opus 5.5 (Medium)\nignored',
    ),
    ['Gemini Neon', 'Claude Opus 5.5'],
  )
  assert.deepEqual(
    models.previewNames(
      'Codex',
      JSON.stringify({
        models: [
          { visibility: 'list', display_name: 'GPT-6.3-Astra' },
          { visibility: 'hide', display_name: 'GPT-Reserve' },
        ],
      }),
    ),
    ['GPT-6.3-Astra'],
  )
})

const agyEffort = [
  rule,
  '>',
  rule,
  'Set Effort',
  '',
  '  ◂      ●━━━━━━━━━━●━━━━━━━━━━◉──────────○      ▸',
  '        low      medium      high       xhigh',
  '    Deeper reasoning for complex problems — slower but stronger  (current)',
  '',
  'Keyboard: ←/→ Effort  enter Select  esc Go Back',
  '',
  footer.replace('Med', 'High'),
].join('\n')

test('agy /effort reads only available levels with one focused slider and verified controls', () => {
  const menu = models.parseMenu(agyEffort, agy)
  assert.equal(menu?.kind, 'effort')
  assert.equal(menu.selected, 2)
  assert.deepEqual(menu.items, [
    { name: 'low', current: false },
    { name: 'medium', current: false },
    { name: 'high', current: true },
    { name: 'xhigh', current: false },
  ])
  const carbon = agyEffort.replace('Neon', 'Carbon').replace('──────────○', '').replace('       xhigh', '')
  assert.equal(models.parseMenu(carbon, agy).items.length, 3)
  for (const bad of [
    agyEffort.replace('>\n', '> draft\n'),
    agyEffort.replace('Set Effort', 'Switch Model'),
    agyEffort.replace('←/→', '↑/↓'),
    agyEffort.replace('enter Select', 'enter Confirm'),
    agyEffort.replace('◉', '●'),
    agyEffort.replace('○', '◉'),
    agyEffort.replace('medium', 'unknown'),
    agyEffort.replace('medium', 'low'),
    agyEffort.replace('xhigh', ''),
    agyEffort + '\nProceed?',
  ])
    assert.equal(models.parseMenu(bad, agy), undefined)
  assert.equal(models.parseMenu(agyEffort, codex), undefined)
})
test('agy /effort moves horizontally, rechecks the model and selection before committing', async () => {
  const writes = []
  const select = (choice, next) =>
    models.useMenu({
      screen: agyEffort,
      row: agy,
      choice,
      write: (key) => writes.push(key),
      current: async () => next,
    })
  const low = agyEffort
    .replace('●━━━━━━━━━━●━━━━━━━━━━◉', '◉──────────○──────────○')
    .replace('  (current)', '')
  const extra = agyEffort.replace('◉──────────○', '●━━━━━━━━━━◉').replace('  (current)', '')
  await select('low', low)
  await select('xhigh', extra)
  await select('cancel')
  assert.deepEqual(writes, ['\x1b[D\x1b[D', '\r', '\x1b[C', '\r', '\x1b'])
  writes.length = 0
  await assert.rejects(select('max'))
  await assert.rejects(select('low', low.replace('Neon', 'Carbon')))
  await assert.rejects(select('low', low.replace('xhigh', 'max')))
  await assert.rejects(select('low', agyMenu))
  assert.ok(!writes.includes('\r'))
})
