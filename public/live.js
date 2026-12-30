import { Terminal } from './terminal.js'
import { Unicode11Addon } from './unicode.js'
import { $, el, btn, board, menu, action, mark, dot, meta, color, modal, toast } from './board.js'
import { promptCard, terminalModes } from './prompt.js'
import { chat } from './chat.js'
import { stage, label, compactActivity } from './model.js'
import { providerByApp } from './providers.js'
import { stream, startWatch, acquireWriter, releaseWriter, sendInput } from './transport.js'
import { createComposer, saveDraft, loadDraft } from './composer.js'

const draft = $('#draft'),
  reader = $('#reader'),
  viewport = $('#viewport'),
  control = $('#control')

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
function clearCompacting(id, expected) {
  const pending = compacting.get(id)
  if (!pending || (expected && pending !== expected)) return
  clearTimeout(pending.timer)
  compacting.delete(id)
}
function activity() {
  const box = $('#activity')
  const v = active
  if (!v || !current) {
    box.hidden = true
    return
  }
  const pending = compacting.get(current.id)
  if (pending && (pending.turn !== current.turn || v.attention || (pending.started && !v.working))) {
    clearCompacting(current.id, pending)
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

// Single place to derive interactive/blocked flags from Core row + terminal mode.
function deriveViewState(v, row) {
  const menuOpen = v.cursorHidden && !v.dismissed && ['idle', 'done'].includes(row.state)
  const working = row.state === 'working'
  const blocked = menuOpen || row.state === 'blocked'
  const attention = menuOpen || stage(row) === 'attention'
  return { menuOpen, working, blocked, attention }
}

function updated(row) {
  if (!active || !row) return
  const v = active,
    provider = providerByApp(row.app),
    changed = current?.turn !== row.turn || current?.state !== row.state
  current = row
  $('#app').replaceChildren(mark(row))
  $('#name').textContent = row.name
  $('#meta').textContent = meta(row)

  // Keep Core state intact for every write. An unreported TUI menu only
  // changes this viewer, never the process state used to authorize input.
  const prevBlocked = v.blocked
  const next = deriveViewState(v, row)
  v.working = next.working
  v.attention = next.attention
  v.blocked = next.blocked

  $('#state').replaceChildren(
    ...(next.menuOpen ? [dot({ state: 'blocked' }), '终端交互'] : [dot(row), label(row)]),
  )
  $('#seen').hidden = stage(row) !== 'unread'
  $('#interrupt').hidden = !v.working
  if (v.blocked && !prevBlocked) {
    draft.blur()
    $('#menu').hidden = $('#hints').hidden = true
  }
  if (prevBlocked && !v.blocked) {
    v.peek = v.resetting = false
    v.dirty = true
    if (reading && !v.busy) releaseWriter(v)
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
  const bangHint = !v.blocked && draft.value.startsWith('!')
  $('#hint').classList.toggle('warn', bangHint)
  $('#hint').textContent = bangHint
    ? '! 开头将作为本地终端命令执行（不发给模型）'
    : v.working
      ? provider?.workingHint || 'Enter 排队 · ⌘ / Ctrl + Enter 插队'
      : 'Enter 发送 · Shift + Enter 换行'
  const wasHidden = $('#compose').hidden
  $('#compose').hidden = reading && v.blocked
  if (wasHidden && !$('#compose').hidden) composer.updateForm()
  v.prompt.update(row, reading)
  $('#keysToggle').hidden = !reading || v.attention
  $('#keysToggle').setAttribute('aria-expanded', String(!!v.peek))
  activity()
  $('#interrupt').title = provider?.interruptTitle || '停止生成 (Ctrl+C)'
  $('#keys').hidden = reading && (v.blocked || (!v.peek && !v.attention))
  draft.placeholder = '给 ' + row.app + ' 发消息…'
  v.chat?.refresh()
}

function stop() {
  const old = active
  if (!old) return
  if (current) saveDraft(current.id, draft.value, old.images)
  clearTimeout(old.retry)
  $('#network').hidden = true
  active = null
  old.abort.abort()
  releaseWriter(old)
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
  if (active && current) {
    updated(current)
    composer.updateForm()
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
$('#more').onclick = (e) => current && home.manage(e.currentTarget, current)
$('#todo').onclick = () => current && home.todo(current.id)
$('#seen').onclick = async () => {
  if (!current) return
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

function acquire(v) {
  return acquireWriter(v, current.id, {
    isActive: (s) => active === s,
    onReady(s) {
      s.term.options.disableStdin = reading
      control.textContent = '退出接管'
      control.classList.add('active')
      $('#fit').hidden = reading
    },
    onLost(s, unexpected) {
      s.term.options.disableStdin = true
      control.textContent = '接管输入'
      control.classList.remove('active')
      $('#fit').hidden = true
      if (unexpected) notice('输入连接不可用，请检查是否有其他 Live 页面在操作。')
    },
  })
}

function send(v, payload) {
  return sendInput(v, payload, {
    isActive: (s) => active === s,
    onError() {
      notice('连接中断，请查看终端核对结果。未自动重发。')
    },
  })
}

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

function openSession(row) {
  if (active?.busy) return toast('正在发送，请稍候')
  stop()
  current = row
  $('#fit').textContent = '适配'
  $('#empty').hidden = false
  $('#empty').textContent = '正在连接…'
  const kept = loadDraft(row.id)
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
    lastTrustedInputAt: 0,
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
      clearCompacting(row.id, pending)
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
      if (reading && !v.busy) releaseWriter(v)
    }
    updated(current)
    v.chat.paint(true)
  })
  $('#dismissPrompt').onclick = () => {
    if (!current || current.state === 'blocked') return
    v.dismissed = true
    updated(current)
    v.chat.paint(true)
  }
  home.select(row.id)
  v.chat = chat(v, row.id)
  mode(true)
  const termContainer = $('#terminal')
  term.open(termContainer)
  // Standard trusted-input guard (replaces deprecated window.event) so wheel/synthetic
  // events never type into the CLI while IME and paste remain reliable across browsers.
  const markTrusted = (e) => {
    if (e.isTrusted) v.lastTrustedInputAt = Date.now()
  }
  for (const evt of ['keydown', 'beforeinput', 'compositionend', 'paste']) {
    termContainer.addEventListener(evt, markTrusted, { capture: true, signal: v.abort.signal })
  }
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
    if (
      v.ticket &&
      active === v &&
      !v.busy &&
      !reading &&
      !v.painting &&
      Date.now() - v.lastTrustedInputAt < 250
    )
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
        composer.updateForm()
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
        releaseWriter(v)
        composer.updateForm()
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
    if (v.ticket) releaseWriter(v)
    else acquire(v).catch(() => {})
  }
}

function keyboard(value) {
  const v = active
  if (!v || (reading && v.blocked)) return
  v.peek = value
  if (!value) v.resetting = false
  $('#keysToggle').setAttribute('aria-expanded', String(value))
  $('#keys').hidden = reading && !value && !v.attention
  v.chat.paint(true)
  if (value) latest()
  else if (reading && !v.busy && v.ticket) releaseWriter(v)
}
$('#keysToggle').onclick = () => active && keyboard(!active.peek)

async function keypress(key, prompt = false) {
  const v = active
  if (!v?.online || v.busy || !current) return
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
  if (!active || !current) return
  const provider = providerByApp(current.app)
  keyboard(true)
  keypress(provider?.interruptKey || '\x03')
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
        if (document.hidden && active === v && v.writer === writer && !v.busy) releaseWriter(v)
      },
      () => {},
    )
  }
})

const composer = createComposer({
  getActive: () => active,
  getCurrent: () => current,
  isReading: () => reading,
  notice,
  activity,
  keyboard,
  acquire,
  send,
  latest,
  startCompact,
  hasCompacting: (id) => compacting.has(id),
  clearCompacting,
})

function shortcut(name) {
  if (!active || !current) return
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
        if (active === target && current?.turn === turn && !target.blocked) composer.submit('/' + name)
        else toast('会话已变化，请重新核对')
      },
      true,
    )
  }
  composer.submit('/' + name)
}

$('#model').onclick = (e) => {
  if (!current) return
  const provider = providerByApp(current.app)
  menu(e.currentTarget, [
    ['选择模型', 'sliders-horizontal', () => shortcut('model')],
    provider?.hasEffort && ['思考强度', 'zap', () => shortcut('effort')],
  ])
}
$('#context').onclick = (e) => {
  if (!current) return
  const provider = providerByApp(current.app)
  menu(e.currentTarget, [
    [
      current.usage == null
        ? '查看上下文'
        : '已用 ' + current.usage + '% · 剩余 ' + (100 - current.usage) + '%',
      'activity',
      () => shortcut(provider?.contextCommand || 'context'),
    ],
    ['压缩上下文', 'minimize-2', () => shortcut('compact')],
  ])
}
$('#add').onclick = (e) => {
  if (!active || !current) return
  const provider = providerByApp(current.app)
  menu(e.currentTarget, [
    ['图片和文件', 'paperclip', () => $('#file').click()],
    active.working &&
      reading &&
      (draft.value.trim() || active.images.length) &&
      !draft.value.startsWith('/') && [
        provider?.alternateLabel || '插队发送',
        provider?.alternateIcon || 'zap',
        () => composer.submit(undefined, true),
      ],
    [
      provider?.permissionLabel || '切换权限模式 ⇧ Tab',
      'shield-check',
      () => {
        if (provider?.permissionCommand) shortcut(provider.permissionCommand)
        else {
          keyboard(true)
          if (!active.attention) keypress(provider?.permissionKey || '\x1b[Z')
        }
      },
    ],
    ['重置会话', 'rotate-ccw', () => shortcut(provider?.resetCommand || 'clear')],
    ['终端按键', 'keyboard', () => keyboard(true)],
  ])
}

startWatch({
  onRows: (rows) => home.update(rows),
  onDisconnect: (authError) => {
    home.update(null)
    if (authError) toast('登录状态已过期，请刷新页面重新登录')
  },
})
