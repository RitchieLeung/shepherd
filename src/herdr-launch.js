import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { check, InputError } from './board.js'

const run = promisify(execFile)
const programs = new Map([
  ['Codex', 'codex'],
  ['Antigravity', 'agy'],
  ['Claude Code', 'claude'],
])
const stale = '工作区已变化或请求已使用，请重新打开新建会话。'
const uncertain = '未能确认新会话是否启动，请先查看全部 Agent 或 Herdr，避免重复创建。'
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const prefix = (address) => address.slice(0, address.lastIndexOf('/') + 1)

// Herdr.app qualifies space/tab IDs with the machine, Core labels do not.
export function desktopIds(t) {
  const qualify = (key) => (t.labels?.[key] ? prefix(t.address) + t.labels[key] : undefined)
  return { spaceId: qualify('herdr.space'), tabId: qualify('herdr.tab') }
}
export async function desktopCommand(args, signal) {
  const { stdout } = await run(join(homedir(), '.local/bin/herdr-app'), args, {
    cwd: homedir(),
    signal,
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  })
  return JSON.parse(stdout)
}

export const validName = (name) =>
  typeof name === 'string' &&
  name.length <= 48 &&
  !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069/\\]/.test(name) &&
  !name.trim().startsWith('~')

// Allow one submission per dialog. Raw IDs, machine names and paths never
// cross the HTTP boundary. Re-resolve the selection immediately before use.
export function workspaceLauncher({
  connected,
  signal,
  terminals,
  agents,
  panes,
  routes,
  desktop = desktopCommand,
  waitMs = 14000,
}) {
  const tickets = new Map()
  const online = () => check(!signal.aborted && connected(), 'Herdr 已断开，请稍后重试。', 409)
  async function inventory() {
    online()
    try {
      const [{ spaces }, records] = await Promise.all([desktop(['ls'], signal), terminals()])
      const live = new Map(
        records.filter((t) => t.state === 'live' && t.reason !== 'holder_lost').map((t) => [t.address, t]),
      )
      const projects = new Map(
        agents(records)
          .filter((r) => programs.has(r.agent) && r.agentPid && r.reported && r.report === r.agent)
          .map((r) => [r.address, r]),
      )
      const layouts = new Map()
      const machines = new Set([...live.keys()].map((address) => prefix(address).slice(0, -1)))
      await Promise.all(
        [...machines].map(async (machine) => {
          try {
            layouts.set(machine, await panes(machine || undefined))
          } catch {
            // A disconnected machine must not prevent launches on another one.
          }
        }),
      )
      if (machines.size && !layouts.size) throw Error('layout unavailable')
      const choices = new Map()
      for (const s of spaces) {
        const machine = s.machine || ''
        const layout = layouts.get(machine)
        if (
          !layout ||
          !s.id ||
          typeof s.id !== 'string' ||
          prefix(s.id) !== (machine ? machine + '/' : '') ||
          (s.folder && !isAbsolute(s.folder))
        )
          continue
        const host = machine ? '远端 ' + fingerprint([machine]).slice(0, 4) : '本机'
        const targets = new Map()
        let workspace, inherited
        for (const tab of s.tabs) {
          for (const { terminal } of tab.terminals) {
            const t = live.get(terminal)
            const pane = layout.get(terminal)
            if (!t || pane?.space !== s.id || pane.tab !== tab.id) continue
            const ids = desktopIds(t)
            if (ids.spaceId !== s.id || ids.tabId !== tab.id) continue
            workspace = pane
            if (tab.active && typeof t.cwd === 'string' && isAbsolute(t.cwd)) inherited = basename(t.cwd)
            // 'ls' derives unnamed spaces from the active tab, while its
            // folder is the original launch directory. Neither identifies
            // a sibling CLI's current project. Bind the label and tab.new
            // to the same verified directory, never a tool subprocess.
            if (pane.spaceName !== '') continue
            const folder = projects.get(terminal)?.cwd
            if (!folder || folder !== t.foreground?.cwd || !isAbsolute(folder)) continue
            const dir = basename(folder)
            if (!dir || !validName(dir)) continue
            const name = pane.tabName && pane.tabName !== dir ? pane.tabName + '（' + dir + '）' : dir
            const previous = targets.get(folder)
            if (!previous) targets.set(folder, { name, active: !!tab.active })
            else if (tab.active) previous.active = true
          }
        }
        if (!workspace) continue
        const activeTab = s.tabs.find((t) => t.active)?.id
        if (!targets.size) {
          const name =
            workspace.spaceName === ''
              ? s.folder
                ? basename(s.folder)
                : inherited || '跟随当前标签页'
              : (workspace.spaceName ?? s.name)
          if (typeof name !== 'string' || !name.trim() || !validName(name)) continue
          targets.set(s.folder || undefined, { name: name.trim(), active: true })
        }
        if (s.active && ![...targets.values()].some((t) => t.active))
          targets.values().next().value.active = true
        for (const [folder, { name, active }] of targets) {
          const id = fingerprint([s.id, name, folder, machine, folder ? null : activeTab])
          choices.set(id, {
            space: s.id,
            folder,
            info: { id, name, host, active: s.active === true && active },
          })
        }
      }
      return { choices, live }
    } catch {
      throw new InputError('无法读取工作区，请确认 Herdr 桌面端已打开。', 502)
    }
  }
  async function spaces() {
    const { choices } = await inventory()
    const now = Date.now(),
      ticket = randomUUID()
    for (const [id, value] of tickets) if (value.expires <= now) tickets.delete(id)
    if (tickets.size >= 128) tickets.delete(tickets.keys().next().value)
    tickets.set(ticket, { expires: now + 300000, ids: new Set(choices.keys()) })
    return { ticket, spaces: [...choices.values()].map((v) => v.info) }
  }
  async function launch(input) {
    online()
    const { ticket, space, agent, name = '' } = input
    const grant = tickets.get(ticket)
    check(grant && grant.expires > Date.now() && grant.ids.has(space), stale, 409)
    check(
      Object.keys(input).every((k) => ['ticket', 'space', 'agent', 'name'].includes(k)) &&
        programs.has(agent),
      '请选择支持的 Agent。',
    )
    check(validName(name), '会话名最多 48 字，不能包含路径或换行。')
    tickets.delete(ticket)
    const { choices, live } = await inventory()
    const target = choices.get(space)
    check(target, stale, 409)
    online()
    const options = {
      space: target.space,
      folder: target.folder,
      name: name.trim() || undefined,
      argv: [programs.get(agent)],
      focus: false,
    }
    try {
      const result = await desktop(['do', 'tab.new', JSON.stringify(options)], signal)
      if (
        result.space !== target.space ||
        !result.tab ||
        !result.terminal ||
        prefix(result.terminal) !== prefix(target.space) ||
        live.has(result.terminal)
      )
        throw Error('unexpected target')
      const end = Date.now() + waitMs
      for (;;) {
        if (signal.aborted) break
        for (const [session, row] of routes()) {
          if (
            row.address === result.terminal &&
            row.spaceId === result.space &&
            row.tabId === result.tab &&
            row.agent === agent &&
            (row.report === agent || (agent === 'Codex' && row.update === true))
          )
            return { session }
        }
        const left = end - Date.now()
        if (left <= 0) break
        await delay(Math.min(left, 150), undefined, { signal })
      }
    } catch {
      // Do not leak CLI stderr, repeat a launch or adopt another terminal.
    }
    throw new InputError(uncertain, 502)
  }
  return { spaces, launch }
}
