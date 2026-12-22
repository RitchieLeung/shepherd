import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parsePermissions,
  fullAccessDialog,
  permissionMode,
  permissionHint,
} from '../src/herdr-permissions.js'

const codex = { agent: 'Codex', cols: 100 }
const rule = '─'.repeat(100)
const menu = [
  '  Update Model Permissions',
  '',
  '',
  '  1. Ask for approval     Read and edit workspace files and run commands, with approval required for',
  '                          internet access or edits outside the workspace',
  '  2. Approve for me       Only ask for actions detected as potentially unsafe',
  '  3. Full Access          Use with caution: Codex can edit files outside this workspace and access the internet without approval',
  '› 4. Read Only (current)  Read workspace files, with approval required for edits or internet access',
  '',
  '  enter select · esc back',
].join('\n')
test('Codex permissions are bound to the verified current option, exact screen and editor', () => {
  const p = parsePermissions(menu, codex)
  assert.equal(p.kind, 'permissions')
  assert.equal(p.selected, 3)
  assert.deepEqual(
    p.items.map((i) => i.name),
    ['Ask for approval', 'Approve for me', 'Full Access', 'Read Only'],
  )
  assert.equal(p.items[3].current, true)
  for (const bad of [
    menu.replace('›', ' '),
    menu.replace('  1.', '› 1.'),
    menu.replace('4.', '5.'),
    menu.replace('Read Only', 'Other'),
    menu.replace('Only ask', 'Never ask'),
    menu.replace('select', 'continue'),
    menu + '\nConfirm?',
    menu.replace('Full Access', 'Full Access (current)'),
  ])
    assert.ok(!parsePermissions(bad, codex))
  assert.ok(!parsePermissions(menu, { agent: 'Antigravity' }))
  const foot = '  GPT-6.3-Astra high · ~/example'
  const hint = '› /permissions  choose what Codex is allowed to do\n\n› /permissions\n\n' + foot
  assert.ok(permissionHint(hint))
  for (const other of [
    hint.replace('choose', 'modify'),
    hint.replace('› /permissions\n', '› /permissions ok\n'),
    hint.slice(2),
  ])
    assert.ok(!permissionHint(other))
})
test('a generic approval cannot match the scoped Full Access continuation', () => {
  const yes = [
    '  Enable full access?',
    '  When Codex runs with full access, it can edit any file on your',
    '  computer and run commands with network, without your approval.',
    '  Exercise caution when enabling full access. This significantly',
    '  increases the risk of data loss, leaks, or unexpected behavior.',
    '',
    '› 1. Yes, continue anyway  Apply full access for this session',
    '  2. Cancel                Go back without enabling full access',
    '',
    '  enter select · esc back',
  ].join('\n')
  assert.ok(fullAccessDialog(yes))
  for (const bad of [
    yes.replace('›', ' '),
    yes.replace('this session', 'all sessions'),
    yes.replace('Enable full access?', 'Allow this action?'),
    yes + '\nProceed?',
    yes.replace('1. Yes', '1. No'),
  ])
    assert.ok(!fullAccessDialog(bad))
})
test('native permission modes require a known empty agy or Claude input', () => {
  const agy = { agent: 'Antigravity', cols: 100 }
  const screen = (s, mode) =>
    [rule, '> ' + s, rule, '\uee9c Neon Med | Pro' + mode + ' │ work', 'Context ██░░░░░░░░ 20%'].join('\n')
  assert.equal(
    permissionMode(screen('Plan mode: research & plan only (shift+tab to cycle)', ' | Plan'), agy),
    'plan',
  )
  assert.equal(
    permissionMode(
      screen('Accept-edits mode: file edits auto-approved (shift+tab to cycle)', ' | Accept Edits'),
      agy,
    ),
    'edits',
  )
  assert.equal(permissionMode(screen('', ' | Auto'), agy), 'auto')
  assert.equal(permissionMode(screen('', ''), agy), 'manual')
  assert.ok(!permissionMode(screen('secret', ' | Plan'), agy))
  const cc = { agent: 'Claude Code', cols: 100 }
  for (const [s, mode] of [
    ['⏵⏵ auto mode on (shift+tab to cycle)', 'auto'],
    ['⏸ manual mode on', 'manual'],
    ['⏸ plan mode on (shift+tab to cycle)', 'plan'],
    ['⏵⏵ accept edits on (shift+tab to cycle)', 'edits'],
  ]) {
    const view = [rule, '❯\u00a0', rule, '  ' + s + ' · ← for agents'].join('\n')
    assert.equal(permissionMode(view, cc), mode)
    assert.ok(!permissionMode(view.replace('❯', '❯ draft'), cc))
  }
})

test('Codex custom permission profile does not mark the focused row as current', () => {
  const custom = [
    '  Update Model Permissions',
    '› 1. Ask for approval  Read and edit workspace files and run commands, with approval required for internet access or',
    '                       edits outside the workspace',
    '  2. Approve for me    Only ask for actions detected as potentially unsafe',
    '  3. Full Access       Use with caution: Codex can edit files outside this workspace and access the internet without',
    '                       approval',
    '  4. Read Only         Read workspace files, with approval required for edits or internet access',
    '  enter select · esc back',
  ].join('\n')
  const parsed = parsePermissions(custom, codex)
  assert.equal(parsed.selected, 0)
  assert.equal(parsed.items.length, 4)
  assert.ok(parsed.items.every((i) => !i.current))
  assert.equal(parsePermissions(custom.replace('  4. Read Only', '  4. Unknown'), codex), undefined)
  assert.equal(parsePermissions(custom.replace('                       approval', ''), codex), undefined)
})
