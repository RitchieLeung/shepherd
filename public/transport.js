import { action, post } from './board.js'

const SAFE_KEEP_WRITER_CODES = new Set(['stale_prompt', 'stale_turn', 'invalid_input', 'invalid_size'])

export async function stream(body, parent, frame) {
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
        if (m.error) throw Object.assign(Error('stream refused'), { code: m.error })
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

export function startWatch({ onRows, onDisconnect, onAuthError }) {
  let failures = 0
  let retryTimer = 0
  let controller = null

  async function loop() {
    clearTimeout(retryTimer)
    retryTimer = 0
    const c = (controller = new AbortController())
    let connected = false
    let authError = false
    try {
      await stream({}, c.signal, (p) => {
        connected = true
        failures = 0
        onRows(p.rows)
      })
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) {
        authError = true
        onAuthError?.(err.status)
      }
    } finally {
      c.abort()
      if (controller === c) controller = null
      onDisconnect(authError)
      if (!authError) {
        failures = connected ? 0 : failures + 1
        const delay = Math.min(15000, Math.round(2400 * Math.pow(1.6, Math.min(failures, 5))))
        retryTimer = setTimeout(loop, delay)
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !controller && retryTimer) {
      failures = 0
      loop()
    }
  })

  loop()
}

// Synchronously invalidate the writer handle so an immediate follow-up acquire()
// never sees a dying ticket while the previous stream's finally() is still pending.
export function releaseWriter(v) {
  if (!v) return
  const ctrl = v.writer
  v.writer = null
  v.ticket = null
  v.connecting = null
  ctrl?.abort()
}

export function acquireWriter(v, sessionId, { isActive, onReady, onLost }) {
  if (!v.online || !isActive(v)) return Promise.reject(Error('offline'))
  if (v.ticket && v.writer && !v.writer.signal.aborted) return Promise.resolve()
  if (v.connecting && v.writer && !v.writer.signal.aborted) return v.connecting

  releaseWriter(v)
  const c = (v.writer = new AbortController())
  const connecting = new Promise((resolve, reject) => {
    stream({ id: sessionId, control: true }, c.signal, (p) => {
      if (!isActive(v) || v.writer !== c || !p.ticket) return
      v.ticket = p.ticket
      v.seq = 0
      v.pending = Promise.resolve()
      onReady?.(v)
      resolve()
    })
      .catch(() => {})
      .finally(() => {
        if (v.writer === c) {
          v.writer = null
          v.ticket = null
          v.connecting = null
        }
        reject(Error('writer closed'))
        if (isActive(v) && !v.writer) {
          onLost?.(v, !c.signal.aborted)
        }
      })
  })
  v.connecting = connecting
  return connecting
}

// Only read the server's outcome after a lost reply. Never retry a write.
export async function submitOnce(write) {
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
        const stage = record?.state || (error?.status === 409 ? 'refused' : undefined)
        throw Object.assign(new Error('delivery failed'), { stage, code: record?.code || error?.code })
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw error
  }
}

export function sendInput(v, payload, { isActive, onError }) {
  const task = v.pending.then(async () => {
    if (!isActive(v) || !v.ticket) throw Object.assign(Error('no writer'), { stage: 'refused' })
    const seq = ++v.seq
    const body = { ticket: v.ticket, seq, ...payload }
    const write = (requestId) =>
      post('input', { ...body, requestId }, AbortSignal.any([v.abort.signal, AbortSignal.timeout(45000)]))
    try {
      await (payload.delivery ? submitOnce(write) : write())
    } catch (err) {
      // If the server cleanly refused before advancing seq, roll back seq and keep the healthy writer.
      if (err?.status === 409 && SAFE_KEEP_WRITER_CODES.has(err.code) && v.seq === seq) {
        v.seq = seq - 1
      } else {
        releaseWriter(v)
      }
      throw err
    }
  })
  v.pending = task.catch(() => {})
  task.catch((err) => {
    if (isActive(v) && !payload.delivery) {
      if (!(err?.status === 409 && SAFE_KEEP_WRITER_CODES.has(err.code))) {
        onError?.(err)
      }
    }
  })
  return task
}
