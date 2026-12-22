import { setTimeout as delay } from 'node:timers/promises'
import { check, InputError } from './board.js'
import { validAnswerText } from './herdr-prompt.js'

const changed = 'Claude Code 的问题或选择已变化，请重新核对。'
const navigate = '  ↑/↓ to navigate · '
const cancel = ' · esc to cancel'
const other = 'Type something else'

const tabName = (tab) => tab.replace(/ ✔$/, '')
export function sameClaudeForm(a, b) {
  return a.count === b?.count && a.tabs.every((tab, i) => tabName(tab) === tabName(b.tabs[i]))
}

// Claude aligns answers under the widest header. Long answers may span
// several indented lines, but every tab must have one complete answer.
function reviewText(rows, names) {
  const answers = []
  for (const name of names) {
    const prefix = '  ' + name + ':  '
    const line = rows.shift()
    if (!line?.startsWith(prefix)) return
    const answer = line.slice(prefix.length).trim()
    if (!answer || answer === 'Not answered') return
    answers.push(name + '：' + answer)
    while (/^ {6,}\S/.test(rows[0])) answers.push(rows.shift().trim())
  }
  if (!rows.length) return answers.join('\n')
}

// Only the bottom AskUserQuestion widget of a reported question is actionable.
// Tab colour does not survive terminal.read. Never infer the active tab from
// the number of checkmarks, or submit a review containing skipped questions.
export function claudeQuestion(text, typed) {
  const lines = text.trimEnd().split('\n')
  const start = lines.findLastIndex((l) => /^─{12,}$/.test(l))
  if (start < 0 || lines.length - start > 80) return
  const body = lines.slice(start + 1)
  const identity = body.join('\n')
  if (/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|…\s*$/mu.test(identity)) return
  const header = body.shift()
  const single = header?.match(/^  Ask · (\S.*)$/)
  const tabs = single ? [single[1]] : header?.match(/^  Ask  (.+)   Submit$/)?.[1].split(/ {3}/)
  if (!tabs || (!single && tabs.length < 2) || tabs.length > 4) return
  const names = tabs.map(tabName)
  if (
    names.some((s) => !s.trim() || s !== s.trim() || s.includes('✔')) ||
    new Set(names).size !== tabs.length
  )
    return
  const footer = body.pop()
  if (body.shift() !== '' || body.pop() !== '') return
  const normal = navigate + (single ? '' : '←/→ to switch · ')
  const base = { kind: 'claude', question: true, count: tabs.length, tabs, start, identity }
  if (!single && /^  [❯ ] 1\. Submit answers$/.test(body.at(-2))) {
    const submit = body.at(-2)[2] === '❯'
    if (
      typed ||
      footer !== normal + 'enter to select' + cancel ||
      body.at(-1) !== (submit ? '    ' : '  ❯ ') + '2. Cancel' ||
      !tabs.every((tab) => tab.endsWith(' ✔')) ||
      body.at(-3) !== ''
    )
      return
    const detail = reviewText(body.slice(0, -3), names)
    if (!detail) return
    return {
      ...base,
      submitAll: true,
      detail,
      choices: [{ index: 0, label: '提交全部回答' }],
      selected: submit ? 0 : 1,
    }
  }
  const end = body.at(-1)?.match(/^  ([❯ ])    (Submit|Next)$/)
  const multiple = !!end
  if (multiple) {
    if (end[2] !== (single ? 'Submit' : 'Next')) return
    body.pop()
  }
  const first = body.findIndex((l) => /^  [❯ ] 1\. /.test(l))
  if (first < 1) return
  const title = body.splice(0, first)
  if (title.some((l) => !/^  \S/.test(l) || l.startsWith('  ❯ '))) return
  const detail = title.map((l) => l.replace(/^  (?:│ )?/, '')).join('\n')
  const choices = [],
    checked = []
  let selected
  for (const line of body) {
    const item = line.match(/^  ([❯ ]) ([1-5])\. (?:\[([ ✔])\] )?(\S.*)$/)
    if (!item) {
      const indent = multiple ? 11 : 7
      if (!choices.length || !line.startsWith(' '.repeat(indent)) || !line.trim()) return
      const last = choices.at(-1)
      last.description += (last.description ? '\n' : '') + line.slice(indent)
      continue
    }
    const index = choices.length
    if (Number(item[2]) !== index + 1 || multiple !== (item[3] !== undefined)) return
    if (item[1] === '❯') {
      if (selected !== undefined) return
      selected = index
    }
    if (item[3] === '✔') checked.push(index)
    choices.push({ index, label: item[4], description: '' })
  }
  const custom = choices.pop()
  if (choices.length < 2 || new Set(choices.map((c) => c.label)).size !== choices.length) return
  const freeform = custom.index
  const value = custom.label + custom.description.replaceAll('\n', '')
  if (
    value !== (typed ?? other) ||
    (!typed && custom.description) ||
    (multiple && checked.includes(freeform) !== !!typed)
  )
    return
  if (end?.[1] === '❯') {
    if (selected !== undefined || footer !== navigate + 'enter to confirm' + cancel) return
    selected = freeform + 1
  } else if (selected === freeform) {
    const hint = navigate + (multiple ? 'enter to confirm' : 'enter to submit')
    if (
      !footer?.startsWith(hint) ||
      !/^(?: · ctrl\+g to edit in [^·]+)? · esc to cancel$/.test(footer.slice(hint.length))
    )
      return
  } else if (
    selected === undefined ||
    footer !== normal + (multiple ? 'space to toggle' : 'enter to select') + cancel
  )
    return
  return { ...base, detail, choices, selected, multiple, checked, freeform }
}

export function validClaudeAnswer(prompt, choice, text) {
  if (prompt.multiple !== true ? !Number.isInteger(choice) : !Array.isArray(choice)) return false
  const picks = prompt.multiple ? choice : [choice]
  if (!picks.length || picks.length > prompt.choices.length + 1 || new Set(picks).size !== picks.length)
    return false
  if (
    !picks.every(
      (i) => Number.isInteger(i) && (prompt.choices.some((c) => c.index === i) || i === prompt.freeform),
    )
  )
    return false
  return picks.includes(prompt.freeform) ? validAnswerText(text) && text !== other : text === undefined
}

// Enter on a checkbox toggles it. Only Enter on Next/Submit advances. Re-read
// each transition so a stale frame cannot turn a toggle into a submission.
export async function selectClaudeAnswer(prompt, choice, text, write, read, commit, signal) {
  check(validClaudeAnswer(prompt, choice, text), changed, 409)
  let current = prompt,
    typed
  const step = async (key, target, expected = current.checked, answer = typed) => {
    if (key) write(key)
    for (let i = 0; i < 15; i++) {
      if (key) await delay(100, undefined, { signal })
      const screen = await read()
      if (key && screen.trimEnd().endsWith('\n' + current.identity)) continue
      const next = claudeQuestion(screen, answer)
      check(
        next &&
          next.detail === prompt.detail &&
          next.multiple === prompt.multiple &&
          JSON.stringify(next.choices) === JSON.stringify(prompt.choices) &&
          sameClaudeForm(current, next) &&
          JSON.stringify(next.checked) === JSON.stringify(expected),
        changed,
        409,
      )
      const changedTabs = next.tabs.filter((tab, i) => tab !== current.tabs[i])
      const answered = !!expected?.length
      const toggled = next.count > 1 && !!current.checked?.length !== answered
      check(
        toggled
          ? changedTabs.length === 1 && changedTabs[0].endsWith(' ✔') === answered
          : !changedTabs.length,
        changed,
        409,
      )
      if (next.selected === target) {
        current = next
        typed = answer
        return
      }
      check(key?.startsWith('\x1b[') && !key.startsWith('\x1b[200~'), changed, 409)
    }
    throw new InputError('未能核对 Claude Code 当前选择，请查看终端。', 409)
  }
  const move = async (index) => {
    const distance = index - current.selected
    if (distance) await step((distance > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(distance)), index)
  }
  if (prompt.multiple) {
    for (const { index } of prompt.choices) {
      if (current.checked.includes(index) === choice.includes(index)) continue
      await move(index)
      const expected = current.checked.includes(index)
        ? current.checked.filter((i) => i !== index)
        : [...current.checked, index].sort()
      await step(' ', index, expected)
    }
  } else await move(choice)
  if (text) {
    await move(prompt.freeform)
    await step(
      '\x1b[200~' + text + '\x1b[201~',
      prompt.freeform,
      prompt.multiple ? [...current.checked, prompt.freeform] : current.checked,
      text,
    )
  }
  if (prompt.multiple) await move(prompt.freeform + 1)
  if (current === prompt) await step('', prompt.selected)
  commit()
  write('\r')
}
