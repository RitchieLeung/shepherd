export function stage(r) {
  if (['blocked', 'error'].includes(r.state)) return 'attention'
  if (r.state === 'working') return 'working'
  if (r.seen == null ? r.state === 'done' : r.turn > r.seen) return 'unread'
  return 'idle'
}
export const stages = { attention: '等我介入', unread: '未读', working: '正在工作', idle: '空闲' }
export function label(r) {
  return stage(r) === 'attention'
    ? r.state === 'error'
      ? '执行异常'
      : r.kind === 'question'
        ? '待回答'
        : '需要确认'
    : stages[stage(r)]
}
// Display only. Do not authorize input or derive a session state from these fields.
export function stats(text) {
  const tail = text.trimEnd().split('\n').slice(-5)
  const foot = tail.join(' ')
  const hit = foot.match(
    /\b(?:context(?: window)?|ctx)[:：]?\s+(?:[█░▓▒▏▎▍▌▋▊▉]+\s+)?(\d{1,3})%\s*(left|remaining|used)?/i,
  )
  const n = Number(hit?.[1])
  const model =
    tail
      .map((x) => x.trim())
      .find((x) => /^(?:gpt-|o\d)/i.test(x))
      ?.split(/[·│|]/)[0]
      .trim() ||
    (tail.at(-1)?.startsWith('Context ')
      ? tail
          .at(-2)
          ?.split(/[│|]/)[0]
          .replace(/^[^a-zA-Z0-9]+/, '')
          .trim()
      : null)
  return {
    usage: n <= 100 ? (/left|remaining/i.test(hit[2]) ? 100 - n : n) : undefined,
    model: model?.length <= 48 ? model : undefined,
  }
}
const hints = {
  model: '选择模型',
  effort: '思考强度',
  status: '会话状态',
  context: '上下文用量',
  permissions: '会话权限',
  compact: '压缩上下文',
  clear: '重置会话',
  new: '新对话',
  usage: '查看配额',
  help: '快捷键与帮助',
  plan: '计划模式',
  review: '代码审查',
  diff: '查看改动',
  mcp: 'MCP 工具',
  skills: '技能',
  ps: '后台终端',
  rename: '重命名',
}
export function commands(app) {
  return (
    {
      Codex: 'model permissions compact new status diff plan review mcp skills ps rename',
      Antigravity: 'model effort compact clear context usage help',
      'Claude Code': 'model permissions compact clear context usage help status',
    }[app] || ''
  )
    .split(' ')
    .map((k) => [k, hints[k]])
}

// Shared by typed messages and uploads. Only explicit queue/steer requests
// can choose a working-mode key.
export function submissionKey(app, delivery) {
  if (delivery === 'send') return '\r'
  if (!['queue', 'steer'].includes(delivery)) throw Error('invalid delivery')
  const alternate = delivery === 'steer'
  switch (app) {
    case 'Codex':
      return alternate ? '\r' : '\t'
    case 'Claude Code':
      return alternate ? '\x1b[13;5u' : '\r'
    case 'Antigravity':
      return alternate ? '\x1bm' : '\r'
    default:
      throw Error('unsupported terminal')
  }
}

// Display only. Never decide whether to submit a command from CLI wording.
export function compactActivity(text) {
  return /^\s*[^\p{L}\p{N}\s]*\s*(?:compacting\b|(?:正在)?压缩(?:上下文|对话))/iu.test(text)
}
