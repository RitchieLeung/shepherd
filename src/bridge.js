import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { submissionKey, compactActivity } from '../public/model.js'
import { providerByCoreApp, ALLOWED_ATTACHMENT_EXTS } from '../public/providers.js'
import { actions, reference } from './actions.js'
import { imagePreviews } from './previews.js'
import { history } from './history.js'
import { basename, dirname, join } from 'node:path'
import { connect } from './core.js'
import { fail, LiveError } from './errors.js'

const MAX_CLIENTS = 64
const MAX_WATCHERS = 40

function project(t) {
  // Core can report a startup dialog before the main session exists.
  // Once present, the root always owns the input. Never pick between children.
  const blocked = t.status ? [] : Object.entries(t.records || {}).filter(([, r]) => r.state === 'blocked')
  const [record, status] = t.status ? ['', t.status] : blocked.length === 1 ? blocked[0] : []
  const provider = providerByCoreApp(status?.app)
  const app = provider?.app
  if (!app || t.state !== 'live' || !t.pid || t.reason) return
  const id = createHash('sha256')
    .update(JSON.stringify([t.address, t.pid, t.created_ms, app]))
    .digest('hex')
    .slice(0, 32)
  const [name, tab] = t.labels?.where?.split(' / ') || []
  return {
    id,
    target: reference(t.address),
    seen: t.labels?.['herdr.seen'] != null ? Number(t.labels['herdr.seen']) : null,
    changed: t.status_ms,
    app,
    name: name || t.name || basename(t.cwd || '') || app,
    tab,
    remote: t.address.includes('/'),
    ref: t.address.split('/').pop(),
    state: status.state,
    kind: status.kind,
    promptId:
      status.state === 'blocked'
        ? createHash('sha256')
            .update(JSON.stringify([record, t.status_ms, status.kind, status.title, status.msg]))
            .digest('hex')
            .slice(0, 32)
        : undefined,
    compacting:
      status.state === 'working' &&
      (compactActivity(status.msg || '') || compactActivity(status.title || '')),
    turn: t.turn,
    cols: t.cols,
    rows: t.rows,
  }
}

export function createBridge(path, dir = join(dirname(path), 'shepherd-live')) {
  const board = actions(project, dir)
  const previews = imagePreviews()
  const clients = new Set(),
    writers = new Map(),
    sending = new Set(),
    observers = new Map()

  // Single shared events.subscribe upstream fanned out to all browser watch tabs.
  // Prevents duplicate board.observe() writes and avoids exhausting Core connections.
  let hub = null

  function createHub() {
    const subscribers = new Set()
    const cache = new Map()
    let seq = -1
    let previous = ''
    let latestRows = null
    let closed = false

    const core = connect(path, () => {
      clients.delete(core)
      if (hub?.core === core) hub = null
      closed = true
      const copy = [...subscribers]
      subscribers.clear()
      for (const sub of copy) sub.end()
    })
    clients.add(core)

    const replace = (rows) => {
      cache.clear()
      for (const t of rows) cache.set(t.address, t)
    }

    function publish() {
      const rows = [...cache.values()].map(project).filter(Boolean)
      const serialized = JSON.stringify(rows)
      latestRows = rows
      if (serialized !== previous) {
        previous = serialized
        board.observe(rows)
        for (const sub of [...subscribers]) sub.emit({ rows })
      }
    }

    const ready = (async () => {
      try {
        await core.ready
        const snapshot = await core.call('events.subscribe')
        replace(snapshot.terminals)
        seq = snapshot.seq ?? -1
        publish()
        let tail = ''
        core.listen(snapshot.channel, (kind, b) => {
          if (kind !== 0) return
          tail += b.toString('latin1')
          if (tail.length > 16 * 1024 * 1024) return core.close()
          const lines = tail.split('\n')
          tail = lines.pop()
          for (const line of lines) {
            if (!line) continue
            const { method, params: p } = JSON.parse(Buffer.from(line, 'latin1'))
            if (method === 'missed') {
              replace(p.terminals)
              seq = p.seq ?? -1
              continue
            }
            if (method !== 'event' || p.seq <= seq) continue
            seq = p.seq ?? seq
            const { type, terminal, data } = p
            if (['removed', 'finished', 'lost'].includes(type)) cache.delete(terminal)
            else if (['created', 'restarted'].includes(type)) cache.set(terminal, data)
            else if (type === 'labels' && data.record) cache.set(terminal, data.record)
            else if (cache.has(terminal)) {
              // turn.state describes the completed turn, never the PTY lifecycle.
              const fields = {
                turn: ['turn'],
                labels: ['labels'],
                size: ['cols', 'rows'],
                status: ['status', 'status_ms', 'records'],
              }
              if (Object.hasOwn(fields, type)) for (const k of fields[type]) cache.get(terminal)[k] = data[k]
            }
          }
          publish()
        })
      } catch (err) {
        core.close()
        throw err
      }
    })()

    return {
      core,
      ready,
      subscribers,
      get latestRows() {
        return latestRows
      },
      get closed() {
        return closed
      },
      remove(sub) {
        subscribers.delete(sub)
        if (!subscribers.size && !closed) core.close()
      },
    }
  }

  async function openWatch(emit, end) {
    const activeHub = hub && !hub.closed ? hub : (hub = createHub())
    fail(activeHub.subscribers.size < MAX_WATCHERS, 'capacity_exceeded', 'too many watch streams')
    let emittedInitial = false
    const sub = {
      emit(payload) {
        emittedInitial = true
        emit(payload)
      },
      end,
    }
    activeHub.subscribers.add(sub)
    try {
      await activeHub.ready
      if (activeHub.closed) throw new LiveError('core_closed', 'event hub closed')
      if (!emittedInitial && activeHub.latestRows !== null) sub.emit({ rows: activeHub.latestRows })
    } catch (err) {
      activeHub.remove(sub)
      throw err
    }
    return {
      close() {
        activeHub.remove(sub)
      },
    }
  }

  async function open(opts, emit, end) {
    if (opts.id === undefined) return openWatch(emit, end)
    fail(clients.size < MAX_CLIENTS, 'capacity_exceeded', 'too many Core connections')
    let stream
    const core = connect(path, () => {
      clients.delete(core)
      if (stream?.view) observers.delete(stream.view)
      if (stream && writers.get(stream.id) === stream) writers.delete(stream.id)
      end()
    })
    clients.add(core)
    try {
      const hello = await core.ready
      const { id } = opts,
        control = opts.control === true
      const t = (await core.call('terminal.list')).terminals.find((t) => project(t)?.id === id)
      fail(t, 'session_not_found', 'session not found')
      stream = { id, core, seq: 0, address: t.address, close: core.close }
      if (control) {
        fail(!writers.has(id) && !sending.has(id), 'writer_busy', 'session already controlled')
        stream.ticket = randomUUID()
        writers.set(id, stream)
      }
      const attach = await core.call('terminal.attach', {
        terminal: t.address,
        cols: t.cols,
        rows: t.rows,
        history: 1800,
        observe: !control,
        resumed: true,
        resize_notifications: !control,
        ...(hello.features?.includes('size_control') ? { size_control: true } : {}),
      })
      fail(project(attach.terminal)?.id === id, 'session_changed', 'terminal changed during attach')
      if (!control) {
        stream.view = randomUUID()
        stream.revision = 0
        observers.set(stream.view, stream)
      }
      emit({
        ready: true,
        view: stream.view,
        ticket: stream.ticket,
        cols: attach.terminal.cols,
        rows: attach.terminal.rows,
      })
      core.listen(attach.channel, (kind, b) => {
        if (kind === 0)
          emit({ data: b.toString('base64'), revision: control ? undefined : ++stream.revision })
        else if (kind === 3 || kind === 7) emit({ cols: b.readUInt16LE(), rows: b.readUInt16LE(2) })
      })
      return stream
    } catch (e) {
      core.close()
      throw e
    }
  }

  async function input({ ticket, seq, text, size, files, expected, delivery, caption = '', plain = false }) {
    const w = [...writers.values()].find((s) => typeof ticket === 'string' && s.ticket === ticket)
    fail(w, 'writer_missing', 'invalid writer ticket', { stage: 'refused' })
    fail(!w.pending, 'writer_busy', 'writer has pending operation', { stage: 'refused' })
    fail(seq === w.seq + 1, 'seq_mismatch', 'input sequence mismatch', { stage: 'refused' })
    w.pending = true
    let wrote = false
    try {
      if (size) {
        fail(
          !files && !text && Number.isInteger(size.cols) && Number.isInteger(size.rows),
          'invalid_size',
          'invalid terminal size',
          { stage: 'refused' },
        )
        fail(
          size.cols >= 32 && size.cols <= 512 && size.rows >= 8 && size.rows <= 180,
          'invalid_size',
          'terminal size out of bounds',
          { stage: 'refused' },
        )
      }
      // Bind both halves of a submission to one writer, process and turn.
      // Starting to edit acknowledges the last answer in some TUIs. Only
      // after our paste may done become idle. Raw keys stay exact.
      let initial, key
      const current = async (afterPaste = false) => {
        const t = await w.core.call('terminal.get', { terminal: w.address })
        const row = project(t)
        fail(row?.id === w.id && writers.get(w.id) === w, 'session_changed', 'session changed', {
          stage: 'refused',
        })
        const editing = afterPaste && initial?.status.state === 'done' && row.state === 'idle'
        if (expected) {
          fail(
            t.turn === expected.turn && (editing || row.state === expected.state),
            'stale_turn',
            'turn or state changed',
            { stage: 'refused' },
          )
        }
        if (expected?.prompt || expected?.menu) {
          // Guard the exact observer frame the user saw, including redraws that
          // keep the same OSC status, prompt kind and turn number.
          const observer = observers.get(expected.view)
          fail(
            observer?.id === w.id && observer.revision === expected.revision && observer.revision > 0,
            'stale_prompt',
            'prompt frame changed',
            { stage: 'refused' },
          )
          if (expected.menu)
            fail(
              !expected.prompt && ['idle', 'done'].includes(row.state),
              'stale_prompt',
              'menu state changed',
              {
                stage: 'refused',
              },
            )
          else
            fail(
              row.state === 'blocked' && row.promptId === expected.prompt,
              'stale_prompt',
              'prompt changed',
              {
                stage: 'refused',
              },
            )
          fail(t.cols === expected.cols && t.rows === expected.rows, 'stale_prompt', 'terminal resized', {
            stage: 'refused',
          })
        }
        if (initial) {
          fail(
            (t.foreground?.pid ?? t.pid) === (initial.foreground?.pid ?? initial.pid),
            'process_changed',
            'foreground process changed',
            { stage: 'refused' },
          )
          fail(editing || t.status_ms === initial.status_ms, 'stale_turn', 'status timestamp changed', {
            stage: 'refused',
          })
        }
        return t
      }
      const paste = (value) => '\x1b[200~' + value + '\x1b[201~'
      if (delivery !== undefined) {
        fail(expected && !text && !size, 'invalid_input', 'delivery requires expected state', {
          stage: 'refused',
        })
        initial = await current()
        fail(
          ['done', 'idle', 'working'].includes(initial.status?.state),
          'stale_turn',
          'cannot submit in state',
          {
            stage: 'refused',
          },
        )
        fail(
          (initial.status?.state === 'working') === (delivery !== 'send'),
          'stale_turn',
          'delivery mode does not match session state',
          { stage: 'refused' },
        )
        key = submissionKey(project(initial).app, delivery)
        if (!files) {
          fail(
            typeof caption === 'string' && caption.trim() && caption.length <= 24000,
            'invalid_input',
            'invalid caption',
            {
              stage: 'refused',
            },
          )
          fail(
            !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(caption),
            'invalid_input',
            'control characters rejected',
            {
              stage: 'refused',
            },
          )
          fail(!plain || !/[\n\t]/.test(caption), 'invalid_input', 'multiline plain input rejected', {
            stage: 'refused',
          })
          text = plain ? caption : paste(caption)
        }
      }
      if (files) {
        fail(
          Array.isArray(files) &&
            files.length >= 1 &&
            files.length <= 4 &&
            typeof caption === 'string' &&
            caption.length <= 24000 &&
            !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(caption),
          'invalid_attachment',
          'invalid attachment batch',
          { stage: 'refused' },
        )
        const parts = []
        for (const payload of files) {
          const data = typeof payload === 'string' ? payload : payload.data
          const suffix = typeof payload === 'object' ? payload.ext : null
          fail(
            typeof data === 'string' && data.length <= 8 * 1024 * 1024,
            'invalid_attachment',
            'attachment too large',
            {
              stage: 'refused',
            },
          )
          const bytes = Buffer.from(data, 'base64')
          const ext =
            bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
              ? 'png'
              : bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
                ? 'jpg'
                : null
          fail(
            ext || ALLOWED_ATTACHMENT_EXTS.includes(suffix),
            'invalid_attachment',
            'unsupported attachment type',
            {
              stage: 'refused',
            },
          )
          const name = randomUUID() + '.' + (ext || suffix)
          const file = await w.core.call('terminal.put', { terminal: w.address, name, data })
          fail(
            file.bytes === bytes.length &&
              file.path.startsWith('/') &&
              file.path.endsWith('/' + name) &&
              !/[\x00-\x1f\x7f-\x9f]/.test(file.path),
            'upload_failed',
            'attachment verification failed',
            { stage: 'refused' },
          )
          parts.push(paste(ext ? file.path : ' ' + file.path + ' '))
        }
        if (caption) parts.push(paste(caption))
        text = parts.join('')
      }
      if (!size)
        fail(
          typeof text === 'string' && text.length && text.length <= 65536,
          'invalid_input',
          'invalid text',
          {
            stage: 'refused',
          },
        )
      if (!initial || files) await current()
      w.seq = seq
      wrote = true
      if (size) w.core.resize(size.cols, size.rows)
      else w.core.input(Buffer.from(text))
      if (key) {
        // The TUI processes bracketed paste separately from the submit key.
        await delay(250)
        try {
          await current(true)
          w.core.input(Buffer.from(key))
        } catch (error) {
          error.pasted = true
          throw error
        }
      }
    } catch (e) {
      // Keep the control stream alive on clean pre-write refusals (e.g. stale prompt frame),
      // so the client does not suffer unnecessary disconnects. Close if bytes were written or transport failed.
      if (wrote || e.stage !== 'refused' || e.code === 'session_changed') w.close()
      throw e
    } finally {
      w.pending = false
    }
  }

  async function action(b) {
    fail(clients.size < MAX_CLIENTS, 'capacity_exceeded', 'too many Core connections', { stage: 'refused' })
    const c = connect(path, () => clients.delete(c))
    clients.add(c)
    try {
      await c.ready
      const ts = ['board', 'finish', 'remove_todo'].includes(b.op)
        ? []
        : (await c.call('terminal.list')).terminals
      if (!['read', 'history', 'message'].includes(b.op)) return await board.action(c, b, ts)
      const t = ts.find((t) => project(t)?.id === b.id)
      fail(t, 'session_not_found', 'session not found', { stage: 'refused' })
      const terminal = t.address
      if (b.op === 'history') {
        const h = await history(c, t, project(t).app, b)
        const live = await c.call('terminal.get', { terminal })
        fail(
          project(live)?.id === b.id && live.foreground?.pid === t.foreground?.pid,
          'session_changed',
          'session changed while reading history',
        )
        if (h?.items) previews.grant(h.items, project(t).remote)
        return h
      }
      fail(b.turn === t.turn, 'stale_turn', 'turn mismatch', { stage: 'refused' })
      if (b.op === 'read') {
        await c.call('terminal.label', { terminal, labels: { 'herdr.seen': String(t.turn) } })
        return { ok: true }
      }
      const writer = writers.get(b.id)
      fail(
        !sending.has(b.id) && (!writer || (writer.ticket && writer.ticket === b.ticket && !writer.pending)),
        'writer_busy',
        'session is busy',
        { stage: 'refused' },
      )
      fail(
        ['idle', 'working', 'done'].includes(t.status?.state) && t.status.state === b.state,
        'stale_turn',
        'session state mismatch',
        { stage: 'refused' },
      )
      fail(
        typeof b.text === 'string' &&
          b.text.trim() &&
          b.text.length <= 24000 &&
          !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(b.text),
        'invalid_input',
        'invalid message text',
        { stage: 'refused' },
      )
      if (writer) writer.pending = true
      sending.add(b.id)
      try {
        const result = await c.call(
          'terminal.send',
          { terminal, text: b.text, if: t.status.state, wait: false },
          80000,
        )
        return { ok: true, started: result.started }
      } finally {
        if (writer) writer.pending = false
        sending.delete(b.id)
      }
    } finally {
      c.close()
    }
  }

  return {
    action,
    preview: previews.read,
    open,
    input,
    close() {
      for (const c of [...clients]) c.close()
    },
  }
}
