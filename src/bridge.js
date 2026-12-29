import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { submissionKey, compactActivity } from '../public/model.js'
import { actions, reference } from './actions.js'
import { imagePreviews } from './previews.js'
import { history } from './history.js'
import { basename, dirname, join } from 'node:path'
import { connect } from './core.js'

const apps = new Map([
  ['codex', 'Codex'],
  ['claude-code', 'Claude Code'],
  ['antigravity', 'Antigravity'],
  ['antigravity-cli', 'Antigravity'],
])
function project(t) {
  // Core can report a startup dialog before the main session exists.
  // Once present, the root always owns the input. Never pick between children.
  const blocked = t.status ? [] : Object.entries(t.records || {}).filter(([, r]) => r.state === 'blocked')
  const [record, status] = t.status ? ['', t.status] : blocked.length === 1 ? blocked[0] : []
  const app = apps.get(status?.app)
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
function assert(ok) {
  if (!ok) throw Error('unavailable')
}

export function createBridge(path, dir = join(dirname(path), 'shepherd-live')) {
  const board = actions(project, dir)
  const previews = imagePreviews()
  const clients = new Set(),
    writers = new Map(),
    observers = new Map()
  async function open(opts, emit, end) {
    assert(clients.size < 40)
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
      if (opts.id === undefined) {
        const snapshot = await core.call('events.subscribe')
        const cache = new Map()
        const replace = (rows) => {
          cache.clear()
          for (const t of rows) cache.set(t.address, t)
        }
        replace(snapshot.terminals)
        let seq = snapshot.seq ?? -1
        let previous = ''
        function publish() {
          const rows = [...cache.values()].map(project).filter(Boolean)
          const s = JSON.stringify(rows)
          if (s !== previous) {
            board.observe(rows)
            emit({ rows })
          }
          previous = s
        }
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
        return { close: core.close }
      }
      const { id } = opts,
        control = opts.control === true
      const t = (await core.call('terminal.list')).terminals.find((t) => project(t)?.id === id)
      assert(t)
      stream = { id, core, seq: 0, address: t.address, close: core.close }
      if (control) {
        assert(!writers.has(id))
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
      assert(project(attach.terminal)?.id === id)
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
    assert(w && !w.pending && seq === w.seq + 1)
    w.pending = true
    try {
      if (size) {
        assert(!files && !text && Number.isInteger(size.cols) && Number.isInteger(size.rows))
        assert(size.cols >= 32 && size.cols <= 512 && size.rows >= 8 && size.rows <= 180)
      }
      // Bind both halves of a submission to one writer, process and turn.
      // Starting to edit acknowledges the last answer in some TUIs. Only
      // after our paste may done become idle. Raw keys stay exact.
      let initial, key
      const current = async (afterPaste = false) => {
        const t = await w.core.call('terminal.get', { terminal: w.address })
        const row = project(t)
        assert(row?.id === w.id && writers.get(w.id) === w)
        const editing = afterPaste && initial?.status.state === 'done' && row.state === 'idle'
        if (expected) assert(t.turn === expected.turn && (editing || row.state === expected.state))
        if (expected?.prompt || expected?.menu) {
          // Guard the exact observer frame the user saw, including redraws that
          // keep the same OSC status, prompt kind and turn number.
          const observer = observers.get(expected.view)
          assert(observer?.id === w.id && observer.revision === expected.revision && observer.revision > 0)
          if (expected.menu) assert(!expected.prompt && ['idle', 'done'].includes(row.state))
          else assert(row.state === 'blocked' && row.promptId === expected.prompt)
          assert(t.cols === expected.cols && t.rows === expected.rows)
        }
        if (initial) {
          assert((t.foreground?.pid ?? t.pid) === (initial.foreground?.pid ?? initial.pid))
          assert(editing || t.status_ms === initial.status_ms)
        }
        return t
      }
      const paste = (value) => '\x1b[200~' + value + '\x1b[201~'
      if (delivery !== undefined) {
        assert(expected && !text && !size)
        initial = await current()
        assert(['done', 'idle', 'working'].includes(initial.status?.state))
        assert((initial.status?.state === 'working') === (delivery !== 'send'))
        key = submissionKey(project(initial).app, delivery)
        if (!files) {
          assert(typeof caption === 'string' && caption.trim() && caption.length <= 24000)
          assert(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(caption))
          assert(!plain || !/[\n\t]/.test(caption))
          text = plain ? caption : paste(caption)
        }
      }
      if (files) {
        assert(
          Array.isArray(files) &&
            files.length >= 1 &&
            files.length <= 4 &&
            typeof caption === 'string' &&
            caption.length <= 24000 &&
            !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(caption),
        )
        const parts = []
        for (const payload of files) {
          const data = typeof payload === 'string' ? payload : payload.data
          const suffix = typeof payload === 'object' ? payload.ext : null
          assert(typeof data === 'string' && data.length <= 8 * 1024 * 1024)
          const bytes = Buffer.from(data, 'base64')
          const ext =
            bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
              ? 'png'
              : bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
                ? 'jpg'
                : null
          assert(
            ext ||
              [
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
              ].includes(suffix),
          )
          const name = randomUUID() + '.' + (ext || suffix)
          const file = await w.core.call('terminal.put', { terminal: w.address, name, data })
          assert(
            file.bytes === bytes.length &&
              file.path.startsWith('/') &&
              file.path.endsWith('/' + name) &&
              !/[\x00-\x1f\x7f-\x9f]/.test(file.path),
          )
          parts.push(paste(ext ? file.path : ' ' + file.path + ' '))
        }
        if (caption) parts.push(paste(caption))
        text = parts.join('')
      }
      if (!size) assert(typeof text === 'string' && text.length && text.length <= 65536)
      if (!initial || files) await current()
      w.seq = seq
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
      w.close()
      throw e
    } finally {
      w.pending = false
    }
  }
  async function action(b) {
    assert(clients.size < 40)
    const c = connect(path, () => clients.delete(c))
    clients.add(c)
    try {
      await c.ready
      const ts = ['board', 'finish'].includes(b.op) ? [] : (await c.call('terminal.list')).terminals
      if (!['read', 'history', 'message'].includes(b.op)) return await board.action(c, b, ts)
      const t = ts.find((t) => project(t)?.id === b.id)
      assert(t)
      const terminal = t.address
      if (b.op === 'history') {
        const h = await history(c, t, project(t).app, b)
        const live = await c.call('terminal.get', { terminal })
        assert(project(live)?.id === b.id && live.foreground?.pid === t.foreground?.pid)
        if (h?.items) previews.grant(h.items, project(t).remote)
        return h
      }
      assert(b.turn === t.turn)
      if (b.op === 'read') {
        await c.call('terminal.label', { terminal, labels: { 'herdr.seen': String(t.turn) } })
        return { ok: true }
      }
      const writer = writers.get(b.id)
      assert(
        (!writer || (writer.ticket && writer.ticket === b.ticket && !writer.pending)) &&
          ['idle', 'working', 'done'].includes(t.status?.state) &&
          t.status.state === b.state,
      )
      assert(
        typeof b.text === 'string' &&
          b.text.trim() &&
          b.text.length <= 24000 &&
          !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(b.text),
      )
      if (writer) writer.pending = true
      else writers.set(b.id, c)
      try {
        const result = await c.call(
          'terminal.send',
          { terminal, text: b.text, if: t.status.state, wait: false },
          80000,
        )
        return { ok: true, started: result.started }
      } finally {
        if (writer) writer.pending = false
        else if (writers.get(b.id) === c) writers.delete(b.id)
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
      for (const c of clients) c.close()
    },
  }
}
