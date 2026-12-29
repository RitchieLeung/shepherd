import { $, el, btn, icon } from './board.js'

// Adapt the terminal's palette for a light surface. A dialog can itself
// have a background, so preserve contrasts between runs within it.
const ansi = [0x202333, 0xc43839, 0x138354, 0xb2790a, 0x4265c9, 0x994daf, 0x1887a7, 0xcccccc]
function rgb(color, direct) {
  if (direct) return [color >> 16, (color >> 8) & 255, color & 255]
  if (color < 16) return rgb(ansi[color % 8], true)
  if (color >= 232) return Array(3).fill(8 + (color - 232) * 10)
  return [36, 6, 1].map((divisor) => [0, 95, 135, 175, 215, 255][Math.floor((color - 16) / divisor) % 6])
}
function shade(channels, background) {
  const max = Math.max(...channels),
    range = max - Math.min(...channels)
  if (background) {
    const weight = 0.06 + range / 420
    return 'rgb(' + channels.map((c) => Math.round(255 - (255 - c) * weight)).join(',') + ')'
  }
  return 'rgb(' + channels.map((c) => Math.round(c * Math.min(1, 122 / (max || 1)))).join(',') + ')'
}

// Use the terminal grid, never the wording, ordering or numbering of menu items.
// Keep the original cell address even when the browser wraps a row on mobile.
function frame(term, mouse) {
  const buf = term.buffer.active,
    rows = []
  for (let y = 0; y < term.rows; y++) {
    const line = buf.getLine(buf.baseY + y)
    if (!line) continue
    const runs = []
    let end = 0
    for (let x = 0; x < line.length; x++) {
      const c = line.getCell(x)
      if (!c.getWidth()) continue
      const text = c.getChars() || ' '
      const style = [
        c.isInverse() ? 'highlight' : '',
        c.isBold() ? 'bold' : '',
        c.isUnderline() ? 'underline' : '',
      ]
        .join(' ')
        .trim()
      const bg = c.isInverse() || c.isBgDefault() ? '' : shade(rgb(c.getBgColor(), c.isBgRGB()), true)
      const fg = c.isInverse() || c.isFgDefault() ? '' : shade(rgb(c.getFgColor(), c.isFgRGB()), false)
      const prev = runs.at(-1)
      if (!mouse && prev?.style === style && prev.bg === bg && prev.fg === fg) prev.text += text
      else runs.push({ x: x + 1, y: y + 1, text, style, bg, fg })
      if (text.trim()) end = runs.length
    }
    runs.length = end
    if (end) runs.at(-1).text = runs.at(-1).text.trimEnd()
    if (line.isWrapped && rows.length) rows.at(-1).push(...runs)
    else rows.push(runs)
  }
  while (rows.length && !rows.at(-1).length) rows.pop()
  while (rows.length && !rows[0].length) rows.shift()
  return rows
}

// xterm exposes the tracking mode, but the coordinate encoding is negotiated
// independently. Only send clicks when cell-based SGR was explicitly enabled.
function mouseMode(term) {
  let sgr = false
  for (const final of ['h', 'l']) {
    term.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
      for (const code of params) {
        if ([1005, 1006, 1015, 1016].includes(code)) sgr = code === 1006 && final === 'h'
      }
      return false
    })
  }
  term.parser.registerEscHandler({ final: 'c' }, () => {
    sgr = false
    return false
  })
  return () => sgr && term.modes.mouseTrackingMode !== 'none'
}

export function promptCard(v, keys, write) {
  const box = $('#ask'),
    screen = $('#promptScreen'),
    more = $('#moreKeys'),
    extra = $('#extras'),
    answer = $('#answer')
  const mouse = mouseMode(v.term)
  let stamp = '',
    revision = '',
    rendering,
    pending = false
  function expand(open) {
    extra.hidden = !open
    more.setAttribute('aria-expanded', String(open))
  }
  more.onclick = () => {
    const bottom = atBottom()
    expand(extra.hidden)
    if (bottom) screen.scrollTop = screen.scrollHeight
  }
  function atBottom() {
    return screen.scrollHeight - screen.clientHeight - screen.scrollTop < 25
  }
  function ready() {
    return !box.hidden && v.online && v.blocked && !v.busy && !pending && !v.abort.signal.aborted
  }
  async function press(text) {
    if (!ready() || v.painting || rendering || !screen.childElementCount) return false
    pending = true
    const token = revision
    try {
      const ok = await write(text)
      return ok && token === revision && !v.abort.signal.aborted
    } finally {
      pending = false
    }
  }
  $('#promptBar').replaceChildren(more)
  $('#extraKeys').replaceChildren()
  for (const [name, key] of Object.entries(keys)) {
    const button = btn(name, '', () => press(key))
    if (['↑', '↓', 'Enter', 'Esc'].includes(name)) more.before(button)
    else $('#extraKeys').append(button)
  }
  $('#typeAnswer').onclick = async () => {
    const text = answer.value
    if (!text || /[\x00-\x1f\x7f-\x9f]/.test(text)) return
    const paste = v.term.modes.bracketedPasteMode ? '\x1b[200~' + text + '\x1b[201~' : text
    if ((await press(paste)) && answer.value === text) answer.value = ''
  }
  function paint() {
    rendering = 0
    if (box.hidden || v.abort.signal.aborted) return
    const clickable = mouse()
    const rows = frame(v.term, clickable)
    const next = JSON.stringify([clickable, rows])
    if (stamp === next) return
    const bottom = !screen.childElementCount || atBottom()
    stamp = next
    $('#mouseHint').hidden = !clickable
    const frag = document.createDocumentFragment()
    for (const runs of rows) {
      const line = el('div')
      if (!runs.length) line.textContent = ' '
      for (const { text, style, x, y, bg, fg } of runs) {
        const span = el('span', style, text)
        if (bg) span.style.backgroundColor = bg
        if (fg) span.style.color = fg
        if (clickable) {
          span.classList.add('mouseCell')
          span.onclick = (e) => {
            if (
              !e.isTrusted ||
              e.button ||
              e.detail !== 1 ||
              e.ctrlKey ||
              e.metaKey ||
              e.altKey ||
              e.shiftKey ||
              !window.getSelection().isCollapsed ||
              v.painting ||
              rendering ||
              !mouse() ||
              !span.isConnected
            )
              return
            const code = '\x1b[<0;' + x + ';' + y
            press(code + 'M' + (v.term.modes.mouseTrackingMode === 'x10' ? '' : code + 'm'))
          }
        }
        line.append(span)
      }
      frag.append(line)
    }
    screen.replaceChildren(frag)
    if (bottom) screen.scrollTop = screen.scrollHeight
  }
  function refresh() {
    if (!box.hidden && !rendering) rendering = requestAnimationFrame(paint)
  }
  function reset() {
    cancelAnimationFrame(rendering)
    rendering = 0
    box.hidden = true
    revision = stamp = answer.value = ''
    screen.replaceChildren()
    expand(false)
  }
  reset()
  v.abort.signal.addEventListener('abort', reset, { once: true })
  return {
    refresh,
    update(row, reading) {
      if (!v.blocked) {
        if (revision) reset()
        return
      }
      const menu = row.state !== 'blocked'
      $('#dismissPrompt').hidden = !menu
      const token = JSON.stringify([row.turn, row.promptId, menu])
      if (token !== revision) {
        reset()
        revision = token
        const title = menu
          ? '终端交互'
          : { question: '等待回答', permission: '请求授权', auth: '等待身份验证' }[row.kind] || '等待操作'
        $('#promptTitle').replaceChildren(
          icon(row.kind === 'permission' ? 'shield-check' : 'hand'),
          row.app + ' · ' + title,
        )
      }
      if (box.hidden && reading) stamp = ''
      box.hidden = !reading
      refresh()
    },
  }
}

// A CLI can take over its input area without publishing a blocked OSC record.
// Observe terminal modes at frame boundaries, including the initial replay.
// These are presentation hints only. They never select an option or send a key.
export function terminalModes(term, signal, change) {
  let hidden = false,
    drawing = false,
    erased = false,
    shown = false,
    timer
  function reset() {
    clearTimeout(timer)
    timer = undefined
    hidden = drawing = erased = false
    return false
  }
  for (const final of ['h', 'l']) {
    term.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
      for (const code of params) {
        if (code === 25) hidden = final === 'l'
        if (code === 2026) drawing = final === 'h'
      }
      return false
    })
  }
  term.parser.registerEscHandler({ final: 'c' }, reset)
  term.parser.registerCsiHandler({ final: 'J' }, ([mode]) => {
    if (mode === 3) erased = true
    return false
  })
  signal.addEventListener('abort', reset, { once: true })
  return {
    reset() {
      reset()
      shown = false
    },
    sample() {
      if (signal.aborted) return
      // A single redraw often hides and restores the cursor in separate packets.
      if (drawing || shown === hidden) {
        clearTimeout(timer)
        timer = undefined
      }
      if (drawing) return
      if (erased) {
        erased = false
        change(hidden, true)
        shown = hidden
      }
      if (shown !== hidden && !timer) {
        timer = setTimeout(() => {
          timer = undefined
          if (!signal.aborted && !drawing && shown !== hidden) {
            shown = hidden
            change(hidden, false)
          }
        }, 100)
      }
    },
  }
}
