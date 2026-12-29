import { Terminal } from './terminal.js'
import { Unicode11Addon } from './unicode.js'
import { $, el, icon, btn, board, menu, post, action, mark, dot, meta, color, modal, toast } from './board.js'
import { promptCard, terminalModes } from './prompt.js'
import { chat } from './chat.js'
import { stage, commands, label, submissionKey, compactActivity } from './model.js'
const draft = $('#draft'),
  reader = $('#reader'),
  viewport = $('#viewport'),
  control = $('#control')
const drafts = new Map()
let active,
  current,
  reading = true,
  font = Number(localStorage.getItem('live.font')) || 13
function notice(s = '') {
  $('#notice').textContent = s
  $('#notice').hidden = !s
}
// Manual commands can outlive the open view. Keep feedback bound to the
// originating terminal and turn. A timeout is never a success receipt.
const compacting = new Map()
function activity() {
  const box = $('#activity')
  const v = active
  if (!v) {
    box.hidden = true
    return
  }
  const pending = compacting.get(current.id)
  if (pending && (pending.turn !== current.turn || v.attention || (pending.started && !v.working))) {
    compacting.delete(current.id)
    clearTimeout(pending.timer)
    v.dirty = true
    home.reload()
  } else if (pending && v.working) pending.started = true
  const manual = compacting.has(current.id)
  const compact = manual || (v.working && (v.compactSignal || current.compacting))
  let message = ''
  if (v.online && reading && !v.attention) {
    if (v.preparing) message = '正在准备附件…'
    else if (v.uploading) message = '正在发送附件…'
    else if (compact) message = manual && !v.working && !v.busy ? '等待压缩响应…' : '正在压缩上下文…'
    else if (v.busy) message = '正在发送…'
    else if (v.working) message = '正在处理…'
  }
  if (box.textContent !== message) box.textContent = message
  box.hidden = !message
  $('#context').disabled = manual
}
function startCompact(row) {
  const pending = { turn: row.turn, marker: active.marker }
  pending.timer = setTimeout(() => {
    if (compacting.get(row.id) !== pending) return
    compacting.delete(row.id)
    if (current?.id === row.id) {
      activity()
      toast('未收到压缩结果，可在终端查看进度')
    }
  }, 120000)
  compacting.set(row.id, pending)
  activity()
  return pending
}
function settings() {
  const out = el('span', '', font + ' px'),
    range = el('input')
  range.type = 'range'
  range.min = 10
  range.max = 21
  range.value = font
  range.oninput = () => (out.textContent = range.value + ' px')
  modal(
    '偏好设置',
    [
      el('p', '', '终端字号'),
      range,
      out,
      el('p', 'muted', '对话优先展示原生消息。终端按键直接作用于 Herdr，共享同一会话。'),
    ],
    '保存',
    () => {
      font = +range.value
      localStorage.setItem('live.font', font)
      if (active) active.term.options.fontSize = font
      document.documentElement.style.setProperty('--reading', font + 1 + 'px')
    },
  )
}
document.documentElement.style.setProperty('--reading', font + 1 + 'px')
const home = board({ open: openSession, leave, settings, updated })
function updated(row) {
  if (!active) return
  const v = active,
    changed = current?.turn !== row.turn || current?.state !== row.state
  current = row
  $('#app').replaceChildren(mark(row))
  $('#name').textContent = row.name
  $('#meta').textContent = meta(row)
  // Keep Core state intact for every write. An unreported TUI menu only
  // changes this viewer, never the process state used to authorize input.
  const menuOpen = v.cursorHidden && !v.dismissed && ['idle', 'done'].includes(row.state)
  $('#state').replaceChildren(
    ...(menuOpen ? [dot({ state: 'blocked' }), '终端交互'] : [dot(row), label(row)]),
  )
  $('#seen').hidden = stage(row) !== 'unread'
  $('#interrupt').hidden = row.state !== 'working'
  v.working = row.state === 'working'
  v.attention = menuOpen || stage(row) === 'attention'
  const blocked = v.blocked
  v.blocked = menuOpen || row.state === 'blocked'
  if (v.blocked && !blocked) {
    draft.blur()
    $('#menu').hidden = $('#hints').hidden = true
  }
  if (blocked && !v.blocked) {
    v.peek = v.resetting = false
    v.dirty = true
    if (reading && !v.busy) v.writer?.abort()
    home.reload()
  }
  if (changed) {
    v.dirty = true
    v.chat?.load()
    if (!v.attention && (!v.resetting || v.working)) v.peek = false
    if (v.working) v.resetting = false
    v.compactSignal = false
  }
  $('#model span').textContent = row.model || v.model || '选择模型'
  const n = row.usage
  $('#context').textContent = n == null ? '—' : n + '%'
  $('#context').style.setProperty('--value', (n || 0) + '%')
  $('#context').style.setProperty('--color', color(n))
  $('#actions').classList.toggle('attention', v.attention)
  $('#keysToggle').title = v.attention ? '处理终端提示' : '终端按键'
  $('#hint').textContent = v.working
    ? row.app === 'Antigravity'
      ? 'Enter 默认 · ⌘ / Ctrl + Enter 另一方式'
      : 'Enter 排队 · ⌘ / Ctrl + Enter 插队'
    : 'Enter 发送 · Shift + Enter 换行'
  const wasHidden = $('#compose').hidden
  $('#compose').hidden = reading && v.blocked
  if (wasHidden && !$('#compose').hidden) updateForm()
  v.prompt.update(row, reading)
  $('#keysToggle').hidden = !reading || v.attention
  $('#keysToggle').setAttribute('aria-expanded', String(!!v.peek))
  activity()
  $('#interrupt').title = row.app === 'Codex' ? '停止生成 (Esc)' : '停止生成 (Ctrl+C)'
  $('#keys').hidden = reading && (v.blocked || (!v.peek && !v.attention))
  draft.placeholder = '给 ' + row.app + ' 发消息…'
  v.chat?.refresh()
}
async function stream(body, parent, frame) {
  // Bound both a hung fetch and a silent transport. A healthy stream sends
  // heartbeats every 12s. Never retry an input or reacquire a writer here.
  const deadline = new AbortController()
  const signal = AbortSignal.any([parent, deadline.signal])
  let timer,
    reader,
    hasTicket = false,
    tail = ''
  function arm(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => deadline.abort(), ms)
  }
  arm(body.control ? 15000 : 40000)
  try {
    const r = await post('stream', body, signal)
    reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) break
      const lines = (tail + value).split('\n')
      tail = lines.pop()
      for (const line of lines) {
        if (!line.startsWith('data: ') || signal.aborted) continue
        const m = JSON.parse(line.slice(6))
        if (m.error) throw Error('stream refused')
        if (!body.control || m.ticket || hasTicket) arm(40000)
        if (m.ticket) hasTicket = true
        if (!m.ping) frame(m)
      }
    }
  } finally {
    clearTimeout(timer)
    await reader?.cancel().catch(() => {})
  }
}
async function watch() {
  const c = new AbortController()
  try {
    await stream({}, c.signal, (p) => home.update(p.rows))
  } catch {
  } finally {
    c.abort()
    home.update(null)
    setTimeout(watch, 2400)
  }
}
function stop() {
  const old = active
  if (!old) return
  if (draft.value || old.images.length) drafts.set(current.id, { text: draft.value, images: old.images })
  else drafts.delete(current.id)
  clearTimeout(old.retry)
  $('#network').hidden = true
  active = null
  old.abort.abort()
  old.writer?.abort()
  old.term.dispose()
  control.disabled = true
  control.textContent = '接管输入'
  control.classList.remove('active')
  $('#fit').hidden = $('footer').hidden = $('#menu').hidden = $('#hints').hidden = $('#tail').hidden = true
  $('#terminal').replaceChildren()
  reader.replaceChildren()
  activity()
  notice()
}
function leave(force = false) {
  if (!force && active?.busy) {
    toast('正在提交，请稍候')
    return false
  }
  stop()
  current = null
  home.select(null)
}
$('#back').onclick = () => (active?.busy ? toast('正在提交，请稍候') : leave())
function mode(value) {
  reading = value
  $('#fit').hidden = reading || !active?.ticket
  if (active) active.term.options.disableStdin = value || !active.ticket
  $('#history').hidden = !reading
  control.hidden = reading
  $('#raw').setAttribute('aria-pressed', String(!value))
  $('#read').setAttribute('aria-pressed', String(value))
  reader.hidden = !reading
  $('#stage').classList.toggle('raw', !reading)
  viewport.style.visibility = reading ? 'hidden' : ''
  $('#tail').hidden = true
  if (!reading) $('#finder').hidden = true
  if (active) {
    updated(current)
    updateForm()
    if (reading) active.chat?.paint(true)
    requestAnimationFrame(latest)
  }
}
$('#read').onclick = () => mode(true)
$('#raw').onclick = () => mode(false)
$('#find').onclick = () => {
  if (!reading) mode(true)
  $('#finder').hidden = !$('#finder').hidden
  $('#finder input').focus()
}
$('#refresh').onclick = () => {
  if (!active?.online) active?.reconnect()
  else {
    active.chat.load()
    home.reload()
    toast('已刷新')
  }
}
$('#more').onclick = (e) => home.manage(e.currentTarget, current)
$('#todo').onclick = () => home.todo(current.id)
$('#seen').onclick = async () => {
  try {
    await action('read', { id: current.id, turn: current.turn })
  } catch {
    toast('轮次已变化，请刷新核对')
  }
}
function latest() {
  if (!active) return
  if (reading) {
    reader.scrollTop = reader.scrollHeight
    return
  }
  const t = active.term
  t.scrollToBottom()
  const cursor = $('.xterm-rows')?.children[t.buffer.active.cursorY]
  if (cursor)
    viewport.scrollTop =
      cursor.getBoundingClientRect().bottom -
      viewport.getBoundingClientRect().bottom +
      viewport.scrollTop +
      72
  else viewport.scrollTop = viewport.scrollHeight
}
$('#tail').onclick = latest
$('#fit').onclick = async () => {
  const v = active
  if (!v?.ticket) return
  const rect = $('.xterm-screen').getBoundingClientRect()
  const size = v.previous || {
    cols: Math.max(32, Math.min(512, Math.floor(((viewport.clientWidth - 32) * v.term.cols) / rect.width))),
    rows: Math.max(8, Math.min(180, Math.floor(((viewport.clientHeight - 40) * v.term.rows) / rect.height))),
  }
  const previous = v.previous ? null : { cols: v.term.cols, rows: v.term.rows }
  try {
    await send(v, { size })
    if (active !== v) return
    v.previous = previous
    $('#fit').textContent = previous ? '还原' : '适配'
    v.term.resize(size.cols, size.rows)
    viewport.scrollLeft = 0
    latest()
    notice(previous ? '已调整共享终端尺寸，桌面也会变化。' : '')
  } catch {}
}

function updateForm() {
  const v = active
  draft.style.height = 'auto'
  draft.style.height = (draft.scrollHeight || 32) + 'px'
  $('#send').disabled = !v?.online || v.busy || v.preparing || !(draft.value.trim() || v.images.length)
  const caption = v?.busy ? '发送中' : v?.images.length && !reading ? '粘贴' : '发送'
  activity()
  $('#send').ariaLabel = $('#send').title = caption
  $('#add').disabled = !!(v?.busy || v?.preparing)
  $('#previews').replaceChildren(
    ...(v?.images || []).map((src, i) => {
      const b = el('button')
      b.title = '移除附件'
      if (typeof src === 'string') {
        const image = el('img')
        image.src = src
        b.append(image)
      } else b.append(icon('paperclip'), el('small', '', src.name))
      b.append(el('span', '', '×'))
      b.onclick = () => {
        if (!v.busy) {
          v.images.splice(i, 1)
          updateForm()
        }
      }
      return b
    }),
  )
}
function openSession(row) {
  if (active?.busy) return toast('正在发送，请稍候')
  stop()
  current = row
  $('#fit').textContent = '适配'
  $('#empty').hidden = false
  $('#empty').textContent = '正在连接…'
  const kept = drafts.get(row.id)
  draft.value = kept?.text || ''
  const term = new Terminal({
    cols: row.cols,
    rows: row.rows,
    fontSize: font,
    lineHeight: 1.22,
    scrollback: 3500,
    disableStdin: true,
    fontFamily: 'Menlo, Consolas, "Liberation Mono", monospace',
    allowProposedApi: true,
    minimumContrastRatio: 4.5,
    theme: {
      background: '#171a24',
      foreground: '#e0e4f1',
      cursor: '#bfafff',
      selectionBackground: '#7961df70',
      blue: '#82b2ff',
      green: '#65d6b2',
      red: '#ff8793',
      cyan: '#72d5e5',
      yellow: '#ffd486',
    },
  })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  const v = {
    term,
    images: kept?.images || [],
    seq: 0,
    abort: new AbortController(),
    pending: Promise.resolve(),
    first: true,
  }
  v.onConversationChange = () => {
    v.model = v.marker = undefined
    if (v.resetting && !v.blocked) keyboard(false)
    home.reload()
  }
  v.onHistory = (h) => {
    const last = h.items.at(-1)
    v.marker = last?.role === 'compact' ? h.key + '/' + last.id : null
    const pending = compacting.get(row.id)
    if (pending && v.marker && pending.marker !== undefined && pending.marker !== v.marker) {
      clearTimeout(pending.timer)
      compacting.delete(row.id)
      activity()
      home.reload()
    }
  }
  active = v
  v.prompt = promptCard(v, keys, (text) => keypress(text, true))
  const modes = terminalModes(term, v.abort.signal, (hidden, erased) => {
    if (active !== v) return
    v.cursorHidden = hidden && (v.peek || v.resetting || term.modes.bracketedPasteMode)
    if (!hidden) v.dismissed = false
    if (erased && (v.resetting || v.blocked)) {
      v.resetting = false
      v.peek = false
      v.chat.rebind()
      if (reading && !v.busy) v.writer?.abort()
    }
    updated(current)
    v.chat.paint(true)
  })
  $('#dismissPrompt').onclick = () => {
    if (current.state === 'blocked') return
    v.dismissed = true
    updated(current)
    v.chat.paint(true)
  }
  home.select(row.id)
  v.chat = chat(v, row.id)
  mode(true)
  term.open($('#terminal'))
  // Wheel gestures belong to this viewer, even if a TUI requests mouse reporting.
  term.attachCustomWheelEventHandler((event) => {
    if (event.deltaY && term.buffer.active.baseY > 0) {
      const lines = Math.sign(event.deltaY) * Math.max(1, Math.round(Math.abs(event.deltaY) / font))
      const buf = term.buffer.active
      if (
        (lines < 0 && buf.viewportY > 0 && viewport.scrollTop === 0) ||
        (lines > 0 && buf.viewportY < buf.baseY)
      ) {
        term.scrollLines(lines)
        event.preventDefault()
      }
    }
    return false
  })
  term.onData((text) => {
    if (v.ticket && active === v && !v.busy && !reading && !v.painting && window.event?.isTrusted)
      send(v, { text })
  })
  v.reconnect = () => {
    if (active !== v || v.observing || v.online) return
    clearTimeout(v.retry)
    v.observing = true
    stream({ id: row.id }, v.abort.signal, (p) => {
      if (active !== v) return
      if (p.ready) {
        if (v.view) {
          term.reset()
          modes.reset()
          v.cursorHidden = v.dismissed = false
          updated(current)
          v.first = true
          v.revision = 0
          v.dirty = true
          if (v.blocked) v.prompt.refresh()
        }
        $('#network').hidden = true
        v.view = p.view
        v.online = true
        control.disabled = false
        $('footer').hidden = false
        updateForm()
      }
      if (p.cols && p.rows && (p.rows !== term.rows || p.cols !== term.cols)) {
        term.resize(p.cols, p.rows)
        if (reading && v.blocked) v.prompt.refresh()
      }
      if (!p.data) return
      const bytes = Uint8Array.from(atob(p.data), (ch) => ch.charCodeAt(0))
      const view = v.view
      v.painting = (v.painting || 0) + 1
      term.write(bytes, () => {
        v.painting--
        if (active !== v || v.view !== view) return
        v.revision = p.revision
        if (!v.painting) modes.sample()
        $('#empty').hidden = true
        v.dirty = true
        if (v.working) {
          // Some CLIs expose automatic compaction only in their live activity line.
          const buf = term.buffer.active
          let compact = false
          for (let n = buf.baseY + buf.cursorY; n >= Math.max(buf.baseY, buf.baseY + buf.cursorY - 8); n--) {
            const line = buf.getLine(n)?.translateToString(true) || ''
            if (compactActivity(line)) {
              compact = true
              break
            }
          }
          if (v.compactSignal !== compact) {
            v.compactSignal = compact
            activity()
          }
        }
        if (reading && v.blocked) v.prompt.refresh()
        else if (reading) v.chat.refresh()
        else if (
          v.first ||
          (term.buffer.active.viewportY === term.buffer.active.baseY &&
            viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 20)
        )
          requestAnimationFrame(() => {
            if (active === v) latest()
          })
        v.first = false
      })
    })
      .catch(() => {})
      .finally(() => {
        if (active !== v) return
        v.online = false
        v.writer?.abort()
        updateForm()
        control.disabled = true
        $('#empty').hidden = true
        v.observing = false
        $('#network').hidden = false
        v.retry = setTimeout(() => {
          if (!document.hidden) v.reconnect()
        }, 2400)
      })
  }
  v.reconnect()
  control.onclick = () => {
    if (v.ticket) v.writer.abort()
    else acquire(v).catch(() => {})
  }
}
function acquire(v) {
  if (!v.online || active !== v) return Promise.reject(Error())
  if (v.ticket) return Promise.resolve()
  if (v.connecting) return v.connecting
  const c = (v.writer = new AbortController())
  v.connecting = new Promise((resolve, reject) => {
    stream({ id: current.id, control: true }, c.signal, (p) => {
      if (active !== v || !p.ticket) return
      v.ticket = p.ticket
      v.seq = 0
      v.pending = Promise.resolve()
      v.term.options.disableStdin = reading
      control.textContent = '退出接管'
      control.classList.add('active')
      $('#fit').hidden = reading
      resolve()
    })
      .catch(() => {})
      .finally(() => {
        v.connecting = null
        v.ticket = null
        reject(Error())
        if (active === v) {
          v.term.options.disableStdin = true
          control.textContent = '接管输入'
          control.classList.remove('active')
          $('#fit').hidden = true
          if (!c.signal.aborted) notice('输入连接不可用，请检查是否有其他 Live 页面在操作。')
        }
      })
  })
  return v.connecting
}
// Only read the server's outcome after a lost reply. Never retry a write.
async function submitOnce(write) {
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  try {
    return await write(requestId)
  } catch (error) {
    const signal = AbortSignal.timeout(5000)
    for (let n = 0; n < 10; n++) {
      const record = await action('receipt', { requestId }, signal).catch(() => null)
      if (record?.state === 'submitted') return record
      if (record?.state !== 'pending') {
        throw Object.assign(new Error('delivery failed'), { stage: record?.state })
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw error
  }
}
function send(v, payload) {
  const task = v.pending.then(async () => {
    if (active !== v || !v.ticket) throw Error()
    const body = { ticket: v.ticket, seq: ++v.seq, ...payload }
    const write = (requestId) =>
      post('input', { ...body, requestId }, AbortSignal.any([v.abort.signal, AbortSignal.timeout(45000)]))
    await (payload.delivery ? submitOnce(write) : write())
  })
  v.pending = task
  task.catch(() => {
    if (active === v) {
      v.writer?.abort()
      if (!payload.delivery) notice('连接中断，请查看终端核对结果。未自动重发。')
    }
  })
  return task
}
function keyboard(value) {
  const v = active
  if (reading && v.blocked) return
  v.peek = value
  if (!value) v.resetting = false
  $('#keysToggle').setAttribute('aria-expanded', String(value))
  $('#keys').hidden = reading && !value && !v.attention
  v.chat.paint(true)
  if (value) latest()
  else if (reading && !v.busy && v.ticket) v.writer.abort()
}
$('#keysToggle').onclick = () => keyboard(!active.peek)
async function keypress(key, prompt = false) {
  const v = active
  if (!v?.online || v.busy) return
  const row = current
  notice()
  try {
    const { cols, rows } = v.term
    const { view, revision } = v
    await acquire(v)
    if (active !== v) return
    if (
      prompt &&
      (!reading ||
        !v.blocked ||
        row.promptId !== current.promptId ||
        v.view !== view ||
        v.revision !== revision)
    ) {
      notice('终端提示已变化，按键未发送。')
      return false
    }
    const text = typeof key === 'function' ? key(v.term) : key
    const expected = { turn: row.turn, state: row.state }
    if (prompt)
      Object.assign(expected, {
        prompt: row.promptId,
        menu: !row.promptId,
        view,
        revision,
        cols,
        rows,
      })
    await send(v, { text, expected })
    return true
  } catch {
    if (prompt && active === v && v.blocked) notice('未确认按键结果，请先核对当前提示。未自动重发。')
  }
}
const arrow = (code) => (term) => (term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + code
const keys = {
  '↑': arrow('A'),
  '↓': arrow('B'),
  Enter: '\r',
  Esc: '\x1b',
  '←': arrow('D'),
  '→': arrow('C'),
  Tab: '\t',
  '⇧Tab': '\x1b[Z',
  空格: ' ',
  '⌫': '\x7f',
  'Ctrl+C': '\x03',
  'Ctrl+G': '\x07',
  'Ctrl+R': '\x12',
  'Ctrl+U': '\x15',
  'Ctrl+Enter': '\x1b[13;5u',
  'Alt+M': '\x1bm',
  '⇧←': '\x1b[1;2D',
  '⇧→': '\x1b[1;2C',
}
for (const [name, key] of Object.entries(keys)) {
  const b = btn(name, '', () => keypress(key))
  b.onpointerdown = (e) => e.preventDefault()
  $('#keys').append(b)
}
$('#interrupt').onclick = () => {
  keyboard(true)
  keypress(current.app === 'Codex' ? '\x1b' : '\x03')
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return active?.reconnect()
  // Do not leave a second device locked out while this tab is in the
  // background. Let any keystrokes already submitted finish first.
  const v = active
  if (v?.writer && !v.busy) {
    const writer = v.writer
    v.pending.then(
      () => {
        if (document.hidden && active === v && v.writer === writer && !v.busy) writer.abort()
      },
      () => {},
    )
  }
})
async function submit(command, steer = false) {
  if (!active || (reading && active.blocked)) return
  const v = active,
    text = command ?? draft.value,
    media = !command && v.images.length
  if (!v?.online || v.busy || v.preparing || (!text.trim() && !media)) return

  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) return notice('输入包含控制字符，请移除后再发。')
  const slash = !media && text.startsWith('/') && !text.includes('\n')
  const working = v.working && !slash && !v.attention && reading
  // Core's quiet-output startup gate never settles during welcome animations.
  // Use the guarded chat transaction only once the TUI enables paste.
  const firstPrompt = current.state === 'idle' && current.turn === 0 && v.term.modes.bracketedPasteMode
  // terminal.send also cannot guard the done state.
  const native =
    !!command ||
    slash ||
    media ||
    v.attention ||
    !reading ||
    v.peek ||
    working ||
    firstPrompt ||
    current.state === 'done'
  const row = current
  const delivery = working ? (steer ? 'steer' : 'queue') : 'send'
  const sendFiles = media && reading
  if (sendFiles && (v.attention || v.peek || !v.term.modes.bracketedPasteMode)) {
    return notice(
      v.attention || v.peek ? '请先处理或关闭终端菜单，再发送附件。' : '终端还没准备好接收附件，请稍后再试。',
    )
  }
  const reset = slash && ['/new', '/clear'].includes(text.trim())
  if (reset && reading && v.working) return toast('请先等待当前操作结束')
  const compact = reading && slash && text.trim().split(/\s+/)[0] === '/compact'
  if (compact && (v.working || compacting.has(row.id) || v.peek)) return toast('请先等待当前操作结束')
  if (v.attention && reading && slash) {
    keyboard(true)
    return notice('请先完成当前终端提示。')
  }
  v.busy = true
  v.uploading = sendFiles
  const pending = compact ? startCompact(row) : null
  updateForm()
  notice()
  $('#hints').hidden = true
  try {
    if (native) {
      if (reading && slash && !compact) {
        v.resetting = reset
        keyboard(true)
      }
      try {
        await acquire(v)
      } catch {
        throw Object.assign(Error(), { stage: 'refused' })
      }
      if (media) {
        await send(v, {
          expected: { turn: row.turn, state: row.state },
          files: v.images.map((s) =>
            typeof s === 'string' ? s.split(',')[1] : { ext: s.ext, data: s.data },
          ),
          caption: text,
          delivery: sendFiles ? delivery : undefined,
        })
        if (!sendFiles) toast('已粘贴到终端，按 Enter 提交')
      } else {
        if (!v.term.modes.bracketedPasteMode && text.includes('\n')) return notice('请逐行输入。')
        const expected = { turn: row.turn, state: row.state }
        const plain = slash || !v.term.modes.bracketedPasteMode
        if (!v.attention && (!v.working || (reading && !slash))) {
          // Keep paste and submit in the same request even on slow networks.
          await send(v, { caption: text, plain, delivery, expected })
        } else {
          const payload = plain ? text : '\x1b[200~' + text + '\x1b[201~'
          await send(v, { text: payload, expected })
          await new Promise((resolve) => setTimeout(resolve, 230))
          if (active !== v) return
          await send(v, { text: submissionKey(row.app, delivery), expected })
        }
      }
    } else {
      const ticket = v.ticket
      const sent = await submitOnce((requestId) =>
        action(
          'message',
          { id: row.id, state: row.state, turn: row.turn, text, ticket, requestId },
          AbortSignal.timeout(85000),
        ),
      )
      if (active === v && sent.started === false) toast('已提交，暂未收到开始信号。可在终端查看。')
    }
    if (active !== v) return
    if (!command) {
      if ((!media || sendFiles) && stage(row) === 'unread')
        action('read', { id: row.id, turn: row.turn }).catch(() => {})
      if (draft.value === text) draft.value = ''
      v.images.length = 0
    }
    v.dirty = true
    latest()
  } catch (error) {
    if (reset && error.stage === 'refused' && active === v && reading && !v.blocked) keyboard(false)
    if (pending && compacting.get(row.id) === pending) {
      clearTimeout(pending.timer)
      compacting.delete(row.id)
    }
    if (active === v) {
      if (error.stage === 'pasted') {
        keyboard(true)
        notice('终端状态已变化，已写入内容但未按回车。请勿重复粘贴。')
      } else if (error.stage === 'refused') notice('未写入终端，草稿已保留。请检查会话状态。')
      else notice('连接中断，无法确认是否送达。草稿已保留，请勿重复发送。')
    }
  } finally {
    v.busy = false
    v.uploading = false
    if (active === v) {
      // Do not keep a hidden exclusive input stream open after a chat send.
      if (v.ticket && (document.hidden || (reading && !v.peek && !v.attention))) v.writer.abort()
      updateForm()
    }
  }
}
function shortcut(name) {
  if (active.attention || active.working) {
    if (active.attention) keyboard(true)
    return notice('请先处理当前交互或等待本轮完成。')
  }
  if (name === 'clear' || name === 'new') {
    const target = active,
      turn = current.turn
    return modal(
      '重置会话',
      [el('p', '', '在 ' + current.name + ' 中执行 /' + name + '，开启新对话。')],
      '重置',
      () => {
        if (active === target && current.turn === turn && !target.blocked) submit('/' + name)
        else toast('会话已变化，请重新核对')
      },
      true,
    )
  }
  submit('/' + name)
}
$('#model').onclick = (e) =>
  menu(e.currentTarget, [
    ['选择模型', 'sliders-horizontal', () => shortcut('model')],
    current.app === 'Antigravity' && ['思考强度', 'zap', () => shortcut('effort')],
  ])
$('#context').onclick = (e) =>
  menu(e.currentTarget, [
    [
      current.usage == null
        ? '查看上下文'
        : '已用 ' + current.usage + '% · 剩余 ' + (100 - current.usage) + '%',
      'activity',
      () => shortcut(current.app === 'Codex' ? 'status' : 'context'),
    ],
    ['压缩上下文', 'minimize-2', () => shortcut('compact')],
  ])
$('#add').onclick = (e) =>
  menu(e.currentTarget, [
    ['图片和文件', 'paperclip', () => $('#file').click()],
    active.working &&
      reading &&
      (draft.value.trim() || active.images.length) &&
      !draft.value.startsWith('/') && [
        current.app === 'Antigravity' ? '用 Alt + M 发送' : '插队发送',
        'zap',
        () => submit(undefined, true),
      ],
    [
      current.app === 'Codex' ? '会话权限' : '切换权限模式 ⇧ Tab',
      'shield-check',
      () => {
        if (current.app === 'Codex') shortcut('permissions')
        else {
          keyboard(true)
          if (!active.attention) keypress('\x1b[Z')
        }
      },
    ],
    ['重置会话', 'rotate-ccw', () => shortcut(current.app === 'Codex' ? 'new' : 'clear')],
    ['终端按键', 'keyboard', () => keyboard(true)],
  ])
$('#send').onclick = () => submit()
let sel = 0
function hints() {
  const box = $('#hints')
  const list = /^\/[\w-]*$/.test(draft.value)
    ? commands(current.app).filter(([k]) => k.startsWith(draft.value.slice(1)))
    : []
  box.hidden = !list.length
  box.replaceChildren(
    ...list.map(([k, t], i) =>
      btn(
        '/' + k + '　' + t,
        '',
        () => {
          draft.value = '/' + k
          box.hidden = true
          draft.focus()
          updateForm()
        },
        i === sel ? 'chosen' : '',
      ),
    ),
  )
  box.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' })
}
draft.oninput = () => {
  sel = 0
  updateForm()
  hints()
}
draft.onkeydown = (e) => {
  if (e.isComposing || e.keyCode === 229) return
  const box = $('#hints')
  if (!box.hidden) {
    const count = box.childElementCount
    if (e.key === 'Escape') {
      box.hidden = true
      return
    }
    if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      sel = (sel + count + (e.key === 'ArrowDown' ? 1 : -1)) % count
      hints()
      return
    }
    if (
      e.key === 'Tab' ||
      (e.key === 'Enter' && !e.shiftKey && !commands(current.app).some(([k]) => draft.value === '/' + k))
    ) {
      e.preventDefault()
      box.children[sel]?.click()
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    submit(undefined, e.metaKey || e.ctrlKey)
  }
}
async function addImages(files) {
  const v = active
  if (!v?.online || v.busy || v.preparing) return
  v.preparing = true
  updateForm()
  try {
    for (const file of files) {
      if (v.images.length >= 4 || file.size > 12 * 1024 * 1024) throw Error()
      if (!file.type.startsWith('image/')) {
        const ext = file.name.split('.').at(-1).toLowerCase()
        if (
          ![
            'txt',
            'md',
            'pdf',
            'csv',
            'json',
            'log',
            'ts',
            'js',
            'py',
            'yaml',
            'xml',
            'zip',
            'html',
            'css',
            'docx',
            'xlsx',
          ].includes(ext)
        )
          return notice('暂不支持该文件类型。')
        const data = await new Promise((resolve, reject) => {
          const f = new FileReader()
          f.onload = () => resolve(f.result.split(',')[1])
          f.onerror = reject
          f.readAsDataURL(file)
        })
        if (v !== active || v.busy) return
        if (
          data.length > 8 * 1024 * 1024 ||
          v.images.reduce((n, i) => n + (i.data || i).length, data.length) > 11 * 1024 * 1024
        )
          throw Error()
        v.images.push({ ext, data, name: file.name })
        updateForm()
        continue
      }
      const image = await createImageBitmap(file)
      const ratio = Math.min(1, 2000 / Math.max(image.width, image.height))
      const canvas = document.createElement('canvas')
      canvas.width = image.width * ratio
      canvas.height = image.height * ratio
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      image.close()
      if (v !== active || v.busy) return
      const url = canvas.toDataURL('image/jpeg', 0.91)
      if (
        url.length > 8 * 1024 * 1024 ||
        v.images.reduce((n, i) => n + (i.data || i).length, url.length) > 11 * 1024 * 1024
      )
        throw Error()
      v.images.push(url)
      updateForm()
    }
  } catch {
    if (v === active) notice('附件无法读取或过大，每批最多 4 个。')
  } finally {
    v.preparing = false
    if (v === active) updateForm()
  }
}
$('#file').onchange = (e) => {
  addImages(Array.from(e.target.files))
  e.target.value = ''
}
draft.onpaste = (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault()
    addImages([...e.clipboardData.files])
  }
}
watch()
