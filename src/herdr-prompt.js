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
  if (tail.some((l) => !/^(?:esc to cancel\b|\uee9c |Context [█░▓▒▏▎▍▌▋▊▉]+ \d+%|─{12,}$)/i.test(l.trim())))
    return
  const divider = lines.findLastIndex((l, i) => i < nav && /^\s*─{12,}\s*$/.test(l))
  if (divider < 1) return
  const start = divider - 1
  const title = lines[start].trim()
  const menu = menus.find(([heading]) => heading.test(title))
  const question = title === 'Question'
  if (!question && !menu) return
  const body = lines.slice(start, nav).join('\n')
  if (
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|(?:truncated|lines hidden|more lines|…\s*$)/im.test(
      body.replace(/Write-in…/g, ''),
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
  let detail, choices
  if (question) {
    const m = lead
      .join('\n')
      .trim()
      .match(/^Question 1\/1:\s*([\s\S]+)$/)
    if (!m || !/^Write-in(?:\.\.\.|…)$/.test(options.at(-1)) || !/enter select/i.test(lines[nav])) return
    detail = m[1]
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
  }
  return {
    title: question ? '请回答问题' : menu[4],
    question,
    detail,
    choices,
    start,
    selected,
    identity: normalized.join('\n'),
  }
}

// Never guess a numeric shortcut. Move the cursor, then verify the complete
// prompt and the selected item again before sending a single Return.
export async function selectPrompt(screen, index, write, read, commit, signal) {
  const before = agyPrompt(screen)
  check(
    before?.choices.some((c) => c.index === index),
    changed,
    409,
  )
  const distance = index - before.selected
  if (distance) write((distance > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(distance)))
  for (let attempt = 0; attempt < 15; attempt++) {
    if (distance) await delay(100, undefined, { signal })
    const next = agyPrompt(await read())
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
