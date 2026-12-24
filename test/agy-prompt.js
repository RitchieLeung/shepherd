export function toolPrompt(focus = 0, tool = 'issue_tracker/get_status') {
  const labels = [
    'Yes, allow tool call',
    "Yes, and always allow tool '" + tool + "' in this conversation",
    "Yes, and always allow tool '" + tool + "' (Persist to settings.json)",
    'No, deny tool call',
    "No, and always deny tool '" + tool + "' in this conversation",
    "No, and always deny tool '" + tool + "' (Persist to settings.json)",
  ]
  return [
    '> 帮我查一下这条工单的进度。',
    '',
    '  我会先查一下工单的最新状态。',
    '',
    'MCP',
    '─'.repeat(100),
    '',
    tool,
    '',
    'Allow calling this tool?',
    ...labels.map((s, i) => (i === focus ? '> ' : '  ') + (i + 1) + '. ' + s),
    '',
    '  ↑/↓ Navigate · tab Amend',
    'esc to cancel                         Auto · Neon High',
  ].join('\n')
}

export const survey = [
  '> 帮忙检查改动。',
  '',
  '  已完成检查，请确认下一步。',
  '',
  " How's the CLI experience so far? Help us improve:",
  ' [1] Good  [2] Fine  [3] Bad  [0] Skip',
  '',
  '\uee9c Neon High | \uf0a3 Pro | Auto │ \uf07c workspace │ Idle',
  'Context ██░░░░░░░░ 22% │ Usage ███████░░░ 72% (↻ 2h 23m) |  ████████░░ 83% (↻ 6d 3h)',
].join('\n')

export const quotaMessage =
  'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h46m37s.'
export function quotaScreen(focus = 0) {
  const line = '─'.repeat(100)
  const options = [
    ['Upgrade to AI Ultra', 'Higher rate limits and faster quota refreshes'],
    ['Add AI credits', 'Purchase top-up credits in your browser'],
    ['Switch model', 'Continue with another available model (/model)'],
    ['Not now', 'Wait until quota resets 7:58 PM'],
  ]
  return [
    '> 检查工程',
    '',
    "⚠ You've reached your Google AI Pro quota limit. Resets 7:58 PM.",
    'Upgrade to AI Ultra:',
    'https://example.org/upgrade',
    'Error ID: example',
    '',
    line,
    '>',
    line,
    'Antigravity CLI  quota limit reached',
    'Quota limit reached  (Google AI Pro)',
    '',
    ...options.flatMap(([name, detail], i) => [(focus === i ? '> ' : '  ') + name, '  ' + detail]),
    '',
    'Keyboard: ↑/↓ Navigate  enter Select  esc Close',
    '',
    '\uee9c Neon High | \uf0a3 Pro | Auto │ workspace │ Idle',
    'Context █░░░░░░░░░ 13% │ Usage ░░░░░░░░░░ 0% (↻ 1h 46m) |  █████░░░░░ 52% (↻ 5d 21h)',
  ].join('\n')
}

export function foldedCommand(focus = 0, expanded = false) {
  const prefix = "'ROOT=/tmp/example/...'"
  const options = [
    'Yes, run command',
    'Yes, and always allow in this conversation for commands that start with\n' + prefix,
    'Yes, and always allow for commands that start with\n' + prefix + ' (Persist to\nsettings.json)',
    'No, cancel',
  ]
  return [
    'Command',
    '─'.repeat(100),
    '',
    'Reason: Check the report in the temporary directory.',
    'Requesting permission for:',
    '   ROOT=/tmp/example',
    '   printf "report" > "$ROOT/report.txt"',
    ...(expanded ? ['   cat "$ROOT/report.txt"', '   printf "done"'] : ['   ⋯ (2 lines hidden)']),
    '',
    'Run this command?',
    ...options.map((label, i) => (i === focus ? '> ' : '  ') + (i + 1) + '. ' + label),
    '',
    '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command · ctrl+r Review',
    '\uee9c Neon High | \uf0a3 Pro | Auto │ workspace │ Tool',
    'Context ██░░░░░░░░ 36% │ Usage ███████░░░ 63% (↻ 3h 5m)',
  ].join('\n')
}

export function agyForm(number = 1, focus = 0) {
  const options =
    number === 1
      ? ['(Recommended) 升级服务和客户端的修订版本并准备发布 MR', '仅准备 MR，版本号另行指定', '暂停发版']
      : ['只在本地验证', '同时在测试环境验证']
  return [
    'Question',
    '─'.repeat(124),
    '',
    'Question ' +
      number +
      '/2: ' +
      (number === 1 ? '是否由 AI 协助版本升级并确认目标版本号？' : '需要在哪些环境验证？'),
    '',
    ...[...options, 'Write-in...'].map((label, i) => (i === focus ? '> ' : '  ') + (i + 1) + '. ' + label),
    '',
    '  ↑/↓ Navigate · ' + (number === 1 ? '→ Next' : '← Prev') + ' · enter Select · esc Skip · ctrl+r Review',
    '\uee9c Neon High | \uf0a3 Pro | Auto │ \uf07c workspace │ main │ Tool',
    'Context ██░░░░░░░░ 23% │ Usage ███████░░░ 63% (↻ 2h 44m) | ███░░░░░░░ 34% (↻ 4d 23h)',
  ].join('\n')
}
