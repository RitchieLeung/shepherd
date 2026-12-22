import { randomBytes, randomInt, createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './board.js'

const minute = 60_000
const lifetime = 24 * 60 * minute
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const digest = (code) => createHash('sha256').update(code).digest('hex')

// The local CLI and the running server exchange only the hash of the pending code.
// Browser credentials never go through this database or appear in a URL.
export function issueCode(dir, now = Date.now()) {
  const path = join(dir, 'board.sqlite')
  if (!existsSync(path)) throw Error('控制台未启动')
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=3000')
    const code = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('')
    const result = db
      .prepare('UPDATE pairing SET hash=?, expires=? WHERE id=1')
      .run(digest(code), now + 10 * minute)
    if (!result.changes) throw Error('控制台未启动')
    return code.match(/.{4}/g).join('-')
  } finally {
    db.close()
  }
}

export function controlOrigin(value) {
  if (value == null) return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || (value !== url.origin && value !== url.origin + '/'))
    throw Error('SHEPHERD_ORIGIN 需填写完整的 HTTPS 来源，例如 https://shepherd.example.com')
  return url
}

export function controlAccess(board, origin, port, clock) {
  const host = origin?.host ?? '127.0.0.1:' + port
  const expected = origin?.origin ?? 'http://' + host
  const name = origin ? '__Host-Shepherd' : 'Shepherd-' + port
  const flags = (origin ? 'Path=/; Secure' : 'Path=/shepherd/') + '; HttpOnly; SameSite=Strict'
  const sessions = new Map()
  let failures = []
  board.db.exec(
    'CREATE TABLE IF NOT EXISTS pairing (id INTEGER PRIMARY KEY, hash TEXT, expires INTEGER); INSERT OR REPLACE INTO pairing (id) VALUES (1)',
  )
  function session(req) {
    const parts = (req.headers.cookie || '')
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.startsWith(name + '='))
    if (parts.length !== 1) return
    const key = parts[0].slice(name.length + 1)
    const now = clock()
    for (const [token, expires] of sessions) if (expires <= now) sessions.delete(token)
    if (sessions.has(key)) return key
  }
  function setCookie(res, key, age) {
    res.setHeader('Set-Cookie', name + '=' + key + '; ' + flags + '; Max-Age=' + age)
  }
  return {
    validate(req) {
      const headers = req.headers
      check(headers.host === host && req.headersDistinct.host?.length === 1, '访问地址不匹配', 403)
      check(
        origin
          ? headers['x-forwarded-proto'] === 'https'
          : !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some(
              (k) => k in headers,
            ),
        '请检查 HTTPS 反向代理设置',
        403,
      )
      check(
        headers.origin === expected || (req.method === 'GET' && headers.origin === undefined),
        '拒绝跨站请求',
        403,
      )
    },
    session,
    info(key) {
      return { devices: sessions.size, expires: sessions.get(key) }
    },
    pair(req, res, input) {
      const now = clock()
      failures = failures.filter((ts) => ts > now - minute)
      if (failures.length >= 5) {
        res.setHeader('Retry-After', '60')
        check(false, '尝试次数过多，请在 1 分钟后重试', 429)
      }
      const code = typeof input.code === 'string' ? input.code.replace(/[-\s]/g, '').toUpperCase() : ''
      // One atomic update across the pair CLI and concurrent HTTP requests.
      const used = board.run(
        'UPDATE pairing SET hash=NULL, expires=NULL WHERE id=1 AND hash=? AND expires>?',
        digest(code),
        now,
      )
      if (!used.changes) {
        failures.push(now)
        check(false, '配对码无效或已过期，请检查或重新生成', 401)
      }
      failures = []
      sessions.delete(session(req))
      const key = randomBytes(32).toString('base64url')
      sessions.set(key, now + lifetime)
      setCookie(res, key, lifetime / 1000)
    },
    logout(key, res, all) {
      if (all) {
        board.run('UPDATE pairing SET hash=NULL, expires=NULL WHERE id=1')
        sessions.clear()
      } else sessions.delete(key)
      setCookie(res, '', 0)
    },
    close() {
      sessions.clear()
      board.run('DELETE FROM pairing WHERE id=1')
    },
  }
}
