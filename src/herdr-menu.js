// Only expose actions justified by the live footer. Never accept terminal
// keystrokes, or use a generic Enter for a permission/approval dialog.
import { setTimeout as delay } from 'node:timers/promises'
import { check } from './board.js'
import { activityHint, emptyComposer, matchesComposer, withViewer } from './herdr-media.js'

const keys = new Map([
  ['up', '\x1b[A'],
  ['down', '\x1b[B'],
  ['left', '\x1b[D'],
  ['right', '\x1b[C'],
  ['pageUp', '\x1b[5~'],
  ['pageDown', '\x1b[6~'],
  ['select', '\r'],
  ['toggle', ' '],
  ['insert', '\r'],
])
const vertical = ['up', 'down']
const horizontal = ['left', 'right']
const changed = '菜单已变化，请核对当前选项'
const forms = new Map([
  ['Name thread', 'Type a name and press Enter'],
  ['Custom review instructions', 'Type instructions and press Enter'],
])
function linesOf(screen) {
  const lines = screen
    .trimEnd()
    .split('\n')
    .slice(-80)
    .map((s) => s.trim())
    .filter(Boolean)
  if (activityHint(lines.at(-1))) lines.pop()
  return lines
}

// This modal can appear before Codex sends its first status report.
// Match the whole screen. The installer preview is opaque and never run.
export function codexUpdate(screen) {
  if (typeof screen !== 'string' || screen.length > 8192) return
  const lines = screen
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 6 || lines.length > 18 || lines.at(-1) !== 'enter continue · esc skip') return
  const version = lines[0].match(/^Update available · (\d+\.\d+\.\d+) → (\d+\.\d+\.\d+)$/)
  if (!version || lines.filter((l) => l.startsWith('› ')).length !== 1) return
  const options = lines.slice(1, -1).join('').replace(/ /g, '')
  if (
    !/^Releasenotes:https:\/\/github\.com\/openai\/codex\/releases\/latest›?1\.Updatenow(?:\(runs`[^`]+`\))?›?2\.Skip›?3\.Skipuntilnextversion$/.test(
      options,
    )
  )
    return
  return { kind: 'update', start: 0, from: version[1], to: version[2] }
}

// Ctrl+C opens this modal in some Codex builds. Only offer a single
// Enter when the selected action explicitly keeps the client open.
export function stopDialog(screen) {
  const lines = linesOf(screen)
  if (lines.pop() !== 'enter select · esc back') return
  const start = lines.findLastIndex((s) => /^(?:› )?1\. Cancel task\b/.test(s))
  if (start < 0) return
  const body = lines.slice(start)
  const focus = body.filter((line) => /^› [1-3]\. /.test(line))
  if (focus.length !== 1) return
  const normalized = body.join('').replace('› ', '').replace(/\s/g, '')
  if (
    normalized !==
    '1.CanceltaskStopthecurrenttaskandstayinCodex2.RuninbackgroundExitCodexandleavethetaskrunning3.ExitStopthecurrenttaskandexitCodex'
  )
    return
  return { kind: 'stop-task', canCancel: focus[0].startsWith('› 1. ') }
}

export function terminalMenu(screen, row) {
  const lines = linesOf(screen)
  const codex = row.agent === 'Codex'
  const agy = row.agent === 'Antigravity'
  if (!codex && !agy && row.agent !== 'Claude Code') return
  if (agy && lines.at(-2)?.startsWith('\uee9c ') && /^Context\s+[█░▓▒▏▎▍▌▋▊▉]+\s+\d+%/.test(lines.at(-1)))
    lines.splice(-2)
  const footer = lines.at(-1) || ''
  if (
    codex &&
    footer === 'q close' &&
    lines.at(-2) === '↑/↓ to scroll · pgup/pgdn to page · home/end to jump' &&
    /^─+\s+\d+% ─+$/.test(lines.at(-3))
  )
    return { actions: [...vertical, 'pageUp', 'pageDown'], close: 'q' }
  if (
    codex &&
    matchesComposer(screen, screen, '$') &&
    lines.includes('enter insert · esc close') &&
    lines.some((l) => /^› .+ +\[Skill\]/.test(l))
  )
    return { actions: [...vertical, 'insert'], skill: true }
  if (
    !/\besc (?:to )?(?:close|back|go back|cancel|dismiss|exit|clear search\/exit)\b/i.test(footer) ||
    /interrupt/i.test(footer)
  )
    return
  if (codex) {
    if (
      footer === 'enter submit · esc back' &&
      forms.has(lines.at(-3)) &&
      lines.at(-2) === '› ' + forms.get(lines.at(-3))
    )
      return { actions: ['submit'], form: lines.at(-3) }
    if (footer === 'enter select · esc back') {
      const start = lines.findLastIndex((l) =>
        ['Select a review preset', 'Select a base branch', 'Select a commit to review', 'Skills'].includes(l),
      )
      const body = lines.slice(start + 1, -1)
      const focus = body.filter((l) => l.startsWith('› '))
      if (
        start >= 0 &&
        focus.length === 1 &&
        !body.some((l) => /permissions|full access|approval|confirm|allow this|select model/i.test(l))
      ) {
        const title = lines[start]
        const valid =
          title === 'Skills'
            ? body[0] === 'Choose an action' &&
              /^› [12]\. (List skills|Enable\/Disable Skills)\b/.test(focus[0])
            : title === 'Select a review preset'
              ? /^› [1-4]\. (Review against a base branch +\(PR Style\)|Review uncommitted changes|Review a commit|Custom review instructions)$/.test(
                  focus[0],
                )
              : body.some((l) => /^Type to search (?:branches|commits)$/.test(l))
        if (valid) return { actions: [...vertical, 'select'] }
      }
    }
    if (
      footer === 'space/enter toggle · esc close' &&
      lines.includes('Enable/Disable Skills') &&
      lines.some((l) => /^› \[[ x]\] /.test(l))
    )
      return { actions: [...vertical, 'toggle'] }
  }
  const actions = []
  if (footer.includes('↑/↓') || /up\/down/i.test(footer)) actions.push(...vertical)
  if (footer.includes('←/→') && !/change|effort/i.test(footer)) actions.push(...horizontal)
  return { actions }
}

export async function controlMenu({ path, signal, row, verify, current, choice, text, confirmed }) {
  return withViewer(path, signal, row, verify, async (write) => {
    const screen = await current(true)
    const menu = terminalMenu(screen, row)
    check(menu && (choice === 'dismiss' || menu.actions.includes(choice)), changed, 409)
    const submit = choice === 'submit'
    check(
      submit
        ? typeof text === 'string' &&
            !!text.trim() &&
            text.trim() === text &&
            text.length <= 240 &&
            !/[\p{Cc}\u2028\u2029]/u.test(text)
        : text === undefined,
      changed,
      409,
    )
    if (['select', 'toggle', 'insert', 'submit'].includes(choice)) check(confirmed === true, changed, 409)
    if (submit) {
      write('\x1b[200~' + text + '\x1b[201~')
      await delay(260, undefined, { signal })
      const lines = linesOf(await current(false))
      check(
        lines.at(-3) === menu.form &&
          lines.at(-2) === '› ' + text &&
          lines.at(-1) === 'enter submit · esc back',
        '未能核对输入，未提交。可关闭菜单后重试。',
        409,
      )
      write('\r')
    } else {
      const key = choice === 'dismiss' ? menu.close || '\x1b' : keys.get(choice)
      check(key, changed, 409)
      write(key)
    }
    await delay(240, undefined, { signal })
    if (menu.skill && ['dismiss', 'insert'].includes(choice)) {
      // Codex leaves the auto-inserted "$" even when cancelling. Move the
      // exact single skill token to the web draft. Never submit a skill.
      const next = await current(false)
      const skill = linesOf(next)
        .findLast((l) => l.startsWith('› '))
        ?.slice(2)
      check(
        (choice === 'dismiss' ? skill === '$' : /^\$[a-zA-Z0-9._:-]{1,100}$/.test(skill)) &&
          matchesComposer(screen, next, skill) &&
          !next.includes('enter insert · esc close') &&
          (await current(false)) === next,
        changed,
        409,
      )
      write('\x15')
      await delay(220, undefined, { signal })
      check(emptyComposer(await current(false)), changed, 409)
      if (choice === 'insert') return { skill }
    }
  })
}
