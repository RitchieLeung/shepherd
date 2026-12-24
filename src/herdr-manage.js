import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { check, InputError } from './board.js'
import { desktopCommand, validName } from './herdr-launch.js'

const stale = '会话或窗口已变化，请重新打开菜单核对。'
const unavailable = '无法核对会话，请确认 Herdr 已连接并重试。'
const machineOf = (address) =>
  address.includes('/') ? address.slice(0, address.lastIndexOf('/')) : undefined
const validId = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]+$/.test(s)
const unique = (list, predicate) => {
  const matches = list.filter(predicate)
  return matches.length === 1 ? matches[0] : undefined
}

// "ls" contains terminal names, not the names assigned by pane.rename.
// Read only block titles in the machine's layout. Never write a layout document.
export function paneIndex(value, machine) {
  const index = new Map()
  const key = (id) => (machine ? machine + '/' + id : id)
  for (const space of value.spaces) {
    for (const tab of space.tabs) {
      const blocks = []
      function visit(node) {
        if (node.type === 'block') blocks.push(node)
        else {
          if (!Array.isArray(node.children) || !node.children.length) throw Error('invalid layout')
          for (const child of node.children) visit(child)
        }
      }
      visit(tab.root)
      const count = blocks.filter((n) => n.content?.terminal).length
      for (const block of blocks) {
        const terminal = block.content?.terminal
        if (!validId(terminal)) continue
        const address = key(terminal)
        const valid = [block.id, tab.id, space.id].every(validId) && !index.has(address)
        index.set(
          address,
          valid
            ? {
                pane: key(block.id),
                spaceName: validName(space.name) ? space.name.trim() : undefined,
                tabName: validName(tab.name) ? tab.name.trim() : undefined,
                tab: key(tab.id),
                space: key(space.id),
                title: typeof block.title === 'string' && validName(block.title) ? block.title.trim() : '',
                last: space.tabs.length === 1 && blocks.length === 1,
                count,
              }
            : null,
        )
      }
    }
  }
  return index
}
export function sessionManager({
  board,
  signal,
  rowFor,
  list,
  layout,
  exclusive,
  desktop = desktopCommand,
  waitMs = 4000,
}) {
  const tickets = new Map(),
    cache = new Map(),
    loading = new Set()
  async function read(machine) {
    const { value, version } = await layout(machine)
    const panes = paneIndex(value, machine)
    if (cache.has(machine) && cache.get(machine).version > version) throw Error('stale layout')
    cache.set(machine, { panes, version, at: Date.now() })
    return panes
  }
  // A slow or unavailable layout must not delay status or reply routing.
  function sync(rows) {
    const machines = new Set(rows.filter((r) => r.tabId).map((r) => machineOf(r.address)))
    for (const m of cache.keys()) if (!machines.has(m)) cache.delete(m)
    for (const m of machines) {
      if (loading.has(m) || Date.now() - (cache.get(m)?.at || 0) < 4500) continue
      loading.add(m)
      const previous = cache.get(m)
      read(m)
        .catch(() => {
          if (cache.get(m) === previous) cache.delete(m)
        })
        .finally(() => loading.delete(m))
    }
  }
  function matched(row) {
    const block = cache.get(machineOf(row.address))?.panes.get(row.address)
    if (block && block.space === row.spaceId && block.tab === row.tabId) return block
  }
  function title(row) {
    return matched(row)?.title || ''
  }
  function project(row, fallback) {
    const block = matched(row)
    // An empty space name makes Herdr's "where" follow the selected tab's
    // transient cwd. Don't apply it to every sibling in that space.
    if (block?.spaceName === '') {
      if (block.tabName) return block.tabName
      if (fallback === '主目录' && row.location?.project && row.location.project === basename(row.cwd || ''))
        return row.location.project
      return fallback
    }
    if (!block && !row.remote) return fallback
    return block?.spaceName || row.location?.project || fallback
  }
  function identity(session, row) {
    const binding = rowFor(session)
    const pid = row?.agent_session?.value
    check(
      !signal.aborted &&
        binding &&
        row &&
        binding.terminal_id === row.terminal_id &&
        binding.address === row.address &&
        binding.agent === row.agent &&
        row.agent !== 'Agent' &&
        binding.spaceId === row.spaceId &&
        binding.tabId === row.tabId &&
        (!binding.owner || binding.owner === pid) &&
        (pid || (row.remote && !row.foreground && row.reported && row.report === row.agent)),
      stale,
      409,
    )
  }
  async function resolve(session, op) {
    const binding = rowFor(session)
    check(binding?.address && binding.tabId && binding.spaceId && !signal.aborted, stale, 409)
    const machine = machineOf(binding.address)
    try {
      const [panes, { spaces }] = await Promise.all([read(machine), desktop(['ls'], signal)])
      const pane = panes.get(binding.address)
      const space = unique(spaces, (s) => s.id === binding.spaceId)
      const tab = space && unique(space.tabs, (t) => t.id === binding.tabId)
      const terminal = tab && unique(tab.terminals, (r) => r.terminal === binding.address)
      check(
        pane &&
          pane.tab === binding.tabId &&
          pane.space === binding.spaceId &&
          terminal?.pane === pane.pane &&
          tab.terminals.length === pane.count &&
          (!pane.last || space.tabs.length === 1),
        stale,
        409,
      )
      const row = unique(await list(), (r) => r.address === binding.address)
      identity(session, row)
      check(
        row.spaceId === pane.space && row.tabId === pane.tab && row.terminal_id === binding.terminal_id,
        stale,
        409,
      )
      const fingerprint = JSON.stringify([
        op,
        session,
        pane,
        row.terminal_id,
        row.agent_session?.value,
        row.location,
        op === 'delete' ? [row.agent_status, row.completion_seq, row.state_change_seq] : null,
      ])
      return { machine, pane, row, fingerprint }
    } catch (e) {
      if (e instanceof InputError) throw e
      throw new InputError(unavailable, 502)
    }
  }
  async function prepare(input) {
    const { session, op } = input
    check(
      typeof session === 'string' &&
        session.startsWith('herdr:') &&
        ['rename', 'delete'].includes(op) &&
        Object.keys(input).length === 2,
      '无效的会话操作',
    )
    const { pane, row, fingerprint } = await resolve(session, op)
    const now = Date.now(),
      ticket = randomUUID()
    for (const [id, v] of tickets) if (v.expires <= now) tickets.delete(id)
    if (tickets.size >= 128) tickets.delete(tickets.keys().next().value)
    const scope = op === 'delete' && pane.last ? 'space' : 'pane'
    tickets.set(ticket, { op, session, scope, fingerprint, expires: now + 120000 })
    return { ticket, scope, name: pane.title, workspace: row.location?.project, status: row.agent_status }
  }
  async function apply(input) {
    const { op, session, ticket, name, confirm } = input
    const grant = tickets.get(ticket)
    check(grant && grant.op === op && grant.session === session && grant.expires > Date.now(), stale, 409)
    tickets.delete(ticket)
    const rename = op === 'rename'
    check(
      Object.keys(input).length === 4 && (rename ? validName(name) : confirm === grant.scope),
      rename ? '名称最多 48 字，不能包含路径或换行。' : '请确认删除范围。',
    )
    return exclusive(session, async () => {
      const { pane, row, machine, fingerprint } = await resolve(session, op)
      check(fingerprint === grant.fingerprint && grant.expires > Date.now(), stale, 409)
      if (!rename && pane.last) {
        // terminal.list may wait for a remote process sample. If a split
        // appeared in the meantime, a tab-wide close would be too broad.
        const latest = await read(machine).catch(() => null)
        check(JSON.stringify(latest?.get(row.address)) === JSON.stringify(pane), stale, 409)
      }
      identity(session, row)
      // Never infer a target from focus. Only a confirmed final workspace
      // (one tab, one block) can use the wider tab.close operation.
      const [command, args] = rename
        ? ['pane.rename', { pane: pane.pane, name: name.trim() }]
        : pane.last
          ? ['tab.close', { id: pane.tab, confirmed: true }]
          : ['pane.close', { pane: pane.pane }]
      try {
        const result = await desktop(['do', command, JSON.stringify(args)], signal)
        if (!result.ok) throw Error()
        const end = Date.now() + waitMs
        do {
          const panes = await read(machine)
          const updated = panes.get(row.address)
          if (rename && updated?.pane === pane.pane && updated.title === args.name) return { ok: true }
          if (
            !rename &&
            !panes.has(row.address) &&
            !(await list()).some((r) => r.terminal_id === row.terminal_id)
          ) {
            if (signal.aborted) throw Error()
            board.atomic(() => {
              board.detach(session)
              board.log(session, 'removed', '已删除会话，保留关联待办和事件')
            })
            return { ok: true }
          }
          await delay(Math.min(120, waitMs), undefined, { signal })
        } while (Date.now() < end)
      } catch {}
      throw new InputError('未能确认' + (rename ? '重命名' : '删除') + '结果，请先在 Herdr 核对。', 502)
    })
  }
  return { prepare, apply, sync, title, project }
}
