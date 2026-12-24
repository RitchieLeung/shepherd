import { terminalTables } from './chat-tables.js'
import { attachmentRows, displayAttachments } from './attachments.js'
import MarkdownIt from './markdown-it.js'
import { agyQuota, agySurvey, codexWorking, codexScrollHeader, terminalMarkers } from './chat-status.js'

function rendererFor(previews) {
  const md = new MarkdownIt({ html: false, linkify: true, breaks: false, maxNesting: 32 })
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false })
  md.disable('image')
  const preview = (href) =>
    previews && Object.hasOwn(previews, href) && /^[a-f0-9]{48}$/.test(previews[href]) ? previews[href] : null
  md.validateLink = (href) => /^https?:\/\//i.test(href) || !!preview(href)
  md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
    const id = preview(tokens[i].attrGet('href'))
    if (id) tokens[i].attrSet('href', '/shepherd/api/preview/' + id)
    tokens[i].attrSet('target', '_blank')
    tokens[i].attrSet('rel', 'noopener noreferrer')
    return renderer.renderToken(tokens, i, options)
  }
  return md
}
const md = rendererFor()

const toolToggle = / ?\(ctrl\+o to (expand|collapse)\)\s*$/i
const claudeSummary =
  /^(?:Read \d+ files?|Ran \d+ (?:shell )?commands?|Searched for \d+ patterns?|Listed \d+ director(?:y|ies)|Edited \d+ files?)$/
const claudeTool = /^(?:Bash|Read|Edit|Write|Update|Glob|Grep|WebFetch|WebSearch|Agent|Task)\(.*\)$/

// In Codex's full-screen layout a scrolled-off question is pinned as
// ONE physical row, even for multiline input. The next row is arbitrary
// output, so decide where the prompt ends before parsing any Markdown.
function codexPromptRows(lines, markers, start, decorated, hasEditor) {
  if (decorated && start === 1) return 1
  if (!hasEditor || start !== 0 || !/^› \S/.test(lines[0])) return 0
  for (let i = 1; i < lines.length; i++) {
    if (markers.literal.has(i)) continue
    if (/^›/.test(lines[i]) || codexWorking.test(lines[i])) break
    if (markers.statuses.has(i)) continue
    // A real answer marker in this turn can follow a multiline paste.
    // An indented list item, a status row or a later turn cannot.
    if (/^[•●] /.test(lines[i])) return 0
  }
  return 1
}

// agy can answer directly without a ●. Its first paragraph then follows
// a blank row, with the same indentation as a wrapped prompt. Prefer an
// explicit response marker within this turn so multi-paragraph prompts
// stay together. Ignore example turns inside fenced code.
function agyReplyStart(lines, prompt, markers) {
  // A pending or failed /compact can have unindented output and no receipt.
  if (/^>\s+\/compact\s*$/.test(lines[prompt]) && !lines[prompt + 1]?.trim()) return prompt + 1
  // At the top of a clipped viewport agy pins the rule and prompt, but
  // the gap before the first visible line of the answer scrolls away.
  const pinned = prompt === 2 && !lines[0].trim() && /^─{20,}$/.test(lines[1])
  let first
  for (let i = prompt + 1; i < lines.length; i++) {
    if (markers.literal.has(i)) continue
    const line = lines[i]
    if (/^>(?:\s|$)|^─{4,}\s*$/.test(line) || markers.statuses.get(i)) break
    // A hidden Generating... row also marks the end of a live prompt.
    if (/^[○●▸]\s/.test(line) || markers.statuses.has(i)) return
    const gap = !lines[i - 1].trim() || (pinned && i === prompt + 1)
    if (gap && /^ {2,}[^\s└├╰⎿]/.test(line)) first ??= i
  }
  return first
}

// A fresh CLI can repaint its welcome screen after /clear. Match the
// complete header at the top, never an isolated path, logo or quoted tip.
function hideWelcome(lines, agent) {
  const i = lines.findIndex((line) => line.trim())
  if (i < 0) return
  if (
    agent === 'Antigravity' &&
    /^ +▄▀▀▄ +Antigravity CLI \d+\.\d+\.\d+ *$/.test(lines[i]) &&
    /^ +▀{6} +\S/.test(lines[i + 1]) &&
    /^ +▀{8} +\S/.test(lines[i + 2]) &&
    /^ +▄▀▀ +▀▀▄ *$/.test(lines[i + 3]) &&
    /^ +▄▀▀ +▀▀▄ *$/.test(lines[i + 4])
  )
    lines.fill('', i, i + 5)
  if (
    agent === 'Codex' &&
    /^ +>_ OpenAI Codex \(v[\d.]+\) *$/.test(lines[i]) &&
    /^ {4,}(?:~|\/)/.test(lines[i + 1])
  ) {
    let end = i + 2
    while (end < lines.length && /^[ ⠀-⣿]*$/.test(lines[end])) end++
    lines.fill('', i, end)
  }
}

function prepareClaudeScreen(lines, messages) {
  // Match the compact logo as a unit. Don't discard arbitrary lines before
  // the first prompt: a cropped screen can start in the middle of an answer.
  const start = lines.findIndex((l) => l.trim())
  if (
    /^ ?[▀-▟]+ +Claude Code v\d+\.\d+\.\d+\s*$/.test(lines[start]) &&
    /^[▀-▟]+ +\S/.test(lines[start + 1]) &&
    /^ ?[▀-▟]+ +[▀-▟]+ +\S/.test(lines[start + 2])
  ) {
    let end = start + 3
    while (end < lines.length && !lines[end].trim()) end++
    if (
      /^  Updated: \d+ features?, \d+ fix(?:es)?, \d+ other changes?\s*$/.test(lines[end]) &&
      lines[end + 1]?.trim() === '/changelog for details'
    )
      end += 2
    while (end < lines.length && !lines[end].trim()) end++
    if (lines[end] === "▎ Auto mode is now Claude Code's default permission mode.") {
      const notice = ['Claude Code · 自动模式说明']
      while (lines[end]?.startsWith('▎ ')) notice.push(lines[end++].slice(2))
      messages.push({ role: 'activity', text: notice.join('\n') })
    }
    while (end < lines.length && !lines[end].trim()) end++
    if (
      lines[end] === '❯ /clear' &&
      (!lines[end + 1]?.trim() || /^─{20,}$/.test(lines[end + 1]) || /· \/effort$/.test(lines[end + 1]))
    )
      end++
    // Keep physical indices aligned with any verified send receipt.
    lines.fill('', 0, end)
  }
  const bottom = lines.findLastIndex((l) => /^─{20,}$/.test(l))
  const top = lines.lastIndexOf(lines[bottom], bottom - 1)
  if (
    top < 0 ||
    bottom <= top + 1 ||
    lines.length - bottom > 5 ||
    !/^❯[ \u00a0]/.test(lines[top + 1]) ||
    !/\? for shortcuts|shift\+tab to cycle|⏸ manual mode on|esc to interrupt/.test(lines.at(-1))
  )
    return
  // Right-aligned toasts immediately above the editor otherwise become
  // indented Markdown code. Leave any other indented content untouched.
  const toast =
    /^\s*(?:✔ Update installed · restart to apply|[◌○◔◑◐◕●] (?:low|medium|high|xhigh|max) · \/effort)\s*$/
  lines.splice(top)
  if (toast.test(lines.at(-1))) lines.pop()
}
export function renderMarkdown(text, terminal = false, previews) {
  const renderer = previews ? rendererFor(previews) : md
  return renderer.render(terminal ? terminalTables(text) : text)
}

export function screenMessages(screen, agent = 'Codex', echoedRows, echoedStart = 0) {
  const agy = agent === 'Antigravity'
  const claude = agent === 'Claude Code'
  let agyWorking = false
  const messages = []
  const lines = screen.replaceAll('\r', '').trimEnd().split('\n')
  const widget = agy && (agySurvey(lines) || agyQuota(lines))
  if (widget) lines.splice(widget.start)
  else if (
    agy &&
    lines.at(-2)?.startsWith('\uee9c ') &&
    lines.at(-1)?.startsWith('Context ') &&
    /^─{20,}$/.test(lines.at(-3))
  ) {
    const top = lines.lastIndexOf(lines.at(-3), lines.length - 4)
    if (top >= 0 && /^>(?: |$)/.test(lines[top + 1])) {
      agyWorking = /[│|] Working\s*$/.test(lines.at(-2))
      lines.splice(top)
    }
  }
  if (claude) prepareClaudeScreen(lines, messages)
  const lastPrompt = lines.findLastIndex((line) => /^\s*›/.test(line))
  const hasEditor =
    !agy &&
    !claude &&
    lastPrompt !== -1 &&
    lastPrompt >= lines.length - 8 &&
    (/Ask Codex to do anything|Write tests for|Implement \{|Explain this codebase|Find and fix|Improve documentation|Summarize recent commits|Run \/review/.test(
      lines[lastPrompt],
    ) ||
      /for shortcuts|Context .*used|for agents/.test(lines.slice(lastPrompt + 1).join('\n')))
  if (hasEditor) lines.splice(lastPrompt)
  if (agy || hasEditor) hideWelcome(lines, agent)
  let role = 'assistant',
    body = []
  const end = () => {
    const text = body.join('\n').trim()
    if (text) messages.push({ role, text })
    body = []
  }
  const decorated = agent === 'Codex' && codexScrollHeader(lines)
  if (decorated) lines[0] = ''
  const markers = terminalMarkers(lines, agent, agyWorking)
  const userMarker = agy ? /^> / : claude ? /^❯[ \u00a0]/ : /^› /
  let directReply
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (markers?.literal.has(i)) {
      body.push(raw.replace(/^  /, ''))
      continue
    }
    // Resolve known user ranges before parsing reply Markdown, activity
    // or status rows. A matched send takes precedence over screen layout.
    if (userMarker.test(raw)) {
      const verified =
        i === echoedStart && Number.isInteger(echoedRows) && echoedRows > 0 && i + echoedRows <= lines.length
      const count = verified
        ? echoedRows
        : attachmentRows(lines, i) ||
          (agent === 'Codex' && codexPromptRows(lines, markers, i, decorated, hasEditor))
      if (count) {
        end()
        const text = lines
          .slice(i, i + count)
          .map((l) => l.slice(2))
          .join('\n')
          .trim()
        messages.push({ role: 'user', text })
        i += count - 1
        if (claude) {
          while (true) {
            const image = lines[i + 1]?.match(/^  ⎿\s+(\[Image #\d+\])\s*$/)
            if (!image || !text.includes(image[1])) break
            i++
          }
        }
        role = 'assistant'
        continue
      }
    }
    const status = markers?.statuses.get(i)
    if (status === null) continue
    if (status) {
      end()
      messages.push(status)
      role = 'assistant'
      continue
    }
    let line = raw
    // A native async question and its response are separate transcript
    // entries, even if the previous entry is a user message or a tool.
    if (agent === 'Codex' && /^\? \S/.test(line)) {
      end()
      role = 'assistant'
      body.push(line.slice(2))
      continue
    }
    if (agent === 'Codex' && /^↪ Re: \S/.test(line) && !lines[i + 1]?.trim() && /^  \S/.test(lines[i + 2])) {
      end()
      role = 'user'
      continue
    }
    if (/^\s{8,}[^·]+ · ↓ [^·]+ · [^·]+$/u.test(line)) continue
    if (/^\s*(?:>_ OpenAI Codex|Tip: |[─━]{4,}\s*$)/i.test(line)) continue
    if (
      (agent === 'Codex' && codexWorking.test(line)) ||
      /^\s*[•·◦]\s*(?:Working|Thinking|Exploring)\s*\(.*esc to interrupt/i.test(line)
    ) {
      // Only consume a tip attached to the Codex spinner. The same tree
      // glyph can introduce genuine tool output elsewhere in the chat.
      const tip = agent === 'Codex' && lines[i + 1]?.match(/^( {0,2}└ Tip: )\S/)
      if (tip) {
        i++
        const indent = ' '.repeat(tip[1].length)
        while (lines[i + 1]?.startsWith(indent) && /^\S/.test(lines[i + 1].slice(indent.length))) i++
      }
      continue
    }
    if (role === 'user' && i === directReply) {
      end()
      role = 'assistant'
    }
    // agy and Claude can resume without a ● marker after a blank row or a
    // collapsed tool. A tree branch still belongs to the tool output.
    if (
      (agy || claude) &&
      role === 'activity' &&
      line.trim() &&
      !/^\s*[└├╰⎿]/.test(line) &&
      (!body.at(-1).trim() || body.at(-1).match(toolToggle)?.[1].toLowerCase() === 'expand')
    ) {
      end()
      role = 'assistant'
    }
    if (markers && role === 'assistant') line = line.replace(/^( +)• /, '$1- ')
    if (claude) {
      const echo = line.match(/^  ⎿\s+(\[Image #\d+\])\s*$/)
      if (echo && role === 'user' && body[0]?.includes(echo[1])) continue
      const marker = line.match(/^([❯●⏺])\s+(.*)/)
      const text = marker ? marker[2] : line.replace(/^  /, '')
      const tree = /^  ⎿\s/.test(lines[i + 1])
      const tool =
        (tree && (marker || /^(?:Reading|Running|Searching|Editing) /.test(text))) ||
        (marker && claudeTool.test(text)) ||
        ((marker || !lines[i - 1]?.trim() || role === 'activity') &&
          claudeSummary.test(text.replace(toolToggle, '')))
      if (marker || (tool && line.startsWith('  '))) {
        end()
        role = marker?.[1] === '❯' ? 'user' : tool ? 'activity' : 'assistant'
      }
      body.push(text)
      continue
    }
    const marker = agy ? line.match(/^([>○●▸])\s+(.*)/) : line.match(/^\s{0,2}([›❯•●])\s+(.*)/)
    if (agent === 'Codex' && role === 'user' && marker && line.startsWith('  ')) {
      body.push(line.slice(2))
      continue
    }
    if (marker) {
      end()
      line = marker[2]
      role = /[›❯>]/.test(marker[1])
        ? 'user'
        : /[○▸]/.test(marker[1]) ||
            (agy && toolToggle.test(line)) ||
            /^(?:Ran|Explored|Edited|Called|Read|Searched|Listed|Running)\b/.test(line)
          ? 'activity'
          : 'assistant'
      if (agy && role === 'user') directReply = agyReplyStart(lines, i, markers)
    } else if (/^\s*[└▸▶]\s*(?:Ran|Called|Explored|Edited|Read)\b/.test(line)) {
      end()
      role = 'activity'
    } else line = line.replace(/^  /, '')
    body.push(line)
  }
  end()
  return messages
}

// Keep unchanged rows mounted during polling and history prepends. The key
// includes preview URLs and the source format, which affect link rendering.
const rowKeys = new WeakMap()

// Streaming can extend a single Markdown reply. Leave its completed blocks
// in place so a range selection or horizontal scroll survives the next token.
function updateArticle(article, incoming) {
  let current = article.firstChild
  while (current && current.isEqualNode(incoming.firstChild)) {
    // A copy button closes over its code block. Replace the pair together.
    if (
      current.classList?.contains('code-head') &&
      !current.nextSibling.isEqualNode(incoming.firstChild.nextSibling)
    )
      break
    current = current.nextSibling
    incoming.firstChild.remove()
  }
  while (current) {
    const next = current.nextSibling
    current.remove()
    current = next
  }
  article.append(...incoming.childNodes)
  incoming.remove()
}

export function paintChat(box, source, { icon, esc, notify, agent }) {
  if (!Array.isArray(source)) throw new TypeError('Expected structured messages')
  const available = new Map()
  for (const node of box.childNodes) {
    const key = rowKeys.get(node)
    if (!available.has(key)) available.set(key, [])
    available.get(key).push(node)
  }
  const parts = []
  const rows = []
  for (const m of source) {
    const key = JSON.stringify(m)
    const node = available.get(key)?.shift()
    rows.push({ key, node })
    if (node) continue
    if (m.role === 'recap') {
      parts.push(
        `<details class="chat-recap">
          <summary>${icon('file-text', 15)}<span>会话摘要</span>
            <span class="recap-preview" aria-hidden="true">${esc(m.text)}</span>
            ${icon('chevron-right', 15)}
          </summary>
          <div class="recap-body markdown">${renderMarkdown(m.text)}</div>
        </details>`,
      )
    } else if (m.role === 'status') {
      const [style, glyph] = {
        compacted: ['chat-compacted', 'minimize-2'],
        effort: ['chat-effort', 'sliders-horizontal'],
        thought: ['chat-thought', 'sparkles'],
        queued: ['chat-queued', 'clock-3'],
        worked: ['chat-worked', 'clock-3'],
      }[m.kind] || ['chat-worked', 'clock-3']
      const title = icon(glyph, 14) + '<span>' + esc(m.text) + '</span>'
      const content = m.detail
        ? `<div class="compact-summary"><div>${title}</div>${esc(m.detail)}</div>`
        : title
      parts.push(`<div class="chat-status ${style}">${content}</div>`)
    } else if (m.role === 'activity') {
      // A collapsed native tool has no detail to expand in the web view.
      if ((agent === 'Antigravity' || agent === 'Claude Code') && !m.text.includes('\n')) {
        parts.push(
          '<div class="tool-activity tool-summary">' +
            icon('square-terminal', 14) +
            '<span>' +
            esc(m.text.replace(toolToggle, '')) +
            '</span></div>',
        )
        continue
      }
      parts.push(
        '<details class="tool-activity"><summary>' +
          icon('square-terminal', 14) +
          esc(m.text.split('\n')[0].slice(0, 90)) +
          '</summary><pre>' +
          esc(m.text) +
          '</pre></details>',
      )
    } else if (m.role === 'user') {
      // The terminal does not provide a durable attachment ID. Never
      // associate a previous private preview with a later [Image #1].
      const message = esc(displayAttachments(m.text)).replace(
        /\[Image #(\d+)\]/g,
        (_, n) => '<span class="image-tag">' + icon('image', 15) + '图片 ' + n + '</span>',
      )
      parts.push('<div class="chat-user"><div>' + message + '</div></div>')
    } else {
      parts.push('<article class="markdown">' + renderMarkdown(m.text, false, m.previews) + '</article>')
    }
  }
  if (!rows.length) {
    const changed = !box.querySelector('.chat-empty')
    box.innerHTML = '<div class="chat-empty">对话内容将在这里显示</div>'
    return changed
  }
  const fresh = document.createElement('div')
  fresh.innerHTML = parts.join('')
  for (const recap of fresh.querySelectorAll('.chat-recap')) {
    let wasOpen = recap.open
    recap.ontoggle = () => {
      if (recap.open && !wasOpen) recap.scrollIntoView({ block: 'nearest' })
      wasOpen = recap.open
    }
  }
  for (const table of fresh.querySelectorAll('table')) {
    const wrap = document.createElement('div')
    wrap.className = 'tablewrap'
    table.replaceWith(wrap)
    wrap.append(table)
  }
  for (const code of fresh.querySelectorAll('pre > code')) {
    const pre = code.parentElement
    const bar = document.createElement('div')
    bar.className = 'code-head'
    bar.textContent = code.className.replace(/^language-/, '') || '代码'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.ariaLabel = '复制代码'
    copy.innerHTML = icon('copy', 14) + '复制'
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(code.textContent)
        copy.textContent = '已复制'
      } catch {
        notify('无法访问剪贴板，请选择代码手动复制。', true)
      }
    }
    bar.append(copy)
    pre.before(bar)
  }
  const unused = new Set(Array.from(available.values()).flat())
  let next = box.firstChild
  for (const { key, node } of rows) {
    let row = node || fresh.firstElementChild
    if (!node && unused.has(next) && next.tagName === 'ARTICLE' && row.tagName === 'ARTICLE') {
      updateArticle(next, row)
      unused.delete(next)
      row = next
    }
    if (!node) rowKeys.set(row, key)
    // Remove clipped terminal rows before inserting. Moving a still-visible
    // node to a different position with insertBefore would clear selection.
    while (unused.has(next)) {
      const old = next
      next = next.nextSibling
      old.remove()
    }
    if (row !== next) box.insertBefore(row, next)
    next = row.nextSibling
  }
  for (const old of unused) old.remove()
  return parts.length > 0
}
