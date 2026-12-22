import { createHash, randomUUID } from 'node:crypto'
import { basename, isAbsolute } from 'node:path'
import { threadId } from './transcript.js'
import { desktopIds, workspaceLauncher } from './herdr-launch.js'
import { contextReader } from './herdr-context.js'
import { sessionManager } from './herdr-manage.js'
import { sessionAccess } from './herdr-session.js'
import { exchange } from './herdr-socket.js'
import { connectionIssue } from './herdr-health.js'

const tag = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
export const isHerdr = (session) => typeof session === 'string' && session.startsWith('herdr:')
const display = (value, limit) =>
  typeof value === 'string'
    ? value
        .replace(/[\x00-\x1f\x7f]+/g, ' ')
        .trim()
        .slice(0, limit)
    : ''

// The terminal survives layout moves. A native reference, if available, also
// distinguishes conversations in a reused terminal. Never expose paths or IDs.
export function identify(socket, row) {
  const ref = row.agent_session
  return 'herdr:' + tag([socket, row.terminal_id, row.agent, ref?.source, ref?.kind, ref?.value])
}

const apps = new Map([
  ['codex', 'Codex'],
  ['agy', 'Antigravity'],
  ['antigravity', 'Antigravity'],
  ['claude', 'Claude Code'],
  ['claude-code', 'Claude Code'],
  ['dsh', 'DSH'],
])

// Herdr.app labels a terminal with "space / tab". A generic Core "where"
// label, terminal title or process name can contain arbitrary private text.
function desktopLocation(labels, host) {
  const where = labels?.where
  if (!labels?.['herdr.space'] || !labels['herdr.tab'] || typeof where !== 'string') return
  const separator = where.lastIndexOf(' / ')
  if (separator < 1) return
  const project = display(where.slice(0, separator), 120)
  const tab = display(where.slice(separator + 3), 60)
  const path = /^(?:[~/\\]|[A-Za-z]:[\\/])/
  if (!project || !tab || path.test(project) || path.test(tab)) return
  return { project, tab, space: tag([host, labels['herdr.space']]) }
}

// Apply live names to response copies only. Keep saved titles, priority
// detection, notices, terminal routing and pending replies independent of renames.
function presentLocations(snapshot, routes, manager) {
  const spaces = new Set()
  for (const { location } of routes.values()) {
    if (location && location.tab !== '1') spaces.add(location.space)
  }
  const names = new Map()
  for (const a of snapshot.agents) {
    const row = routes.get(a.id)
    if (!row || a.status === 'offline') continue
    const location = row.location
    const title = manager?.title(row)
    if (!location && !title) continue
    if (title) a.workspace = location?.project || a.project
    a.project = title || location.project
    if (location && spaces.has(location.space)) a.tab = location.tab
    names.set(a.id, a)
  }
  for (const task of snapshot.tasks) {
    const a = names.get(task.session)
    if (!a || task.manual || task.status === 'done') continue
    const suffix = ' · ' + a.name + ' '
    const index = task.title.lastIndexOf(suffix)
    if (index > 0) task.displayTitle = a.project + task.title.slice(index)
  }
}

// Desktop Herdr uses herdr-core. The launcher may be a shell; only attribute
// an Agent to a live program with a root report or a recognized foreground.
export function coreRows(terminals) {
  return terminals.flatMap((t) => {
    if (t.state !== 'live' || t.reason === 'holder_lost' || t.reason === 'spawn_pending' || !t.pid) return []
    const report = t.status
    const app = report?.app || t.foreground?.name || ''
    const known = apps.get(app.toLowerCase())
    if (!report && !known) return []
    const slash = t.address.lastIndexOf('/')
    const remote = slash !== -1
    const argv = t.foreground?.argv
    const versionedClaude =
      known === 'Claude Code' &&
      report?.app &&
      /^\d+\.\d+\.\d+$/.test(t.foreground?.name) &&
      Array.isArray(argv) &&
      typeof argv[0] === 'string' &&
      basename(argv[0]) === 'claude'
    // Codex Desktop can resume the exact same thread with an explicit cwd.
    const resumeId =
      Array.isArray(argv) && argv[1] === 'resume'
        ? ['-C', '--cd'].includes(argv[2]) &&
          typeof argv[3] === 'string' &&
          argv[3] === t.foreground.cwd &&
          isAbsolute(argv[3])
          ? argv[4]
          : argv[2]
        : undefined
    const thread =
      !remote &&
      known === 'Codex' &&
      t.foreground?.name === 'codex' &&
      typeof resumeId === 'string' &&
      threadId.test(resumeId)
        ? resumeId
        : undefined
    const localID = t.address.slice(slash + 1)
    const host = remote ? '远端 ' + tag([t.address.slice(0, slash)]).slice(0, 4) : '本机'
    const pane_id = host + ' · ' + localID
    return [
      {
        agent: known || 'Agent',
        // Ignore short-lived foreground tools belonging to the same Agent.
        desktop: true,
        location: desktopLocation(t.labels, host),
        // Routing stays in memory in the server. Do not write addresses to the board.
        address: t.address,
        ...desktopIds(t),
        thread,
        cols: t.cols,
        rows: t.rows,
        reported: t.reported === true,
        report: known && report?.app ? known : undefined,
        reportKind: report?.kind,
        foreground: t.foreground?.name,
        agent_session:
          known &&
          (apps.get(t.foreground?.name?.toLowerCase()) === known || versionedClaude) &&
          t.foreground?.pid
            ? { kind: 'process', value: tag([t.foreground.pid]) }
            : undefined,
        remote,
        pane_id,
        terminal_id: tag([t.address, t.created_ms, t.pid]),
        agent_status: report?.state || 'unknown',
        cwd: t.foreground?.cwd || t.cwd,
        state_change_seq: t.status_ms,
        completion_seq: t.turn,
        ts: t.status_ms,
      },
    ]
  })
}

export function herdrConfig(env = process.env) {
  if (env.SHEPHERD_HERDR_CORE_SOCKET) return { core: env.SHEPHERD_HERDR_CORE_SOCKET }
  return env.SHEPHERD_HERDR_SOCKET
}

export class HerdrMirror {
  constructor(board, socket) {
    this.board = board
    this.socket = socket
    board.db.exec(
      'CREATE TABLE IF NOT EXISTS herdr_sync (id TEXT PRIMARY KEY, status TEXT, completion INTEGER, change INTEGER);' +
        'CREATE TABLE IF NOT EXISTS herdr_binding (terminal TEXT PRIMARY KEY, owner TEXT, session TEXT NOT NULL)',
    )
  }
  disconnect() {
    this.sync([])
  }
  sync(rows) {
    if (!Array.isArray(rows)) throw Error('invalid agent list')
    const board = this.board
    return board.atomic(() => {
      const live = new Map()
      for (const row of rows) {
        if (!row?.agent || row.launch_pending) continue
        if (
          !row.terminal_id ||
          !row.pane_id ||
          !['working', 'done', 'idle', 'unknown', 'blocked', 'error'].includes(row.agent_status)
        )
          throw Error('invalid Herdr agent')
        const { session: id, owner } = row.desktop
          ? this.desktopIdentity(row)
          : { session: identify(this.socket, row) }
        live.set(id, row.desktop ? { ...row, owner } : row)
        this.observe(id, row)
      }
      for (const { id } of board.all("SELECT id FROM agents WHERE id GLOB 'herdr:*' AND status!='offline'")) {
        if (!live.has(id)) board.ingest({ session: id, type: 'detach', id: randomUUID() })
      }
      return live
    })
  }
  desktopIdentity(row) {
    const key = tag([this.socket, row.terminal_id, row.agent])
    const bound = this.board.one('SELECT owner,session FROM herdr_binding WHERE terminal=?', key)
    const owner = row.agent_session?.value ?? null
    // A remote foreground can arrive after the first report. Only switch
    // identity on evidence that a previously known process changed.
    if (row.report === 'Claude Code' && (!bound || !owner || owner === bound.owner)) {
      const recovered = this.repairClaude(row, bound, owner, key)
      if (recovered) return recovered
    }
    if (bound && (!owner || owner === bound.owner)) return bound
    const fallback = identify(this.socket, { ...row, agent_session: undefined })
    const session =
      bound && !bound.owner
        ? bound.session
        : !bound && this.board.agent(fallback)
          ? fallback
          : identify(this.socket, row)
    this.board.run('INSERT OR REPLACE INTO herdr_binding VALUES(?,?,?)', key, owner, session)
    return { session, owner }
  }
  // Before 0.6.4 the first foreground sample created a Claude stub, then
  // the same terminal's claude-code report went to an unowned Agent row.
  // Match the running process AND its exact last report. Never fold old
  // occupants of a reused pane into the current conversation.
  repairClaude(row, bound, owner, canonicalKey) {
    const b = this.board
    const key = tag([this.socket, row.terminal_id, 'Agent'])
    const legacy = b.one('SELECT session FROM herdr_binding WHERE terminal=? AND owner IS NULL', key)?.session
    if (!legacy || legacy !== identify(this.socket, { ...row, agent: 'Agent', agent_session: undefined }))
      return
    const old = b.one('SELECT * FROM herdr_sync WHERE id=?', legacy)
    if (
      !old ||
      old.status !== row.agent_status ||
      old.completion !== row.completion_seq ||
      old.change !== row.state_change_seq ||
      !Number.isSafeInteger(old.change)
    )
      return
    const session = bound?.session ?? legacy
    if (bound) {
      if (
        b.one('SELECT status FROM herdr_sync WHERE id=?', session)?.status !== 'unknown' ||
        b.one('SELECT 1 FROM tasks WHERE session=? AND manual=0 LIMIT 1', session)
      )
        return
      // Avoid replaying a stop on the provisional row when the remote
      // foreground is late. Leave it untouched until the PID matches.
      if (!owner) return { session: legacy, owner: bound.owner }
    }
    b.run(
      `UPDATE tasks SET session=?, title=CASE WHEN manual=0 THEN
           replace(title,' · Agent ',' · Claude Code ') ELSE title END WHERE session=?`,
      session,
      legacy,
    )
    b.run('DELETE FROM herdr_binding WHERE terminal=?', key)
    if (session !== legacy) {
      b.run('UPDATE events SET session=? WHERE session=?', session, legacy)
      b.run('DELETE FROM agents WHERE id=?', legacy)
      b.run('UPDATE OR REPLACE herdr_sync SET id=? WHERE id=?', session, legacy)
    } else {
      b.run('INSERT INTO herdr_binding VALUES(?,?,?)', canonicalKey, owner, session)
    }
    return { session, owner }
  }
  observe(session, row) {
    const b = this.board,
      a = b.agent(session)
    const prev = b.one('SELECT * FROM herdr_sync WHERE id=?', session)
    const pane = 'herdr:' + row.pane_id
    const kind = display(row.agent, 40)
    const name = kind
    const home = /^\/(?:home\/[^/]+|Users\/[^/]+|root)\/?$/.test(row.cwd || '')
    const project = home ? '主目录' : display(basename(row.cwd || ''), 120) || row.workspace_id || 'Herdr'
    const status = row.agent_status
    const seq = Number.isSafeInteger(row.completion_seq) ? row.completion_seq : null
    const completion = seq ?? prev?.completion ?? null
    const change = Number.isSafeInteger(row.state_change_seq) ? row.state_change_seq : null
    const attach = !a || a.status === 'offline' || a.pane !== pane
    const emit = (type, fields = {}) =>
      b.ingest({ session, id: randomUUID(), pane, type, name, project, ...fields })
    if (attach) emit('attached', { working: status === 'working', text: 'Herdr 已连接 · ' + row.pane_id })
    const changed =
      !prev || status !== prev.status || completion !== prev.completion || change !== prev.change
    if (!attach && !changed && a.name === name && a.project === project) return
    if (status === 'working' && prev?.status !== 'working') emit('start')
    if (['blocked', 'error'].includes(status) && (prev?.status !== status || change !== prev.change)) {
      const old = b.one(
        "SELECT id FROM tasks WHERE session=? AND kind IN ('question','approval') AND blocked=1 AND status!='done'",
        session,
      )
      const title = project + ' · ' + kind + (status === 'error' ? ' 执行异常' : ' 等待确认')
      const text =
        status === 'error'
          ? 'Herdr 报告执行异常，请核对下方会话的当前状态和位置。'
          : 'Herdr 检测到等待输入，请查看对应会话中的问题或审批请求。'
      if (!old)
        emit('question', {
          title,
          blocked: true,
          text,
          ts: row.ts,
        })
      else {
        b.run(
          'UPDATE tasks SET count=count+1,updated=?,rev=rev+1,title=CASE WHEN manual=1 THEN title ELSE ? END,detail=CASE WHEN manual=1 THEN detail ELSE ? END WHERE id=?',
          b.clock(),
          title,
          text,
          old.id,
        )
        b.log(session, 'question', text, old.id)
      }
    }
    // An idle window alone is not evidence of work. A completion remains
    // identifiable even when an entire turn fell between two snapshots.
    const stopped =
      prev?.status === 'working' ||
      (prev && seq != null && seq !== prev.completion) ||
      (status === 'done' &&
        (!prev ||
          (seq == null && prev.status !== 'done') ||
          // A foreground PID can appear before the very first OSC report,
          // with a turn number already set. Never replay an observed stop.
          (prev.status === 'unknown' &&
            !b.one("SELECT 1 FROM events WHERE session=? AND type='stop' LIMIT 1", session))))
    if ((status === 'idle' || status === 'done') && stopped)
      emit('stop', {
        ts: row.ts,
        title: project + ' · ' + kind + ' 本轮结束，待核对',
        text: 'Herdr 显示本轮执行已停止，请根据关联会话的当前位置核对结果。',
      })
    if (status === 'unknown' && prev?.status !== 'unknown')
      emit('note', { text: 'Herdr 暂时无法判断执行状态' })
    b.run(
      'UPDATE agents SET status=?,name=?,project=?,updated=? WHERE id=?',
      status,
      name,
      project,
      b.clock(),
      session,
    )
    b.run('INSERT OR REPLACE INTO herdr_sync VALUES(?,?,?,?)', session, status, completion, change)
  }
}

// Watch only agent metadata. Notifications invalidate a snapshot, they never
// directly change a task. Resample after subscription and on a timer to recover
// short turns and changes to session refs without fetching screen contents.
export function connectHerdr(board, config) {
  const core = !!config?.core
  const path = core ? config.core : config
  if (!path) {
    for (const { id } of board.all("SELECT id FROM agents WHERE id GLOB 'herdr:*' AND status!='offline'"))
      board.detach(id)
    return
  }
  if (!isAbsolute(path)) throw Error('SHEPHERD_HERDR_SOCKET 需要绝对路径')
  const mirror = new HerdrMirror(board, path)
  let timer,
    stream,
    key,
    busy = false,
    queued = false,
    closed = false
  const lifetime = new AbortController()
  const status = {
    connected: false,
    count: 0,
    remote: 0,
    source: core ? 'desktop' : 'tui',
    issue: 'checking',
  }
  let routes = new Map()
  const withSessions = core && config.sessions === true
  const terminals = async () =>
    (await exchange(path, 'terminal.list', {}, { core: true, signal: lifetime.signal })).terminals
  const context =
    withSessions && config.context === true
      ? contextReader({
          routes: () => routes,
          list: async () => coreRows(await terminals()),
          screen: (row) =>
            exchange(
              path,
              'terminal.read',
              { terminal: row.address, lines: 0 },
              { core: true, signal: lifetime.signal, timeout: 2500 },
            ),
        })
      : undefined
  const sessions = withSessions
    ? sessionAccess({
        board,
        path,
        signal: lifetime.signal,
        onContext: context?.record,
        rowFor: (id) => status.connected && routes.get(id),
        project: (t) => coreRows([t])[0],
      })
    : undefined
  const manager =
    sessions && config.manage === true
      ? sessionManager({
          board,
          signal: lifetime.signal,
          rowFor: (id) => status.connected && routes.get(id),
          list: async () => coreRows(await terminals()),
          layout: (on) =>
            exchange(path, 'doc.get', { name: 'herdr-app', on }, { core: true, signal: lifetime.signal }),
          exclusive: sessions.exclusive,
        })
      : undefined
  function schedule(ms) {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(refresh, ms)
    timer.unref()
  }
  function changed() {
    if (!queued && !closed) {
      queued = true
      schedule(80)
    }
  }
  function offline(error) {
    stream?.abort()
    stream = undefined
    key = undefined
    routes.clear()
    if (status.connected) mirror.disconnect()
    status.issue = connectionIssue(error?.code, path, core)
    status.connected = false
    status.count = 0
    status.remote = 0
    schedule(status.issue === 'missing' ? 10000 : 2000)
  }
  function subscribe(ids) {
    const next = core ? 'core' : JSON.stringify(ids)
    if (key === next) return
    stream?.abort()
    key = next
    stream = new AbortController()
    const signal = stream.signal
    const subscriptions = [
      ...['pane.agent_detected', 'pane.closed', 'pane.exited', 'pane.moved'].map((type) => ({ type })),
      ...ids.map((pane_id) => ({ type: 'pane.agent_status_changed', pane_id })),
    ]
    exchange(path, 'events.subscribe', core ? {} : { subscriptions }, {
      core,
      signal,
      onReady: changed,
      onEvent: changed,
    }).catch((error) => {
      if (!signal.aborted && !closed) offline(error)
    })
  }
  async function refresh() {
    if (closed) return
    if (busy) {
      queued = true
      return
    }
    busy = true
    queued = false
    try {
      const result = await exchange(
        path,
        core ? 'terminal.list' : 'agent.list',
        {},
        { core, signal: lifetime.signal },
      )
      if (closed) return
      if (!core && result.type !== 'agent_list') throw Error('invalid list')
      const agents = core ? coreRows(result.terminals) : result.agents
      routes = mirror.sync(agents)
      manager?.sync(agents)
      status.remote = agents.filter((r) => r.remote).length
      const ids = agents
        .filter((r) => r.agent && !r.launch_pending)
        .map((r) => r.pane_id)
        .sort()
      status.count = ids.length
      status.connected = true
      delete status.issue
      subscribe(ids)
      schedule(queued ? 80 : 5000)
    } catch (error) {
      if (!closed) offline(error)
    } finally {
      busy = false
    }
  }
  mirror.disconnect()
  const initial = refresh()
  return {
    status,
    initial,
    retry: async () => {
      if (!closed && !status.connected && !busy) {
        clearTimeout(timer)
        await refresh()
      }
    },
    sessions,
    context: context?.read,
    manager,
    launcher:
      sessions && config.launch === true
        ? workspaceLauncher({
            connected: () => status.connected,
            signal: lifetime.signal,
            routes: () => routes,
            terminals,
          })
        : undefined,
    present: core ? (snapshot) => presentLocations(snapshot, routes, manager) : undefined,
    close() {
      closed = true
      clearTimeout(timer)
      stream?.abort()
      lifetime.abort()
      mirror.disconnect()
    },
  }
}
