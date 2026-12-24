import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { screenMessages } from '../public/chat.js'
import { codexScrollHeader, codexWorking, terminalMarkers } from '../public/chat-status.js'
import { labelText } from './previews.js'
import { transcriptPage, verify } from './transcript.js'

const worker = readFileSync(new URL('./native-reader.py', import.meta.url), 'utf8')
const plain = (text) =>
  text
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase()

function pairProof(question, answer) {
  const head = Array.from(plain(answer)).slice(0, 96)
  if (head.length !== 96 || plain(question).length < 12) return
  return (
    'pair:' +
    createHash('sha256')
      .update(plain(question) + '\0' + head.join(''))
      .digest('hex')
  )
}

function scrolledPair(screen) {
  const lines = screen.trimEnd().split('\n')
  const editor = lines.findLastIndex((l) => /^› /.test(l))
  if (editor < 0) return
  lines.splice(editor)
  const index = lines.findLastIndex((l) => /^› /.test(l))
  const answer = lines.slice(index + 1).findIndex((l) => l.trim())
  if (index < 0 || answer < 0 || !/^• /.test(lines[index + 1 + answer])) return
  return pairProof(lines[index].slice(2), lines.slice(index + 1 + answer).join('\n'))
}

// A cold client may only see the middle of a long reply. No question,
// tool row or editor is allowed inside this sample. The worker needs only
// its digest and the first codepoint to locate candidate windows.
function fragmentProof(screen) {
  const lines = screen.trimEnd().split('\n')
  const editor = lines.findLastIndex((l) => /^› /.test(l))
  if (editor < 1) return
  const sticky = codexScrollHeader(lines)
  const prefix = sticky ? plain(lines[1].slice(2)) : undefined
  if (sticky && prefix.length < 80) return
  const body = lines.slice(sticky ? 2 : 0, editor)
  if (body.some((l) => /^›/.test(l))) return
  const blocks = body.join('\n').split(/^(?!  |\s*$).*$/m)
  for (const block of blocks) {
    const chars = Array.from(plain(block))
    if (chars.length < 160) continue
    const fragment = chars.slice(0, 160).join('')
    if (new Set(fragment).size < 12) continue
    return {
      fragment,
      prefix,
      proof: 'part:' + fragment.codePointAt(0) + ':' + createHash('sha256').update(fragment).digest('hex'),
    }
  }
}

// Shared daemon clients hold no writer FD. Bind a tool-heavy turn to its
// question and first progress report, which survive later tool repaints.
function turnProof(messages, rendered = false) {
  const i = messages.findLastIndex((m) => m.role === 'user')
  if (i < 0) return
  const turn = messages.slice(i + 1)
  const first = turn.find((m) => m.role === 'assistant')
  if (!first || (rendered && turn.length < 2)) return
  const question = plain(messages[i].text)
  const prefix = Array.from(plain(rendered ? first.text : labelText(first.text))).slice(0, 48)
  if (question.length < 12 || prefix.length < 48) return
  return (
    'turn:' +
    createHash('sha256')
      .update(question + '\0' + prefix.join(''))
      .digest('hex')
  )
}

function codexProof(screen, working) {
  const lines = screen.trimEnd().split('\n')
  const editor = lines.findLastIndex((line) => /^\s*›/.test(line))
  if (editor < 0 || /^\s*›\s*\//.test(lines[editor])) return
  lines.splice(editor)
  if (working) {
    const busy = lines.findLastIndex((line) => codexWorking.test(line))
    if (busy < 0 || lines.slice(busy + 1).some((line) => line.trim() && !/^\s*└ Tip: /.test(line))) return
    lines.splice(busy)
    const progress = turnProof(screenMessages(screen, 'Codex'), true)
    if (progress) return progress
  }
  const { statuses } = terminalMarkers(lines, 'Codex')
  const tail = Array.from(plain(lines.filter((_, i) => !statuses.has(i)).join(''))).slice(-28)
  if (tail.length === 28) return createHash('sha256').update(tail.join('')).digest('hex')
}

// The PID binding is authoritative. A stale index (e.g. /clear) must not
// replace live output. Check only the visible end, not terminal role guesses.
function verifyTail(messages, row, screen) {
  const codex = row.agent === 'Codex'
  if (codex) {
    const verified = verify(messages, row, screen, true)
    if (verified || !/^ {16,}‹ *\n› /.test(screen)) return verified
  }
  const last = messages.at(-1)
  if (last?.role !== 'assistant') return
  const shown = screenMessages(screen, row.agent)
  const end = shown.findLastIndex((m) => m.role === 'assistant' || m.role === 'user')
  if (end < 0) return
  const tail = plain(shown[end].text)
  const reply = plain(labelText(last.text))
  if (!reply) return
  // Tables, links and numbered lists often differ in their middle once rendered.
  // Match both ends in order, even if the TUI joined the question to the reply.
  const n = Math.min(20, Math.floor(reply.length * 0.4))
  const start = tail.indexOf(reply.slice(0, n))
  const anchored = n >= 14 && start >= 0 && start + n <= tail.length - n && tail.endsWith(reply.slice(-n))
  // Reflowed tables can hide the head and scramble middle cells. Require
  // a long, unique suffix plus the clipped question for a Codex sticky row.
  const suffix = reply.slice(-160)
  const clipped =
    reply.length > 160 &&
    shown[end].role === 'assistant' &&
    tail.endsWith(suffix) &&
    reply.indexOf(suffix) === reply.length - suffix.length &&
    !messages.slice(0, -1).some((m) => plain(labelText(m.text)).includes(suffix))
  if (codex) {
    const prefix = plain(screen.split('\n')[1].slice(2))
    const user = messages.findLast((m) => m.role === 'user')
    if (
      !clipped ||
      !user ||
      prefix.length < 80 ||
      !plain(user.text).startsWith(prefix) ||
      messages.some((m) => m !== user && m.role === 'user' && plain(m.text).startsWith(prefix))
    )
      return
  } else if (
    !(
      anchored ||
      tail.endsWith(reply) ||
      (tail.length >= 28 && reply.endsWith(tail)) ||
      (clipped && !shown.some((m) => m.role === 'user'))
    )
  )
    return
  if (reply.length < 12) {
    const question = messages.findLast((m) => m.role === 'user')
    const visible = shown.slice(0, end).findLast((m) => m.role === 'user')
    if (
      !question ||
      !visible ||
      plain(question.text).length < 6 ||
      plain(visible.text) !== plain(question.text)
    )
      return
  }
  return [...messages, ...shown.slice(end + 1).filter((m) => m.role === 'status' || m.role === 'recap')]
}

// A CLI can flush the user's turn before a response has finished streaming.
// Keep transient output separate from the saved record and its pagination.
function continuation(messages, row, screen) {
  const last = messages.at(-1)
  if (last?.role !== 'user') return
  const compact = (s) => s.normalize('NFC').replace(/\s+/gu, '')
  const question = compact(last.text)
  if (
    question.length < 8 ||
    messages.slice(0, -1).some((m) => m.role === 'user' && compact(m.text) === question)
  )
    return
  const shown = screenMessages(screen, row.agent)
  const i = shown.findLastIndex((m) => m.role === 'user')
  if (i < 0 || compact(shown[i].text) !== question) return
  return shown.slice(i + 1).filter((m) => m.role === 'assistant' || m.role === 'activity')
}

// agy can repaint a historical fragment without a scroll marker. Its
// process lock selects the conversation. Check the *end* of the visible
// text against older content so an unsaved stream isn't mistaken for it.
function earlierAgyReply(messages, screen) {
  const last = screenMessages(screen, 'Antigravity').findLast(
    (m) => m.role === 'assistant' || m.role === 'user',
  )
  if (last?.role !== 'assistant') return false
  const tail = plain(last.text).slice(-96)
  if (tail.length < 28) return false
  return messages.some((m, i) => {
    if (m.role !== 'assistant') return false
    const reply = plain(labelText(m.text))
    return reply.includes(tail) && (i < messages.length - 1 || !reply.endsWith(tail))
  })
}

// Only inspect CLI chrome by the editor. Never take a quotation in the
// conversation as a reason to change the current turn or send a key.
export function scrolledViewport(agent, screen) {
  const lines = screen.trimEnd().split('\n').slice(-16)
  if (agent === 'Codex') {
    const editor = lines.findLastIndex((l) => /^\s*›/.test(l))
    return (
      editor >= 0 &&
      (lines
        .slice(Math.max(0, editor - 3), editor)
        .some((l) => /^\s*(?:New activity · )?↓ Back to bottom · esc\s*$/.test(l)) ||
        /^\s*(?:(?:New activity · )?enter\/esc latest · \? shortcuts|New activity · Earlier messages available\. +esc latest)/.test(
          lines.at(-1),
        ))
    )
  }
  if (agent === 'Claude Code') {
    const editor = lines.findLastIndex((l) => /^❯[ \u00a0]/.test(l))
    return (
      editor >= 2 &&
      /^─{20,}$/.test(lines[editor - 1]) &&
      lines
        .slice(Math.max(0, editor - 5), editor - 1)
        .some((l) => /Jump to bottom (?:\(click\) ↓|· .+ to scroll)\s*$/.test(l))
    )
  }
  return false
}

export async function gatewayPage(row, screen, before, rpc, pinned, native) {
  const scrolled = scrolledViewport(row.agent, screen)
  const working = row.agent_status === 'working'
  const local = await transcriptPage(
    row,
    screen,
    before,
    undefined,
    pinned?.binding,
    scrolled,
    pinned?.source,
    native?.saved,
    !!native,
    native?.stoppedAt,
  )
  if (local) return local
  if (
    !row.reported ||
    row.agent !== row.report ||
    (!native && !['idle', 'done', 'working'].includes(row.agent_status)) ||
    !['Antigravity', 'Claude Code', 'Codex'].includes(row.agent) ||
    !Number.isSafeInteger(row.rootPid) ||
    row.rootPid <= 0 ||
    !row.cwd?.startsWith('/') ||
    (!row.agentPid && !(row.remote && !row.foreground && row.agent === 'Codex'))
  )
    return
  try {
    const part = scrolled && row.agent === 'Codex' && !pinned ? fragmentProof(screen) : undefined
    const proof =
      row.agent === 'Codex'
        ? before !== undefined && !screen
          ? pinned?.proof
          : scrolled
            ? pinned?.proof || scrolledPair(screen) || part?.proof
            : codexProof(screen, working)
        : undefined
    const on = row.remote ? row.address.slice(0, row.address.lastIndexOf('/')) : undefined
    if (row.remote && !on) return
    // No client-supplied paths, commands, host names or terminal input.
    // A fixed program reads only session data on the terminal's own Core.
    const input = Buffer.from(
      JSON.stringify({
        agent: row.agent,
        pid: row.agentPid,
        root: row.rootPid,
        cwd: row.cwd,
        proof,
        before,
        locator: native?.saved?.locator,
        anchor: native?.saved?.anchor,
        advance: native?.saved?.advance,
        stoppedAt: native?.stoppedAt,
        startedAt: working && native?.saved ? row.state_change_seq : undefined,
      }),
    ).toString('base64')
    const result = await rpc(
      'machine.exec',
      { on, argv: ['/usr/bin/python3', '-I', '-B', '-c', worker], input, timeout: 2 },
      3000,
    )
    if (
      result.code !== 0 ||
      result.timed_out ||
      result.truncated ||
      typeof result.stdout !== 'string' ||
      result.stdout.length > 1200000
    )
      return
    const page = JSON.parse(Buffer.from(result.stdout, 'base64').toString('utf8'))
    if (
      !page ||
      !/^[0-9a-f]{64}$/.test(page.binding) ||
      !Number.isSafeInteger(page.before) ||
      page.before < 0 ||
      (before !== undefined && page.before >= before) ||
      !Array.isArray(page.messages) ||
      page.messages.length > 80
    )
      return
    let remaining = 140000
    const messages = []
    for (const { role, text } of page.messages) {
      if (
        !['user', 'assistant'].includes(role) ||
        typeof text !== 'string' ||
        !text.trim() ||
        (remaining -= text.length) < 0
      )
        return
      messages.push({ role, text })
    }
    const direct = page.direct === true && /^[0-9a-f]{64}$/.test(page.source)
    const locator = /^[0-9a-f]{64}$/.test(page.source) ? page.source : undefined
    const anchor = /^[0-9a-f]{64}$/.test(page.anchor) ? page.anchor : undefined
    if (native && !screen) {
      if (
        !direct &&
        !(
          locator &&
          anchor &&
          native.saved?.locator === locator &&
          ((!native.saved.advance && native.saved.anchor === anchor) || page.indexed === true)
        )
      )
        return
      return { messages, before: page.before, binding: page.binding, direct, locator, anchor }
    }
    const sameSource = direct && pinned?.source === page.source
    const same = pinned?.binding === page.binding && (!pinned.source || sameSource)
    if (!screen && before === undefined && !direct) return
    const progress =
      working &&
      proof?.startsWith('turn:') &&
      before === undefined &&
      /^[0-9a-f]{64}$/.test(page.source) &&
      proof === turnProof(messages) &&
      (!scrolled || pinned?.source === page.source)
    if (scrolled && !direct && !same && !progress) {
      const last = messages.at(-1)
      const user = messages.findLast((m) => m.role === 'user')
      if (pinned || !user || last?.role !== 'assistant') return
      const reply = labelText(last.text)
      if (part) {
        if (proof !== part.proof || !plain(reply).includes(part.fragment)) return
        if (
          part.prefix &&
          (!plain(user.text).startsWith(part.prefix) ||
            messages.some((m) => m !== user && m.role === 'user' && plain(m.text).startsWith(part.prefix)))
        )
          return
      } else if (!proof?.startsWith('pair:') || proof !== pairProof(user.text, reply)) return
    }
    const earlier = direct && row.agent === 'Antigravity' && earlierAgyReply(messages, screen)
    const detached = scrolled || earlier || (!screen && direct)
    let stream =
      direct && working && screen && !detached && before === undefined
        ? continuation(messages, row, screen)
        : undefined
    if (progress && !scrolled) {
      const shown = screenMessages(screen, 'Codex')
      const end = plain(labelText(messages.at(-1).text))
      const i = shown.findLastIndex((m) => m.role === 'assistant' && plain(m.text) === end)
      if (i >= 0 && i > shown.findLastIndex((m) => m.role === 'user'))
        stream = shown.slice(i + 1).filter((m) => m.role === 'assistant' || m.role === 'activity')
    }
    const checked =
      before !== undefined || detached || stream || progress || (same && !working)
        ? messages
        : verifyTail(messages, row, screen) ||
          // A process lock and the already verified file identify a live
          // conversation even when the viewport has no scroll indicator.
          (sameSource && messages.at(-1)?.role === 'assistant' ? messages : undefined)
    if (checked?.length || (checked && before !== undefined))
      return {
        locator,
        anchor,
        direct,
        messages: checked,
        stream,
        before: page.before,
        binding: page.binding,
        source: direct || progress ? page.source : undefined,
        proof,
        earlier,
      }
  } catch {
    // Unsupported CLI, missing Python, or a concurrent write: use the terminal.
  }
}
