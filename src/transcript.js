import { labelText } from './previews.js'
import { emptyComposer } from './herdr-media.js'
import { codexScrollHeader, codexWorking, terminalMarkers } from '../public/chat-status.js'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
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
  let questionOffset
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
      if (m.role === 'user') questionOffset ??= end - size + start
      messages.unshift(m)
      remaining -= m.text.length
    }
    pos = start
  }
  return { messages, before: end - size + pos, questionOffset }
}

export async function transcript(row, screen, home) {
  return (await transcriptPage(row, screen, undefined, home))?.messages
}

// Match a Herdr lifecycle report to a unique indexed turn AND the exact
// JSONL events. A later idle/scroll notification is not a completion time.
async function indexedResume(row, home, file, size, stoppedAt) {
  const running = row.agent_status === 'working'
  const at = running ? row.state_change_seq : stoppedAt
  if (
    !row.reported ||
    !Number.isSafeInteger(at) ||
    at <= 0 ||
    (!running && !['idle', 'done'].includes(row.agent_status))
  )
    return false
  let db
  try {
    db = new DatabaseSync(join(home, 'thread_history_1.sqlite'), { readOnly: true })
    const start = Math.floor(at / 1000)
    const turns = db
      .prepare(
        `SELECT thread_id,turn_id,rollout_byte_offset,status${running ? '' : ',rollout_end_byte_offset'}
      FROM thread_turns WHERE ${running ? 'started_at' : 'completed_at'} BETWEEN ? AND ? LIMIT 2`,
      )
      .all(start - 1, start + 1)
    const turn = turns[0]
    if (
      turns.length !== 1 ||
      turn.thread_id !== row.thread ||
      turn.status !== (running ? 'inProgress' : 'completed') ||
      !turn.turn_id ||
      !Number.isSafeInteger(turn.rollout_byte_offset) ||
      turn.rollout_byte_offset < 0
    )
      return false
    const buf = Buffer.alloc(8192)
    const { bytesRead } = await file.read(buf, 0, buf.length, turn.rollout_byte_offset)
    const end = buf.indexOf(10)
    if (end < 0 || end >= bytesRead) return false
    const event = JSON.parse(buf.toString('utf8', 0, end))
    if (
      event.type !== 'event_msg' ||
      event.payload?.type !== 'task_started' ||
      event.payload.turn_id !== turn.turn_id
    )
      return false
    if (running) return Math.abs(at - Date.parse(event.timestamp)) <= 250
    if (turn.rollout_end_byte_offset !== size) return false
    const tail = Buffer.alloc(Math.min(size, 1024 * 1024))
    const position = size - tail.length
    if ((await file.read(tail, 0, tail.length, position)).bytesRead !== tail.length || tail.at(-1) !== 10)
      return false
    const last = tail.lastIndexOf(10, tail.length - 2) + 1
    if (position + last <= turn.rollout_byte_offset || !last) return false
    const complete = JSON.parse(tail.toString('utf8', last))
    return (
      complete.type === 'event_msg' &&
      complete.payload?.type === 'task_complete' &&
      complete.payload.turn_id === turn.turn_id &&
      Math.abs(at - Date.parse(complete.timestamp)) <= 250
    )
  } catch {
    return false
  } finally {
    db?.close()
  }
}

export async function transcriptPage(
  row,
  screen,
  before,
  home = join(homedir(), '.codex'),
  pinned,
  scrolled = false,
  pinnedSource,
  saved,
  native = false,
  stoppedAt,
) {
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
    const { size, dev, ino, mtimeMs } = await file.stat()
    const binding = createHash('sha256')
      .update(JSON.stringify([row.thread, ino, size, mtimeMs]))
      .digest('hex')
    const tail = await visiblePage(file, size, 4 * 1024 * 1024)
    // A busy log grows even while the TUI is looking at an older page.
    // Keep the exact position of the verified user turn, never just argv.
    const index = tail.messages.findLastIndex((m) => m.role === 'user')
    const locator = createHash('sha256')
      .update(JSON.stringify([row.thread, dev, ino]))
      .digest('hex')
    const anchor =
      index < 0
        ? binding
        : createHash('sha256')
            .update(JSON.stringify([tail.questionOffset, tail.messages[index].text]))
            .digest('hex')
    const source =
      row.agent_status === 'working' && index >= 0 && tail.messages[index + 1]?.role === 'assistant'
        ? createHash('sha256')
            .update(
              JSON.stringify([
                row.thread,
                dev,
                ino,
                tail.questionOffset,
                tail.messages[index].text,
                tail.messages[index + 1].text,
              ]),
            )
            .digest('hex')
        : undefined
    const messages =
      (saved?.locator === locator && !saved.advance && saved.anchor === anchor) ||
      (native &&
        !screen &&
        before === undefined &&
        (saved?.locator === locator || (!saved && row.agent_status === 'working')) &&
        (await indexedResume(row, home, file, size, stoppedAt))) ||
      ((before !== undefined || scrolled) && pinned === binding) ||
      (scrolled && source && source === pinnedSource)
        ? tail.messages
        : (!scrolled && verify(tail.messages, row, screen)) ||
          verifyResumed(tail.messages, row, screen, scrolled)
    if (!messages?.length) return
    if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0 || before > tail.before)) return
    const page =
      before === undefined
        ? { messages, before: tail.before }
        : await visiblePage(file, before, 16 * 1024 * 1024)
    const after = await file.stat()
    if (size === after.size && mtimeMs === after.mtimeMs)
      return { messages: page.messages, before: page.before, binding, source, locator, anchor }
  } catch {
    // Missing, locked or incompatible local history falls back to Herdr.
  } finally {
    await file?.close()
  }
}

// A resumed TUI can hide the end of its last reply above a command
// completion, or put a collapsed tool after each progress message. Never
// trust argv alone: require two distinct, ordered assistant rows including
// the latest one. For a busy editor also check for an unsaved continuation.
function verifyResumed(messages, row, screen, scrolled) {
  if (!scrolled && row.agent_status !== 'working') return
  if (messages.at(-1)?.role !== 'assistant') return
  const lines = screen.trimEnd().split('\n')
  const editor = lines.findLastIndex((l) => /^› /.test(l))
  if (editor < 0) return
  const model = lines[editor] === '› /model'
  lines.splice(editor)
  const trim = () => {
    while (lines.length && !lines.at(-1).trim()) lines.pop()
  }
  trim()
  let activity
  if (scrolled) {
    if (model && /^› \/model +choose what model and reasoning effort to use\s*$/i.test(lines.at(-1)))
      lines.pop()
  } else {
    if (!emptyComposer(screen)) return
    if (/^\s*└ Tip: /.test(lines.at(-1))) lines.pop()
    if (!codexWorking.test(lines.pop())) return
    trim()
    activity = lines.at(-1)?.match(/^\s+▸ ((?:\d+ tool calls? · )?(?:Ran|Running) .+)$/)?.[1]
    if (activity) lines.pop()
  }
  const last = lines.findLastIndex((l) => /^• /.test(l))
  if (last < 1 || lines.slice(last + 1).some((l) => /^› /.test(l))) return
  const replies = messages.filter((m) => m.role === 'assistant').map((m) => plain(labelText(m.text)))
  const matches = (index, part) => {
    const head = replies[index]?.slice(0, 64)
    return (
      head?.length === 64 && part.startsWith(head) && replies.filter((r) => r.includes(head)).length === 1
    )
  }
  const shown = plain(lines.slice(last).join(''))
  // Short follow-ups have too little identifying text on their own.
  // Require the exact adjacent triple, with two unique assistant replies.
  if (!scrolled && shown.length >= 32 && shown === replies.at(-1)) {
    const [previous, question] = messages.slice(-3)
    const prior = lines.slice(0, last).findLastIndex((l) => /^• /.test(l))
    const prompt = lines.slice(0, last).findLastIndex((l) => /^› /.test(l))
    if (
      previous?.role === 'assistant' &&
      question?.role === 'user' &&
      prior >= 0 &&
      prompt > prior &&
      plain(question.text) &&
      plain(lines.slice(prompt, last).join('')) === plain(question.text) &&
      plain(lines.slice(prior, prompt).join('')) === replies.at(-2) &&
      replies.at(-2).length >= 64 &&
      [shown, replies.at(-2)].every((text) => replies.filter((r) => r.includes(text)).length === 1)
    )
      return activity ? [...messages, { role: 'activity', text: activity }] : messages
  }
  if (!matches(replies.length - 1, shown)) return
  if (!scrolled && shown !== replies.at(-1)) return
  const prior = lines.slice(0, last).findLastIndex((l) => /^• /.test(l))
  if (prior < 0) return
  const between = lines.slice(prior, last)
  const prompt = between.findIndex((l) => /^› /.test(l))
  if (prompt >= 0) {
    const question = messages.findLast((m) => m.role === 'user')
    if (
      !question ||
      !scrolled ||
      plain(between[prompt]) !== plain(question.text) ||
      between.slice(prompt + 1).some((l) => /^› /.test(l))
    )
      return
    between.splice(prompt)
  }
  const previous = plain(between.join(''))
  if (!replies.some((_, i) => i < replies.length - 1 && matches(i, previous))) return
  return activity ? [...messages, { role: 'activity', text: activity }] : messages
}

// A page of earlier messages must pass the same checks against the live
// screen as the initial view. Never use scrollback as the proof.
export function verify(messages, row, screen, uniqueThread = false) {
  // A /new or /resume inside a running CLI need not change argv. Never
  // decide from cwd, timestamps, title, or an arbitrary UUID alone.
  const last = messages.at(-1)
  if (last?.role !== 'assistant') return
  const screenLines = screen.trimEnd().split('\n')
  if (codexScrollHeader(screenLines)) screenLines.shift()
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
  // A long running answer can fill the viewport above the busy row.
  // Require the native busy cue and the full pinned question for this case.
  const busy =
    row.agent_status === 'working' && uniqueThread
      ? turn.findLastIndex((line) => codexWorking.test(line))
      : -1
  const clippedBusy =
    busy > 0 &&
    turn.slice(busy + 1).every((line) => !line.trim()) &&
    start === 1 &&
    screenLines[0].slice(2) === uniqueQuestion()?.replaceAll('\n', ' ') &&
    emptyComposer(screen) &&
    turn.slice(0, busy).every((line) => !line.trim() || line.startsWith('  '))
  if (clippedBusy) turn.splice(busy)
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
    (['idle', 'done'].includes(row.agent_status) || clippedBusy) &&
    live.length >= 48 &&
    live.length < sample.length &&
    sample.endsWith(live) &&
    turn.every((line) => !line.trim() || line.startsWith('  ')) &&
    emptyComposer(screen) &&
    screenLines[0].startsWith('› ') &&
    screenLines[0].slice(2) === uniqueQuestion()?.replaceAll('\n', ' ')
  )
    proof = live
  // A table near the viewport edge can change ordering as it wraps. Only
  // accept a partial tail for a uniquely matched gateway thread, with the
  // exact pinned question, clean editor and a long independent suffix.
  if (
    uniqueThread &&
    start === 1 &&
    live.length >= 96 &&
    sample.length >= 96 &&
    screenLines[0].startsWith('› ') &&
    screenLines[0].slice(2) === uniqueQuestion()?.replaceAll('\n', ' ') &&
    emptyComposer(screen) &&
    sample.endsWith(live.slice(-96)) &&
    !turn.some((line) => /^\s*•\s/.test(line)) &&
    !messages.slice(0, -1).some((m) => plain(m.text).includes(live.slice(-96)))
  )
    return withStatuses(messages, screenLines, statuses)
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
