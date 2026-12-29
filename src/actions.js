import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, basename, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { stats } from '../public/model.js'
const run = promisify(execFile)
const cli = async (...args) =>
  JSON.parse(
    (await run(join(homedir(), '.local/bin/herdr-app'), args, { timeout: 8000, maxBuffer: 4096 * 1024 }))
      .stdout,
  )
const apps = new Map([
  ['Codex', 'codex'],
  ['Antigravity', 'agy'],
  ['Claude Code', 'claude'],
])
function ensure(ok) {
  if (!ok) throw Error('unavailable')
}
function token(x) {
  return createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 32)
}
function target(t) {
  const prefix = t.address.slice(0, t.address.lastIndexOf('/') + 1)
  return { prefix }
}
async function layouts(core, ts) {
  const result = new Map()
  await Promise.all(
    [...new Set(ts.map((t) => target(t).prefix))].map(async (prefix) => {
      try {
        const { value } = await core.call('doc.get', {
          name: 'herdr-app',
          on: prefix.slice(0, -1) || undefined,
        })
        for (const s of value.spaces)
          for (const tab of s.tabs) {
            const collect = (n) => (n.type === 'block' ? [n] : n.children.flatMap(collect))
            const blocks = collect(tab.root)
            for (const b of blocks) {
              const address = prefix + b.content?.terminal
              const t = ts.find((x) => x.address === address)
              if (t && t.labels?.['herdr.space'] === s.id && t.labels['herdr.tab'] === tab.id) {
                const name = b.title || s.name || tab.name || basename(t.foreground?.cwd || t.cwd || '')
                result.set(address, {
                  name,
                  pane: prefix + b.id,
                  tab: prefix + tab.id,
                  space: prefix + s.id,
                  last: s.tabs.length === 1 && blocks.length === 1,
                })
              }
            }
          }
      } catch {}
    }),
  )
  return result
}
export function actions(project, dir, desktop = cli) {
  const grants = new Map()
  let stored = { tasks: [], events: [] }
  const path = join(dir, 'live.json')
  try {
    stored = JSON.parse(readFileSync(path))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  function save() {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify(stored), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, path)
  }
  const last = new Map()
  function observe(rows) {
    let changed = false
    for (const r of rows) {
      const prev = last.get(r.id)
      last.set(r.id, r)
      if (prev && prev.state !== r.state) {
        stored.events.unshift({ at: Date.now(), id: r.id, name: r.name, app: r.app, state: r.state })
        changed = true
      }
    }
    if (changed) {
      stored.events.length = Math.min(250, stored.events.length)
      save()
    }
  }
  let cache
  async function overview(core, ts) {
    const list = ts.filter(project)
    const k = token(list.map((t) => [t.address, t.turn, t.status_ms]))
    if (cache?.k === k && cache.until > Date.now()) return cache.data
    const names = await layouts(core, list)
    const data = {}
    await Promise.all(
      list.map(async (t) => {
        const r = project(t)
        data[r.id] = { name: names.get(t.address)?.name || r.name }
        try {
          const result = await core.call('terminal.read', { terminal: t.address, lines: 0 })
          Object.assign(data[r.id], stats(result.text))
        } catch {}
      }),
    )
    cache = { k, until: Date.now() + 6000, data }
    return data
  }
  function grant(value) {
    const key = randomUUID()
    grants.set(key, { value, until: Date.now() + 90000 })
    if (grants.size > 80) grants.delete(grants.keys().next().value)
    return key
  }
  async function manage(core, b, ts) {
    const { op, id, name = '', ticket } = b
    ensure(
      typeof name === 'string' &&
        name.length <= 48 &&
        !/[\x00-\x1f\x7f-\x9f/\\\u202a-\u202e\u2066-\u2069]/.test(name),
    )
    const { spaces } = await desktop('ls')
    const layout = await layouts(core, ts)
    const options = new Map()
    for (const s of spaces)
      for (const tab of s.tabs)
        for (const entry of tab.terminals) {
          const t = ts.find((t) => t.address === entry.terminal && t.state === 'live')
          const l = t && layout.get(t.address)
          if (!l || !entry.pane || l.pane !== entry.pane || l.tab !== tab.id || l.space !== s.id) continue
          if (op === 'new') {
            const folder = t.foreground?.cwd || t.cwd || s.folder
            if (!folder || !isAbsolute(folder)) continue
            const space = s.id
            const label = [
              s.machine ? s.name : l.name,
              !s.machine && l.name !== basename(folder) ? basename(folder) : '',
              s.machine ? '远端' : '本机',
            ]
              .filter(Boolean)
              .join(' · ')
            options.set(token([space, folder]), { space, folder, label })
          } else if (project(t)?.id === id) options.set(id, l)
        }
    if (!ticket) {
      ensure(options.size)
      return {
        ticket: grant({ op, options }),
        choices: [...options].map(([key, l]) => ({ key, label: l.label || l.name, last: l.last })),
      }
    }
    const g = grants.get(ticket)
    grants.delete(ticket)
    const v = options.get(id)
    ensure(
      g &&
        g.value.op === op &&
        Date.now() < g.until &&
        v &&
        token(g.value.options.get(id) || null) === token(v),
    )
    cache = null
    if (op === 'new') {
      ensure(apps.has(b.app))
      const res = await desktop(
        'do',
        'tab.new',
        JSON.stringify({
          space: v.space,
          folder: v.folder,
          focus: false,
          name: name.trim() || undefined,
          argv: [apps.get(b.app)],
        }),
      )
      ensure(res.space === v.space && res.terminal && !ts.some((t) => t.address === res.terminal))
      return { ref: token(res.terminal) }
    }
    if (op === 'rename') {
      ensure(name.trim())
      ensure((await desktop('do', 'pane.rename', JSON.stringify({ pane: v.pane, name: name.trim() }))).ok)
    } else {
      ensure(op === 'delete' && b.confirm === (v.last ? 'space' : 'pane'))
      // The desktop asks for confirmation on its last pane. Do not close a
      // whole tab unless the user confirmed that single-pane scope.
      if (v.last) {
        const live = (await core.call('terminal.list')).terminals
        const self = live.find((t) => project(t)?.id === id)
        ensure(self && token((await layouts(core, live)).get(self.address) || null) === token(v))
        ensure((await desktop('do', 'tab.close', JSON.stringify({ id: v.tab, confirmed: true }))).ok)
      } else ensure((await desktop('do', 'pane.close', JSON.stringify({ pane: v.pane }))).ok)
    }
    return { ok: true }
  }
  async function action(core, b, ts) {
    if (b.op === 'board') return stored
    if (b.op === 'overview') return overview(core, ts)
    if (b.op === 'todo') {
      ensure(
        typeof b.title === 'string' &&
          b.title.trim() &&
          b.title.length <= 200 &&
          (!b.id || ts.some((t) => project(t)?.id === b.id)),
      )
      stored.tasks.unshift({
        key: randomUUID(),
        id: b.id || null,
        title: b.title.trim(),
        at: Date.now(),
        done: false,
      })
      save()
      return stored
    }
    if (b.op === 'finish') {
      const task = stored.tasks.find((x) => x.key === b.key)
      ensure(task && typeof b.done === 'boolean')
      task.done = b.done
      save()
      return stored
    }
    ensure(['new', 'rename', 'delete'].includes(b.op))
    return manage(core, b, ts)
  }
  return { action, observe }
}
export const reference = token
