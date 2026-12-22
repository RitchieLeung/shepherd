import { agySurvey } from '../public/chat-status.js'

// Read only explicit context percentages in a live CLI footer. Account limits,
// tool progress, token totals and ordinary chat text are never estimates.
const bar = '[█░▓▒▏▎▍▌▋▊▉]+'
const contextLine = new RegExp(
  '^\\s*(?:context(?: window)?|ctx)[:：]?\\s+(?:' +
    bar +
    '\\s+)?(\\d{1,3})%(?:\\s+(used|left|remaining))?(?=\\s*(?:$|[·│|]))',
  'i',
)
const percent = (value, unit) => {
  const n = Number(value)
  if (n <= 100) return /^(left|remaining)$/i.test(unit) ? 100 - n : n
}
export function contextPercent(row, text) {
  if (typeof text !== 'string' || !text || text.length > 160000) return
  const lines = text.trimEnd().split('\n').slice(-14)
  if (row.agent === 'Codex') {
    const i = lines.findLastIndex((line) => /^\s*›/.test(line))
    if (i < 0) return
    const j = lines.findIndex((line, n) => n > i && /^\s*(?:gpt-[\w.-]+|o\d[\w.-]*)\s+\S+/i.test(line))
    if (j < 0 || lines.length - j > 5) return
    const footer = lines.slice(j).join(' ').replace(/\s+/g, ' ')
    const fields = [
      ...footer.matchAll(
        /(?:^|[·│|]\s*)(?:context\s+(\d{1,3})%\s+(used|left|remaining)|(\d{1,3})%\s+context\s+(left|remaining|used))\b/gi,
      ),
    ]
    if (fields.length !== 1) return
    const [, n, unit, reverse, direction] = fields[0]
    return percent(n ?? reverse, unit ?? direction)
  }
  if (!Number.isSafeInteger(row.cols) || row.cols < 20 || row.cols > 10000) return
  const divider = '─'.repeat(row.cols)
  if (row.agent === 'Antigravity') {
    if (!lines.at(-2)?.startsWith('\uee9c ') || (!lines.includes(divider) && !agySurvey(lines))) return
    const m = lines.at(-1).match(contextLine)
    if (m) return percent(m[1], m[2])
  }
  if (row.agent === 'Claude Code') {
    const end = lines.lastIndexOf(divider)
    const start = lines.lastIndexOf(divider, end - 1)
    if (start < 0 || end <= start + 1 || lines.length - end > 5 || !/^❯[ \u00a0]/.test(lines[start + 1]))
      return
    const matches = lines
      .slice(end + 1)
      .map((line) => line.match(contextLine))
      .filter(Boolean)
    if (matches.length === 1) return percent(matches[0][1], matches[0][2])
  }
}

const supported = (row) =>
  row &&
  row.reported &&
  row.agent === row.report &&
  ['Codex', 'Antigravity', 'Claude Code'].includes(row.agent)
const key = (row) =>
  supported(row)
    ? JSON.stringify([
        row.address,
        row.terminal_id,
        row.agent,
        row.agent_session?.value,
        row.agent_status,
        row.completion_seq,
        row.state_change_seq,
        row.cols,
        row.rows,
      ])
    : null

// One owner request for the visible overview. Coalesce browser tabs, throttle
// idle panes and never retain terminal text or forward it to the overview.
export function contextReader({ routes, screen, list, clock = Date.now }) {
  const cache = new Map()
  let pending
  async function sample() {
    const entries = [...routes()].filter(([, r]) => supported(r))
    const latest = new Map(entries.map(([id, row]) => [id, key(row)]))
    for (const [id, prior] of cache) if (latest.get(id) !== prior.key) cache.delete(id)
    const jobs = entries.filter(([id, row]) => {
      const prior = cache.get(id)
      return (
        !prior || clock() - prior.at >= (row.agent_status === 'working' || prior.value == null ? 4500 : 19000)
      )
    })
    if (jobs.length) {
      const batch = new Map()
      const before = new Map(cache)
      const worker = async () => {
        while (jobs.length) {
          const [id, row] = jobs.shift()
          if (key(routes().get(id)) !== latest.get(id)) continue
          let value
          try {
            const result = await screen(row)
            if (result.complete === true) value = contextPercent(row, result.text)
          } catch {}
          batch.set(id, { key: latest.get(id), at: clock(), value })
        }
      }
      await Promise.all(Array.from({ length: Math.min(jobs.length, 4) }, worker))
      const fresh = new Map((await list()).map((row) => [row.address, key(row)]))
      for (const [id, item] of batch) {
        // An open chat may already have supplied a newer screen during this batch.
        if (cache.get(id) !== before.get(id)) continue
        const row = routes().get(id)
        if (key(row) === item.key && fresh.get(row.address) === item.key) cache.set(id, item)
        else cache.delete(id)
      }
    }
    const result = {}
    for (const [id, item] of cache)
      if (item.value != null && key(routes().get(id)) === item.key) result[id] = item.value
    return result
  }
  return {
    read: () =>
      (pending ??= sample().finally(() => {
        pending = undefined
      })),
    record(id, row, value) {
      const k = key(row)
      if (k && key(routes().get(id)) === k) cache.set(id, { key: k, at: clock(), value })
    },
  }
}
