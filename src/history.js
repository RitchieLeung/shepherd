import { readFileSync } from 'node:fs'
const script = readFileSync(new URL('history.py', import.meta.url), 'utf8')
export async function history(core, t, app, { before, key } = {}) {
  if (before != null && (!Number.isSafeInteger(before) || before <= 0 || typeof key !== 'string'))
    throw Error()
  const fg = t.foreground
  if (fg && !{ Codex: ['codex'], Antigravity: ['agy'], 'Claude Code': ['claude'] }[app]?.includes(fg.name))
    return null
  const slash = t.address.lastIndexOf('/')
  const q = {
    app,
    root: t.pid,
    pid: fg?.pid || null,
    cwd: fg?.cwd || t.cwd,
    resume: fg?.argv?.[1] === 'resume' ? fg.argv.at(-1) : null,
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
