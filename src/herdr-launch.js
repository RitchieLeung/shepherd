import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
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
        records
          .filter((t) => t.state === 'live' && t.reason !== 'holder_lost')
          .map((t) => [t.address, desktopIds(t)]),
      )
      const choices = new Map()
      for (const s of spaces) {
        if (
          typeof s.id !== 'string' ||
          !s.id ||
          typeof s.name !== 'string' ||
          !s.name.trim() ||
          /^[~\/\\]|^[a-z]:[\\/]/i.test(s.name.trim()) ||
          (s.folder && !isAbsolute(s.folder))
        )
          continue
        const machine = s.machine || ''
        const host = machine ? '远端 ' + fingerprint([machine]).slice(0, 4) : '本机'
        if (prefix(s.id) !== (machine ? machine + '/' : '')) continue
        // A different Core, detached machine or stale layout is not a target.
        if (
          !s.tabs.some((tab) =>
            tab.terminals.some(({ terminal }) => {
              const t = live.get(terminal)
              return t?.spaceId === s.id && t.tabId === tab.id
            }),
          )
        )
          continue
        const id = fingerprint([
          s.id,
          s.name,
          s.folder,
          machine,
          s.folder ? null : s.tabs.find((t) => t.active)?.id,
        ])
        choices.set(id, {
          space: s.id,
          folder: s.folder || undefined,
          info: { id, name: s.name.trim().slice(0, 120), host, active: s.active === true },
        })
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
            row.report === agent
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
