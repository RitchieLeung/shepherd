import MarkdownIt from './markdown.js'
import { $, el, btn, icon, action, post, toast } from './board.js'
import { conversationMarkdown, localPath } from './links.js'
const md = conversationMarkdown(MarkdownIt)
md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
  const token = tokens[i]
  if (localPath(token.attrGet('href'))) token.attrs[token.attrIndex('href')][0] = 'data-file'
  return renderer.renderToken(tokens, i, options)
}
md.renderer.rules.image = (tokens, i) => {
  const src = tokens[i].attrGet('src')
  const label = md.utils.escapeHtml(tokens[i].content || '图片')
  return localPath(src) ? '<span data-file="' + md.utils.escapeHtml(src) + '">' + label + '</span>' : label
}

async function preview(title, path, id, signal) {
  const dialog = el('dialog', 'filePreview')
  const dismiss = () => dialog.close()
  dialog.setAttribute('aria-label', title)
  const header = el('div', 'row')
  const close = btn('', 'x', dismiss)
  close.setAttribute('aria-label', '关闭预览')
  header.append(el('strong', 'grow', title), close)
  const body = el('div', 'picture', id ? '正在加载图片…' : '')
  const copy = btn('复制路径', 'copy', async () => {
    try {
      await navigator.clipboard.writeText(path)
      copy.textContent = '已复制'
    } catch {
      copy.textContent = '请手动复制'
    }
  })
  const footer = el('div', 'row')
  const filename = el('small', 'grow', path)
  filename.title = path
  footer.append(filename, copy)
  dialog.append(header, body, footer)
  const request = new AbortController()
  let url
  signal.addEventListener('abort', dismiss, { once: true })
  dialog.onclose = () => {
    signal.removeEventListener('abort', dismiss)
    request.abort()
    if (url) URL.revokeObjectURL(url)
    dialog.remove()
  }
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close()
  }
  document.body.append(dialog)
  dialog.showModal()
  if (!id) return
  try {
    const blob = await (await post('preview', { id }, request.signal)).blob()
    if (!dialog.open) return
    const image = el('img')
    image.alt = title
    image.src = url = URL.createObjectURL(blob)
    await image.decode()
    if (!dialog.open) return
    const zoom = btn('', '', () =>
      zoom.setAttribute('aria-pressed', String(zoom.getAttribute('aria-pressed') !== 'true')),
    )
    zoom.setAttribute('aria-label', '原图大小')
    zoom.setAttribute('aria-pressed', 'false')
    zoom.append(image)
    filename.textContent = path.split('/').pop()
    body.replaceChildren(zoom)
  } catch {
    if (dialog.open) body.textContent = '图片不可用或链接已过期，请刷新会话后重试。'
  }
}

function bubble(m, signal) {
  if (m.role === 'compact') return el('article', 'compaction', m.text)
  if (m.role === 'shell') {
    const item = el('article', 'shell')
    const nl = m.text.indexOf('\n')
    const headText = nl < 0 ? m.text : m.text.slice(0, nl)
    const bodyText = nl < 0 ? '' : m.text.slice(nl + 1)
    if (headText.startsWith('! ')) {
      const head = el('div', 'shellHead')
      head.append(icon('terminal'), el('code', '', headText))
      if (/\(退出码 \d+\)$/.test(headText)) item.classList.add('failed')
      item.append(head)
      if (bodyText) item.append(el('pre', 'shellOut', bodyText))
    } else {
      item.append(el('pre', 'shellOut', m.text))
    }
    return item
  }
  const item = el('article', m.role === 'assistant' ? 'assistant' : 'user')
  if (m.role !== 'assistant') {
    item.textContent = m.text
    return item
  }
  item.innerHTML = md.render(m.text)
  for (const link of item.querySelectorAll('[data-file]')) {
    if (link.parentElement.closest('a')) continue
    const href = link.dataset.file
    const path = localPath(href)
    const label = link.textContent || path.split('/').pop() || path
    const button = btn(label, '', () => preview(label, path, m.previews?.[href], signal), 'fileLink')
    button.title = path
    link.replaceWith(button)
  }
  for (const a of item.querySelectorAll('a')) {
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
  }
  for (const table of item.querySelectorAll('table')) {
    const x = el('div', 'table')
    table.replaceWith(x)
    x.append(table)
  }
  for (const pre of item.querySelectorAll('pre')) {
    const code = pre.textContent
    pre.prepend(
      btn('复制', 'copy', async () => {
        try {
          await navigator.clipboard.writeText(code)
          toast('已复制')
        } catch {
          toast('请选中文字复制')
        }
      }),
    )
  }
  return item
}
export function chat(v, id) {
  const reader = $('#reader'),
    content = el('div', 'messages'),
    live = el('div', 'echo'),
    source = el('div', 'source', '正在读取对话…')
  live.hidden = true
  const earlier = btn('加载更早的消息', 'arrow-up', () => load(true), 'earlier')
  earlier.hidden = true
  reader.replaceChildren(earlier, content, source, live)
  let key,
    before,
    fetching = false,
    queuedOlder = false,
    timer,
    scrollFrame = 0,
    resolved = false,
    bound = false,
    loaded = false,
    position = -1,
    hits = [],
    first = true,
    stamp = 0,
    epoch = 0
  const nodes = new Map()
  const end = () => {
    reader.scrollTop = reader.scrollHeight
    $('#tail').hidden = true
  }
  const following = () => reader.scrollHeight - reader.scrollTop - reader.clientHeight < 38
  reader.onscroll = () => {
    if (scrollFrame) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0
      $('#tail').hidden = following()
    })
  }
  $('#finder').hidden = true
  const search = $('#finder input')
  search.value = ''
  function find(d = 0) {
    for (const e of hits) e.classList.remove('hit')
    const q = search.value.trim().toLowerCase()
    hits = q
      ? [...content.children, ...(live.hidden ? [] : live.children)].filter((n) =>
          n.textContent.toLowerCase().includes(q),
        )
      : []
    position = hits.length ? (d ? (position + d + hits.length) % hits.length : hits.length - 1) : -1
    $('#finder span').textContent = q ? position + 1 + ' / ' + hits.length : ''
    const e = hits[position]
    e?.classList.add('hit')
    e?.scrollIntoView({ block: 'center' })
  }
  search.oninput = () => find()
  search.onkeydown = (e) => {
    if (e.key === 'Enter') find(e.shiftKey ? -1 : 1)
  }
  const controls = $('#finder').querySelectorAll('button')
  controls[0].onclick = () => find(-1)
  controls[1].onclick = () => find(1)
  controls[2].onclick = () => {
    $('#finder').hidden = true
    search.value = ''
    find()
  }
  async function load(older = false) {
    if (v.abort.signal.aborted) return
    if (fetching) {
      // Never drop an explicit "load older" click if a background poll is in flight.
      if (older) queuedOlder = true
      return
    }
    if (older && !before) {
      reader.scrollTop = 0
      return
    }
    const request = epoch
    fetching = true
    if (!older) v.dirty = false
    earlier.disabled = true
    try {
      const h = await action('history', { id, before: older ? before : null, key }, v.abort.signal)
      if (v.abort.signal.aborted || request !== epoch) return
      if (!older && key && h?.key && key !== h.key) clearConversation()
      if (!h?.items.length) {
        if (older) {
          if (h) {
            before = h.before
            earlier.hidden = !before
          } else toast('当前无法核对更早的消息，可稍后重试。')
        } else if (h && h.key) {
          // Bound cleanly to a brand-new empty conversation; do not mark stale or spam polling.
          key = h.key
          before = h.before ?? null
          earlier.hidden = !before
          bound = true
          v.stale = false
        } else {
          bound = false
          v.stale = true
        }
        return
      }
      const height = reader.scrollHeight,
        follow = following() || !loaded,
        top = reader.scrollTop
      if (loaded && !older && h.key === key && !h.items.some((m) => nodes.has(m.id))) {
        nodes.clear()
        content.replaceChildren()
        before = h.before
      }
      if (key !== h.key) {
        nodes.clear()
        key = h.key
        content.replaceChildren()
        before = h.before
        loaded = false
      }
      if (!older) v.onHistory?.(h)
      if (older) before = h.before
      const fresh = document.createDocumentFragment()
      for (const m of h.items) {
        const old = nodes.get(m.id)
        const previews = JSON.stringify(m.previews)
        if (old?.text === m.text && old.previews === previews) continue
        const node = bubble(m, v.abort.signal)
        if (old) old.node.replaceWith(node)
        else fresh.append(node)
        nodes.set(m.id, { node, text: m.text, previews })
      }
      if (older) content.prepend(fresh)
      else content.append(fresh)
      earlier.hidden = !before
      bound = true
      loaded = true
      v.stale = false
      if (!older && h.model) {
        v.model = h.model
        if ($('#model span').textContent === '选择模型') $('#model span').textContent = h.model
      }
      paint(true)
      if (older) reader.scrollTop = top + reader.scrollHeight - height
      else if (follow && !search.value) end()
    } catch {
      if (v.abort.signal.aborted || request !== epoch) return
      if (older) toast('无法继续读取这段历史')
      else v.stale = true
    } finally {
      if (!older && request === epoch && !v.abort.signal.aborted) {
        resolved = true
        if (v.stale || bound) paint(true)
      }
      fetching = false
      earlier.disabled = false
      if (request !== epoch) {
        queuedOlder = false
        load()
      } else if (queuedOlder) {
        queuedOlder = false
        load(true)
      }
    }
  }
  function paint(force = false) {
    if (v.abort.signal.aborted || reader.hidden) return
    const follow = first || following()
    // A failed refresh is not a request to display the terminal.
    if (v.blocked) {
      live.hidden = source.hidden = true
      stamp = 0
      return
    }
    const show = v.peek || v.attention || (!loaded && resolved)
    live.hidden = !show
    source.hidden = !show && loaded && !v.stale
    if (!show) {
      source.textContent = loaded ? '正在重试同步 · 可切到终端查看最新内容' : '正在读取对话…'
      return
    }
    source.textContent =
      loaded || v.peek || v.attention
        ? '实时终端'
        : bound
          ? '实时终端 · 新对话尚无消息'
          : '实时终端 · 暂未匹配到原生对话'
    const buf = v.term.buffer.active
    const blocks = []
    for (let n = loaded ? buf.baseY : 0; n < buf.length; n++) {
      const line = buf.getLine(n)
      if (!line) continue
      const text = line.translateToString(true)
      let focus = false,
        ink = false
      for (let j = 0; j < Math.min(line.length, 20); j++) {
        const c = line.getCell(j)
        if (
          c &&
          c.getChars().trim() &&
          !c.isFgDefault() &&
          (c.getFgColor() === 4 ||
            c.getFgColor() === 6 ||
            c.getFgColor() === 12 ||
            c.getFgColor() === 14 ||
            (c.isFgRGB() && (c.getFgColor() & 255) > (c.getFgColor() >> 16) + 45))
        )
          ink = true
        if (c && (c.isInverse() || !c.isBgDefault())) {
          focus = true
          break
        }
      }
      if (line.isWrapped && blocks.length) blocks.at(-1).text += text
      else blocks.push({ text, focus, ink })
    }
    while (blocks.length && !blocks.at(-1).text.trim()) blocks.pop()
    const next = JSON.stringify(blocks)
    if (next === stamp && !force) return
    stamp = next
    const frag = document.createDocumentFragment()
    for (const b of blocks) {
      const line = el('div', b.focus ? 'highlight' : b.ink ? 'ink' : '', b.text || ' ')
      frag.append(line)
    }
    live.replaceChildren(frag)
    if (follow && !search.value) end()
    if (blocks.length) first = false
  }
  const refresh = () => {
    if (!timer)
      timer = setTimeout(() => {
        timer = 0
        paint()
      }, 120)
  }
  const interval = setInterval(() => {
    if (
      !document.hidden &&
      !reader.hidden &&
      (v.working || v.attention || v.dirty || v.stale || (!loaded && !bound))
    ) {
      v.dirty = false
      load()
    }
  }, 3200)
  v.abort.signal.addEventListener(
    'abort',
    () => {
      clearInterval(interval)
      clearTimeout(timer)
      cancelAnimationFrame(scrollFrame)
    },
    { once: true },
  )
  $('#history').onclick = () => load(true)
  load()
  // A new conversation can use the same process, terminal and turn number.
  // Drop the old projection, not the stream or the user's draft.
  function clearConversation() {
    nodes.clear()
    key = before = undefined
    loaded = resolved = bound = false
    earlier.hidden = true
    content.replaceChildren()
    search.value = ''
    find()
    v.onConversationChange?.()
    paint(true)
  }
  function rebind() {
    epoch++
    clearConversation()
    load()
  }
  return { load, paint, refresh, end, rebind }
}
