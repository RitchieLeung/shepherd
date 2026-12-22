import { labelText } from './previews.js'
import { emptyComposer } from './herdr-media.js'
import { terminalMarkers } from '../public/chat-status.js'
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, basename, sep } from 'node:path'
import { open, realpath } from 'node:fs/promises'

export const threadId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const plain = (text) =>
  text
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase()

// Only messages actually presented in the CLI. No tools, reasoning,
// developer prompts, image bytes, session identifiers or file references.
function visible(line) {
  if (!line.includes('"item_completed"')) return
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return
  }
  if (event.type !== 'event_msg' || event.payload?.type !== 'item_completed') return
  const item = event.payload.item
  if (!['UserMessage', 'AgentMessage'].includes(item?.type) || !Array.isArray(item.content)) return
  const user = item.type === 'UserMessage'
  const text = item.content
    .filter((p) => p?.type === (user ? 'text' : 'Text') && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n')
    .trim()
  if (text) return { role: user ? 'user' : 'assistant', text }
}

// Status rows are only on the terminal. Once the turn is verified, place
// them next to a unique, complete visible reply, never by message count.
function withStatuses(messages, lines, statuses) {
  if (!statuses.size) return messages
  const replies = new Map()
  for (const [i, m] of messages.entries()) {
    if (m.role !== 'assistant') continue
    const key = plain(labelText(m.text))
    if (key) replies.set(key, replies.has(key) ? undefined : i)
  }
  const slots = new Map()
  const add = (index, row) => {
    if (!slots.has(index)) slots.set(index, [])
    slots.get(index).push(row)
  }
  let start = 0
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && !statuses.has(i) && !/^\s*›/.test(lines[i])) continue
    const index = replies.get(plain(lines.slice(start, i).join('\n')))
    if (index !== undefined) {
      const before = statuses.get(start - 1)
      if (before?.kind === 'worked') add(index, before)
      // A recap may immediately follow the compaction notice.
      for (let j = i; j < lines.length; j++) {
        if (!lines[j].trim()) continue
        const after = statuses.get(j)
        if (after === null) continue
        if (after?.kind !== 'compacted' && after?.role !== 'recap') break
        add(index + 1, after)
      }
    }
    start = i + 1
  }
  for (const row of statuses.values()) if (row?.kind === 'queued') add(messages.length, row)
  const result = []
  for (let i = 0; i <= messages.length; i++) {
    if (slots.has(i)) result.push(...slots.get(i))
    if (i < messages.length) result.push(messages[i])
  }
  return result
}

// Read backwards using file byte boundaries, including when a multi-byte
// character or an image-heavy event crosses the start of the read window.
async function visiblePage(file, end, limit) {
  const size = Math.min(end, limit)
  const bytes = Buffer.alloc(size)
  const { bytesRead } = await file.read(bytes, 0, size, end - size)
  if (bytesRead !== size) throw Error('history changed')
  const messages = []
  let remaining = 140000,
    pos = size
  while (pos > 0 && messages.length < 80) {
    const last = bytes[pos - 1] === 10 ? pos - 1 : pos
    const start = last ? bytes.lastIndexOf(10, last - 1) + 1 : 0
    if (!start && end > size) {
      // Include this partial line in the next read. An event larger than
      // the whole window cannot be parsed from either half.
      if (pos === size) pos = 0
      break
    }
    const m = visible(bytes.toString('utf8', start, last))
    if (m) {
      if (m.text.length > remaining) {
        if (!messages.length) throw Error('message exceeds history window')
        break
      }
      messages.unshift(m)
      remaining -= m.text.length
    }
    pos = start
  }
  return { messages, before: end - size + pos }
}

export async function transcript(row, screen, home) {
  return (await transcriptPage(row, screen, undefined, home))?.messages
}

export async function transcriptPage(row, screen, before, home = join(homedir(), '.codex')) {
  if (row.remote || row.agent !== 'Codex' || !threadId.test(row.thread)) return
  let file
  try {
    const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true })
    let info
    try {
      info = db.prepare('SELECT rollout_path,cwd FROM threads WHERE id=?').get(row.thread)
    } finally {
      db.close()
    }
    if (!info || info.cwd !== row.cwd) return
    const path = await realpath(info.rollout_path)
    if (
      !path.startsWith((await realpath(join(home, 'sessions'))) + sep) ||
      !basename(path).endsWith('-' + row.thread + '.jsonl')
    )
      return
    file = await open(path, 'r')
    const { size } = await file.stat()
    const tail = await visiblePage(file, size, 4 * 1024 * 1024)
    const messages = verify(tail.messages, row, screen)
    if (!messages) return
    if (before === undefined) return { messages, before: tail.before }
    if (!Number.isSafeInteger(before) || before <= 0 || before > tail.before) return
    return await visiblePage(file, before, 16 * 1024 * 1024)
  } catch {
    // Missing, locked or incompatible local history falls back to Herdr.
  } finally {
    await file?.close()
  }
}

// A page of earlier messages must pass the same checks against the live
// screen as the initial view. Never use scrollback as the proof.
function verify(messages, row, screen) {
  // A /new or /resume inside a running CLI need not change argv. Never
  // decide from cwd, timestamps, title, or an arbitrary UUID alone.
  const last = messages.at(-1)
  if (last?.role !== 'assistant') return
  const screenLines = screen.trimEnd().split('\n')
  const prompt = screenLines.findLastIndex((line) => /^\s*›/.test(line))
  if (prompt >= 0) screenLines.splice(prompt)
  const { statuses } = terminalMarkers(screenLines, 'Codex')
  const start = screenLines.findLastIndex((line) => /^\s*›/.test(line)) + 1
  const turn = screenLines.slice(start).filter((_, i) => !statuses.has(start + i))
  const sample = plain(labelText(last.text))
  const uniqueQuestion = () => {
    if (!start) return
    const index = messages.findLastIndex((m) => m.role === 'user')
    if (index < 0) return
    const question = plain(messages[index].text)
    if (
      question.length < 12 ||
      messages.slice(0, index).some((m) => m.role === 'user' && plain(m.text) === question)
    )
      return
    return messages[index].text
  }
  const questionMatches = () => {
    const question = uniqueQuestion()
    if (!question) return false
    const first = turn.findIndex((line) => /^\s*•\s/.test(line))
    return (
      first >= 0 && plain([screenLines[start - 1], ...turn.slice(0, first)].join(' ')) === plain(question)
    )
  }
  // Only discard Codex's trailing busy indicator and collapsed command when
  // the entire current question and latest reply are both on screen.
  let activity
  if (row.agent_status === 'working' && questionMatches()) {
    const busy = turn.findLastIndex((line) => /^\s*• .*\besc to interrupt\)/i.test(line))
    if (busy >= 0 && turn.slice(busy + 1).every((s) => !s.trim() || /^\s*└ Tip: /.test(s))) {
      const answer = turn.slice(0, busy)
      while (answer.length && !answer.at(-1).trim()) answer.pop()
      const tool = answer.at(-1)?.match(/^\s+▸ ((?:\d+ tool calls? · )?(?:Ran|Running) .+)$/)
      if (tool) answer.pop()
      if (plain(answer.join(' ')).endsWith(sample)) {
        turn.length = answer.length
        activity = tool?.[1]
      }
    }
  }
  const live = plain(turn.filter((line) => !/^\s{8,}[^·]+ · ↓ [^·]+ · [^·]+$/u.test(line)).join('\n'))
  // A short links-only answer has no independent head and tail. Require
  // the exact whole reply plus the preceding unique submitted question.
  if (sample.length < 28) {
    if (sample.length >= 8 && last.text.includes('](') && live === sample && questionMatches())
      return withStatuses(messages, screenLines, statuses)
    return
  }
  // With a pinned question, Codex can scroll the start of the reply
  // off screen. Only use the visible suffix if the whole suffix matches,
  // the submitted question is exact and unique, and the editor is empty.
  let proof = sample
  if (
    start === 1 &&
    ['idle', 'done'].includes(row.agent_status) &&
    live.length >= 48 &&
    live.length < sample.length &&
    sample.endsWith(live) &&
    turn.every((line) => !line.trim() || line.startsWith('  ')) &&
    emptyComposer(screen) &&
    screenLines[0].startsWith('› ') &&
    screenLines[0].slice(2) === uniqueQuestion()
  )
    proof = live
  const n = Math.min(24, Math.floor(proof.length / 2))
  const head = proof.slice(0, n),
    tail = proof.slice(-n)
  // Require two distinct, ordered spans of the latest answer in the
  // latest turn. Exclude drafts, scrollback, and ambiguous/repeated text.
  if (!live.endsWith(tail) || live.indexOf(head) < 0 || live.indexOf(head) + n > live.length - n) return
  if (live.indexOf(head) !== live.lastIndexOf(head) || live.indexOf(tail) !== live.lastIndexOf(tail)) return
  if (messages.slice(0, -1).some((m) => plain(labelText(m.text)).includes(proof))) return
  if (activity) messages.push({ role: 'activity', text: activity })
  return withStatuses(messages, screenLines, statuses)
}
