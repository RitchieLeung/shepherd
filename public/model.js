import { providerByApp, providerCommands } from './providers.js'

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
      .map((x) => x.trim().replace(/^[^a-zA-Z0-9]+/, ''))
      .find((x) => /^(?:gpt-|o\d|claude[\s-]|gemini[\s-])/i.test(x))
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

export function commands(app) {
  return providerCommands(app)
}

// Shared by typed messages and uploads. Only explicit queue/steer requests
// can choose a working-mode key.
export function submissionKey(app, delivery) {
  if (!['send', 'queue', 'steer'].includes(delivery)) throw Error('invalid delivery')
  const provider = providerByApp(app)
  if (!provider) throw Error('unsupported terminal')
  return provider.keys[delivery]
}

// Display only. Never decide whether to submit a command from CLI wording.
export function compactActivity(text) {
  return /^\s*[^\p{L}\p{N}\s]*\s*(?:compacting\b|(?:正在)?压缩(?:上下文|对话))/iu.test(text)
}
