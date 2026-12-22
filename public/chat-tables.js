// Herdr exports the rendered terminal, without the original Markdown. Codex
// uses spaced rules, agy uses vertical bars with intersections in the rule.
const ruler = /^ *[─━═]{2,}(?:(?: +|[┼╋╂╬])[─━═]{2,})+ *$/
const vertical = /[│┃║]/
const wide =
  /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u
export function width(text) {
  let n = 0
  for (const ch of text) {
    if (/[\p{Mark}\p{Cf}]/u.test(ch)) continue
    n += wide.test(ch) ? 2 : 1
  }
  return n
}

function layout(line) {
  if (!ruler.test(line)) return
  const columns = Array.from(line.matchAll(/[─━═]+/g), (m) => ({ start: m.index, size: m[0].length }))
  if (columns.length > 64) return
  return { columns, bars: /[┼╋╂╬]/.test(line) }
}

function readRow(line, { columns, bars }) {
  if (!line.trim()) return
  if (bars) {
    const parts = line.split(vertical)
    if (parts.length === columns.length) return parts.map((s) => s.trim())
    return
  }
  // A header can lose its initial space at the start of a message. Fully
  // populated rows normally have two or more spaces between their cells.
  const fields = line.trim().split(/ {2,}/)
  if (fields.length === columns.length) return fields
  // A soft wrap can occupy just one of the columns. Locate each fragment
  // by its display offset, counting a CJK character as two terminal cells.
  const parts = columns.map(() => '')
  let x = 0,
    col = 0
  for (const ch of line) {
    while (col + 1 < columns.length && x >= columns[col + 1].start) col++
    if (ch !== ' ' && (x < columns[col].start || x >= columns[col].start + columns[col].size)) return
    parts[col] += ch
    x += width(ch)
  }
  return parts.map((s) => s.trim())
}

// Agy doesn't draw lines between body rows. A previously empty column
// starting again is a new row. If all columns continue, check whether
// the next words would have fit on the preceding physical line.
function continues(prev, next, { columns, bars }) {
  if (!prev) return false
  if (!next[0]) return true
  if (!bars && next.slice(1).some((s) => !s)) return true
  // A compact grid of short labels can fill every available position even
  // when each line is a new record. Don't merge on width alone there.
  if (!prev.some((part) => width(part) > 8)) return false
  return next.every((part, i) => {
    if (!part) return true
    if (!prev[i]) return false
    const remaining = columns[i].size - 2 - width(prev[i])
    return width(part.split(' ', 1)[0]) + 1 > remaining
  })
}

function append(left, right, previous, size) {
  // Long identifiers and file:line ranges may be broken mid-token.
  const splitToken = width(previous) >= size - 3 && /[./_:][a-z0-9]+$/i.test(previous)
  const space = !splitToken && /[a-z0-9]$/i.test(previous) && /^[a-z0-9]/i.test(right)
  return left + (space ? ' ' : '') + right
}

function tableAt(lines, start, grid) {
  const candidate = readRow(lines[start - 1] || '', grid)
  const header = candidate?.every(Boolean) ? candidate : undefined
  const rows = []
  let prev
  let i = start + 1
  for (; i < lines.length; i++) {
    const line = lines[i]
    const divider = layout(line)
    if (divider) {
      if (!prev || divider.bars !== grid.bars || divider.columns.length !== grid.columns.length) break
      prev = undefined
      continue
    }
    const parts = readRow(line, grid)
    if (!parts) break
    if (!parts.some(Boolean)) {
      prev = undefined
      continue
    }
    if (!grid.bars && parts[0] && !parts.slice(1).some(Boolean)) {
      // Don't absorb a paragraph that starts directly after the final row.
      if (!prev || !/^ +/.test(line) || width(prev[0]) + 3 < grid.columns[0].size) break
    }
    if (continues(prev, parts, grid)) {
      const row = rows.at(-1)
      for (let k = 0; k < parts.length; k++)
        if (parts[k]) row[k] = append(row[k], parts[k], prev[k], grid.columns[k].size)
    } else rows.push([...parts])
    prev = parts
  }
  if (!rows.length) return
  if (header) rows.unshift(header)
  if (rows.length === 1) rows.unshift(grid.columns.map(() => ''))
  rows.splice(
    1,
    0,
    grid.columns.map(() => '---'),
  )
  const markdown = rows.map((row) => '| ' + row.map((s) => s.replaceAll('|', '\\|')).join(' | ') + ' |')
  return { markdown, header, end: i }
}

export function terminalTables(text) {
  if (!/[─━═]{2,}/.test(text)) return text
  const lines = text.split('\n')
  const result = []
  let fence
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (fence) {
      if (fence.test(line)) fence = undefined
      result.push(line)
      continue
    }
    const open = line.match(/^ *(`{3,}|~{3,})/)
    if (open) fence = new RegExp('^ *' + open[1][0] + '{' + open[1].length + ',}\\s*$')
    const grid = layout(line)
    const table = grid && tableAt(lines, i, grid)
    if (!table) {
      result.push(line)
      continue
    }
    if (table.header) result.pop()
    result.push('', table.markdown.join('\n'), '')
    i = table.end - 1
  }
  return result.join('\n')
}
