import { randomUUID } from 'node:crypto'
import { agyPrompt, codexQuestion } from './herdr-prompt.js'
import { claudeQuestion } from './claude-question.js'
import { stableScreen } from './herdr-media.js'
import { agyQuota, agySurvey } from '../public/chat-status.js'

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
  const lines = text.trimEnd().split('\n').slice(-20)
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
    if (
      !lines.at(-2)?.startsWith('\uee9c ') ||
      (!lines.slice(-14).includes(divider) &&
        !(
          row.agent_status === 'blocked' &&
          /[│|] Tool$/.test(lines.at(-2)) &&
          lines.some((l) => /^\s*↑\/↓ Navigate ·/.test(l))
        ) &&
        !agySurvey(lines) &&
        !agyQuota(lines, row.cols))
    )
      return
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
        row.reportKind,
        row.completion_seq,
        row.state_change_seq,
        row.cols,
        row.rows,
      ])
    : null

// Only Codex has a non-blocking question widget while working.
// Do not infer questions from chat text or give the sampler write authority.
function canAsk(row) {
  return (
    (row.agent === 'Codex' && row.agent_status === 'working') ||
    (row.agent_status === 'blocked' && (row.agent === 'Antigravity' || row.reportKind === 'question'))
  )
}
function hasQuestion(row, text) {
  if (!canAsk(row) || typeof text !== 'string' || text.length > 160000) return false
  const screen = stableScreen(text, row.agent)
  if (row.agent === 'Codex') return !!codexQuestion(screen, row.agent_status)
  if (row.agent === 'Antigravity') return !!agyPrompt(screen)?.question
  return !!claudeQuestion(screen)
}

// One owner request for the visible overview. Coalesce browser tabs, throttle
// idle panes and never retain terminal text or forward it to the overview.
export function contextReader({ routes, screen, list, usage = true, clock = Date.now }) {
  const cache = new Map()
  let pending, watching
  function save(id, item) {
    const previous = cache.get(id)
    // A partial repaint is not evidence of dismissal. Keep the prior
    // notice for its original lifetime, without extending it on failures.
    if (item.question === undefined && previous?.key === item.key && previous.notice)
      item.notice = previous.notice
    if (item.question)
      item.notice = (previous?.key === item.key && previous.notice) || {
        id: randomUUID(),
        session: id,
        ts: clock(),
        kind: 'question',
        seen: false,
      }
    if (item.question) item.verifiedAt = item.at
    else if (item.notice) item.verifiedAt = previous.verifiedAt
    cache.set(id, item)
  }
  async function sample(onlyQuestions) {
    const entries = [...routes()].filter(([, r]) => supported(r))
    const latest = new Map(entries.map(([id, row]) => [id, key(row)]))
    for (const [id, prior] of cache) if (latest.get(id) !== prior.key) cache.delete(id)
    const jobs = entries.filter(([id, row]) => {
      if (onlyQuestions && !canAsk(row)) return false
      const prior = cache.get(id)
      return (
        !prior ||
        clock() - prior.at >=
          (canAsk(row) || row.agent_status === 'working' || prior.value == null ? 4500 : 19000)
      )
    })
    if (jobs.length) {
      const batch = new Map()
      const before = new Map(cache)
      const worker = async () => {
        while (jobs.length) {
          const [id, row] = jobs.shift()
          if (key(routes().get(id)) !== latest.get(id)) continue
          let value, question
          try {
            const result = await screen(row)
            if (result.complete === true) {
              if (usage) value = contextPercent(row, result.text)
              question = hasQuestion(row, result.text)
            }
          } catch {}
          batch.set(id, { key: latest.get(id), at: clock(), value, question })
        }
      }
      await Promise.all(Array.from({ length: Math.min(jobs.length, 4) }, worker))
      const fresh = new Map((await list()).map((row) => [row.address, key(row)]))
      for (const [id, item] of batch) {
        // An open chat may already have supplied a newer screen during this batch.
        if (cache.get(id) !== before.get(id)) continue
        const row = routes().get(id)
        if (key(row) === item.key && fresh.get(row.address) === item.key) save(id, item)
        else cache.delete(id)
      }
    }
    const result = {}
    for (const [id, item] of cache)
      if (item.value != null && key(routes().get(id)) === item.key) result[id] = item.value
    return result
  }
  function read() {
    if (watching) return watching.then(read, read)
    return (pending ??= sample(false).finally(() => {
      pending = undefined
    }))
  }
  function watch() {
    if (pending) return pending
    return (watching ??= sample(true).finally(() => {
      watching = undefined
    }))
  }
  return {
    read,
    watch,
    record(id, row, value, question) {
      const k = key(row)
      if (k && key(routes().get(id)) === k) save(id, { key: k, at: clock(), value, question })
    },
    // These notices exist only while a verified native question is pending.
    // Switching between its summary and form must not ring twice.
    present(snapshot) {
      const notices = []
      for (const a of snapshot.agents) {
        const item = cache.get(a.id)
        if (!item?.notice || item.key !== key(routes().get(a.id)) || clock() - item.verifiedAt > 15000)
          continue
        a.pendingQuestion = true
        notices.push({ ...item.notice, title: a.name + ' 有问题待回答', body: a.project })
      }
      if (notices.length) snapshot.notices.unshift(...notices.sort((a, b) => b.ts - a.ts))
    },
    markRead() {
      for (const { notice } of cache.values()) if (notice) notice.seen = true
    },
  }
}
