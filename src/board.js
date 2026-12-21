import { DatabaseSync } from 'node:sqlite'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { isSessionResult } from '../public/dashboard.js'

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
export function check(condition, message, status) {
  if (!condition) throw new InputError(message, status)
}
export function required(value, max = 240) {
  check(
    typeof value === 'string' && value.trim() && value.length <= max,
    '请输入有效内容（最多 ' + max + ' 个字符）',
  )
  return value.trim()
}
const minute = 60000
const truncated = '〔内容过长，中间已省略，需人工核对〕'
export const clip = (text) =>
  text.length > 6000 ? text.slice(0, 2400) + truncated + text.slice(-3400) : text

const sensitive =
  /删除|部署|上线|发布|生产|授权|权限|合并|支付|(?:修改|变更|改动)公共接口|接口变更|deploy|merge|delete|approve|production|permission|destructive/i
const questionCount = (text) => (text.match(/[?？]/g) || []).length

const types = ['start', 'stop', 'attached', 'detach', 'note', 'answer', 'approval', 'waiting', 'question']
const titles = {
  done: '已完成',
  snooze: '暂缓至',
  reopen: '已恢复',
  wake: '暂缓到期',
  create: '新建待办',
  edit: '已更新',
  promote: '已转为待办',
}

export class Board {
  constructor(file = ':memory:', clock = Date.now) {
    this.clock = clock
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(file)
    if (file !== ':memory:') chmodSync(file, 0o600)
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS agents(
        id TEXT PRIMARY KEY, name TEXT, project TEXT, pane TEXT,
        status TEXT, updated INTEGER, control TEXT DEFAULT 'auto', lease TEXT,
        answered INTEGER DEFAULT 0, seq INTEGER DEFAULT -1);
      CREATE TABLE IF NOT EXISTS tasks(
        id TEXT PRIMARY KEY, session TEXT, title TEXT, detail TEXT,
        kind TEXT, status TEXT DEFAULT 'open', created INTEGER, updated INTEGER,
        until INTEGER, reason TEXT, count INTEGER DEFAULT 1, rev INTEGER DEFAULT 1,
        blocked INTEGER DEFAULT 0, priority INTEGER DEFAULT 0, manual INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events(
        id TEXT PRIMARY KEY, session TEXT, type TEXT, text TEXT, ts INTEGER, task TEXT, human INTEGER);
      CREATE INDEX IF NOT EXISTS bytask ON events(task);
      CREATE INDEX IF NOT EXISTS recent ON events(session,ts);
      CREATE INDEX IF NOT EXISTS removed_sessions ON events(session) WHERE type='removed';
      CREATE INDEX IF NOT EXISTS pending ON tasks(session,status,kind);
      CREATE TABLE IF NOT EXISTS notices(
        id TEXT PRIMARY KEY, title TEXT, body TEXT, ts INTEGER, kind TEXT, task TEXT, seen INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS prefs(
        id INTEGER PRIMARY KEY, threshold INTEGER, interval INTEGER, quietUntil INTEGER, last INTEGER);
    `)
    this.run('INSERT OR IGNORE INTO prefs VALUES(1,30,60,0,?)', this.clock())
  }
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args)
  }
  one(sql, ...args) {
    return this.db.prepare(sql).get(...args)
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args)
  }
  close() {
    this.db.close()
  }
  atomic(fn) {
    // A complete Herdr snapshot, its events and watermarks commit together.
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  log(session, type, text, task = null, id = uuid(), human = false, ts = this.clock()) {
    this.run('INSERT INTO events VALUES (?,?,?,?,?,?,?)', id, session, type, text, ts, task, +human)
  }
  agent(id) {
    return this.one('SELECT * FROM agents WHERE id=?', required(id))
  }
  task(id) {
    return this.one('SELECT * FROM tasks WHERE id=?', required(id))
  }
  newTask(
    session,
    kind,
    title,
    detail = '',
    { blocked = false, priority = false, manual = false } = {},
    now = this.clock(),
  ) {
    const id = uuid()
    if (kind === 'question' && (sensitive.test(title + ' ' + detail) || detail.includes(truncated)))
      kind = 'approval'
    this.run(
      `INSERT INTO tasks(id,session,title,detail,kind,created,updated,blocked,priority,manual)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id,
      session,
      required(title),
      detail,
      kind,
      now,
      now,
      +!!blocked,
      +!!priority,
      +!!manual,
    )
    return id
  }
  finish(t, reason) {
    this.run(
      "UPDATE tasks SET status='done',reason=?,until=NULL,rev=rev+1,updated=? WHERE id=?",
      reason,
      this.clock(),
      t.id,
    )
    this.log(t.session, 'done', t.title + ' · ' + reason, t.id)
  }
  detach(session) {
    this.run(
      "UPDATE agents SET status='offline',control='auto',lease=NULL,answered=0,updated=? WHERE id=?",
      this.clock(),
      session,
    )
  }
  ingest(e) {
    check(types.includes(e.type), '不支持的事件')
    const session = required(e.session),
      id = JSON.stringify([session, required(e.id, 512)]),
      text = typeof e.text === 'string' ? clip(e.text) : ''
    const now = this.clock(),
      ts = Number.isSafeInteger(e.ts) && e.ts > 0 && e.ts <= now ? e.ts : now
    return this.atomic(() => {
      if (this.one('SELECT 1 FROM events WHERE id=?', id)) return false
      let agent = this.agent(session)
      const pane = required(e.pane || agent?.pane || session)
      if (
        (agent?.status === 'offline' && e.type !== 'attached') ||
        (agent && e.seq != null && e.seq <= agent.seq) ||
        (agent && pane !== agent.pane && e.type !== 'attached')
      ) {
        this.log(session, 'stale', '迟到的事件，未更改会话 · ' + e.type, null, id, false, ts)
        return false
      }
      if (e.type === 'detach') {
        this.detach(session)
        this.log(session, e.type, '会话已断开', null, id, false, ts)
        return true
      }
      for (const old of this.all(
        "SELECT id FROM agents WHERE pane=? AND id!=? AND status!='offline'",
        pane,
        session,
      )) {
        this.detach(old.id)
        this.log(old.id, 'detach', '窗口已由另一会话使用，已解除接管')
      }
      if (!agent) {
        this.run(
          "INSERT INTO agents(id,name,project,pane,status,updated) VALUES(?,?,?,?,'idle',?)",
          session,
          required(e.name || 'Agent', 80),
          required(e.project || '未分组', 120),
          pane,
          ts,
        )
        agent = this.agent(session)
      }
      const status =
        {
          start: 'working',
          stop: e.blocked ? 'blocked' : 'idle',
          question: 'waiting',
          approval: 'waiting',
          waiting: 'blocked',
          attached: e.working ? 'working' : 'idle',
        }[e.type] || agent.status
      if (e.type === 'attached') this.detach(session)
      this.run(
        'UPDATE agents SET status=?,pane=?,seq=?,updated=? WHERE id=?',
        status,
        pane,
        e.seq ?? agent.seq,
        ts,
        session,
      )
      let task = null
      if (e.type === 'stop') {
        this.run('UPDATE agents SET answered=0 WHERE id=?', session)
        // A Herdr result doubles as the session's unread flag. User-owned
        // records must never absorb subsequent stops or hide a fresh result.
        const existing = this.one(
          `SELECT * FROM tasks WHERE session=? AND status!='done' AND kind='review'
           AND (session NOT GLOB 'herdr:*' OR (manual=0 AND priority=0 AND blocked=0))`,
          session,
        )
        if (existing) {
          task = existing.id
          this.run(
            'UPDATE tasks SET count=count+1,updated=?,detail=CASE WHEN manual=1 THEN detail ELSE ? END,blocked=MAX(blocked,?),rev=rev+1 WHERE id=?',
            ts,
            text,
            +!!e.blocked,
            task,
          )
        } else {
          task = this.newTask(
            session,
            'review',
            e.title || (e.blocked ? '执行受阻，请核对原因' : '本轮执行已停止，待核对'),
            text,
            e,
            ts,
          )
        }
      } else if (['question', 'approval', 'waiting'].includes(e.type)) {
        task = this.newTask(
          session,
          e.type,
          e.title || text.slice(0, 240),
          e.title || text.length > 240 ? text : '',
          e,
          ts,
        )
      }
      const human = e.type === 'answer' && e.human === true && !!text.trim()
      this.log(
        session,
        e.type,
        text ||
          e.title ||
          { start: '开始执行', stop: '本轮执行已停止', attached: '会话已连接' }[e.type] ||
          '',
        task,
        id,
        human,
        ts,
      )
      if (human) this.run('UPDATE agents SET answered=1 WHERE id=?', session)
      if ((e.type === 'start' && agent.answered) || (human && status === 'working')) {
        for (const review of this.all(
          "SELECT * FROM tasks WHERE session=? AND status='open' AND kind='review' AND manual=0",
          session,
        )) {
          const stops = this.all("SELECT text FROM events WHERE task=? AND type='stop'", review.id)
          if (
            !review.blocked &&
            !review.priority &&
            !stops.some((s) => questionCount(s.text) || sensitive.test(s.text) || s.text.includes(truncated))
          )
            this.finish(review, '已收到人工回复且会话恢复执行')
        }
        this.run('UPDATE agents SET answered=0 WHERE id=?', session)
      }
      return true
    })
  }
  unreadResult(session) {
    return this.all("SELECT * FROM tasks WHERE session=? AND status='open' AND kind='review'", session).find(
      isSessionResult,
    )
  }
  confirmReply(result) {
    // A stop can arrive, or a user can promote the task, while transport
    // is pending. Never let an older receipt consume that newer revision.
    return this.atomic(() => {
      const current = this.task(result.id)
      if (current?.session === result.session && current.rev === result.rev && isSessionResult(current))
        this.finish(current, '已回复本轮结果')
    })
  }
  target(session, lease) {
    const a = this.agent(session)
    check(a && a.status !== 'offline', '会话离线或身份失效', 409)
    check(a.control === 'manual' && a.lease === lease, '请先接管当前会话，或刷新接管状态', 409)
    return a
  }
  action(data) {
    return this.atomic(() => {
      const { op, id, session, lease } = data,
        now = this.clock()
      if (op === 'read') return this.run('UPDATE notices SET seen=1')
      if (op === 'settings') {
        const s = data.settings || {}
        check(
          [15, 30, 60, 120].includes(s.threshold) &&
            [0, 30, 60, 120, 240].includes(s.interval) &&
            Number.isSafeInteger(s.quietUntil) &&
            s.quietUntil >= 0,
          '请检查提醒参数',
        )
        return this.run(
          'UPDATE prefs SET threshold=?,interval=?,quietUntil=?',
          s.threshold,
          s.interval,
          s.quietUntil,
        )
      }
      if (op === 'take' || op === 'release') {
        const a = this.agent(session)
        check(a && a.status !== 'offline', '会话离线，无法操作', 409)
        if (op === 'release') this.target(session, lease)
        else check(a.control === 'auto', '已接管，请刷新', 409)
        this.run(
          'UPDATE agents SET control=?,lease=? WHERE id=?',
          op === 'take' ? 'manual' : 'auto',
          op === 'take' ? uuid() : null,
          session,
        )
        this.log(session, op, op === 'take' ? '已人工接管' : '已归还控制权')
        return
      }
      if (op === 'create') {
        check(!session || this.agent(session), '未找到对应会话')
        const detail = data.detail ? required(data.detail, 6000) : ''
        const task = this.newTask(session || null, data.waiting ? 'waiting' : 'manual', data.title, detail, {
          manual: true,
          priority: data.priority,
        })
        this.log(session || null, op, titles[op] + ' · ' + data.title, task)
        return task
      }
      const t = this.task(id)
      check(t && data.rev === t.rev, '记录已更新，请刷新后重试', 409)
      if (op === 'seen') {
        check(
          t.session === session &&
            isSessionResult(t) &&
            ['idle', 'done'].includes(this.agent(session)?.status),
          '会话有更新，已保留新结果。',
          409,
        )
        return this.finish(t, '已查看本轮结果')
      }
      if (op === 'done' && t.status !== 'done')
        return this.finish(t, t.kind === 'approval' ? '已人工确认处理，不代表执行授权' : '手动标记完成')
      let label = t.title
      if (op === 'snooze' && t.status !== 'done') {
        check(
          Number.isSafeInteger(data.until) && data.until > now && data.until - now <= 366 * 86400000,
          '请选择未来一年内的时间',
        )
        this.run("UPDATE tasks SET until=?,status='later' WHERE id=?", data.until, id)
        label = new Date(data.until).toLocaleString('zh-CN') + ' · ' + t.title
      } else if (op === 'reopen' && t.status !== 'open') {
        const conflict =
          t.kind === 'review' &&
          this.one(
            "SELECT 1 FROM tasks WHERE session=? AND kind='review' AND status!='done' AND id!=?",
            t.session,
            t.id,
          )
        this.run(
          "UPDATE tasks SET status='open',until=NULL,reason=NULL,manual=?,kind=? WHERE id=?",
          t.status === 'done' ? 1 : t.manual,
          conflict ? 'manual' : t.kind,
          id,
        )
      } else if (op === 'promote' && t.kind === 'review' && t.status !== 'done') {
        label = required(data.title)
        this.run(
          "UPDATE tasks SET kind='manual',manual=1,title=?,status='open',until=NULL WHERE id=?",
          label,
          id,
        )
      } else if (op === 'edit' && t.status !== 'done') {
        label = required(data.title)
        this.run(
          'UPDATE tasks SET title=?,detail=?,priority=?,manual=1 WHERE id=?',
          label,
          data.detail ? required(data.detail, 6000) : '',
          +!!data.priority,
          id,
        )
      } else throw new InputError('当前状态无法执行该操作')
      this.run('UPDATE tasks SET updated=?,rev=rev+1 WHERE id=?', now, id)
      this.log(t.session, op, titles[op] + ' · ' + label, id)
    })
  }
  context(session) {
    const events = this.all('SELECT * FROM events WHERE session=? ORDER BY rowid DESC LIMIT 12', session)
    const tasks = this.all(
      "SELECT * FROM tasks WHERE session=? AND kind IN ('question','review') AND status='open' AND manual=0",
      session,
    )
    return { session, events, tasks }
  }
  assess(snapshot, result) {
    return this.atomic(() => {
      const { session, events, tasks } = this.context(snapshot.session)
      if (
        !events.length ||
        events[0].id !== snapshot.events[0]?.id ||
        this.agent(session)?.status === 'offline'
      )
        return
      const reply = events.find((e) => e.type === 'answer' && e.human)
      if (reply && !reply.text.includes(truncated) && Array.isArray(result?.resolved)) {
        const evidence = new Map()
        for (const item of result.resolved) {
          if (!tasks.some((t) => t.id === item?.id && t.kind === 'question' && !t.priority)) continue
          const quote = typeof item.quote === 'string' ? item.quote.trim() : ''
          evidence.set(quote, (evidence.get(quote) || 0) + 1)
        }
        for (const r of result.resolved) {
          const t = tasks.find((x) => x.id === r?.id && x.kind === 'question')
          if (
            !t ||
            t.priority ||
            t.created > reply.ts ||
            typeof r.quote !== 'string' ||
            !r.quote.trim() ||
            !reply.text.includes(r.quote) ||
            evidence.get(r.quote.trim()) !== 1 ||
            typeof r.confidence !== 'number' ||
            r.confidence < 0.95 ||
            r.confidence > 1
          )
            continue
          if (!events.some((e) => e.task === t.id && events.indexOf(e) > events.indexOf(reply))) continue
          this.finish(t, '模型核对人工回复 · ' + r.quote.slice(0, 160))
          tasks.splice(tasks.indexOf(t), 1)
        }
      }
      const stop = events[0]
      if (stop.type !== 'stop' || stop.text.includes(truncated) || !Array.isArray(result?.questions)) return
      const review = tasks.find((t) => t.kind === 'review' && t.id === stop.task)
      if (!review) return
      const quotes = [...new Set(result.questions)].filter(
        (q) =>
          typeof q === 'string' &&
          q.trim().length >= 3 &&
          q.length <= 240 &&
          questionCount(q) === 1 &&
          /[?？]$/.test(q.trim()) &&
          stop.text.includes(q),
      )
      for (const q of quotes.slice(0, 8)) {
        if (
          this.one(
            "SELECT 1 FROM tasks WHERE session=? AND title=? AND status!='done' AND kind IN ('question','approval')",
            session,
            q,
          )
        )
          continue
        const important = sensitive.test(q)
        const id = this.newTask(session, important ? 'approval' : 'question', q, '从本轮输出提取')
        this.log(session, 'extract', q, id)
      }
      const covered = quotes.reduce((text, quote) => text.replace(quote, ''), stop.text)
      if (
        quotes.length &&
        quotes.length <= 8 &&
        review.count === 1 &&
        !questionCount(covered) &&
        !review.blocked
      )
        this.finish(review, '模型提取了具体问题，已转入等我处理')
    })
  }
  tick() {
    const now = this.clock(),
      settings = this.one('SELECT * FROM prefs')
    for (const t of this.all("SELECT * FROM tasks WHERE status='later' AND until<=?", now)) {
      if (
        this.run(
          "UPDATE tasks SET until=NULL,status='open',rev=rev+1,updated=? WHERE id=? AND status='later'",
          now,
          t.id,
        ).changes
      )
        this.log(t.session, 'wake', titles.wake + ' · ' + t.title, t.id)
    }
    if (now < settings.quietUntil) return
    const items = this.all("SELECT * FROM tasks WHERE status='open' AND kind!='review'")
    for (const t of items) {
      if (
        t.kind === 'approval' ||
        t.priority ||
        (t.blocked && now - t.created >= settings.threshold * minute)
      ) {
        this.run(
          'INSERT OR IGNORE INTO notices(id,title,body,ts,kind,task) VALUES(?,?,?,?,?,?)',
          t.id + '-' + t.rev,
          t.kind === 'approval' ? '需要人工决定' : t.priority ? '优先处理' : '阻塞时间已超出提醒阈值',
          t.title,
          now,
          'urgent',
          t.id,
        )
      }
    }
    if (settings.interval && now - settings.last >= settings.interval * minute) {
      if (items.length)
        this.run(
          "INSERT OR IGNORE INTO notices(id,title,body,ts,kind) VALUES(?,?,?,?,'digest')",
          'digest-' + settings.last,
          '定时工作简报',
          items.length + ' 项未结 · ' + items.filter((t) => t.blocked).length + ' 项受阻',
          now,
        )
      this.run('UPDATE prefs SET last=?', now)
    }
  }
  conversation(session) {
    return this.all(
      "SELECT * FROM events WHERE session=? AND type IN ('note','answer','question','approval','waiting','stop','start') ORDER BY ts DESC,rowid DESC LIMIT 100",
      required(session),
    )
  }
  history(task) {
    return this.all('SELECT * FROM events WHERE task=? ORDER BY ts DESC,rowid DESC', required(task))
  }
  state({ archive = 0, events = 0 } = {}) {
    this.tick()
    for (const n of [archive, events]) check(Number.isSafeInteger(n) && n >= 0 && n <= 1000000, '无效页码')
    const completedCount = this.one("SELECT COUNT(*) AS n FROM tasks WHERE status='done'").n
    const eventCount = this.one('SELECT COUNT(*) AS n FROM events').n
    const page = (p, n) => Math.max(0, Math.min(p, Math.ceil(n / 100) - 1))
    const archivePage = page(archive, completedCount),
      eventPage = page(events, eventCount)
    return {
      agents: this.all(`SELECT *, status='offline' AND EXISTS (
        SELECT 1 FROM events WHERE type='removed' AND session=agents.id
      ) AS removed FROM agents ORDER BY updated DESC`),
      completedCount,
      eventCount,
      archivePage,
      eventPage,
      tasks: [
        ...this.all("SELECT * FROM tasks WHERE status!='done' ORDER BY priority DESC,created"),
        ...this.all(
          "SELECT * FROM tasks WHERE status='done' ORDER BY updated DESC,rowid DESC LIMIT 100 OFFSET ?",
          archivePage * 100,
        ),
      ],
      events: this.all(
        'SELECT * FROM events ORDER BY ts DESC,rowid DESC LIMIT 100 OFFSET ?',
        eventPage * 100,
      ),
      notices: this.all('SELECT * FROM notices ORDER BY ts DESC,rowid DESC LIMIT 100'),
      settings: this.one('SELECT * FROM prefs'),
    }
  }
}
