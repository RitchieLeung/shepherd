import { createHash } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { observeHistory } from './herdr-media.js'
import { check } from './board.js'

const pageChars = 160000
const directLines = [200, 600, 1200, 2400, 4800, 9600, 16000]
const changed = '会话已更新，请返回最新消息后重新查看历史'
const digest = (text) => createHash('sha256').update(text).digest('base64url')

// terminal.read with a positive line count can scroll the actual CLI.
// The read-only observer returns main-screen scrollback in a single paint.
// Never expose the underlying shell when an alternate screen is active.
export async function terminalHistory(path, signal, row, verify, lines) {
  const paint = await observeHistory(path, signal, row, verify, lines)
  const start = paint.indexOf('\x1b[H\x1b[2J')
  const end = paint.search(/\x1b\[\?9001[lh]/)
  if (start < 0 || end <= start || /\x1b\[\?(?:1049|1047|47)h/.test(paint)) return
  const body = paint.slice(start + 7, end)
  const text = stripVTControlCharacters(body.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, ''))
    .replace(/\r\n/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
    .trimEnd()
  return text ? { text, how: 'history', complete: true } : undefined
}

// Core accepts a depth from the bottom, not an offset. Authenticate both
// the next depth and the overlap without retaining screen text on the server.
export function historyPaging(sign, session, row, cursor, viewId) {
  const seal = ({ kind, lines, offset, anchor }) =>
    sign(session, kind === 'messages' ? {} : row, ['history', viewId, kind, lines, offset, anchor])
  const next = (kind, lines, offset, anchor) => {
    const data = { kind, lines, offset, anchor }
    return { ...data, proof: seal(data) }
  }
  if (cursor !== undefined) check(cursor && cursor.proof === seal(cursor), changed, 409)
  const original = cursor?.kind === 'messages'
  return {
    original,
    lines: cursor?.lines ?? directLines[0],
    messages(page) {
      const anchor = digest(page.binding)
      if (original) check(cursor.anchor === anchor, changed, 409)
      return {
        prepend: original,
        next: page.before ? next('messages', 0, page.before, anchor) : undefined,
        reason: page.before ? undefined : 'start',
      }
    },
    terminal(result) {
      const { how, why, text } = result
      const lines = cursor?.lines ?? directLines[0]
      if (cursor) check(cursor.kind === how && !why, changed, 409)
      if (how === 'screen' || why)
        return {
          text: text.slice(-pageChars),
          historyPage: { prepend: false, reason: why === 'working' ? 'working' : 'unavailable' },
        }
      const offset = cursor?.offset || 0
      if (offset) check(text.length >= offset && digest(text.slice(-offset)) === cursor.anchor, changed, 409)
      const end = text.length - offset
      const first = Math.max(0, end - pageChars)
      let start = first
      if (first) {
        const line = text.indexOf('\n', first)
        if (line >= 0 && line < end - 1) start = line + 1
        else if (/[\uDC00-\uDFFF]/.test(text[first])) start++
      }
      const chunk = text.slice(start, end)
      const count = text.split('\n').length
      const full = end > 0 && count >= lines
      const depth = start ? lines : full && directLines.find((n) => n > lines)
      const limit = (!depth && full) || text.length - start >= 1000000
      const more =
        !limit && depth && chunk && how === 'history'
          ? next(how, depth, text.length - start, digest(text.slice(start)))
          : undefined
      return {
        text: chunk,
        historyPage: {
          prepend: !!offset,
          next: more,
          reason: more ? undefined : limit ? 'limit' : !result.complete ? 'partial' : 'start',
        },
      }
    },
  }
}
