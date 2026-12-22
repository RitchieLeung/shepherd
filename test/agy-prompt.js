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
