import { createHash } from 'node:crypto'
import { check, InputError } from './board.js'
import { gatewayPage } from './herdr-gateway.js'
import { historyPaging } from './herdr-history.js'
import { stableScreen } from './herdr-media.js'

const hash = (values) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const changed = '原始记录已更新，请返回最新消息后重试'
const valid = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

// The public data plane has no terminal text, keystrokes, menu state,
// write tickets or client-selectable file names. The record is authoritative.
// Only a Codex TUI without its own writer can require initial discovery.
export function conversations({ board, route, inspect, rpc, sign, previews }) {
  board.db.exec(`CREATE TABLE IF NOT EXISTS native_bindings(
    session TEXT PRIMARY KEY, owner TEXT NOT NULL, locator TEXT NOT NULL,
    anchor TEXT NOT NULL, updated INTEGER NOT NULL)`)
  // The same terminal/process may serve many turns. Keep the source
  // identity separate from the turn that last verified its message anchor.
  board.atomic(() => {
    if (!board.all('PRAGMA table_info(native_bindings)').some((c) => c.name === 'turn'))
      board.db.exec('ALTER TABLE native_bindings ADD COLUMN turn INTEGER')
  })
  const identity = (session, r) => [session, r.terminal_id, r.agent, r.agentPid, r.rootPid, r.thread, r.cwd]
  const owner = (session, r) => hash([...identity(session, r), r.completion_seq])
  function binding(session, row, source) {
    const old = board.one('SELECT * FROM native_bindings WHERE session=?', session)
    if (!old) return
    const turn = row.completion_seq
    if (old.owner === source) {
      if (old.turn != null && (!Number.isSafeInteger(turn) || turn < old.turn)) return
      return { ...old, advance: old.turn !== (turn ?? null) }
    }
    // 0.9.0 included the completion counter in the owner digest.
    if (old.turn != null) return
    if (old.owner === owner(session, row)) return { ...old, advance: false }
    // One bounded migration attempt per legacy read, even after several
    // turns away. The old locator alone cannot authorize a new turn.
    if (Number.isSafeInteger(turn)) {
      for (let back = 1; back <= Math.min(64, turn); back++)
        if (old.owner === owner(session, { ...row, completion_seq: turn - back }))
          return { ...old, advance: true }
    }
  }
  function completionTime(session, row) {
    if (row.agent_status === 'done') return row.state_change_seq
    if (row.agent_status !== 'idle' || !Number.isSafeInteger(row.completion_seq)) return
    // Herdr replaces status_ms on focus/scroll. Use the stop observed for
    // this terminal's current counter, never the time of the repaint.
    if (!board.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='herdr_sync'")) return
    const event = board.one(
      `SELECT e.type, e.ts FROM events e JOIN herdr_sync s ON e.session=s.id
      WHERE e.session=? AND s.completion=? AND s.status IN ('idle','done') AND e.type IN ('start','stop','detach')
      ORDER BY e.ts DESC LIMIT 1`,
      session,
      row.completion_seq,
    )
    if (event?.type === 'stop') return event.ts
  }
  const epochs = new Map()
  const forget = (session) => {
    board.run('DELETE FROM native_bindings WHERE session=?', session)
    epochs.set(session, (epochs.get(session) || 0) + 1)
  }
  async function transcript(input) {
    check(
      Object.keys(input).every((k) => ['session', 'cursor', 'recordId'].includes(k)),
      '无效的对话请求',
    )
    const { session, cursor, recordId } = input
    check(typeof session === 'string' && (!cursor || cursor.kind === 'messages'), '无效的会话或游标')
    const target = route(session)
    const epoch = epochs.get(session)
    const before = await inspect(session, target)
    const key = owner(session, before)
    const source = hash(identity(session, before))
    const scope = sign(session, {}, ['conversation', source, epoch])
    const paging = historyPaging(sign, session, before, cursor, key)
    const pending = { state: 'syncing', scope }
    if (before.starting || !before.reported || before.agent !== before.report) return pending
    const saved = binding(session, before, source)
    const stoppedAt =
      saved && !cursor && before.agent === 'Codex' ? completionTime(session, before) : undefined
    let page = await gatewayPage(before, '', cursor?.offset, rpc, undefined, { saved, stoppedAt })
    // This is a one-time discovery hint, never message content. A failure
    // cannot promote terminal scrollback, an open modal or an echoed draft.
    if (
      !page &&
      !cursor &&
      before.agent === 'Codex' &&
      ['idle', 'done', 'working'].includes(before.agent_status)
    ) {
      let paint
      try {
        paint = await rpc('terminal.read', { terminal: before.address, lines: 0 })
      } catch {}
      if (paint?.complete && typeof paint.text === 'string' && paint.text.length <= 160000) {
        const screen = stableScreen(paint.text, before.agent)
        if (screen.trim() && !/\besc (?:back|close|cancel|exit)\s*$/i.test(screen))
          page = await gatewayPage(before, screen, undefined, rpc, undefined, {})
      }
    }
    const after = await inspect(session, before)
    if (
      owner(session, after) !== key ||
      epoch !== epochs.get(session) ||
      !after.reported ||
      after.report !== before.report
    ) {
      check(!cursor, changed, 409)
      return pending
    }
    if (!page || !valid(page.locator) || (!page.direct && !valid(page.anchor))) {
      check(!cursor, changed, 409)
      return pending
    }
    const historyPage = paging.messages(page)
    if (
      !cursor &&
      !page.direct &&
      (saved?.locator !== page.locator ||
        saved.anchor !== page.anchor ||
        saved.advance ||
        saved.owner !== source)
    ) {
      board.run(
        'INSERT OR REPLACE INTO native_bindings(session,owner,locator,anchor,updated,turn) VALUES(?,?,?,?,?,?)',
        session,
        source,
        page.locator,
        page.anchor,
        Date.now(),
        before.completion_seq ?? null,
      )
      board.run('DELETE FROM native_bindings WHERE updated<?', Date.now() - 7 * 86400000)
    }
    const revision = sign(session, {}, ['record', key, page.binding])
    const result = {
      state: 'ready',
      scope,
      sourceId: sign(session, {}, ['native', scope, page.locator]),
      recordId: revision,
      historyPage,
    }
    if (!cursor && revision === recordId) return { ...result, unchanged: true }
    const messages = page.messages
      .filter((m) => m.role === 'assistant' || m.role === 'user')
      .map(({ role, text }) => ({ role, text }))
    if (!after.remote && after.agent === 'Codex') previews.grant(messages)
    return { ...result, messages }
  }
  return {
    forget,
    read: async (input) => {
      try {
        return await transcript(input)
      } catch (error) {
        if (error instanceof InputError) throw error
        throw new InputError('原始记录暂时不可用，正在重试', 502)
      }
    },
  }
}
