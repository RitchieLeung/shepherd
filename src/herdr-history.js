import { createHash } from 'node:crypto'
import { check } from './board.js'

const pageChars = 160000
const directLines = [200, 600, 1200, 2400, 4800, 9600, 16000]
const stitchedLines = [200, 500, 1000]
const changed = '会话已更新，请返回最新消息后重新查看历史'
const digest = (text) => createHash('sha256').update(text).digest('base64url')

// Core accepts a depth from the bottom, not an offset. Authenticate both
// the next depth and the overlap without retaining screen text on the server.
export function historyPaging(sign, session, row, cursor) {
  const seal = ({ kind, lines, offset, anchor }) =>
    sign(session, row, ['history', kind, lines, offset, anchor])
  const next = (kind, lines, offset, anchor) => {
    const data = { kind, lines, offset, anchor }
    return { ...data, proof: seal(data) }
  }
  if (cursor !== undefined) check(cursor && cursor.proof === seal(cursor), changed, 409)
  const original = cursor?.kind === 'messages'
  return {
    original,
    lines: cursor?.lines ?? directLines[0],
    messages(page, screen) {
      const anchor = digest(screen)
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
      // A stitched read scrolls the native UI. Pinned rows and the footer
      // can differ between reads, so replace the entire window in this mode.
      const stitched = how === 'stitched'
      const depths = stitched ? stitchedLines : directLines
      const offset = cursor?.offset || 0
      if (offset) check(text.length >= offset && digest(text.slice(-offset)) === cursor.anchor, changed, 409)
      const end = text.length - offset
      const first = Math.max(0, end - pageChars)
      let start = first
      if (first && !stitched) {
        const line = text.indexOf('\n', first)
        if (line >= 0 && line < end - 1) start = line + 1
        else if (/[\uDC00-\uDFFF]/.test(text[first])) start++
      }
      const chunk = text.slice(start, end)
      const count = text.split('\n').length
      const full = end > 0 && count >= lines + (stitched ? row.rows || 1 : 0)
      const depth = start && !stitched ? lines : full && depths.find((n) => n > lines)
      const limit = (stitched && start > 0) || (!depth && full) || text.length - start >= 1000000
      let more
      if (!limit && depth && chunk && (how === 'history' || stitched)) {
        more = stitched
          ? next(how, depth, 0)
          : next(how, depth, text.length - start, digest(text.slice(start)))
      }
      return {
        text: chunk,
        historyPage: {
          prepend: !!offset,
          next: more,
          limitLines: stitched && limit && !start ? lines : undefined,
          reason: more ? undefined : limit ? 'limit' : !result.complete ? 'partial' : 'start',
        },
      }
    },
  }
}
