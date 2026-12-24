import { setTimeout as delay } from 'node:timers/promises'
import { check, InputError } from './board.js'
import { emptyComposer } from './herdr-media.js'

// Only the one-shot pair is actionable. AGY inserts persistent policy options
// between (and after) these depending on the resource and current settings.
const menus = [
  [/^MCP(?: Tool)?$/i, 'Allow calling this tool?', 'Yes, allow tool call', 'No, deny tool call', '调用工具'],
  [/^Command$/i, 'Run this command?', 'Yes, run command', 'No, cancel', '运行命令'],
  [/^File(?: access)?$/i, 'Allow access to this file?', 'Yes, allow access', 'No, deny access', '访问文件'],
  [
    /^File(?: creation)?$/i,
    'Allow creation of this file?',
    'Yes, allow creation',
    'No, deny creation',
    '创建文件',
  ],
  [/^URL(?: access)?$/i, 'Allow access to this URL?', 'Yes, allow access', 'No, deny access', '访问网址'],
  [
    /^Pending edit$/i,
    'Accept this file edit?',
    'Yes, accept this change',
    'No, reject this change',
    '修改文件',
  ],
]
const changed = '交互提示已变化，请重新核对。'

const queueHeader = '• Queued follow-up inputs'
const questionFooter =
  /^  enter submit +(?:⌃|ctrl\+)\] skip +(?:⇧|shift\+)→ main prompt( +(?:⇧|shift\+)← next question)?$/i
const blockedFooter =
  /^  tab to add notes \| enter to (submit answer|submit all)( \| ←\/→ to navigate questions)? \| esc to interrupt$/
const invalid = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|…\s*$/mu

// Match only the bottom widget. The same Shift+Left shortcut edits a
// queued message in another mode. Never use a transcript example as a cue.
export function codexQuestion(text, status, typed) {
  const lines = text.trimEnd().split('\n')
  const blocking = status === 'blocked'
  if (!blocking && status !== 'working') return
  const start = blocking
    ? lines.findLastIndex((l) => /^  Question \d+\/\d+ \(\d+ unanswered\)$/.test(l))
    : lines.lastIndexOf(queueHeader)
  if (start < 0 || lines.length - start > 60) return
  const body = lines.slice(start + 1)
  if (!blocking && emptyComposer(text)) {
    const editor = body.findLastIndex((l) => l.startsWith('› '))
    const count = Number(body[0]?.match(/^  \? ([1-9]\d?) questions?$/)?.[1])
    if (
      !count ||
      editor < 2 ||
      body.slice(editor + 1, -1).some((l) => /\? (?:for )?shortcuts|← for agents/.test(l)) ||
      !/^    (?:⇧|shift\+)← to answer$/i.test(body[1]) ||
      body.slice(2, editor).some((l) => l.trim())
    )
      return
    return {
      kind: 'queued',
      question: true,
      start,
      count,
      choices: [],
      identity: body.slice(0, 2).join('\n'),
    }
  }
  const footer = body.pop()?.match(blocking ? blockedFooter : questionFooter)
  if (!footer || body.pop() !== '') return
  let number = 1,
    count = 1,
    remaining = 1
  if (blocking) {
    const [, n, total, left] = lines[start].match(/^  Question (\d+)\/(\d+) \((\d+) unanswered\)$/)
    number = Number(n)
    count = Number(total)
    remaining = Number(left)
    if (count > 3 || remaining < 1 || remaining > count || count > 1 !== !!footer[2]) return
  } else {
    if (body.shift() !== '' || body.shift() !== '') return
    const progress = body[0]?.match(/^  (\d+) of (\d+)$/)
    if (progress) {
      body.shift()
      number = Number(progress[1])
      count = remaining = Number(progress[2])
    }
    if (count > 1 !== !!footer[1]) return
  }
  if (number < 1 || number > count || count > 99) return
  const split = body.lastIndexOf('')
  const title = body.slice(0, split)
  if (split < 1 || title.some((l) => !l.startsWith('  ') || !l.trim() || invalid.test(l))) return
  const detail = title.map((l) => l.slice(2)).join('\n')
  const rows = body.slice(split + 1)
  // The free-text editor wraps at the viewport edge. Rejoin only for
  // comparison with the exact submitted answer, never to infer options.
  if (typed && rows.length > 1) {
    const last = rows.findIndex((l) => /^  › \d\. /.test(l))
    const offset = Math.max(0, last)
    const indent = last < 0 ? '  ' : '       '
    const rest = rows.slice(offset + 1)
    if (rest.every((l) => l.startsWith(indent))) {
      rows[offset] += rest.map((l) => l.slice(indent.length)).join('')
      rows.length = offset + 1
    }
  }
  let selected, freeform
  const choices = []
  if (!blocking && rows.length === 1 && rows[0] === '  ' + (typed ?? 'Type your answer')) {
    selected = freeform = 0
  } else {
    for (const [index, line] of rows.entries()) {
      const item = line.match(/^  ([› ]) ([1-9])\. (\S.*)$/)
      if (!item || Number(item[2]) !== index + 1 || invalid.test(line)) return
      if (item[1] === '›') {
        if (selected !== undefined) return
        selected = index
      }
      if (index === rows.length - 1) {
        if (blocking) {
          if (!/^None of the above +Optionally, add details in notes \(tab\)$/.test(item[3])) return
        } else {
          if (item[3] !== (typed ?? 'Other')) return
          freeform = index
        }
      } else choices.push({ index, label: item[3] })
    }
    if (
      !choices.length ||
      selected === undefined ||
      new Set(choices.map((c) => c.label)).size !== choices.length
    )
      return
  }
  // Neither streaming lines above the widget nor cursor movements identify
  // a question. Bind every part of the actual question and its choices.
  const kind = blocking ? 'blocking' : 'async'
  const identity = JSON.stringify([kind, number, count, remaining, detail, choices, freeform, footer[0]])
  return {
    kind,
    question: true,
    detail,
    start,
    number,
    count,
    remaining,
    choices,
    selected,
    freeform,
    identity,
    submitAll: blocking && footer[1] === 'submit all',
  }
}

export function validAnswerText(value) {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value === value.trim() &&
    value.length <= 500 &&
    !invalid.test(value) &&
    !/^[!/]|\n|^(?:Other|Type your answer)$/i.test(value)
  )
}

export async function selectCodexAnswer(prompt, index, answer, write, read, commit, signal) {
  const free = prompt.freeform !== undefined && index === prompt.freeform
  check(
    free ? validAnswerText(answer) : answer === undefined && prompt.choices.some((c) => c.index === index),
    changed,
    409,
  )
  const distance = index - prompt.selected
  const verify = async (typed, wait) => {
    for (let i = 0; i < 15; i++) {
      if (wait) await delay(100, undefined, { signal })
      const current = await read()
      const status = prompt.kind === 'async' ? 'working' : 'blocked'
      const next = codexQuestion(current, status, typed)
      if (typed && !next && codexQuestion(current, status)?.identity === prompt.identity) continue
      check(next?.identity === prompt.identity, changed, 409)
      if (next.selected === index) return
      check(wait && !typed, changed, 409)
    }
    throw new InputError('无法核对回答，未提交。请查看终端。', 409)
  }
  if (distance) write((distance > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(distance)))
  await verify(undefined, !!distance)
  if (free) {
    write('\x1b[200~' + answer + '\x1b[201~')
    await verify(answer, true)
  }
  commit()
  write('\r')
}

export function agyPrompt(text) {
  const lines = text.trimEnd().split('\n')
  const nav = lines.findLastIndex((l) => /^\s*(?:keyboard:\s*)?↑\/↓ navigate(?:\s*·|$)/i.test(l.trimEnd()))
  if (nav < 0 || lines.length - nav > 6) return
  const tail = lines.slice(nav + 1).filter((l) => l.trim())
  let help = lines[nav].trim()
  if (
    /^(?:·\s*)?(?:ctrl\+g edit\/expand command(?: · ctrl\+r Review)?|ctrl\+r Review)$/.test(tail[0]?.trim())
  )
    help += ' ' + tail.shift().trim()
  if (tail.some((l) => !/^(?:esc to cancel\b|\uee9c |Context [█░▓▒▏▎▍▌▋▊▉]+ \d+%|─{12,}$)/i.test(l.trim())))
    return
  const divider = lines.findLastIndex((l, i) => i < nav && /^\s*─{12,}\s*$/.test(l))
  if (divider < 0) return
  const start = Math.max(0, divider - 1)
  const title = divider ? lines[start].trim() : ''
  const body = lines.slice(start, nav).join('\n')
  const marker = body.match(/^ *[⋯…] \(([1-9]\d{0,5}) lines? hidden\) *$/m)
  const expandHint = /· ctrl\+g edit\/expand command(?: · ctrl\+r Review)?$/.test(help)
  // The title can scroll above the viewport. Only the non-approving
  // preview can be recovered from the remaining native command cues.
  const menu =
    menus.find(([heading]) => heading.test(title)) ??
    (marker && expandHint ? menus.find((m) => m[1] === 'Run this command?') : undefined)
  const question = title === 'Question'
  if (!question && !menu) return
  // A native preview is sufficient to cancel or open the full command,
  // never to run it. Keep the marker in the signed screen and on display.
  const folded = !question && menu[1] === 'Run this command?' && marker
  if (
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|(?:truncated|lines? hidden|more lines|…\s*$)/im.test(
      (folded ? body.replace(folded[0], '') : body).replace(/Write-in…/g, ''),
    )
  )
    return
  const options = []
  let selected = -1,
    first
  const normalized = lines.slice()
  for (let i = divider + 1; i < nav; i++) {
    const line = lines[i].trim()
    if (!line) continue
    const match = line.match(/^(>?)\s*([1-9])\.\s+(.+)$/)
    if (match) {
      if (Number(match[2]) !== options.length + 1) return
      if (match[1]) {
        if (selected !== -1) return
        selected = options.length
      }
      first ??= i
      options.push(match[3])
      normalized[i] = line.replace(/^>\s*/, '')
    } else if (options.length) {
      if (/^(?:>|[0-9]+[.)])/.test(line)) return
      options[options.length - 1] += ' ' + line
    }
  }
  if (selected < 0 || options.length < 2 || new Set(options).size !== options.length) return
  const lead = lines.slice(divider + 1, first)
  while (lead.length && !lead.at(-1).trim()) lead.pop()
  let detail, choices, progress
  if (question) {
    const m = lead
      .join('\n')
      .trim()
      .match(/^Question ([1-9]\d?)\/([1-9]\d?):\s*([\s\S]+)$/)
    if (
      !m ||
      !/^Write-in(?:\.\.\.|…)$/.test(options.at(-1)) ||
      !/·\s*enter Select\s*·\s*esc Skip(?:\s*·\s*ctrl\+r Review)?$/i.test(help)
    )
      return
    const number = Number(m[1]),
      count = Number(m[2])
    const next = /·\s*→ Next\s*·/i.test(help)
    const previous = /·\s*← (?:Prev(?:ious)?|Back)\s*·/i.test(help)
    if (
      number > count ||
      (next && number === count) ||
      (previous && number === 1) ||
      (number < count && !/[←→]/.test(help))
    )
      return
    progress = { kind: 'agy-question', number, count, next, previous }
    // Timers repaint while the user reads. Keep the actual question, options,
    // key hints and workspace in the proof, independent of the reset clock.
    if (/^Context .+%/.test(normalized.at(-1)))
      normalized[normalized.length - 1] = normalized.at(-1).replace(/\(↻ [^()\n]+\)/g, '(↻)')
    detail = m[3]
    choices = options.slice(0, -1).map((label, index) => ({ label, index }))
  } else {
    if (lead.pop()?.trim() !== menu[1]) return
    detail = lead
      .join('\n')
      .trim()
      .replace(/^Requesting permission for:\s*/, '')
    if (!detail.trim() || /^(?:Read|Write|Create|Requested Permission):$/i.test(detail)) return
    const deny = options.indexOf(menu[3])
    if (
      options[0] !== menu[2] ||
      deny < 1 ||
      options.some((s, i) => i !== 0 && i !== deny && !/^(?:Yes|No), (?:and always |allow for this )/.test(s))
    )
      return
    choices = [
      { label: '仅允许本次', index: 0 },
      { label: '拒绝本次', index: deny },
    ]
    if (folded) {
      if (
        !/^Requesting permission for:\s*\n.+/m.test(lead.join('\n')) ||
        !detail.endsWith(folded[0].trim()) ||
        !detail.slice(0, -folded[0].trim().length).trim()
      )
        return
      choices.shift()
    }
  }
  return {
    ...progress,
    ...(folded
      ? {
          hiddenLines: Number(folded[1]),
          expandable: expandHint,
        }
      : {}),
    title: question ? '请回答问题' : menu[4],
    question,
    detail,
    choices,
    start,
    selected,
    identity: normalized.join('\n'),
  }
}

// Codex and Claude report "permission" separately from questions. Parse
// from the footer up so a clipped command can still be declined. Never
// forward a choice for "always allow", auto mode or policy changes.
export function commandPrompt(text, agent) {
  const claude = agent === 'Claude Code'
  if (!claude && agent !== 'Codex') return
  const lines = text.trimEnd().split('\n')
  const footer = claude ? ' tab to amend · esc to cancel' : '  Press enter to confirm or esc to cancel'
  if (lines.at(-1) !== footer || lines.at(-2) !== '') return
  const normalized = lines.slice()
  const pattern = claude ? /^ ([❯ ]) ([1-5])\. (.+)$/ : /^([› ]) ([1-5])\. (.+)$/
  let first = lines.length - 3,
    selected
  const options = []
  for (; first >= 0; first--) {
    const m = lines[first].match(pattern)
    if (!m) break
    if (m[1] !== ' ') {
      if (selected !== undefined) return
      selected = Number(m[2]) - 1
    }
    normalized[first] = lines[first].replace(/[❯›]/, ' ')
    options.unshift(m)
  }
  const deny = options.length - 1
  if (selected === undefined || deny < 1 || options.some((m, i) => Number(m[2]) !== i + 1)) return
  const policy = claude
    ? /^Yes, and (?:always allow |switch to auto mode · )/
    : /^Yes, and don't ask again for commands that start with .+ \(p\)$/
  if (
    options[0][3] !== (claude ? 'Yes' : 'Yes, proceed (y)') ||
    options[deny][3] !== (claude ? 'No' : 'No, and tell Codex what to do differently (esc)') ||
    options.slice(1, -1).some((m) => !policy.test(m[3]))
  )
    return
  let start, content
  if (claude) {
    if (
      lines[first] !== ' Do you want to proceed?' ||
      lines[first - 1] !== '' ||
      !/^╌{12,}$/.test(lines[first - 2])
    )
      return
    start = lines.lastIndexOf(' Bash command', first - 3) - 1
    if (start >= 0 && !/^─{12,}$/.test(lines[start])) return
    content = lines.slice(Math.max(0, start + 2), first - 2)
    const top = content.indexOf(lines[first - 2])
    if (
      start >= 0 &&
      (top < 0 || top === content.length - 1 || !content.slice(top + 1).every((l) => /^ │( |$)/.test(l)))
    )
      return
    if (top >= 0) content.splice(top, 1)
    content = content.map((l) => l.replace(/^ │ ?/, ''))
  } else {
    if (lines[first] !== '' || lines[first - 1] !== '') return
    start = lines.lastIndexOf('  Would you like to run the following command?', first - 2)
    content = lines.slice(start + 1, first - 1)
    if (start >= 0 && !content.some((l) => /^  \$ \S/.test(l))) return
  }
  const detail = content.join('\n').trim()
  if (!detail || /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text)) return
  const incomplete = start < 0 || /(?:truncated|lines? hidden|more lines|…\s*$)/im.test(detail)
  const choices = [{ index: deny, label: '拒绝本次' }]
  if (!incomplete) choices.unshift({ index: 0, label: '仅允许本次' })
  return {
    kind: 'command',
    title: '运行命令',
    question: false,
    start: Math.max(0, start),
    detail,
    selected,
    choices,
    incomplete,
    identity: normalized.join('\n'),
  }
}

// Never guess a numeric shortcut. Move the cursor, then verify the complete
// prompt and the selected item again before sending a single Return.
export async function selectPrompt(screen, index, write, read, commit, signal, parse = agyPrompt) {
  const before = parse(screen)
  check(
    before?.choices.some((c) => c.index === index),
    changed,
    409,
  )
  const distance = index - before.selected
  if (distance) write((distance > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(distance)))
  for (let attempt = 0; attempt < 15; attempt++) {
    if (distance) await delay(100, undefined, { signal })
    const next = parse(await read())
    check(next && before.identity === next.identity, changed, 409)
    if (next.selected === index) {
      commit()
      write('\r')
      return
    }
    check(distance, changed, 409)
  }
  throw new InputError('无法核对选项，未提交。请查看终端。', 409)
}
