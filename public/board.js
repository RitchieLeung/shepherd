import { stage, stages, label } from './model.js'
import { PROVIDER_LIST, providerByApp } from './providers.js'

export const $ = (s) => document.querySelector(s)
export function el(tag, cls = '', text = '') {
  const e = document.createElement(tag)
  e.className = cls
  e.textContent = text
  return e
}
export function icon(n) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('icon')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  use.setAttribute('href', '#i-' + n)
  svg.append(use)
  return svg
}
for (const e of document.querySelectorAll('[data-icon]')) {
  e.prepend(icon(e.dataset.icon))
  if (e.ariaLabel) e.title = e.ariaLabel
}
export function btn(name, n, fn, cls = '') {
  const b = el('button', cls, name)
  if (n) b.prepend(icon(n))
  b.onclick = fn
  return b
}
export async function post(path, body, signal) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'X-Live': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!r.ok) {
    let code
    try {
      const payload = await r.json()
      if (typeof payload?.error === 'string') code = payload.error
    } catch {}
    throw Object.assign(Error('request failed'), { status: r.status, code })
  }
  return r
}
export const action = (op, body = {}, signal) => post('action', { op, ...body }, signal).then((r) => r.json())
export function mark(r) {
  const badge = providerByApp(r.app)?.badge || 'cc'
  const s = badge === 'cc' ? '✳' : ''
  const m = el('span', 'mark ' + badge, s)
  if (!s)
    m.innerHTML =
      badge === 'codex'
        ? '<svg viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="10" fill="#242633"/><path d="m6 9 4 3-4 3m6 0h6" stroke="white" stroke-width="1.9" fill="none"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M1 20Q6 20 10 6L14 10Q9 20 1 20" fill="#28b790"/><path d="M8 11L10 6Q12 3 14 7L20 19Z" fill="#447afa"/><path d="M10 6Q13 2 15 7Q20 19 23 20Q14 20 10 6" fill="#ee6269"/></svg>'
  return m
}
export function meta(r) {
  return [
    r.app,
    r.remote ? '远端' : '本机',
    r.ref,
    r.tab && (/^\d+$/.test(r.tab) ? '标签页 ' + r.tab : r.tab),
  ]
    .filter(Boolean)
    .join(' · ')
}
export function dot(r) {
  const d = el('span', 'dot ' + stage(r))
  d.title = label(r)
  return d
}
export function color(n) {
  return n >= 90 ? '#e45246' : n >= 75 ? '#e79431' : '#8273e8'
}
let timeout
export function toast(s) {
  $('#toast').textContent = s
  $('#toast').hidden = false
  clearTimeout(timeout)
  timeout = setTimeout(() => ($('#toast').hidden = true), 3200)
}
const dialog = $('dialog')
export function modal(title, content, ok, fn, danger = false) {
  const form = el('form')
  form.append(el('h2', '', title), ...content)
  const line = el('div', 'dialogFoot')
  const cancel = btn('取消', '', () => dialog.close())
  cancel.type = 'button'
  const submit = btn(ok, '', null, danger ? 'danger' : 'primary')
  line.append(cancel, submit)
  form.append(line)
  form.onsubmit = async (e) => {
    e.preventDefault()
    submit.disabled = true
    cancel.disabled = true
    try {
      await fn()
      if (dialog.contains(form)) dialog.close()
    } catch {
      toast('未确认结果，请刷新核对后再操作。')
      if (dialog.contains(form)) dialog.close()
    }
  }
  dialog.replaceChildren(form)
  dialog.showModal()
}
export function menu(anchor, items) {
  const box = $('#menu')
  box.replaceChildren(
    ...items.filter(Boolean).map(([name, i, fn, cls]) =>
      btn(
        name,
        i,
        () => {
          box.hidden = true
          fn()
        },
        cls,
      ),
    ),
  )
  box.hidden = false
  const b = anchor.getBoundingClientRect()
  box.style.left = Math.max(8, Math.min(innerWidth - box.offsetWidth - 8, b.left)) + 'px'
  box.style.top =
    Math.max(
      8,
      b.bottom + box.offsetHeight + 10 > innerHeight ? b.top - box.offsetHeight - 5 : b.bottom + 5,
    ) + 'px'
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#menu')) $('#menu').hidden = true
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#menu').hidden = true
})
const pages = {
  agents: ['全部 Agent', 'bot'],
  inbox: ['我的待办', 'inbox'],
  events: ['事件流', 'activity'],
  done: ['已处理', 'circle-check'],
}
const collapsed = new Set()
function age(ts) {
  const m = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  return m < 1
    ? '刚刚'
    : m < 60
      ? m + ' 分钟前'
      : m < 1440
        ? Math.floor(m / 60) + ' 小时前'
        : Math.floor(m / 1440) + ' 天前'
}
function field(hint, max = 48) {
  const x = el('input')
  x.placeholder = hint
  x.maxLength = max
  return x
}
export function board({ open, leave, settings, updated }) {
  let rows = [],
    details = {},
    data = { tasks: [], events: [] },
    page = 'agents',
    active,
    connected = false,
    pending,
    loading = false,
    rev = 0,
    lastBoardSig = '',
    lastSideSig = '',
    lastRelatedSig = '',
    lastActiveSig = ''
  function display(row) {
    return { ...row, ...details[row.id] }
  }
  const matching = () =>
    rows
      .map(display)
      .filter((r) => (r.name + ' ' + meta(r)).toLowerCase().includes($('#query').value.trim().toLowerCase()))
  function navigate(k) {
    if (active && leave() === false) return
    page = k
    $('#query').value = ''
    $('.search').hidden = true
    $('.scroll').scrollTop = 0
    render(true)
  }
  function usage(r, small) {
    const n = r.usage,
      line = el('span', small ? 'meter mini' : 'meter')
    const track = el('i'),
      fill = el('i')
    fill.style.width = (n || 0) + '%'
    fill.style.background = color(n)
    track.append(fill)
    if (small) line.append(track)
    else line.append('上下文', track, el('strong', '', n == null ? '—' : n + '%'))
    return line
  }
  function agent(r, side = false) {
    const b = btn('', '', () => open(r), side ? 'session' : 'agent ' + stage(r))
    b.setAttribute('aria-current', String(active === r.id))
    b.title = r.name + ' · ' + meta(r) + ' · ' + label(r)
    const text = el('div', 'identity')
    text.append(
      el('strong', '', r.name),
      el(
        'small',
        '',
        side
          ? [r.app, r.ref, r.tab && (/^\d+$/.test(r.tab) ? '标签页 ' + r.tab : r.tab)]
              .filter(Boolean)
              .join(' · ')
          : meta(r),
      ),
    )
    if (side) text.append(usage(r, true))
    b.append(mark(r), text)
    if (side) {
      const wrap = el('div', 'sideitem')
      const more = btn('', 'ellipsis', (e) => manage(e.currentTarget, r), 'sideMore')
      more.setAttribute('aria-label', '管理 ' + r.name)
      b.append(dot(r))
      wrap.append(b, more)
      return wrap
    }
    const state = el('div', 'status', label(r))
    if (r.changed && stage(r) !== 'idle') state.append(el('small', '', age(r.changed)))
    b.append(usage(r, false), state, icon('chevron-right'))
    return b
  }
  function entry(item) {
    const r = rows.find((x) => x.id === item.id)
    const line = el('div', 'entry')
    const text = btn(
      item.title || item.name,
      '',
      () => {
        if (r) open(display(r))
      },
      'identity',
    )
    const detail = item.title
      ? r
        ? display(r).name
        : ''
      : [
          item.app,
          { blocked: '等我介入', error: '异常', done: '本轮完成', working: '开始工作', idle: '空闲' }[
            item.state
          ],
        ].join(' · ')
    text.append(el('small', '', [detail, age(item.at)].filter(Boolean).join(' · ')))
    line.append(text)
    if (item.title)
      line.append(
        btn(
          item.done ? '恢复' : '完成',
          item.done ? 'rotate-ccw' : 'check',
          async () => {
            try {
              data = await action('finish', { key: item.key, done: !item.done })
              render(true)
            } catch {
              toast('未能更新待办')
            }
          },
          'finish',
        ),
      )
    return line
  }
  function render(force = false) {
    const visible = matching(),
      todo = data.tasks.filter((t) => !t.done),
      attention = rows.filter((r) => stage(r) === 'attention'),
      unread = rows.filter((r) => stage(r) === 'unread'),
      queryVal = $('#query').value,
      minuteBucket = Math.floor(Date.now() / 60000)

    const sideSig = JSON.stringify([
      active,
      page,
      unread.length,
      attention.length,
      todo.length,
      rows.length,
      visible.map((r) => [r.id, r.name, r.app, r.ref, r.tab, r.state, r.kind, r.turn, r.seen, r.usage]),
    ])
    if (force || sideSig !== lastSideSig) {
      lastSideSig = sideSig
      for (const nav of [$('#pages'), $('#bottom')]) {
        nav.replaceChildren(
          ...Object.entries(pages).map(([k, [name, i]]) => {
            const b = btn(name, i, () => navigate(k), !active && k === page ? 'selected' : '')
            b.dataset.page = k
            const n =
              k === 'agents'
                ? unread.length + attention.length
                : k === 'inbox'
                  ? todo.length + attention.length
                  : 0
            if (n) b.append(el('span', 'badge', '' + n))
            return b
          }),
        )
      }
      $('#count').replaceChildren('我的 Agent', el('span', '', rows.length))
      $('#sessions').replaceChildren(...visible.map((r) => agent(r, true)))
    }

    const boardSig = JSON.stringify([
      page,
      connected,
      queryVal,
      minuteBucket,
      [...collapsed].sort(),
      visible,
      page === 'events' ? data.events : data.tasks,
    ])
    if (force || (!active && boardSig !== lastBoardSig)) {
      lastBoardSig = boardSig
      const main = $('#groups')
      main.replaceChildren()
      $('#crumb').textContent = $('h1').textContent = pages[page][0]
      $('#connection').hidden = page !== 'agents'
      const remote = rows.filter((r) => r.remote).length
      $('#connection').replaceChildren(
        el('span', 'dot ' + (connected ? 'working' : '')),
        connected ? 'Herdr 已连接' : '正在连接 Herdr…',
        el('span', '', connected ? '本机 ' + (rows.length - remote) + ' · 远端 ' + remote : ''),
      )
      $('#create').hidden = !['agents', 'inbox'].includes(page)
      $('#create').lastChild.textContent = page === 'agents' ? '新建会话' : '新建待办'
      let count = 0
      for (const [k, v] of Object.entries(stages)) {
        if (page !== 'agents' && !(page === 'inbox' && k === 'attention')) continue
        const group = visible
          .filter((r) => stage(r) === k)
          .sort((a, b) => (k === 'idle' ? 0 : b.changed - a.changed))
        if (!group.length) continue
        count += group.length
        const head = btn(
          '',
          '',
          () => {
            if (collapsed.has(k)) collapsed.delete(k)
            else collapsed.add(k)
            render(true)
          },
          'group',
        )
        head.append(
          icon(collapsed.has(k) ? 'chevron-right' : 'chevron-down'),
          el('span', 'dot ' + k),
          v,
          el('span', 'badge', group.length),
        )
        main.append(head)
        if (!collapsed.has(k)) {
          const list = el('div', 'list ' + k)
          list.append(...group.map((r) => agent(r)))
          main.append(list)
        }
      }
      if (page !== 'agents') {
        const items = (
          page === 'events' ? data.events : page === 'done' ? data.tasks.filter((t) => t.done) : todo
        ).filter((t) => (t.title || t.name).toLowerCase().includes(queryVal.toLowerCase()))
        count += items.length
        if (items.length) {
          const list = el('div', 'list entries')
          list.append(...items.map(entry))
          main.append(list)
        }
      }
      $('#total').textContent = count
      if (!count)
        main.append(
          el(
            'p',
            'muted',
            connected ? '暂无' + (page === 'agents' ? '匹配的会话' : pages[page][0]) : '正在连接…',
          ),
        )
    }

    if (active) {
      const related = todo.filter((t) => t.id === active)
      const relatedSig = JSON.stringify([active, minuteBucket, related])
      if (force || relatedSig !== lastRelatedSig) {
        lastRelatedSig = relatedSig
        const wrap = $('#related')
        if (related.length) {
          const d = el('details')
          d.open = !!wrap.querySelector('details')?.open
          d.append(el('summary', '', '关联待办 · ' + related.length), ...related.map(entry))
          wrap.replaceChildren(d)
        } else wrap.replaceChildren()
      }
      const r = rows.find((r) => r.id === active)
      if (r) {
        const merged = display(r)
        const activeSig = JSON.stringify(merged)
        if (force || activeSig !== lastActiveSig) {
          lastActiveSig = activeSig
          updated(merged)
        }
      }
    } else {
      lastActiveSig = ''
      lastRelatedSig = ''
    }
  }
  async function reload() {
    if (loading) return
    loading = true
    try {
      const [info, store] = await Promise.all([action('overview'), action('board')])
      details = info
      data = store
      render()
    } catch {
      if (!connected) toast('正在重新连接')
    } finally {
      loading = false
    }
  }
  function todo(id) {
    const x = field('接下来要跟进什么？', 200)
    x.required = true
    modal('记为待办', [x], '保存', async () => {
      data = await action('todo', { title: x.value, id })
      render(true)
      toast('已记为待办')
    })
  }
  async function edit(op, r) {
    try {
      const { ticket, choices } = await action(op, { id: r?.id })
      const name = field('会话名称（选填）')
      if (op === 'new') {
        const select = el('select')
        for (const v of choices) select.add(new Option(v.label, v.key))
        const apps = el('div', 'apps')
        let app
        for (const a of PROVIDER_LIST) {
          const b = btn(a, '', () => {
            app = a
            for (const c of apps.children) c.classList.toggle('chosen', c === b)
          })
          b.type = 'button'
          b.prepend(mark({ app: a }))
          apps.append(b)
        }
        apps.firstChild.click()
        modal(
          '新建会话',
          [
            el('small', '', '工作区'),
            select,
            apps,
            name,
            el('small', '', '在 Herdr 中新开标签页，保留电脑当前窗口。'),
          ],
          '创建会话',
          async () => {
            const result = await action(op, { id: select.value, ticket, app, name: name.value })
            pending = result.ref
            const r = rows.find((t) => t.target === pending)
            if (r) {
              pending = null
              open(display(r))
            } else {
              toast('已创建，正在等待 Agent 启动')
              setTimeout(() => {
                if (pending === result.ref) pending = null
              }, 15000)
            }
          },
        )
      } else if (op === 'rename') {
        name.value = r.name
        name.required = true
        modal('重命名会话', [name], '保存', async () => {
          await action(op, { id: r.id, ticket, name: name.value })
          setTimeout(reload, 450)
        })
      } else {
        const last = choices[0].last
        modal(
          '删除会话',
          [
            el('p', '', r.name + ' · ' + meta(r)),
            el('p', '', '这会关闭 Herdr 窗口并结束其中的进程。' + (last ? '这是工作区最后一个窗口。' : '')),
          ],
          '确认删除',
          async () => {
            await action(op, { id: r.id, ticket, confirm: last ? 'space' : 'pane' })
          },
          true,
        )
      }
    } catch {
      toast('无法核对工作区，请确认 Herdr 桌面端在线。')
    }
  }
  function manage(anchor, r) {
    menu(anchor, [
      ['重命名', 'pencil', () => edit('rename', r)],
      ['删除会话', 'trash-2', () => edit('delete', r), 'red'],
    ])
  }
  $('#query').oninput = () => render(true)
  $('#search').onclick = () => {
    $('.search').hidden = !$('.search').hidden
    $('#query').value = ''
    render(true)
    $('#query').focus()
    $('.scroll').scrollTop = 0
  }
  $('#reload').onclick = reload
  $('#create').onclick = () => (page === 'agents' ? edit('new') : todo())
  $('.collapse').onclick = () => document.body.classList.toggle('collapsed')
  for (const b of document.querySelectorAll('.settings')) b.onclick = settings
  setInterval(() => {
    if (!document.hidden) reload()
  }, 12000)
  render(true)
  return {
    reload,
    todo,
    manage,
    select(id) {
      active = id
      $('#board').hidden = !!id
      $('#detail').hidden = !id
      render(true)
    },
    update(list) {
      connected = !!list
      if (list) rows = list
      if (active && !rows.some((r) => r.id === active)) leave(true)
      if (pending && rows.some((t) => t.target === pending)) {
        const r = rows.find((t) => t.target === pending)
        pending = null
        open(display(r))
      }
      render()
      if (list) {
        clearTimeout(rev)
        rev = setTimeout(reload, 100)
      }
    },
  }
}
