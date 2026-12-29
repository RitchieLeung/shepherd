import { readFileSync } from 'node:fs'
import { providerByApp } from '../public/providers.js'
import { fail } from './errors.js'

const script = readFileSync(new URL('history.py', import.meta.url), 'utf8')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALUE_FLAGS = new Set([
  '-C',
  '--cd',
  '-m',
  '--model',
  '-c',
  '--config',
  '-p',
  '--profile',
  '-s',
  '--sandbox',
  '-a',
  '--ask-for-approval',
  '-i',
  '--image',
])

export function extractResumeId(argv) {
  if (!Array.isArray(argv) || argv.length < 3) return null
  const idx = argv.indexOf('resume', 1)
  if (idx < 1) return null
  const tail = argv.slice(idx + 1).filter((a) => typeof a === 'string' && a)
  const uuid = tail.find((a) => UUID_RE.test(a))
  if (uuid) return uuid
  for (let i = 0; i < tail.length; i++) {
    const arg = tail[i]
    if (VALUE_FLAGS.has(arg)) {
      i++
      continue
    }
    if (arg.startsWith('-')) continue
    return arg
  }
  return null
}

export async function history(core, t, app, { before, key } = {}) {
  fail(
    before == null || (Number.isSafeInteger(before) && before > 0 && typeof key === 'string'),
    'invalid_cursor',
    'invalid history cursor',
    { stage: 'refused' },
  )
  const fg = t.foreground
  const fgNames = providerByApp(app)?.fgNames
  if (fg && !fgNames?.includes(fg.name)) return null
  const slash = t.address.lastIndexOf('/')
  const q = {
    app,
    root: t.pid,
    pid: fg?.pid || null,
    cwd: fg?.cwd || t.cwd,
    resume: extractResumeId(fg?.argv),
    turn: t.turn,
    seen: t.turn > 0 && t.labels?.['herdr.seen'] === String(t.turn),
    state: t.status?.state,
    changed: t.status_ms,
    before: before || null,
    key,
  }
  async function read() {
    const r = await core.call('machine.exec', {
      on: slash < 0 ? undefined : t.address.slice(0, slash),
      argv: ['python3', '-I', '-B', '-c', script],
      timeout: 6,
      input: Buffer.from(JSON.stringify(q)).toString('base64'),
    })
    if (r.code || r.timed_out || r.truncated) return null
    return JSON.parse(Buffer.from(r.stdout, 'base64'))
  }
  const native = await read()
  if (!native?.needsScreen) return native
  if (app !== 'Codex') return null
  // Only request the visible frame. A positive line count can scroll a TUI.
  const frame = await core.call('terminal.read', { terminal: t.address, lines: 0 })
  q.screen = frame.text.slice(-50000)
  return read()
}
