import { createConnection } from 'node:net'
import { randomUUID } from 'node:crypto'

// Herdr serves one newline-delimited request per connection. An event stream
// stays on its own connection. Only the backend selects socket and method.
export function exchange(
  path,
  method,
  params = {},
  { signal, timeout = 3000, onEvent, onReady, core = false } = {},
) {
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const conn = createConnection({ path, signal })
    let buffer = '',
      subscribed = false
    const timer = setTimeout(() => conn.destroy(Error('Herdr request timed out')), timeout)
    conn.setEncoding('utf8')
    conn.on('connect', () =>
      conn.write(JSON.stringify({ id, method, params, ...(core ? { jsonrpc: '2.0' } : {}) }) + '\n'),
    )
    conn.on('error', reject)
    conn.on('close', () => {
      clearTimeout(timer)
      reject(Error('Herdr disconnected'))
    })
    conn.on('data', (chunk) => {
      buffer += chunk
      if (buffer.length > 8 * 1024 * 1024) return conn.destroy(Error('Herdr response too large'))
      try {
        let end
        while ((end = buffer.indexOf('\n')) >= 0) {
          const frame = JSON.parse(buffer.slice(0, end))
          buffer = buffer.slice(end + 1)
          if (subscribed) {
            if (core ? frame.method : frame.event) onEvent()
            else throw Error('invalid subscription event')
          } else {
            if (frame.id !== id || !frame.result || frame.error)
              throw Error('Herdr rejected ' + method + ': ' + (frame.error?.code || 'invalid reply'))
            if (!onEvent) {
              resolve(frame.result)
              conn.destroy()
              return
            }
            if (core ? !Array.isArray(frame.result.terminals) : frame.result.type !== 'subscription_started')
              throw Error('Herdr subscription failed')
            subscribed = true
            clearTimeout(timer)
            onReady()
          }
        }
      } catch (error) {
        conn.destroy(error)
      }
    })
  })
}
