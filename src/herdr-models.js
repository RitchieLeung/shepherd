import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { check, InputError } from './board.js'
import { effortLabel, effortReceipt } from '../public/commands.js'
import {
  matchesComposer,
  matchesAgyCommand,
  agyCommandEditor,
  activityHint,
  emptyComposer,
  emptyAgyComposer,
  modelLabel,
  withViewer,
} from './herdr-media.js'

const changed = '模型菜单已变化，请刷新后重新选择'
const namePattern = /^[\p{L}\d][\p{L}\d ._()+…/-]{0,70}$/u
function menu(kind, rows, extra = {}) {
  if (rows.length > 24 || !rows.length || rows.some((r) => !r || !namePattern.test(r.name))) return
  if (new Set(rows.map((r) => r.name)).size !== rows.length || rows.filter((r) => r.focused).length !== 1)
    return
  return {
    kind,
    items: rows.map(({ name, current }) => ({ name, current })),
    selected: rows.findIndex((r) => r.focused),
    ...extra,
  }
}
function option(label, focused) {
  const current = / \(current\)$/.test(label)
  const name = label.replace(/( \((?:current|default)\))+$/, '')
  return { name, current, focused }
}

function codexMenu(lines) {
  const last = lines.at(-1)?.trim()
  const start = lines.findLastIndex((l) =>
    /^\s*(?:Select Model and Effort|Select Reasoning Level for .+|Advanced Reasoning)$/.test(l),
  )
  if (start < 0) return
  const title = lines[start].trim()
  const kind =
    title === 'Select Model and Effort' ? 'model' : title === 'Advanced Reasoning' ? 'advanced' : 'effort'
  const body = lines.slice(start + 1, -1).filter((l) => l.trim())
  const previous = body[0]?.trim() === '↑',
    more = body.at(-1)?.trim() === '↓'
  if (previous) body.shift()
  if (more) body.pop()
  if (kind === 'advanced' && body[0]?.includes('Consumes usage limits faster')) body.shift()
  const rows = body.map((l) => {
    const match = l.match(/^\s*(›?)\s+(?:\d+\.\s+)?(.+?)\s*$/)
    if (!match) return
    const item = option(match[2].split(/\s{2,}/)[0], !!match[1])
    if (kind === 'model' && !/^(?:gpt-|o\d)/i.test(item.name)) return
    if (
      kind !== 'model' &&
      !/^(?:Minimal|None|Low|Medium|High|Extra high|Persistent|More reasoning…|Max|Ultra)$/i.test(item.name)
    )
      return
    return item
  })
  const picker = menu(kind, rows, {
    previous,
    more,
    model: kind === 'effort' ? title.slice('Select Reasoning Level for '.length) : undefined,
  })
  if (!picker) return
  // Codex changes the footer with the focused option. Enter may navigate,
  // apply just this session, or change the user's default.
  const drillDown =
    kind === 'model' || (kind === 'effort' && picker.items[picker.selected].name === 'More reasoning…')
  if (drillDown) return last === 'enter select · esc back' ? picker : undefined
  if (last === 'enter session · esc back') return picker
  if (last === 'enter default · s session · esc back') return { ...picker, sessionShortcut: true }
}

function agyEffort(body, keyboard, model) {
  if (!model || !/^Keyboard: ←\/→ Effort\s+enter Select\s+esc Go Back$/.test(keyboard)) return
  const [track, labels, ...description] = body
  if (!labels || !description.length || description.length > 3) return
  const slider = track.trim().match(/^◂\s+((?:●━+)*◉(?:─+○)*)\s+▸$/u)?.[1]
  if (!slider) return
  const dots = slider.replace(/[━─]/g, '')
  const names = labels.trim().split(/\s+/)
  if (names.length !== dots.length || !names.every(effortLabel)) return
  const current = description.at(-1).trimEnd().endsWith(' (current)')
  return menu(
    'effort',
    names.map((name, i) => ({
      name,
      focused: dots[i] === '◉',
      current: current && dots[i] === '◉',
    })),
    { model },
  )
}
function agyMenu(lines, row) {
  const { cols } = row
  const start = lines.findLastIndex((line) => line === 'Switch Model' || line === 'Set Effort')
  if (start < 3 || !Number.isSafeInteger(cols) || cols < 20 || cols > 10000) return
  const rule = '─'.repeat(cols)
  if (
    lines[start - 1] !== rule ||
    lines[start - 3] !== rule ||
    lines[start - 2] !== '>' ||
    !lines.at(-2).startsWith('\uee9c ') ||
    !/^Context\s+[█░▓▒▏▎▍▌▋▊▉]+\s+\d+%/.test(lines.at(-1))
  )
    return
  const body = lines.slice(start + 1, -2).filter((l) => l.trim())
  const keyboard = body.pop()?.trim()
  if (lines[start] === 'Set Effort') {
    const editor = [...lines.slice(start - 3, start), ...lines.slice(-2)].join('\n')
    return agyEffort(body, keyboard, modelLabel(editor, row))
  }
  if (body.shift()?.trim() !== 'Search:' || !/^─+$/.test(body.shift()?.trim())) return
  if (keyboard === 'Keyboard: esc Go Back' && body.length === 1 && body[0].trim() === 'No models available')
    return { kind: 'model', items: [], selected: -1 }
  if (!/^Keyboard: ↑\/↓ Navigate\s+.*enter Select\s+esc Go Back$/.test(keyboard)) return
  const rows = []
  for (const l of body) {
    if (/^\s*▸?\s*(Effort|Planner|Executor)\s+[◂◀]/.test(l)) break
    const m = l.match(/^(>| )\s+(.+?)\s*$/)
    if (!m) return
    rows.push(option(m[2].replace(/\s+/g, ' '), m[1] === '>'))
  }
  return menu('model', rows)
}
export function parseMenu(screen, row) {
  const lines = screen.trimEnd().split('\n').slice(-60)
  if (row.agent === 'Codex') {
    if (activityHint(lines.at(-1))) lines.pop()
    return codexMenu(lines)
  }
  if (row.agent === 'Antigravity') return agyMenu(lines, row)
}

// Recovery is opt-in. A failed paste may have left the exact, highlighted
// built-in command behind. In that case do not append a second /model.
export function pendingModel(screen, row, command = '/model') {
  if (row.agent === 'Antigravity') return !!agyCommandEditor(screen, command, row.cols)
  if (command !== '/model') return false
  if (row.agent !== 'Codex' || !matchesComposer(screen, screen, '/model')) return false
  const lines = screen.trimEnd().split('\n').slice(-10)
  if (
    activityHint(lines.at(-1)) ||
    /^\s*(?:← for agents|\? for shortcuts|⚠ \d+ warnings? · f2 to view)/.test(lines.at(-1))
  )
    lines.pop()
  const index = lines.findLastIndex((l) => /^\s*›/.test(l))
  const footer = lines.slice(index + 1).filter((l) => l.trim())
  const hint = lines
    .slice(0, index)
    .findLast((l) => l.trim())
    ?.trim()
  return (
    index > 0 &&
    lines[index].trim() === '› /model' &&
    (/^› \/model +choose what model and reasoning effort to use$/.test(hint) ||
      /^› \/model +(?:gpt-|o)\d[\w.-]{0,60} · choose model and reasoning effort$/i.test(hint)) &&
    /^\s*(?:gpt-|o\d)/i.test(footer[0]) &&
    footer.slice(1).every((l) => /^\s*(?:Main )?\[default\]$/.test(l))
  )
}
function echoed(screen, next, row, command) {
  return row.agent === 'Codex'
    ? matchesComposer(screen, next, '/model')
    : matchesAgyCommand(screen, next, command, row.cols)
}
function lastEffortReceipt(screen) {
  const lines = screen.trimEnd().split('\n').slice(-20)
  const i = lines.findLastIndex((line) => line.startsWith('> /'))
  return effortReceipt(lines[i], lines[i + 1])
}
async function waitUntil(current, signal, match, error = '未能核对模型菜单，请查看终端后再操作') {
  for (let i = 0; i < 22; i++) {
    await delay(i === 0 ? 130 : 110, undefined, { signal })
    const next = await current(false)
    if (match(next)) return next
  }
  throw new InputError(error, 409)
}

// Only a selected label from the signed screen can cause confirmation.
// No keys, indexes or model identifiers supplied by the client are pasted.
export async function useMenu({ screen, row, choice, write, current, signal }) {
  const before = parseMenu(screen, row)
  check(before, changed, 409)
  if (choice === 'cancel' || choice === 'back') {
    write('\x1b')
    return
  }
  const paging = choice === 'next' || choice === 'previous'
  const index = before.items.findIndex((r) => r.name === choice)
  check(paging ? (choice === 'next' ? before.more : before.previous) : index >= 0, changed, 409)
  const distance = (paging ? (choice === 'next' ? before.items.length : -1) : index) - before.selected
  let focused = before
  if (distance) {
    const slider = row.agent === 'Antigravity' && before.kind === 'effort'
    const [previous, next] = slider ? ['\x1b[D', '\x1b[C'] : ['\x1b[A', '\x1b[B']
    write((distance > 0 ? next : previous).repeat(Math.abs(distance)))
    await waitUntil(current, signal, (text) => {
      const now = parseMenu(text, row)
      check(now && now.kind === before.kind && now.model === before.model, changed, 409)
      if (slider)
        check(
          now.items.length === before.items.length &&
            now.items.every((item, i) => item.name === before.items[i].name),
          changed,
          409,
        )
      const selected = now.items[now.selected]?.name
      focused = now
      return paging ? !!selected && !before.items.some((x) => x.name === selected) : selected === choice
    })
  }
  if (!paging) write(focused.sessionShortcut ? 's' : '\r')
}
export async function controlModel({ path, signal, row, verify, current, choice }) {
  return withViewer(path, signal, row, verify, async (write) => {
    let screen = await current(true)
    if (choice === 'open' || choice === 'openEffort') {
      const effort = choice === 'openEffort'
      check(!effort || row.agent === 'Antigravity', changed, 409)
      const command = effort ? '/effort' : '/model'
      if (!pendingModel(screen, row, command)) {
        check(
          row.agent === 'Codex' ? emptyComposer(screen) : emptyAgyComposer(screen, row.cols),
          changed,
          409,
        )
        write('\x1b[200~' + command + '\x1b[201~')
        await waitUntil(current, signal, (next) => echoed(screen, next, row, command))
      }
      write('\r')
      const opened = await waitUntil(
        current,
        signal,
        (next) =>
          parseMenu(next, row)?.kind === (effort ? 'effort' : 'model') ||
          (effort && emptyAgyComposer(next, row.cols) && lastEffortReceipt(next)?.unavailable),
        effort ? '未能核对思考强度菜单，请查看终端后再操作' : undefined,
      )
      if (effort && emptyAgyComposer(opened, row.cols)) return { notice: lastEffortReceipt(opened).text }
      return
    }
    const initial = parseMenu(screen, row)
    check(initial, changed, 409)
    const finalChoice =
      !['cancel', 'back', 'next', 'previous', 'More reasoning…'].includes(choice) &&
      (row.agent === 'Antigravity' || initial.kind !== 'model')
    const applyingEffort = finalChoice && row.agent === 'Antigravity' && initial.kind === 'effort'
    for (let depth = 0; depth < 3; depth++) {
      await useMenu({ screen, row, choice, write, current, signal })
      const old = parseMenu(screen, row)
      const next = await waitUntil(
        current,
        signal,
        (text) => {
          const menu = parseMenu(text, row)
          if (menu) {
            if (finalChoice) return false
            if (choice === 'next' || choice === 'previous')
              return (
                menu.kind === old.kind && !old.items.some((x) => x.name === menu.items[menu.selected]?.name)
              )
            if (choice === 'back' || choice === 'cancel')
              return (
                (old.kind === 'advanced' && menu.kind === 'effort') ||
                (old.kind === 'effort' && menu.kind === 'model')
              )
            if (old.kind === 'model') return menu.kind === 'effort' && menu.model === choice
            return choice === 'More reasoning…' && menu.kind === 'advanced'
          }
          if (applyingEffort)
            return emptyAgyComposer(text, row.cols) && lastEffortReceipt(text)?.level === choice
          return row.agent === 'Codex' ? emptyComposer(text) : emptyAgyComposer(text, row.cols)
        },
        applyingEffort ? '未能确认思考强度已更改，请核对终端' : undefined,
      )
      if (!parseMenu(next, row)) {
        if (applyingEffort) return { notice: lastEffortReceipt(next).text }
        if (finalChoice) return { model: modelLabel(next, row) }
        return
      }
      if (choice !== 'cancel') return
      screen = next
    }
    throw new InputError(changed, 409)
  })
}

// A preview is only a suggestion. A remote machine may have a different
// catalog, so the browser must still match a real option in its native menu.
export function previewNames(agent, source) {
  let names = []
  if (agent === 'Codex')
    names = JSON.parse(source)
      .models.filter((m) => m.visibility === 'list')
      .map((m) => m.display_name)
  if (agent === 'Antigravity')
    names = source.split('\n').map((line) =>
      line
        .split('\t')[1]
        ?.trim()
        .replace(/ \((?:low|medium|high|xhigh|max|none|minimal)\)$/i, '')
        .replace(/^Orchestrator \([^)]+\)$/, 'Orchestrator'),
    )
  return [...new Set(names.filter((name) => typeof name === 'string' && namePattern.test(name)))].slice(0, 40)
}
const catalogs = new Map()
export async function previewModels(agent) {
  if (!['Codex', 'Antigravity'].includes(agent)) return []
  const saved = catalogs.get(agent)
  if (saved?.until > Date.now()) return saved.data
  const data = (async () => {
    const home = homedir()
    const source =
      agent === 'Codex'
        ? await readFile(join(process.env.CODEX_HOME || join(home, '.codex'), 'models_cache.json'), 'utf8')
        : (
            await promisify(execFile)(join(home, '.local/bin/agy'), ['models'], {
              cwd: home,
              encoding: 'utf8',
              timeout: 15000,
              maxBuffer: 256 * 1024,
            })
          ).stdout
    return previewNames(agent, source)
  })().catch(() => [])
  catalogs.set(agent, { until: Date.now() + 300000, data })
  const choices = await data
  if (!choices.length && catalogs.get(agent)?.data === data) catalogs.delete(agent)
  return choices
}
