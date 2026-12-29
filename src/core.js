// Herdr Core framed transport. Only server code chooses methods and channel numbers.
import { createConnection } from 'node:net'
import { LiveError } from './errors.js'

function frame(channel, kind, bytes) {
  const b = Buffer.allocUnsafe(9 + bytes.length)
  b.writeUInt32LE(channel)
  b[4] = kind
  b.writeUInt32LE(bytes.length, 5)
  bytes.copy(b, 9)
  return b
}

export function connect(path, ended) {
  const socket = createConnection(path)
  let next = 0,
    buf = Buffer.alloc(0),
    framed = false,
    channel,
    handler,
    closed = false
  const pending = new Map(),
    early = []
  function close() {
    if (closed) return
    closed = true
    socket.destroy()
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.reject(new LiveError('core_closed', 'core connection closed'))
    }
    pending.clear()
    ended()
  }
  socket.on('close', close).on('error', close)
  function write(ch, kind, b) {
    if (closed || socket.writableLength > 2 ** 22)
      throw new LiveError('core_offline', 'core transport unavailable')
    socket.write(frame(ch, kind, b))
  }
  function call(method, params = {}, timeout = 15000) {
    if (closed) return Promise.reject(new LiveError('core_closed', 'core connection closed'))
    const id = next++
    const s = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return
        const err = new LiveError('core_timeout', `core timeout: ${method}`)
        if (id === 0) {
          close()
        } else {
          reject(err)
        }
      }, timeout)
      pending.set(id, { resolve, reject, timer })
      try {
        if (!id) socket.write(s + '\n')
        else write(0, 0, Buffer.from(s))
      } catch (err) {
        pending.delete(id)
        clearTimeout(timer)
        reject(err)
      }
    })
  }
  function result(b) {
    const r = JSON.parse(b)
    const p = pending.get(r.id)
    if (!p) return
    pending.delete(r.id)
    clearTimeout(p.timer)
    if (r.error) {
      const detail =
        typeof r.error === 'object' ? r.error.message || JSON.stringify(r.error) : String(r.error)
      p.reject(new LiveError('core_error', `core refused: ${detail}`, { cause: r.error }))
    } else {
      p.resolve(r.result)
    }
  }
  function deliver(ch, kind, b) {
    if (!handler) {
      if (early.length > 4096) return close()
      early.push([ch, kind, b])
      return
    }
    if (ch !== channel) return
    if (kind === 2) return close()
    handler(kind, b)
    if (!closed && kind === 0) {
      const credit = Buffer.alloc(4)
      credit.writeUInt32LE(b.length)
      write(ch, 1, credit)
    }
  }
  socket.on('data', (bytes) => {
    try {
      buf = buf.length ? Buffer.concat([buf, bytes]) : bytes
      if (!framed) {
        const end = buf.indexOf(10)
        if (end < 0) {
          if (buf.length > 1024 * 1024) close()
          return
        }
        framed = true
        result(buf.subarray(0, end))
        buf = buf.subarray(end + 1)
      }
      while (!closed && buf.length >= 9) {
        const ch = buf.readUInt32LE(),
          kind = buf[4],
          size = buf.readUInt32LE(5)
        if (size > 16 * 1024 * 1024) return close()
        if (buf.length < 9 + size) return
        const b = buf.subarray(9, 9 + size)
        buf = buf.subarray(9 + size)
        if (!ch) result(b)
        else deliver(ch, kind, b)
      }
    } catch {
      close()
    }
  })
  return {
    ready: call('hello', { framed: true }),
    call,
    close,
    listen(ch, fn) {
      if (closed || !ch) throw new LiveError('stream_closed', 'stream closed')
      channel = ch
      handler = fn
      for (const tuple of early.splice(0)) deliver(...tuple)
    },
    resize(cols, rows) {
      const b = Buffer.alloc(4)
      b.writeUInt16LE(cols)
      b.writeUInt16LE(rows, 2)
      write(channel, 3, b)
    },
    input(bytes) {
      if (!channel) throw new LiveError('not_attached', 'terminal not attached')
      write(channel, 0, bytes)
    },
  }
}
