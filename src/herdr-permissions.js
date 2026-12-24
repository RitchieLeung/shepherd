import { setTimeout as delay } from 'node:timers/promises'
import { width } from '../public/chat-tables.js'
import { check, InputError } from './board.js'
import {
  accessWarning,
  activityHint,
  emptyAgyComposer,
  emptyClaudeComposer,
  emptyComposer,
  matchesComposer,
  withViewer,
} from './herdr-media.js'

const changed = '权限菜单已变化，请重新核对'
const unknown = '未能确认权限状态，请在 Herdr 核对后再操作'
const options = new Map([
  ['Read Only', 'Read workspace files, with approval required for edits or internet access'],
  [
    'Ask for approval',
    'Read and edit workspace files and run commands, with approval required for internet access or edits outside the workspace',
  ],
  ['Approve for me', 'Only ask for actions detected as potentially unsafe'],
  [
    'Full Access',
    'Use with caution: Codex can edit files outside this workspace and access the internet without approval',
  ],
])

export function permissionMode(screen, row) {
  if (row.agent === 'Antigravity' && emptyAgyComposer(screen, row.cols)) {
    const lines = screen.trimEnd().split('\n')
    const mode = lines.at(-2).split('│')[0].split('|').at(-1).trim()
    if (mode === 'Auto') return 'auto'
    if (mode === 'Plan') return 'plan'
    if (mode === 'Accept Edits') return 'edits'
    const input = lines.at(-4)
    if (input.startsWith('> Auto mode:')) return 'auto'
    if (input.startsWith('> Plan mode:')) return 'plan'
    if (input.startsWith('> Accept-edits mode:')) return 'edits'
    if (input.trim() === '>' && !/bypass|danger|yolo/i.test(mode)) return 'manual'
  }
  if (row.agent === 'Claude Code' && emptyClaudeComposer(screen, row.cols)) {
    const status = screen
      .trimEnd()
      .split('\n')
      .at(-1)
      .trim()
      .replace(/ · ← for agents$/, '')
    if (status === '⏵⏵ auto mode on (shift+tab to cycle)') return 'auto'
    if (status === '⏸ plan mode on (shift+tab to cycle)') return 'plan'
    if (status === '⏵⏵ accept edits on (shift+tab to cycle)') return 'edits'
    if (status === '⏸ manual mode on' || status === '? for shortcuts') return 'manual'
  }
}

// Read a complete native menu, including the option descriptions. This excludes
// command approvals, settings editors, arbitrary names and truncated choices.
export function parsePermissions(screen, row) {
  if (row.agent !== 'Codex') return
  if (accessWarning(screen)) {
    const selected = accessSelection(screen, row)
    if (selected !== undefined) return { kind: 'permissions', fullAccess: true, selected }
    return
  }
  const lines = screen
    .trimEnd()
    .split('\n')
    .slice(-32)
    .filter((l) => l.trim())
  if (activityHint(lines.at(-1))) lines.pop()
  const start = lines.findLastIndex((l) => l.trim() === 'Update Model Permissions')
  if (start < 0 || lines.at(-1).trim() !== 'enter select · esc back') return
  const items = []
  let selected = -1
  for (const line of lines.slice(start + 1, -1)) {
    const match = line.match(/^\s*(›?)\s+(\d+)\. (.+?)( \(current\))? {2,}(\S.*)$/)
    if (!match) {
      if (!items.length || !/^ {4,}\S/.test(line)) return
      items.at(-1).detail += ' ' + line.trim()
      continue
    }
    const [, focus, n, name, current, detail] = match
    if (!options.has(name) || Number(n) !== items.length + 1 || items.some((item) => item.name === name))
      return
    if (focus) {
      if (selected !== -1) return
      selected = items.length
    }
    items.push({ name, current: !!current, detail: detail.trim() })
  }
  if (
    selected < 0 ||
    items.length < 2 ||
    // A custom profile need not match any preset. Focus is not a receipt.
    items.filter((i) => i.current).length > 1 ||
    items.some((i) => options.get(i.name) !== i.detail)
  )
    return
  return { kind: 'permissions', selected, items: items.map(({ name, current }) => ({ name, current })) }
}
export function permissionHint(screen) {
  const lines = screen
    .trimEnd()
    .split('\n')
    .filter((l) => l.trim())
  const i = lines.findLastIndex((l) => l.trim() === '› /permissions')
  return (
    i > 0 &&
    /^› \/permissions +choose what Codex is allowed to do$/.test(lines[i - 1].trim()) &&
    matchesComposer(screen, screen, '/permissions')
  )
}
// The TUI paints this 72-column dialog over the conversation. Text from
// the editor or prior messages may remain to either side of the warning.
function dialogLine(line, left) {
  if (!left) return line.trimEnd()
  let x = 0,
    text = ''
  for (const ch of line) {
    if (x >= left + 72) break
    if (x >= left) text += ch
    x += width(ch)
  }
  return text.trimEnd()
}
function accessSelection(screen, row) {
  if (row && row.agent !== 'Codex') return
  const lines = screen.trimEnd().split('\n')
  const start = lines.findLastIndex((l) => l.includes('Enable full access?'))
  if (start < 0) return
  const col = width(lines[start].split('Enable full access?')[0]) - 2
  if (col < 0 || (col && row && col !== Math.floor((row.cols - 72) / 2))) return
  const body = []
  let end = start
  for (; end < Math.min(lines.length, start + 18); end++) {
    const line = dialogLine(lines[end], col)
    if (line === '  enter select · esc back') break
    if (line.trim()) body.push(line)
  }
  if (end >= lines.length || end >= start + 18) return
  const rest = lines
    .slice(end + 1)
    .join('\n')
    .trim()
  if (rest && !activityHint(rest) && !(col && rest.startsWith('› ') && emptyComposer(rest))) return
  if (
    body[0] !== '  Enable full access?' ||
    body
      .slice(1, -2)
      .map((l) => l.trim())
      .join(' ') !==
      'When Codex runs with full access, it can edit any file on your computer and run commands with network, without your approval. Exercise caution when enabling full access. This significantly increases the risk of data loss, leaks, or unexpected behavior.'
  )
    return
  const yes = body.at(-2)?.match(/^([› ]) 1\. Yes, continue anyway +Apply full access for this session$/)
  const no = body.at(-1)?.match(/^([› ]) 2\. Cancel +Go back without enabling full access$/)
  if (yes && no && yes[1] !== no[1]) return yes[1] === '›' ? 0 : 1
}
export function fullAccessDialog(screen, row) {
  return accessSelection(screen, row) === 0
}

export async function controlPermissions({ path, signal, row, verify, current, choice, confirmed }) {
  return withViewer(path, signal, row, verify, async (write) => {
    const initial = await current(true)
    async function waitFor(match) {
      for (let i = 0; i < 20; i++) {
        await delay(130, undefined, { signal })
        const screen = await current(false)
        if (match(screen)) return screen
      }
      throw new InputError(unknown, 409)
    }
    if (row.agent !== 'Codex') {
      const mode = permissionMode(initial, row)
      check(mode && choice === 'nextMode', changed, 409)
      // One explicit user gesture sends exactly one Shift+Tab. The cycle is
      // configured by the target CLI. Never walk through elevated modes.
      write('\x1b[Z')
      await waitFor((s) => {
        const next = permissionMode(s, row)
        return next && next !== mode
      })
      return
    }
    const parse = (s) => parsePermissions(s, row)
    const open = async (screen) => {
      if (!permissionHint(screen)) {
        check(emptyComposer(screen), changed, 409)
        write('\x1b[200~/permissions\x1b[201~')
        await waitFor((s) => permissionHint(s) && matchesComposer(screen, s, '/permissions'))
      }
      write('\r')
      return parse(await waitFor(parse))
    }
    const close = async () => {
      write('\x1b')
      await waitFor(emptyComposer)
    }
    if (choice === 'open') {
      await open(initial)
      return
    }
    const before = parse(initial)
    check(before, changed, 409)
    if (choice === 'cancel') return close()
    if (before.fullAccess) {
      check(choice === 'Full Access' && confirmed === true && before.selected === 0, changed, 409)
      check((await current(false)) === initial, changed, 409)
      write('\r')
    } else {
      const index = before.items.findIndex((i) => i.name === choice)
      check(index >= 0 && confirmed === true, '请确认要变更的权限', 409)
      if (before.items[index].current) return close()
      const distance = index - before.selected
      if (distance) {
        write((distance > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(distance)))
        await waitFor((s) => {
          const now = parse(s)
          check(
            now && !now.fullAccess && JSON.stringify(now.items) === JSON.stringify(before.items),
            changed,
            409,
          )
          return now.selected === index
        })
      }
      const focused = parse(await current(false))
      check(
        focused &&
          !focused.fullAccess &&
          focused.selected === index &&
          JSON.stringify(focused.items) === JSON.stringify(before.items),
        changed,
        409,
      )
      write('\r')
      if (choice === 'Full Access') {
        // A newly opened, session-scoped confirmation is the only additional
        // Enter allowed here. The operator already confirmed it in the browser.
        const confirmation = await waitFor((s) => fullAccessDialog(s, row) || emptyComposer(s))
        if (fullAccessDialog(confirmation, row)) {
          check((await current(false)) === confirmation, changed, 409)
          write('\r')
        }
      }
    }
    const done = await waitFor(emptyComposer)
    // The first receipt says "selection requested". Reopen to check the actual mode.
    const updated = await open(done)
    check(!updated.fullAccess, changed, 409)
    await close()
    if (!updated.items.some((i) => i.current)) return { notice: '已提交权限选择，Codex 未标明当前档位。' }
    check(
      updated.items.some((i) => i.current && i.name === choice),
      unknown,
      409,
    )
  })
}
