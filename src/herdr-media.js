import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { documentName } from '../public/attachments.js'
import { check, InputError } from './board.js'

export function imageFiles(images) {
  check(Array.isArray(images) && images.length <= 3, '一次最多发送 3 张图片')
  let total = 0
  return images.map((value) => {
    check(typeof value === 'string' && value.length <= 8 * 1024 * 1024 + 32, '图片格式或大小不受支持')
    const [prefix, data, ...extra] = value.split(',')
    const ext = {
      'data:image/png;base64': 'png',
      'data:image/jpeg;base64': 'jpg',
      'data:image/webp;base64': 'webp',
    }[prefix]
    check(['jpg', 'png', 'webp'].includes(ext) && !!data && !extra.length, '仅支持 PNG、JPEG 和 WebP 图片')
    const b = Buffer.from(data, 'base64')
    total += b.length
    check(total <= 6 * 1024 * 1024, '图片合计不能超过 6 MB')
    const valid =
      ext === 'png'
        ? b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && b.toString('ascii', 12, 16) === 'IHDR'
        : ext === 'jpg'
          ? b.subarray(0, 3).toString('hex') === 'ffd8ff' && b.subarray(-2).toString('hex') === 'ffd9'
          : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
    check(valid && b.length >= 24 && data === b.toString('base64'), '图片内容无效')
    return { name: 'shepherd-' + randomUUID() + '.' + ext, data, bytes: b.length }
  })
}

export function attachmentFiles(images, documents) {
  const files = imageFiles(images)
  check(Array.isArray(documents) && files.length + documents.length <= 3, '一次最多发送 3 个附件')
  let total = files.reduce((sum, f) => sum + f.bytes, 0)
  for (const doc of documents) {
    const label = documentName(doc?.name)
    const data = doc?.data
    check(label && typeof data === 'string' && data && data.length <= 8 * 1024 * 1024, '文件名或大小不受支持')
    const buf = Buffer.from(data, 'base64')
    total += buf.length
    check(total <= 6 * 1024 * 1024, '附件合计不能超过 6 MiB')
    check(buf.length && buf.toString('base64') === data, '文件内容无效')
    const suffix = label.match(/\.[a-zA-Z0-9]{1,12}$/)?.[0] || '.bin'
    files.push({ label, name: 'shepherd-' + randomUUID() + suffix, data, bytes: buf.length })
  }
  return files
}

export async function putAttachments(rpc, terminal, files, text) {
  const paths = []
  for (const { name, data, bytes, label } of files) {
    const file = await rpc('terminal.put', { terminal, name, data }, 35000)
    check(
      file.bytes === bytes &&
        typeof file.path === 'string' &&
        file.path.startsWith('/') &&
        file.path.endsWith('/' + name) &&
        !/[\x00-\x1f\x7f-\x9f]/.test(file.path),
      '附件传输未完成',
      502,
    )
    if (label) text += (text ? '\n' : '') + '附件「' + label + '」：' + file.path
    else paths.push(file.path)
  }
  return { paths, text }
}

// terminal.send always presses Return after one paste. Codex needs each
// image path pasted separately, then the caption, then a single Return.
// Use a short-lived viewer at the existing geometry. Never expose this
// stream, file paths, or an arbitrary key interface to a web client.
export async function withViewer(path, signal, row, verify, callback) {
  const conn = createConnection({ path, signal })
  const timer = setTimeout(() => conn.destroy(Error('timeout')), 12000)
  const connected = Promise.withResolvers()
  let buffer = Buffer.alloc(0),
    hello = false,
    channel
  const send = (stream, data, kind = 0) => {
    check(!signal.aborted && !conn.destroyed, '连接已失效', 409)
    const payload = Buffer.from(data)
    const h = Buffer.alloc(9)
    h.writeUInt32LE(stream)
    h[4] = kind
    h.writeUInt32LE(payload.length, 5)
    conn.write(Buffer.concat([h, payload]))
  }
  const request = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params })
  conn.once('connect', () => conn.write(request(1, 'hello', { framed: true }) + '\n'))
  conn.on('error', connected.reject)
  conn.once('close', () => connected.reject(Error('closed')))
  conn.on('data', (chunk) => {
    try {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > 17 * 1024 * 1024) throw Error('limit')
      if (!hello) {
        const end = buffer.indexOf(10)
        if (end < 0) return
        const reply = JSON.parse(buffer.subarray(0, end))
        if (reply.id !== 1 || !reply.result) throw Error('hello')
        buffer = buffer.subarray(end + 1)
        hello = true
        send(
          0,
          request(2, 'terminal.attach', {
            terminal: row.address,
            cols: row.cols,
            rows: row.rows,
            resumed: true,
          }),
        )
      }
      while (buffer.length >= 9) {
        const length = buffer.readUInt32LE(5)
        if (buffer.length < 9 + length) return
        const ch = buffer.readUInt32LE(),
          kind = buffer[4]
        if (!ch) {
          const reply = JSON.parse(buffer.subarray(9, 9 + length))
          if (reply.id !== 2 || !reply.result?.channel) throw Error('attach')
          channel = reply.result.channel
          connected.resolve(reply.result.terminal)
        } else if (ch === channel) {
          if (kind === 2) throw Error('stream closed')
          if (kind === 0) {
            const n = Buffer.alloc(4)
            n.writeUInt32LE(length)
            send(ch, n, 1)
          }
        }
        buffer = buffer.subarray(9 + length)
      }
    } catch (e) {
      conn.destroy(e)
    }
  })
  try {
    verify(await connected.promise)
    return await callback((value) => send(channel, value))
  } finally {
    clearTimeout(timer)
    try {
      if (channel && !conn.destroyed && !signal.aborted) send(channel, '', 2)
    } finally {
      conn.destroy()
    }
  }
}
const compact = (s) => s.normalize('NFC').replace(/\s+/g, '')
// The input may wrap. Keep the full body and compare the model footer
// against the one on the reviewed, empty screen (excluding keyboard help).
export const activityHint = (s) => /^\s*New activity · Earlier messages available\. +esc latest\s*$/.test(s)
function composer(text, working = false) {
  const lines = text.trimEnd().split('\n')
  const start = lines.findLastIndex((l) => /^\s*›/.test(l))
  if (start < 0) return
  const footer = lines.findIndex((l, i) => i > start && /^\s*(?:gpt-[\w.-]+|o\d[\w.-]*)\s+\S+/i.test(l))
  if (footer < 0) return
  const rest = lines.slice(footer)
  if (
    rest.length > 1 &&
    ((working && rest.at(-1).trim() === 'tab to queue message') ||
      activityHint(rest.at(-1)) ||
      /\? (?:for )?shortcuts|← for agents|^\s*⚠\s*\d+ warnings? · f2 to view$/.test(rest.at(-1)))
  )
    rest.pop()
  if (rest.length > 3 || rest.slice(1).some((l) => /^\s*(?:gpt-|o\d|›)/i.test(l))) return
  const label = rest.join('\n').trimEnd()
  return {
    body: lines
      .slice(start, footer)
      .join('\n')
      .replace(/^\s*› ?/, '')
      .trimEnd(),
    footer: working ? label.replace(/\bContext \d+% (used|left)\b/gi, 'Context % $1') : label,
  }
}
export function emptyComposer(text) {
  const input = composer(text)
  return (
    !!input &&
    /^(?:Ask Codex to do anything|Write tests for @filename|Explain this codebase|Implement \{feature\}|Find and fix a bug in @filename|Improve documentation in @filename|Summarize recent commits|Run \/review on my current changes)$/i.test(
      input.body,
    )
  )
}
// Some Codex models animate single-dot braille glyphs on the blank
// composer. Only normalize the three decorated rows around a known empty
// placeholder. Any typed text, transcript or footer change is still signed.
export function stableScreen(text, agent) {
  if (agent !== 'Codex' || !/[⠁⠂⠄⠈⠐⠠⡀⢀]/.test(text)) return text
  const lines = text.split('\n')
  const i = lines.findLastIndex((l) => l.startsWith('›'))
  const dots = /^[ ⠁⠂⠄⠈⠐⠠⡀⢀]+$/
  if (i < 1 || !dots.test(lines[i - 1]) || !dots.test(lines[i + 1])) return text
  const body = lines[i].slice(1).replace(/^[ ⠁⠂⠄⠈⠐⠠⡀⢀]+|[ ⠁⠂⠄⠈⠐⠠⡀⢀]+$/g, '')
  lines.splice(i - 1, 3, '', '› ' + body, '')
  const stable = lines.join('\n')
  return emptyComposer(stable) ? stable : text
}
export function matchesComposer(original, text, expected, working = false) {
  const before = composer(original, working),
    after = composer(text, working)
  if (!before || !after || before.footer !== after.footer) return false
  return expected.startsWith('/') ? after.body === expected : compact(after.body) === compact(expected)
}
// An idle Claude prompt uses a non-breaking space after ❯. Its keyboard
// help can disappear after typing, but a custom status line must not change.
function claudeComposer(text, cols, pasted = false, working = false) {
  if (!Number.isSafeInteger(cols) || cols < 20 || cols > 10000) return
  const rule = '─'.repeat(cols)
  const lines = text.trimEnd().split('\n')
  const bottom = lines.lastIndexOf(rule)
  if (bottom < 2 || lines.length - bottom > 5) return
  const top = lines.lastIndexOf(rule, bottom - 1)
  if (top < 0 || top + 1 >= bottom) return
  const [first, ...rest] = lines.slice(top + 1, bottom)
  if (!/^❯[ \u00a0]/.test(first) || rest.some((l) => l && !l.startsWith('  '))) return
  const footer = lines.slice(bottom + 1)
  if (working && footer.length) {
    for (const [i, l] of footer.entries()) footer[i] = l.replace(/^(  Context +)[█░▓▒▏▎▍▌▋▊▉]+ +\d+%$/, '$1%')
    const last = footer.at(-1)
    if (/^\s+esc to interrupt(?: · ← for agents)?$/.test(last))
      footer[footer.length - 1] = '  ? for shortcuts'
    else footer[footer.length - 1] = last.replace(/ · esc to interrupt(?= · ← for agents$|$)/, '')
  }
  if (footer.some((l) => !l.startsWith('  ') || /❯|enter to|esc to|confirm/i.test(l))) return
  const help = footer
    .at(-1)
    ?.trim()
    .replace(/ · ← for agents$/, '')
  if (help === '? for shortcuts') footer.pop()
  else if (help === '⏸ manual mode on' || help?.endsWith('(shift+tab to cycle)'))
    footer[footer.length - 1] = help
  else if (!pasted) return
  let body = [first.slice(2), ...rest.map((l) => l.slice(2))].join('\n')
  if (
    working &&
    !pasted &&
    body === 'Press up to edit queued messages' &&
    lines.slice(0, top).some((l) => /^\s*⎿\s+Queued · ctrl\+enter to send now$/.test(l))
  )
    body = ''
  return { body, footer: footer.join('\n') }
}
export function emptyClaudeComposer(text, cols, working = false) {
  return claudeComposer(text, cols, false, working)?.body === ''
}
export function matchesClaudeComposer(original, text, expected, cols, working = false) {
  const before = claudeComposer(original, cols, false, working),
    after = claudeComposer(text, cols, true, working)
  // Claude may offer /autocompact next to /compact. Only accept the selected
  // built-in above the verified editor, never the neighboring setting.
  if (expected === '/compact' && after) {
    const lines = text.trimEnd().split('\n')
    const end = lines.lastIndexOf('─'.repeat(cols))
    const start = lines.lastIndexOf('─'.repeat(cols), end - 1)
    const selected = lines.slice(Math.max(0, start - 5), start).filter((line) => /^\s+❯ /.test(line))
    if (selected.length !== 1 || !/^\s+❯ \/compact\s+Free up context by summarizing\b/.test(selected[0]))
      return false
  }
  const unwrap = (s) => s.normalize('NFC').replaceAll('\n', '')
  return (
    before?.body === '' &&
    !!after &&
    before.footer === after.footer &&
    !!expected &&
    unwrap(after.body) === unwrap(expected)
  )
}
// Antigravity 1.6 keeps the composer between two full-width rules.
// Its '>' also occurs in selection dialogs. Check the trailing status area,
// not just the prompt glyph, and never accept a partial multiline draft.
function agyComposer(text, cols) {
  if (!Number.isSafeInteger(cols) || cols < 20 || cols > 10000) return
  const lines = text.trimEnd().split('\n')
  const rule = '─'.repeat(cols)
  const bottom = lines.length - 3
  if (
    bottom < 2 ||
    lines[bottom] !== rule ||
    !lines.at(-2).startsWith('\uee9c ') ||
    !/^Context\s+[█░▓▒▏▎▍▌▋▊▉]+\s+\d+%/.test(lines.at(-1))
  )
    return
  const top = lines.lastIndexOf(rule, bottom - 1)
  if (top < 0 || top + 1 >= bottom) return
  const [first, ...rest] = lines.slice(top + 1, bottom)
  if (!/^>(?: |$)/.test(first) || rest.some((l) => l && !l.startsWith('  '))) return
  // Agy renders native media ABOVE the input. The prompt can still show
  // its empty placeholder while another operator has already attached files.
  const previous = lines[top - 1]?.trim() || ''
  const media = previous.match(
    /^▸ 📎 ([1-3]) media attached(?: \(file, [^,()]+, image\/(?:png|jpeg|webp)\))?\s+\(ctrl\+o to expand\)$/,
  )
  // Expanded attachments can span more than one screen. Also reject a
  // truncated list when only its tail is still visible.
  if (!media) {
    const nearby = lines.slice(Math.max(0, top - 6), top).join('')
    if (
      /📎.*media(?:\(s\))? attached/i.test(nearby) ||
      /ctrl\+o to collapse|^\d+\. file · .* · (image|video)\//.test(previous)
    )
      return
  }
  return {
    count: Number(media?.[1] || 0),
    body: [first.slice(2), ...rest.map((l) => l.slice(2))].join('\n'),
    footer: lines.at(-2),
  }
}
function agyPlaceholder(body) {
  return (
    body === '' ||
    body === 'Accept-edits mode: file edits auto-approved (shift+tab to cycle)' ||
    body === 'Plan mode: research & plan only (shift+tab to cycle)' ||
    body === 'Auto mode: edits & safe commands auto-approved (shift+tab to cycle)'
  )
}
export function emptyAgyComposer(text, cols) {
  const input = agyComposer(text, cols)
  return !!input && !input.count && agyPlaceholder(input.body)
}
export function modelLabel(text, row) {
  const agy = row.agent === 'Antigravity'
  const input = agy ? agyComposer(text, row.cols) : row.agent === 'Codex' && composer(text)
  if (!input) return
  const label = input.footer
    .trim()
    .replace(/^\uee9c /, '')
    .split(/[│|·\n]/)[0]
    .trim()
  if (/^[\p{L}\d][\p{L}\d ._()+-]{0,64}$/u.test(label)) return label
}
export function matchesAgyComposer(original, text, expected, cols, count = 0) {
  const before = agyComposer(original, cols),
    after = agyComposer(text, cols)
  // Soft wraps and explicit line breaks look alike in terminal.read.
  const unwrap = (value) => value.normalize('NFC').replaceAll('\n', '')
  return (
    !!before &&
    !before.count &&
    !!after &&
    after.count === count &&
    before.footer === after.footer &&
    (expected === '/model' || expected === '/effort'
      ? after.body === expected
      : expected
        ? unwrap(after.body) === unwrap(expected)
        : agyPlaceholder(after.body))
  )
}
// Agy puts its highlighted built-in command below the editor. Only
// accept a single exact command with no text or attachments alongside it.
const agyHints = new Map([
  ['/config', /^Open settings panel$/],
  ['/model', /^Set a model, or run a single prompt on another model$/],
  ['/effort', /^Set the reasoning effort$/],
  ['/usage', /^View model quota usage$/],
  ['/context', /^Visualize current context usage$/],
  ['/compact', /^Compact the conversation now \(summarize history to free up the context window\)\.$/],
  ['/help', /^Show available commands and keybindings$/],
])
export function agyCommandEditor(next, command, cols) {
  const lines = next.trimEnd().split('\n')
  const index = lines.findLastIndex((l) => l.startsWith('> ' + command + ' '))
  if (
    index < 0 ||
    !agyHints.get(command)?.test(lines[index].slice(command.length + 2).trim()) ||
    lines.at(-3)?.trim() !== '↑/↓ Navigate · enter Select · tab Complete'
  )
    return
  const editor = [...lines.slice(0, index), ...lines.slice(-2)].join('\n')
  const parsed = agyComposer(editor, cols)
  if (parsed && !parsed.count && parsed.body === command) return editor
}
export function matchesAgyCommand(original, next, command, cols) {
  const editor = agyCommandEditor(next, command, cols)
  return !!editor && matchesAgyComposer(original, editor, command, cols)
}

// Ignore streamed output, but bind follow-ups to the same native editor.
export function workingFooter(text, row) {
  if (row.agent === 'Codex') return composer(text, true)?.footer
  if (row.agent === 'Antigravity') return agyComposer(text, row.cols)?.footer
  if (row.agent === 'Claude Code') return claudeComposer(text, row.cols, false, true)?.footer
}

// Only a queue attached to the current empty editor is actionable. Never
// infer a queue from the running state, web draft, or transcript history.
export function pendingInputs(text, row) {
  if (row.agent_status !== 'working') return
  const lines = text.trimEnd().split('\n')
  const items = []
  if (row.agent === 'Codex' && emptyComposer(text)) {
    const end = lines.findLastIndex((l) => /^\s*›/.test(l))
    const start = lines.lastIndexOf('• Queued follow-up inputs', end - 1)
    if (start < 0) return
    const entries = lines.slice(start + 1, end)
    while (entries.length && !entries.at(-1).trim()) entries.pop()
    if (!/^\s*⇧← edit last queued message$/.test(entries.pop())) return
    for (const line of entries) {
      if (line.startsWith('  ↳ ')) items.push(line.slice(4))
      else if (items.length && line.startsWith('    ')) items[items.length - 1] += '\n' + line.slice(4)
      else return
    }
  } else if (
    row.agent === 'Antigravity' &&
    emptyAgyComposer(text, row.cols) &&
    /[│|] Working$/.test(lines.at(-2))
  ) {
    const top = lines.lastIndexOf('─'.repeat(row.cols), lines.length - 4)
    for (let i = top - 1; i >= 0 && /^▸ /.test(lines[i]); i--) {
      if (/^▸ 📎|ctrl\+o to (expand|collapse)|^▸ (?:Ran|Running|Read|Edited|Searched|Called) /.test(lines[i]))
        break
      items.push(lines[i].slice(2))
    }
    items.reverse()
  } else if (row.agent === 'Claude Code' && emptyClaudeComposer(text, row.cols, true)) {
    const bottom = lines.lastIndexOf('─'.repeat(row.cols))
    if (!/^❯[ \u00a0]Press up to edit queued messages$/.test(lines[bottom - 1])) return
    const end = lines.findLastIndex((l) => /^  ⎿\s+Queued · ctrl\+enter to send now$/.test(l))
    if (end < 1 || lines.slice(end + 1, bottom - 2).some((l) => /^[❯●⏺] /.test(l))) return
    // Claude separates neighboring prompts with blank lines. Include them
    // in the proof, but the boundary with the current turn is ambiguous.
    let start = end - 1
    while (start >= 0 && (!lines[start] || /^(?:❯ |  )/.test(lines[start]))) start--
    for (const line of lines.slice(start + 1, end)) {
      if (line.startsWith('❯ ')) items.push(line.slice(2))
      else if (items.length && line) items[items.length - 1] += '\n' + line.slice(2)
    }
  }
  if (items.length && items.every((item) => item.trim() && !/^\s*[!\/]/m.test(item))) return items
}

// Reopen the CLI's own pending input, preserving its attachments. Never
// retype screen text. The queue must still match after any settings lookup.
async function recallPending(write, current, original, row, signal) {
  const items = pendingInputs(original, row)
  check(items, '排队消息已变化，请刷新', 409)
  if (row.agent === 'Claude Code') return // Ctrl+Enter works with an empty editor.
  const agy = row.agent === 'Antigravity'
  const expected = agy ? items.join('\n') : items.at(-1)
  write(agy ? '\x1b[A' : '\x1b[1;2D')
  for (let i = 0; i < 8; i++) {
    await delay(150, undefined, { signal })
    const next = await current(false)
    if (agy) {
      const input = agyComposer(next, row.cols)
      if (input && matchesAgyComposer(original, next, expected, row.cols, input.count)) return
    } else if (matchesComposer(original, next, expected, true)) return
  }
  throw new InputError('无法核对取回的排队消息，未提交，请在 Herdr 检查草稿', 409)
}

export function deliveryKey(agent, delivery, mode) {
  check(delivery === 'queue' || delivery === 'steer', '无效的发送方式')
  const queue = delivery === 'queue'
  if (agent === 'Codex') return queue ? '\t' : '\r'
  if (agent === 'Claude Code') return queue ? '\r' : '\x1b[13;5u'
  check(agent === 'Antigravity' && ['Queue', 'Send Immediately'].includes(mode), '无法核对排队设置', 409)
  return queue === (mode === 'Queue') ? '\r' : '\x1bm'
}

export function agySettings(text, original, cols) {
  const lines = text.trimEnd().split('\n')
  const start = lines.lastIndexOf('Settings')
  if (
    start < 1 ||
    lines[start - 1] !== '─'.repeat(cols) ||
    lines[start + 1] !== '' ||
    lines[start + 2] !== '  Search:' ||
    lines.at(-2) !== agyComposer(original, cols)?.footer ||
    !lines.at(-1).startsWith('Context ')
  )
    return
  const body = lines.slice(start + 3, -2).filter((l) => l.trim())
  if (!/^Keyboard: ↑\/↓ Navigate +←\/→ Change +enter Select +esc Clear Search\/Exit$/.test(body.at(-1)))
    return
  const options = body.filter((l) => /^  Queued Messages +/.test(l))
  return {
    mode:
      options.length === 1
        ? options[0].match(/^  Queued Messages +(Queue|Send Immediately)$/)?.[1]
        : undefined,
  }
}

// Alt+M inverts the user preference, which can differ on each remote host.
// Read the native panel without changing it. Never send Escape to an unverified prompt.
async function agyQueueMode(write, current, original, cols, signal) {
  async function waitFor(matches) {
    for (let i = 0; i < 10; i++) {
      await delay(150, undefined, { signal })
      const next = await current(false)
      if (matches(next)) return next
    }
    throw new InputError('未能核对 agy 排队设置，请在 Herdr 检查输入框', 409)
  }
  write('\x1b[200~/config\x1b[201~')
  await waitFor((s) => matchesAgyCommand(original, s, '/config', cols))
  write('\r')
  const panel = await waitFor((s) => agySettings(s, original, cols))
  const mode = agySettings(panel, original, cols).mode
  write('\x1b')
  await waitFor((s) => emptyAgyComposer(s, cols) && matchesAgyComposer(original, s, '', cols))
  return mode
}
export async function submitInput({ path, signal, row, paths, text, verify, current, escape, delivery }) {
  return withViewer(path, signal, row, verify, async (write) => {
    const screen = await current(true)
    if (escape) {
      write('\x1b')
      await delay(160, undefined, { signal })
      return
    }
    const working = !!delivery
    const agy = row.agent === 'Antigravity'
    const claude = row.agent === 'Claude Code'
    const empty = (s) =>
      claude
        ? emptyClaudeComposer(s, row.cols, working)
        : agy
          ? emptyAgyComposer(s, row.cols)
          : emptyComposer(s)
    check(empty(screen), '请先在原终端清空输入框', 409)
    const mode = working && agy ? await agyQueueMode(write, current, screen, row.cols, signal) : undefined
    const promote = delivery === 'promote'
    const key = working ? deliveryKey(row.agent, promote ? 'steer' : delivery, mode) : '\r'
    if (promote) {
      check(!paths.length && !text, '插队不能附带新消息')
      const latest = agy ? await current(true) : screen
      await recallPending(write, current, latest, row, signal)
    }
    let expected = ''
    async function paste(value, display, count = 0) {
      write('\x1b[200~' + value + '\x1b[201~')
      expected += display
      for (let i = 0; i < 12; i++) {
        await delay(i === 0 ? 230 : 150, undefined, { signal })
        const next = await current(false)
        if (
          claude
            ? matchesClaudeComposer(screen, next, expected, row.cols, working)
            : agy
              ? text.startsWith('/')
                ? matchesAgyCommand(screen, next, text, row.cols)
                : matchesAgyComposer(screen, next, expected, row.cols, count)
              : matchesComposer(screen, next, expected, working)
        )
          return
      }
      throw new InputError('未能核对输入内容，未按下回车，请检查原终端草稿', 409)
    }
    for (const [i, p] of paths.entries())
      await paste(p, agy ? '' : (claude && i ? ' ' : '') + '[Image #' + (i + 1) + ']', i + 1)
    if (text) await paste(text, text, paths.length)
    write(key)
    if (!working) return delay(550, undefined, { signal })
    // A running turn is not a receipt. Check the editor after one keypress
    // and never retry a key if the turn ended or the connection changed.
    try {
      for (let i = 0; i < 8; i++) {
        await delay(180, undefined, { signal })
        const next = await current(false)
        if (
          empty(next) &&
          (!promote ||
            agy ||
            JSON.stringify(pendingInputs(next, row)) !== JSON.stringify(pendingInputs(screen, row)))
        )
          return next
      }
    } catch {
      // The key may have reached the CLI even after losing the route.
    }
    throw new InputError('未能确认送达，请先核对会话内容，避免重复发送', 502)
  })
}
