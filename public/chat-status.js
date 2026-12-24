import { effortReceipt } from './commands.js'

// Codex can replace "Working" with a task description and append
// background terminal shortcuts after the timer.
export const codexWorking = /^ {0,2}[•·◦] .+ \((?:\d+[hms] ){1,3}[•·] esc to interrupt\)(?: · .+)?\s*$/i

// Codex can reserve the top row solely for a right-aligned scroll
// indicator. Only recognize it directly above a pinned user message.
export function codexScrollHeader(lines) {
  return /^ {16,}‹ *$/.test(lines[0]) && /^› \S/.test(lines[1])
}

// The first two items lead to billing. Require the complete native widget
// and a single focus marker; never infer an action from the usage bars.
export function agyQuota(lines, cols) {
  const i = lines.length - 16
  const rule = lines[i - 1]
  if (
    i < 3 ||
    !/^─{20,}$/.test(rule) ||
    (cols != null && rule.length !== cols) ||
    lines[i - 3] !== rule ||
    lines[i - 2] !== '>' ||
    lines[i] !== 'Antigravity CLI  quota limit reached' ||
    !/^Quota limit reached +\(Google AI [\w +.-]+\)$/.test(lines[i + 1]) ||
    lines[i + 2] !== '' ||
    lines.at(-5) !== '' ||
    !/^Keyboard: ↑\/↓ Navigate +enter Select +esc Close$/.test(lines.at(-4)) ||
    lines.at(-3) !== '' ||
    !/^\uee9c \S.* [│|] Idle$/.test(lines.at(-2)) ||
    !/^Context [█░▓▒▏▎▍▌▋▊▉]+ (?:100|[1-9]?\d)% [│|] Usage .+$/.test(lines.at(-1))
  )
    return
  const options = ['Upgrade to AI Ultra', 'Add AI credits', 'Switch model', 'Not now']
  let selected = -1
  for (const [index, name] of options.entries()) {
    const label = lines[i + 3 + index * 2]
    if (label === '> ' + name && selected === -1) selected = index
    else if (label !== '  ' + name) return
  }
  const time = lines[i + 10].match(/^  Wait until quota resets (1[0-2]|0?[1-9]):([0-5]\d) ([AP]M)$/)
  if (
    selected < 0 ||
    !time ||
    lines[i + 4] !== '  Higher rate limits and faster quota refreshes' ||
    lines[i + 6] !== '  Purchase top-up credits in your browser' ||
    lines[i + 8] !== '  Continue with another available model (/model)'
  )
    return
  const hour = (Number(time[1]) % 12) + (time[3] === 'PM' ? 12 : 0)
  const reset = String(hour).padStart(2, '0') + ':' + time[2]
  let start = i - 3
  const warning = lines
    .slice(Math.max(0, start - 7), start)
    .findLastIndex((l) => /^⚠ You've reached your Google AI [\w +.-]+ quota limit\. Resets /.test(l))
  if (warning >= 0) {
    const at = Math.max(0, start - 7) + warning
    if (
      lines
        .slice(at + 1, start)
        .every((l) => !l || /^(?:Upgrade to AI Ultra:|https:\/\/\S+|Error ID: [\w-]+)$/.test(l))
    )
      start = at
  }
  return { start, reset, selected, footer: lines.at(-2) }
}

// AGY replaces the whole editor with this survey. Only match the native
// bottom widget, never the same words quoted in an ordinary reply.
export function agySurvey(lines) {
  if (
    lines.at(-5) !== " How's the CLI experience so far? Help us improve:" ||
    !/^ \[1\] Good +\[2\] Fine +\[3\] Bad +\[0\] Skip$/.test(lines.at(-4)) ||
    lines.at(-3) !== '' ||
    !/^\uee9c \S.* [│|] Idle$/.test(lines.at(-2)) ||
    !/^Context [█░▓▒▏▎▍▌▋▊▉]+ (?:100|[1-9]?\d)%(?: [│|] Usage .+)?$/.test(lines.at(-1))
  )
    return
  return { start: lines.length - 5, footer: lines.at(-2) }
}

// Accept only complete CLI rows. A phrase in a question, tool output or a
// longer answer must never be stripped from the transcript comparison.
const duration = /<1s|(?:\d+h\s+)?(?:\d+m\s+)?\d+s|(?:\d+h\s+)?\d+m|\d+h/
const worked = new RegExp(
  String.raw`^\s{0,2}(?:[▸▾▶]\s+)?Worked for (${duration.source})(?:\s*[•·]\s*(\d{1,2}):([0-5]\d)(?:\s*([AP]M))?)?\s*$`,
)
// Claude varies the verb (Worked, Sautéed, Cogitated, …) between turns.
const claudeWorked = new RegExp(
  String.raw`^✻ \p{L}+ for (${duration.source})(?: · done (\d{1,2}):([0-5]\d)(?:\s*([AP]M))?)?\s*$`,
  'u',
)
const claudeThought = new RegExp(String.raw`^  Thought for (${duration.source})\s*$`)
const compacted = new RegExp(
  String.raw`^\s{0,2}(?:•\s+)?Context compacted(?:\s*[·•]\s*(${duration.source}))?\s*$`,
)
const units = { h: '小时', m: '分', s: '秒' }
const elapsed = (value) => value.replace(/([hms])/g, (_, unit) => ' ' + units[unit]).replace(/\s+/g, ' ')

function statusRow(line, claude) {
  const timing = line.match(claude ? claudeWorked : worked)
  if (timing) {
    const [, value, hour, minute, period] = timing
    let text = '耗时 ' + elapsed(value)
    if (hour) {
      let h = Number(hour)
      if (period ? h < 1 || h > 12 : h > 23) return
      if (period) h = (h % 12) + (period === 'PM' ? 12 : 0)
      text += ' · ' + String(h).padStart(2, '0') + ':' + minute
    }
    return { role: 'status', kind: 'worked', text }
  }
  if (claude) return
  const compact = line.match(compacted)
  if (compact && (compact[1] || line.trimStart().startsWith('•')))
    return {
      role: 'status',
      kind: 'compacted',
      text: '上下文已压缩' + (compact[1] ? ' · ' + elapsed(compact[1]) : ''),
    }
}

const agyTitle = /^─{3,}\s+Conversation compacted\s+─{3,}$/
const amount = /\d+(?:\.\d+)?[kKmM]?/
const agyStats = new RegExp(
  String.raw`^(\d+) steps? summarized · context (${amount.source}) → (~?)(${amount.source}) \((${amount.source}) summary\) · took (${duration.source})$`,
)

// Herdr normally returns one decorated title and one centered statistics
// row. Accept soft wraps only when the entire receipt matches.
function agyCompaction(lines, start) {
  if (!lines[start].trimStart().startsWith('───')) return
  let title = lines[start].trim()
  let i = start
  if (/^─+$/.test(title) && lines[i + 1]?.trim() === 'Conversation compacted') {
    title += ' Conversation compacted ' + lines[i + 2]?.trim()
    i += 2
  }
  if (!agyTitle.test(title)) return
  // Automatic compaction can leave only a divider between the prompt
  // and the next thought. Don't infer statistics from an incomplete row.
  if (!lines[i + 1]?.trim() && /^[○●▸]\s/.test(lines[i + 2])) {
    return { end: i, row: { role: 'status', kind: 'compacted', text: '上下文已压缩' } }
  }
  let stats = ''
  for (let part = 0; part < 4; part++) {
    const line = lines[++i]?.trim()
    if (!line || line.length > 200) break
    stats += (part ? ' ' : '') + line
    const match = stats.match(agyStats)
    if (!match) continue
    const [, steps, before, approx, after, summary, time] = match
    return {
      end: i,
      row: {
        role: 'status',
        kind: 'compacted',
        text: '上下文已压缩 · ' + elapsed(time),
        detail: `${before} → ${approx ? '约 ' : ''}${after} · 汇总 ${steps} 步 · 摘要 ${summary}`,
      },
    }
  }
}

export function terminalMarkers(lines, agent, agyWorking = false) {
  const agy = agent === 'Antigravity'
  const claude = agent === 'Claude Code'
  if (!agy && !claude && agent !== 'Codex') return
  const statuses = new Map()
  const queued = (text) => ({ role: 'status', kind: 'queued', text: text ? '待处理 · ' + text : '已排队' })
  // Agy also uses ▸ for tools. Only the final run immediately above a
  // verified, working editor can represent pending messages.
  let pending = lines.length
  if (agy && agyWorking)
    while (
      pending > 0 &&
      /^▸ (?!📎 ).+/.test(lines[pending - 1]) &&
      !/ctrl\+o to (expand|collapse)/.test(lines[pending - 1])
    )
      pending--

  const literal = new Set()
  const opening = agy
    ? /^(?:[●>]\s+)? {0,5}(`{3,}|~{3,})/
    : claude
      ? /^(?:[●⏺❯]\s+)? {0,5}(`{3,}|~{3,})/
      : /^(?:[•›]\s+)? {0,5}(`{3,}|~{3,})/
  let fence
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (fence) {
      literal.add(i)
      if (fence.test(line)) fence = undefined
      continue
    }
    const open = line.match(opening)
    if (open) {
      fence = new RegExp('^ {0,5}' + open[1][0] + '{' + open[1].length + ',}\\s*$')
      continue
    }
    if (claude) {
      if (/^  ⎿\s+Queued · ctrl\+enter to send now$/.test(line)) {
        statuses.set(i, queued())
        continue
      }
      const thought = line.match(claudeThought)
      if (thought && !lines[i - 1]?.trim() && (!lines[i + 1]?.trim() || /^[●⏺]\s/.test(lines[i + 1]))) {
        statuses.set(i, { role: 'status', kind: 'thought', text: '思考 ' + elapsed(thought[1]) })
      } else if (/^[·✢✳✶✻✽] \p{L}+…(?: \(\d[^)]*\))?$/u.test(line)) {
        // The live session heading already shows the running state.
        statuses.set(i, null)
      } else {
        const status = statusRow(line, true)
        if (status) statuses.set(i, status)
      }
      continue
    }
    if (agy) {
      if (i >= pending) {
        statuses.set(i, queued(line.slice(2)))
        continue
      }
      if (line === '> /config' && /^  ⎿\s+Exited \/config command$/.test(lines[i + 1])) {
        statuses.set(i, null)
        statuses.set(++i, null)
        continue
      }
      if (agyWorking && /^[⠀-⣿] +Generating\.\.\.$/.test(line)) {
        statuses.set(i, null)
        if (lines[i + 1]?.startsWith('└ Tip: ')) statuses.set(++i, null)
        continue
      }
      const effort = effortReceipt(line, lines[i + 1])
      if (effort) {
        statuses.set(i, { role: 'status', kind: 'effort', text: effort.text })
        statuses.set(++i, null)
        continue
      }
      const receipt = agyCompaction(lines, i)
      if (receipt) {
        // An automatic compaction has no command echo. Never consume a
        // preceding prompt unless it is exactly the submitted command.
        let prompt = i - 1
        while (prompt >= 0 && !lines[prompt].trim()) prompt--
        if (/^> +\/compact\s*$/.test(lines[prompt])) statuses.set(prompt, null)
        statuses.set(i, receipt.row)
        while (i < receipt.end) statuses.set(++i, null)
      }
      continue
    }
    if (line === '• Queued follow-up inputs' && /^  ↳ /.test(lines[i + 1])) {
      let j = i + 1
      while (j < lines.length && /^  ↳ |^    (?!⇧← )/.test(lines[j])) j++
      if (/^\s*⇧← edit last queued message$/.test(lines[j])) {
        statuses.set(i, null)
        while (++i < j) {
          const first = i
          let content = lines[i].slice(4)
          while (i + 1 < j && lines[i + 1].startsWith('    ')) {
            content += '\n' + lines[++i].slice(4)
            statuses.set(i, null)
          }
          statuses.set(first, queued(content))
        }
        statuses.set(j, null)
        continue
      }
    }
    // Codex aligns soft wraps under the first character after "↳ Recap: ".
    // Only consume that exact indentation. A blank row ends the summary.
    const recap = line.match(/^( {0,2}↳ Recap: )(\S.*)$/)
    if (recap) {
      const indent = ' '.repeat(recap[1].length)
      const row = { role: 'recap', text: recap[2].trimEnd() }
      statuses.set(i, row)
      while (lines[i + 1]?.startsWith(indent)) {
        const next = lines[i + 1].slice(indent.length).trimEnd()
        if (!/^\S/.test(next)) break
        const space = /[a-z0-9]$/i.test(row.text) && /^[a-z0-9]/i.test(next)
        row.text += (space ? ' ' : '') + next
        statuses.set(++i, null) // Already included in the preceding recap.
      }
      continue
    }
    const status = statusRow(line)
    if (status) statuses.set(i, status)
  }
  return { statuses, literal }
}
