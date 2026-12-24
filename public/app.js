import { meter } from './context.js'
import { openSession, forgetSession } from './session.js'
import { herdrHelp, organizeSessions } from './dashboard.js'
import { newNotices } from './notices.js'
import paths from './icons.js'
const $ = (s) => document.querySelector(s)
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const icon = (name, size = 18) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ''}</svg>`
const button = (act, title, img = '', cls = '', id = '', body = '') =>
  `<button type="button" class="${cls}" data-do="${act}" data-id="${esc(id)}" title="${esc(title)}" aria-label="${esc(title)}">${img ? icon(img) : ''}${body}</button>`
const textBtn = (act, title, img = '', cls = 'btn', id = '') => button(act, title, img, cls, id, esc(title))
const pages = {
  agents: ['bot', '全部 Agent'],
  inbox: ['inbox', '我的待办'],
  events: ['activity', '事件流'],
  done: ['circle-check-big', '已处理'],
}
const stages = {
  attention: '等我介入',
  unread: '未读',
  working: '正在工作',
  quota: '额度受限',
  idle: '空闲',
  offline: '已断开',
}
const groups = {
  mine: ['circle-alert', '等我处理'],
  review: ['circle-dashed', '待核对'],
  waiting: ['hourglass', '等待中'],
  later: ['clock-3', '已暂缓'],
  done: ['circle-check-big', '已处理'],
}
const kinds = {
  question: '待回答',
  approval: '需要决策',
  manual: '手动待办',
  review: '待核对',
  waiting: '等待中',
}
const isHerdr = (a) => a?.id.startsWith('herdr:')
const address = (a, compact = false) => {
  if (!isHerdr(a)) return ''
  const tab = a.tab && (/^\d+$/.test(a.tab) ? '标签页 ' + a.tab : a.tab)
  const pane = a.pane.slice(6)
  return [compact ? pane.split(' · ').at(-1) : pane, tab, !compact && a.workspace].filter(Boolean).join(' · ')
}
const statusLabel = (a) => {
  if (!isHerdr(a)) return status[a.status]
  if (a.pendingQuestion) return '待回答'
  if (a.status === 'working') return stages.working
  if (['idle', 'done'].includes(a.status))
    return dashboard.byId.get(a.id)?.review ? stages.unread : stages.idle
  return { blocked: '需要确认', error: '执行异常' }[a.status] || status[a.status]
}
const status = {
  quota: '额度受限',
  update: '有新版本',
  unknown: '状态未知',
  done: '本轮结束',
  error: '异常',
  working: '执行中',
  idle: '已停止',
  blocked: '受阻',
  waiting: '等回复',
  offline: '已断开',
}
const labels = {
  answer: '回复',
  note: '会话输出',
  start: '开始执行',
  stop: '停止',
  attached: '连接',
  detach: '断开',
  removed: '删除会话',
  question: '提问',
  approval: '决策请求',
  waiting: '等待',
  done: '已完成',
  snooze: '已暂缓',
  wake: '到期',
  take: '接管',
  release: '归还',
  reopen: '恢复',
  create: '新建',
  edit: '修改',
  promote: '转为待办',
  extract: '问题提取',
  modelError: '模型异常',
  stale: '过期事件',
  sent: '提交回复',
}
const space = { demo: '演示空间', local: '本地空间', dsh: 'DSH 空间', control: '独立控制台' }
const navCount = () => dashboard.inbox.length
const agent = (id) => state.agents.find((a) => a.id === id)
const task = (id) => state.tasks.find((t) => t.id === id)
const group = (t) =>
  t.status !== 'open' ? t.status : ['review', 'waiting'].includes(t.kind) ? t.kind : 'mine'
const tasks = (g) => (g === 'done' ? state.tasks : dashboard.inbox).filter((t) => group(t) === g)
const overdue = (t) =>
  t.blocked && t.status === 'open' && Date.now() - t.created >= state.settings.threshold * 60000
const fmt = (ts, day = false) =>
  new Date(ts).toLocaleString('zh-CN', {
    ...(day ? { month: 'numeric', day: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const age = (ts) => {
  const m = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  return m < 1
    ? '刚刚'
    : m < 60
      ? m + ' 分钟'
      : m < 1440
        ? Math.floor(m / 60) + ' 小时'
        : Math.floor(m / 1440) + ' 天'
}
const tag = (text, cls = 'gray', img = '') =>
  `<span class="tag ${cls}">${img ? icon(img, 13) : ''}${esc(text)}</span>`
const count = (n) => `<small class="count">${n}</small>`
const dialog = $('#dialog')
let state,
  dashboard,
  page = new URLSearchParams(location.search).get('view'),
  filter = 'all',
  sort = 'smart',
  collapsed = new Set(),
  view = null,
  activeSession = null,
  query = '',
  busy = false,
  launching = false,
  undo,
  timer,
  stamp = 0,
  refreshKey = '',
  lastFocus
const initials = { Codex: 'codex', 'Claude Code': 'claude', Antigravity: 'agy', DeepSeek: 'ds', DSH: 'ds' }
function logo(a, size = '') {
  const type = initials[a?.name?.split(' · ')[0]] || 'plain'
  const marks = {
    codex:
      '<path fill="currentColor" d="M12 1.2c2.3 0 4.3 1.1 5.6 3.1a6.5 6.5 0 0 1 4.9 7.9 6.6 6.6 0 0 1-5 8 6.7 6.7 0 0 1-11-.6 6.6 6.6 0 0 1-4.9-7.9 6.6 6.6 0 0 1 5-8A6.6 6.6 0 0 1 12 1.2Z"/><path d="m6.8 9.5 3 2.5-3 2.5m5.6.1h4.8" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    claude: Array.from(
      { length: 12 },
      (_, i) =>
        `<path d="M12 12 11 1.2l2.4.2Z" transform="rotate(${i * 30} 12 12)" stroke="currentColor" stroke-width=".9" stroke-linejoin="round" fill="currentColor"/>`,
    ).join(''),
    agy: '<path d="M1 19C7 18 7 4 12 4s5 13 11 15c-6 1-9-6-11-6s-5 7-11 6" fill="#407df1"/><path d="M12 4c5 0 5 13 11 15-5 1-8-3-10-6L9 7q1-3 3-3" fill="#ec6065"/><path d="M1 19c4-1 6-6 7-10l3 4c-3 1-5 7-10 6" fill="#2db17a"/>',
    ds: '<path fill="#4978ed" d="M2 8q5-5 11 1l3 3q2-2 2-5c1-3 3-4 5-4l-1 4 2 1-4 2q-1 8-7 10C6 21 0 16 2 8"/><path fill="white" d="M3 11c4 0 5 7 12 7-6 2-11-1-12-7"/><circle cx="8" cy="10" r="1" fill="white"/>',
  }
  return `<span aria-hidden="true" class="agentLogo ${type} ${size}">${marks[type] ? '<svg viewBox="0 0 24 24">' + marks[type] + '</svg>' : icon(a ? 'bot' : 'clipboard-list', 19)}</span>`
}
function unreadTotal() {
  if (page !== 'agents' || !state.herdr?.connected) return ''
  const n = dashboard.unreadCount
  if (!n) return '<span class="unread-total">未读 0</span>'
  return button(
    'unread',
    '跳到未读会话，共 ' + n + ' 个',
    '',
    'unread-total',
    '',
    '未读 ' + n + icon('arrow-down', 13),
  )
}
function nav(bottom = false) {
  const badge = dashboard.unreadCount
    ? `<small class="unread-badge" title="${dashboard.unreadCount} 个未读会话">${dashboard.unreadCount}</small>`
    : ''
  return Object.entries(pages)
    .map(([p, [i, v]]) =>
      button(
        'page',
        v,
        i,
        !activeSession && page === p ? 'active' : '',
        p,
        `<span>${v}</span>${p === 'agents' ? badge : !bottom && p === 'inbox' ? count(navCount()) : ''}`,
      ),
    )
    .join('')
}
const dot = (a) => `<i class="dot ${dashboard.byId.get(a.id)?.stage || a.status}"></i>`
// Keep polling independent of rendering, unread transitions and the composer.
const usage = new Map()
let readingUsage = false
function contextCell(a, side = false) {
  if (
    !state.canContext ||
    !isHerdr(a) ||
    a.status === 'offline' ||
    !['Codex', 'Antigravity', 'Claude Code'].includes(a.name)
  )
    return ''
  return `<span class="context-cell ${side ? 'side-context' : 'list-context'}" data-context="${esc(a.id)}">${meter(usage.get(a.id), side)}</span>`
}
function paintUsage(id, n) {
  if (usage.get(id) === n) return
  if (n == null) usage.delete(id)
  else usage.set(id, n)
  for (const el of document.querySelectorAll('.context-cell')) {
    if (el.dataset.context === id) el.innerHTML = meter(n, el.classList.contains('side-context'))
  }
}
async function refreshUsage() {
  if (readingUsage || document.hidden || !state?.canContext || !state.herdr?.connected) return
  const visibleList = page === 'agents' && !activeSession
  if (!visibleList && !$('#sidebar').clientWidth) return
  readingUsage = true
  try {
    const { usage: values } = await request('context', {})
    if (!state.canContext || !state.herdr?.connected) return
    for (const a of state.agents) {
      if (a.status !== 'offline' && a.id !== activeSession?.id) paintUsage(a.id, values[a.id])
    }
  } catch {
    for (const id of usage.keys()) if (id !== activeSession?.id) paintUsage(id, undefined)
  } finally {
    readingUsage = false
  }
}

function renderSidebar() {
  const agents = state.agents.filter((a) => a.status !== 'offline')
  $('#sidebar nav').innerHTML = nav()
  $('#agentCount').textContent = agents.length
  // Keep the scroll container mounted across polling and view changes.
  const menuId = trigger?.classList.contains('side-more') ? trigger.dataset.id : null
  $('.sideagents').innerHTML =
    agents
      .map((a) => {
        const more = manageButton(a, true)
        const link = button(
          'agent',
          a.name +
            ' · ' +
            a.project +
            (isHerdr(a) ? ' · ' + address(a) : '') +
            (a.pendingQuestion ? ' · 待回答' : ''),
          '',
          'agentlink',
          a.id,
          logo(a, 'mini') +
            `<span><b>${esc(a.project)}</b><small>${esc(a.name)}${isHerdr(a) ? ' · ' + esc(address(a, true)) : ''}</small></span>${contextCell(a, true)}${dot(a)}`,
        )
        return more ? '<div class="side-entry">' + link + more + '</div>' : link
      })
      .join('') || '<span class="muted side-note">暂无已连接会话</span>'
  if (activeSession) {
    const selected = Array.from($('.sideagents').querySelectorAll('.agentlink')).find(
      (el) => el.dataset.id === activeSession.id,
    )
    selected?.setAttribute('aria-current', 'page')
  }
  if (menuId) {
    const next = Array.from($('.sideagents').querySelectorAll('.side-more')).find(
      (el) => el.dataset.id === menuId,
    )
    if (!next) hideMenu()
    else {
      trigger = next
      trigger.setAttribute('aria-expanded', 'true')
      positionMenu()
    }
  }
  $('.sidefoot').innerHTML = textBtn('settings', '偏好设置', 'settings', 'navbtn')
}
// DSH's drawer puts a floating sidebar toggle above the panel. Share its
// reserved band only when both the host inset and the toggle width are known.
function fitDrawer() {
  const frame = window.frameElement
  const panel = frame?.closest('[data-global-panel]')
  if (!panel) return
  const sync = () => {
    const style = getComputedStyle(panel)
    const inset = style.getPropertyValue('--dsh-frame-leading-clearance').trim()
    const shared =
      innerWidth <= 680 &&
      panel.closest('[data-sidebar-drawer]') &&
      style.paddingTop === '48px' &&
      inset === '48px'
    frame.style.marginTop = shared ? '-48px' : ''
    document.body.classList.toggle('shared-header', !!shared)
  }
  sync()
  new ResizeObserver(sync).observe(panel)
}
function pageTitle() {
  const n =
    page === 'inbox'
      ? navCount()
      : page === 'agents'
        ? state.agents.filter((a) => a.status !== 'offline').length
        : page === 'events'
          ? state.eventCount
          : state.completedCount
  return pages[page][1] + count(n)
}
function header() {
  const unread = state.notices.some((n) => !n.seen)
  return `${button('sidebar', '收起或展开导航', 'panel-left', 'bare desktop')}
    <span class="crumb">工作台 ${icon('chevron-right', 14)} <b>${pages[page][1]}</b></span>
    ${button('space', space[state.mode], '', 'mobile mobilebrand', '', `<img src="logo.svg" alt=""><span>Shepherd</span><small>${space[state.mode]}</small>`)}
    <h1 class="phone-title">${pageTitle()}</h1>
    <div class="grow"></div>
    ${button('search', '搜索', 'search', 'searchbar', '', `<span>搜索待办、Agent...</span><kbd>⌘ K</kbd>`)}
    ${button('notices', '通知中心', state.settings.quietUntil > Date.now() ? 'bell-off' : 'bell', 'bare bell', '', unread ? '<i></i>' : '')}
    ${button('settings', '偏好设置', 'settings', 'bare mobile')}`
}
function summary() {
  const mine = tasks('mine'),
    blocked = mine.filter(overdue),
    first = blocked[0] || mine[0]
  const msg = first
    ? `有 <b>${mine.length}</b> 项等你处理${blocked.length ? '，<b>' + blocked.length + '</b> 项已阻塞超过 ' + state.settings.threshold + ' 分钟' : ''}。`
    : tasks('review').length
      ? `目前有 <b>${tasks('review').length}</b> 个会话需要核对。`
      : '目前没有等你处理的事项。'
  return `<section class="brief">
   <div class="brieftitle">${icon('sparkles', 18)}工作简报 <span>·</span><time>${fmt(Date.now())}</time></div>
   <p>${msg}</p>
   ${button('brief', '查看简报', '', 'briefmore', '', `查看简报 ${icon('arrow-right', 15)}`)}
  </section>`
}
function taskRow(t) {
  const a = agent(t.session),
    g = group(t),
    done = g === 'done'
  const badge = done
    ? tag(
        t.reason === '已回复本轮结果'
          ? '已回复'
          : t.reason === '已查看本轮结果'
            ? '已读'
            : t.reason?.startsWith('模型')
              ? '模型核对'
              : t.reason?.startsWith('已收到')
                ? '自动闭合'
                : '人工处理',
        'green',
      )
    : g === 'later'
      ? tag(fmt(t.until, true), 'purple', 'clock-3')
      : t.blocked
        ? tag('已阻塞', 'red', 'circle-alert')
        : t.priority
          ? tag('高优先级', 'red', 'flag')
          : t.kind === 'approval'
            ? tag('需决策', 'orange', 'shield-check')
            : t.count > 1
              ? tag(t.count + (t.kind === 'review' ? ' 次停止' : ' 次提醒'))
              : ''
  const meta = a
    ? `<span>${esc(a.name)}</span><i>·</i><span class="project">${esc(a.project)}</span>${a.status === 'offline' ? '<i>·</i>已断开' : isHerdr(a) ? '<i>·</i><span>' + esc(address(a)) + '</span>' : ''}`
    : '个人待办'
  return `<div class="row" data-do="detail" data-rev="${t.rev}" data-id="${t.id}" tabindex="0" role="button" aria-label="${esc(t.displayTitle || t.title)}">
    ${logo(a)}<div class="rowbody"><div class="rowtitle"><b>${esc(t.displayTitle || t.title)}</b>${badge}</div>
    <div class="meta">${meta}</div></div>
    <span class="age">${done ? fmt(t.updated, true) : g === 'later' ? '' : icon('clock-3', 14) + age(t.created)}</span>
    <div class="rowops">${button(done || g === 'later' ? 'reopen' : 'quick', done || g === 'later' ? '恢复待办' : '标记完成', done || g === 'later' ? 'rotate-ccw' : 'circle-check', 'bare taskop', t.id)}
    ${button('more', '更多操作', 'ellipsis', 'bare', t.id)}</div>
  </div>`
}
function empty(text, desc = '', extra = '') {
  return `<div class="empty">${icon('inbox', 30)}<b>${esc(text)}</b><span>${esc(desc)}</span>${extra}</div>`
}
function list() {
  const all =
    page === 'done' ? ['done'] : filter === 'all' ? ['mine', 'review', 'waiting', 'later'] : [filter]
  return (
    all
      .map((g) => {
        const rows = tasks(g)
        if (!rows.length) return ''
        if (g === 'done') rows.sort((a, b) => b.updated - a.updated)
        else if (g === 'later') rows.sort((a, b) => a.until - b.until)
        else if (sort === 'new') rows.sort((a, b) => b.created - a.created)
        else if (sort === 'old') rows.sort((a, b) => a.created - b.created)
        else rows.sort((a, b) => b.priority - a.priority || b.blocked - a.blocked || a.created - b.created)
        const [i, label] = groups[g]
        return `<section class="group ${g} ${collapsed.has(g) ? 'folded' : ''}">
       ${button('fold', label, 'chevron-down', 'grouptitle', g, icon(i, 17) + '<strong>' + label + '</strong>' + count(rows.length))}
       ${collapsed.has(g) ? '' : '<div class="rows">' + rows.map(taskRow).join('') + '</div>'}
    </section>`
      })
      .join('') ||
    empty(
      page === 'done' ? '还没有已处理的事项' : '这里暂时没有待办',
      filter === 'all' && page === 'inbox' ? '手动记下一件事，或从会话事件自动生成待办。' : '',
      state.mode === 'local' && page === 'inbox' ? '<a href="./demo/">体验演示空间 →</a>' : '',
    )
  )
}
function timeline(events) {
  return (
    events
      .map((e) => {
        const a = agent(e.session),
          t = task(e.task)
        return `<div class="event" ${t || a ? `data-do="${t ? 'detail' : 'agent'}" data-id="${esc(t?.id || a?.id)}" tabindex="0" role="button"` : ''}>
      <div>${tag(labels[e.type] || e.type, e.type === 'done' ? 'green' : e.type === 'stop' ? 'orange' : 'gray')}
      <span>${esc(a ? a.name + ' · ' + a.project : '个人待办')}</span><time>${fmt(e.ts, true)}</time></div>
      <p>${esc(e.text)}</p></div>`
      })
      .join('') || empty('暂无事件')
  )
}
function agentRow(a, overview = false) {
  const { related, review, stage } = dashboard.byId.get(a.id)
  const label = !isHerdr(a) && a.control === 'manual' ? '已接管' : statusLabel(a)
  const meta = [a.name, isHerdr(a) && address(a), related.length && related.length + ' 项待办']
    .filter(Boolean)
    .join(' · ')
  return button(
    'agent',
    a.project + ' · ' + meta + ' · ' + label,
    '',
    'agentcard',
    a.id,
    `${logo(a)}<span class="rowbody"><b>${esc(a.project)}</b><small>${esc(meta)}</small></span>
    ${overview === true ? contextCell(a) : ''}<span class="agent-info ${a.status === 'update' ? 'update' : stage}"><span class="status">${esc(label)}</span>
    ${review ? '<small>' + (age(review.updated) === '刚刚' ? '刚刚' : age(review.updated) + '前') + '</small>' : ''}
    ${stage === 'quota' && a.quotaReset > Date.now() ? '<small>约 ' + fmt(a.quotaReset) + ' 恢复</small>' : ''}</span>${icon('chevron-right', 16)}`,
  )
}
let installingCore = false
let installError = ''
function coreSetup() {
  const stage =
    {
      downloading: '正在下载 Herdr Core…',
      installing: '正在校验并安装 Herdr Core…',
      starting: '正在启动 Herdr Core…',
    }[state.coreInstall] || (installingCore ? '正在下载 Herdr Core…' : '')
  return `<section class="herdr-setup">
    <h2 role="status">${stage || '连接你的 Agent'}</h2>
    <p>${stage ? '完成后会自动连接，你可以先处理待办。' : '未检测到 Herdr。安装 Herdr Core 后，就能在这里查看和回复会话。'}</p>
    ${!stage && installError ? `<p role="alert">${esc(installError)}</p>` : ''}
    <div>
      ${stage ? '' : textBtn('install-core', '安装 Herdr Core', 'arrow-down', 'btn primary')}
      ${textBtn('page', '先用待办', 'inbox', 'btn', 'inbox')}
    </div>
  </section>`
}
function sessionList() {
  const entries = [...dashboard.byId.values()].filter((e) => !e.agent.removed)
  const groups = Object.entries(stages)
    .map(([key, label]) => {
      const rows = entries.filter((e) => e.stage === key)
      if (!rows.length) return ''
      if (key === 'unread') rows.sort((a, b) => b.review.updated - a.review.updated)
      const folded = key === 'offline' ? !collapsed.has(key) : collapsed.has(key)
      return `<section class="group session-group ${folded ? 'folded' : ''}" data-stage="${key}">
      <button class="grouptitle" data-do="fold" data-id="${key}" aria-expanded="${!folded}">${icon('chevron-down', 16)}<i class="dot ${key}"></i><strong>${label}</strong>${count(rows.length)}</button>
      ${folded ? '' : '<div class="agents">' + rows.map((e) => agentRow(e.agent, true)).join('') + '</div>'}
    </section>`
    })
    .join('')
  const h = state.herdr
  const help = h && herdrHelp(h)
  if (state.mode === 'control' && !h?.connected && (state.coreInstall || installingCore))
    return coreSetup() + groups
  if (help && (!h.connected || !entries.some((e) => e.stage !== 'offline'))) {
    return (
      `<section class="herdr-setup">
      <h2>${esc(help.title)}</h2>
      <p>${esc(help.message)}</p>
      ${h.connected && state.mode === 'control' ? '<p>只装了 Core？在主机的项目目录运行 <code>~/.local/bin/herdr-core run --bg codex</code> 即可启动 Codex。</p>' : ''}
      ${!h.connected ? '<p>连接恢复后会自动同步，待办可照常使用。</p>' : ''}
      <div>
        ${help.download ? `<a class="btn primary" href="${help.download}" target="_blank" rel="noopener noreferrer">下载 Herdr ${icon('arrow-up-right', 16)}</a>` : ''}
        ${textBtn('page', '先用待办', 'inbox', 'btn', 'inbox')}
        ${state.mode === 'local' ? '<a class="btn" href="./demo/">体验演示</a>' : ''}
      </div>
    </section>` + groups
    )
  }
  return (
    groups ||
    empty(
      '暂时没有连接的 Agent',
      state.mode === 'local'
        ? '需要同步会话时，在项目目录用 npm run start:herdr 启动只读看板。'
        : '导入新的事件后，会话将在这里出现。',
      state.mode === 'local' ? '<a href="./demo/">体验演示空间 →</a>' : '',
    )
  )
}
let archivePage = 0,
  eventPage = 0
function pager() {
  if (!['events', 'done'].includes(page)) return ''
  const current = page === 'events' ? eventPage : archivePage
  const pages = Math.ceil((page === 'events' ? state.eventCount : state.completedCount) / 100)
  if (pages <= 1) return ''
  return `<div class="pager">${current ? textBtn('prev', '上一页', 'chevron-left') : ''}<span>${current + 1} / ${pages}</span>${current < pages - 1 ? textBtn('next', '下一页', 'chevron-right') : ''}</div>`
}
function herdrStatus() {
  const h = state.herdr
  if (!h || !['agents', 'inbox'].includes(page)) return ''
  if (!h.connected && page === 'agents') return ''
  const title = h.connected ? 'Herdr 已连接' : herdrHelp(h).title
  const detail = !h.connected
    ? '查看说明'
    : h.source === 'desktop'
      ? '本机 ' + (h.count - h.remote) + ' · 远端 ' + h.remote
      : h.count + ' 个 Agent'
  const line = `<i class="dot ${h.connected ? 'working' : 'blocked'}"></i><b>${title}</b><span>${detail}</span>${state.herdrSessions ? '' : '<small>只读</small>'}`
  return page === 'agents'
    ? `<div class="herdr-link">${line}</div>`
    : button('page', title + '，查看全部 Agent', '', 'herdr-link', 'agents', line + icon('chevron-right', 14))
}
function titleActions() {
  if (page === 'inbox') return textBtn('create', '新建待办', 'plus', 'btn primary')
  if (page === 'agents' && state.herdr && !state.herdr.connected)
    return textBtn('retry-herdr', '重新检测', 'refresh-cw')
  if (page !== 'agents' || !state.canLaunch || !state.herdr?.connected)
    return textBtn('refresh', '刷新', 'refresh-cw')
  return (
    '<div class="session-buttons">' +
    button('refresh', '刷新', 'refresh-cw', 'bare') +
    (launching
      ? '<button class="btn primary" data-do="launch" disabled>' +
        icon('clock-3') +
        '<span>启动中</span></button>'
      : button('launch', '新建会话', 'plus', 'btn primary', '', '<span>新建会话</span>')) +
    '</div>'
  )
}
async function installDialog(current) {
  if (state.coreInstall !== 'ready' || installingCore) return
  panel('安装 Herdr Core？', '<p role="status">正在检查主机环境…</p>')
  try {
    const { ticket, version, target } = await request('herdr/install/prepare', {})
    if (view !== current) return
    current.ticket = ticket
    panel(
      '安装 Herdr Core？',
      `<p class="core-consent">将在<strong>运行牧羊人的电脑</strong>上下载并校验安装包，安装完成后自动启动后台服务。</p>
      <div class="hint core-info">
        <span>来源</span><b>releases.herdr.dev</b>
        <span>版本</span><b>${esc(version)} · ${esc(target.replace('macos-', 'macOS ').replace('linux-', 'Linux ').replace('aarch64', 'ARM64'))}</b>
        <span>位置</span><code>~/.local/bin/herdr-core</code>
      </div>
      <p class="muted core-note">仅授权本次安装和启动。无需桌面客户端。</p>`,
      cancel() + textBtn('confirm-core', '确认安装并启动', '', 'btn primary'),
    )
  } catch (e) {
    if (view === current) {
      dismiss()
      toast(e.message)
      void refresh(true)
    }
  }
}

async function installCore() {
  if (installingCore || view?.type !== 'install-core' || !view.ticket || !dialog.open) return
  const ticket = view.ticket
  dismiss()
  installingCore = true
  installError = ''
  let failure
  render()
  try {
    const result = await request('herdr/install', { ticket, confirm: true })
    toast(result.connected ? 'Herdr Core 已安装并连接' : 'Herdr Core 已安装，正在等待连接。')
  } catch (e) {
    failure = e.status ? e.message : '连接中断，请先重新检测安装状态。'
  } finally {
    installingCore = false
    await refresh(true)
    if (failure) {
      if (page === 'agents' && state.coreInstall === 'ready') installError = failure
      else toast(failure)
    }
    render()
  }
}

async function launchDialog(current) {
  panel('新建会话', '<p class="muted" role="status">正在读取 Herdr 工作区…</p>')
  try {
    const { spaces, ticket } = await request('workspaces', {})
    if (view !== current) return
    if (!spaces.length) return panel('新建会话', '<p>未找到在线工作区。请先在 Herdr 中打开一个工作区。</p>')
    current.ticket = ticket
    const options = spaces.map((s) => [s.id, s.name + ' · ' + s.host])
    const agentChoices = ['Codex', 'Antigravity', 'Claude Code']
      .map(
        (name, i) =>
          `<label class="agent-choice"><input type="radio" name="agent" value="${name}" ${i === 0 ? 'checked' : ''}>${logo({ name }, 'mini')}<span>${name}</span></label>`,
      )
      .join('')
    panel(
      '新建会话',
      `<form id="form" class="launch-form">
      <label>工作区<select name="space" required>${choose(options, spaces.find((s) => s.active)?.id)}</select></label>
      <fieldset><legend>Agent</legend><div class="agent-choices">${agentChoices}</div></fieldset>
      <label>会话名称 <span class="muted">选填</span><input name="name" maxlength="48" placeholder="留空时由 Herdr 自动命名" autocomplete="off"></label>
      <p class="muted" role="status">将在所选工作区新开标签页，保留电脑当前窗口。</p>
    </form>`,
      cancel() + submit('创建会话'),
    )
  } catch (e) {
    if (view === current)
      panel(
        '新建会话',
        '<p role="alert">' + esc(e.message) + '</p>',
        textBtn('launch', '重新加载', 'refresh-cw'),
      )
  }
}

async function startSession(current, values) {
  if (launching || !current.ticket) return
  const status = dialog.querySelector('[role=status]')
  if (/[\x00-\x1f\x7f-\x9f/\\]/.test(values.name) || values.name.trim().startsWith('~')) {
    status.textContent = '会话名称不能包含路径或换行。'
    return
  }
  launching = true
  render()
  for (const el of dialog.querySelectorAll('input,select,[type=submit]')) el.disabled = true
  dialog.querySelector('[type=submit]').textContent = '正在启动…'
  dialog.querySelector('.modalfoot [data-do=close]').textContent = '后台等待'
  status.textContent = '正在启动 ' + values.agent + '，关闭窗口不会中断创建。'
  try {
    const { session } = await request('launch', { ...values, ticket: current.ticket })
    await refresh(true)
    const created = agent(session)
    if (!created || created.status === 'offline') throw Error('未能同步新标签页，请刷新全部 Agent。')
    if (view !== current) return toast('已创建 ' + created.name + ' · ' + created.project)
    openView('agent', session)
  } catch (e) {
    const message =
      e.status && e.status !== 500
        ? e.message
        : '未能确认启动结果，请先查看全部 Agent 或 Herdr，避免重复创建。'
    if (view === current)
      panel('新建会话', '<p role="alert">' + esc(message) + '</p>', textBtn('close', '返回列表'))
    else toast(message)
    void refresh(true)
  } finally {
    launching = false
    render()
  }
}

const sessionMenu = $('#sessionMenu')
let trigger
const manageLabel = (a) => '会话操作 · ' + a.project + ' · ' + a.name + ' · ' + address(a)
function manageButton(a, side = false) {
  if (!state.canManage || !isHerdr(a) || a.status === 'offline') return ''
  const name = manageLabel(a)
  return `<button type="button" class="bare ${side ? 'side-more' : 'chat-more'}" data-do="manage" data-id="${esc(a.id)}" title="会话操作" aria-label="${esc(name)}" aria-haspopup="menu" aria-expanded="false" aria-controls="sessionMenu">${icon('ellipsis', 18)}</button>`
}
function hideMenu(focus = false) {
  if (!trigger) return
  const prior = trigger
  trigger = null
  prior.setAttribute('aria-expanded', 'false')
  sessionMenu.hidden = true
  if (focus) prior.focus({ preventScroll: true })
}
function positionMenu() {
  if (!trigger) return
  const r = trigger.getBoundingClientRect()
  if (!r.width || r.bottom < 0 || r.top >= innerHeight) return hideMenu()
  const { offsetWidth: w, offsetHeight: h } = sessionMenu
  const left = trigger.classList.contains('side-more') ? r.left : r.right - w
  sessionMenu.style.left = Math.max(8, Math.min(innerWidth - w - 8, left)) + 'px'
  sessionMenu.style.top =
    Math.max(8, r.bottom + 6 + h > innerHeight - 8 ? r.top - h - 6 : r.bottom + 6) + 'px'
}
function showMenu(el) {
  if (el === trigger) return hideMenu(true)
  hideMenu()
  trigger = el
  el.setAttribute('aria-expanded', 'true')
  sessionMenu.innerHTML = [
    ['rename', 'pencil', '重命名'],
    ['delete', 'trash-2', '删除会话'],
  ]
    .map(
      ([op, img, label]) =>
        `<button role="menuitem" type="button" data-do="${op}" data-id="${esc(el.dataset.id)}">${icon(img, 16)}${label}</button>`,
    )
    .join('')
  sessionMenu.hidden = false
  positionMenu()
  sessionMenu.firstElementChild.focus({ preventScroll: true })
}
document.addEventListener(
  'pointerdown',
  (e) => {
    if (trigger && !sessionMenu.contains(e.target) && !trigger.contains(e.target)) hideMenu()
  },
  true,
)
document.addEventListener('focusin', (e) => {
  if (trigger && e.target !== trigger && !sessionMenu.contains(e.target)) hideMenu()
})
document.addEventListener(
  'keydown',
  (e) => {
    if (!trigger) return
    if (e.key === 'Tab') return hideMenu(true)
    if (!['Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.key === 'Escape') return hideMenu(true)
    const buttons = [...sessionMenu.children]
    const index = buttons.indexOf(document.activeElement)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : (index + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
    buttons[next].focus({ preventScroll: true })
  },
  true,
)
$('.sideagents').addEventListener('scroll', () => {
  if (trigger?.classList.contains('side-more')) hideMenu()
})
window.addEventListener('resize', positionMenu)
async function manageDialog(current) {
  const { type: op, id: session } = current
  const a = agent(session)
  if (!a || a.status === 'offline') return toast('会话已断开。')
  const rename = op === 'rename'
  const heading = rename ? '重命名会话' : '删除会话？'
  panel(heading, '<p class="muted" role="status">正在核对 Herdr 会话…</p>')
  try {
    const info = await request('session/prepare', { op, session })
    if (view !== current) return
    current.grant = info
    const workspace = info.workspace || a.workspace || a.project
    const name = info.name || workspace
    const target = `<div class="manage-target">${logo(a)}<div><b>${esc(name)}</b><small>${esc([a.name, address({ ...a, workspace: info.name ? workspace : undefined })].filter(Boolean).join(' · '))}</small></div></div>`
    if (rename) {
      panel(
        heading,
        `<form id="form">${target}<label>会话名称<input name="name" maxlength="48" autocomplete="off" autofocus value="${esc(name)}" placeholder="${esc(workspace)}"></label>
       <p class="muted" role="status">同步到对应的 Herdr 窗格。清空后恢复显示工作区名。</p></form>`,
        cancel() + submit('保存'),
      )
      dialog.querySelector('input').select()
    } else {
      const last = info.scope === 'space'
      panel(
        heading,
        `<form id="form">${target}
      ${info.status === 'working' ? '<p class="manage-warning">此会话正在工作，删除会中断当前任务。</p>' : ''}
      ${last ? '<p class="manage-warning">这是「' + esc(workspace) + '」的最后一个窗格，删除后会同时关闭该工作区。</p>' : ''}
      <p class="manage-copy">Herdr 会关闭此窗格，结束其中的进程及依赖它的子任务。未发送的草稿会丢失。项目文件、待办和事件记录会保留。</p></form>`,
        cancel() +
          '<button type="submit" form="form" class="btn destructive">' +
          (last ? '删除并关闭工作区' : '确认删除') +
          '</button>',
      )
      dialog.querySelector('.modalfoot [data-do=close]').focus()
    }
  } catch (e) {
    if (view === current)
      panel(heading, '<p role="alert">' + esc(e.message) + '</p>', textBtn('close', '返回'))
  }
}
async function submitManage(current, values) {
  if (busy || !current.grant) return
  const {
    id: session,
    type: op,
    grant: { ticket, scope },
  } = current
  const rename = op === 'rename'
  if (
    rename &&
    (/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069/\\]/.test(values.name) ||
      values.name.trim().startsWith('~'))
  ) {
    dialog.querySelector('[role=status]').textContent = '名称不能包含路径、控制字符或换行。'
    return
  }
  busy = true
  current.submitting = true
  for (const el of dialog.querySelectorAll('button,input')) el.disabled = true
  dialog.querySelector('[type=submit]').textContent = rename ? '正在保存…' : '正在删除…'
  try {
    await request('session/apply', {
      session,
      op,
      ticket,
      ...(rename ? { name: values.name.trim() } : { confirm: scope }),
    })
    if (view === current) dismiss()
    if (!rename) closeRemoved(session)
    await refresh(true)
    toast(rename ? '会话名称已更新' : '会话已删除')
  } catch (e) {
    const message = e.status && e.status !== 500 ? e.message : '未能确认操作结果，请先在 Herdr 核对。'
    if (view === current)
      panel(
        rename ? '重命名会话' : '删除会话',
        '<p role="alert">' + esc(message) + '</p>',
        textBtn('close', '返回'),
      )
    else toast(message)
    void refresh(true)
  } finally {
    busy = false
    current.submitting = false
  }
}
function closeRemoved(id) {
  if (activeSession?.id === id) {
    history.replaceState(null, '', location.pathname + '?view=' + page)
    leaveSession(true)
  }
  forgetSession(id)
}

function renderNavigation() {
  document.title = (agent(activeSession?.id)?.project || pages[page][1]) + ' · Shepherd'
  renderSidebar()
  $('#bottom').innerHTML = nav(true)
  $('#header').innerHTML = header()
}
function render() {
  if (!state) return
  renderNavigation()
  $('#content').innerHTML =
    `<div class="board-heading"><div class="topline"><h1>${pageTitle()}</h1>${unreadTotal()}
    ${titleActions()}</div>
    ${herdrStatus()}</div>
    ${
      page === 'inbox'
        ? summary() +
          `<div class="toolbar">
      <div class="tabs">${[
        ['all', '全部'],
        ['mine', '等我处理'],
        ['review', '待核对'],
        ['waiting', '等待中'],
        ['later', '已暂缓'],
      ]
        .filter(([key]) => !state.herdrSessions || key !== 'review' || tasks(key).length)
        .map(([key, title]) => button('filter', title, '', filter === key ? 'selected' : '', key, title))
        .join('')}</div>
      ${button('sort', '排序', 'arrow-up-down', 'bare sort', '', `<span>${{ smart: '智能排序', new: '最新优先', old: '最早优先' }[sort]}</span>`)}</div>`
        : ''
    }
    ${
      page === 'agents'
        ? sessionList()
        : page === 'events'
          ? '<div class="timeline">' + timeline(state.events) + '</div>'
          : list()
    }${pager()}`
}

function choose(options, current) {
  return options
    .map(
      ([id, title]) =>
        `<option value="${esc(id)}" ${String(id) === String(current) ? 'selected' : ''}>${esc(title)}</option>`,
    )
    .join('')
}
function panel(title, content, foot = '', drawer = false) {
  dialog.className = drawer ? 'drawer' : ''
  dialog.innerHTML = `<div class="modalhead"><h2 id="modalTitle">${title}</h2>${button('close', '关闭', 'x', 'bare')}</div>
    <div class="body">${content}</div>${foot ? '<div class="modalfoot">' + foot + '</div>' : ''}`
  if (!dialog.open) {
    lastFocus = document.activeElement
    dialog.showModal()
  }
  dialog.querySelector('[autofocus]')?.focus()
}
function dismiss() {
  if (!dialog.open) return
  view = null
  dialog.close()
  lastFocus?.focus({ preventScroll: true })
}
function options(items) {
  return items
    .map(([op, title, i, id, isActive]) =>
      button(op, title, i, 'option', id, esc(title) + (isActive ? icon('check', 16) : '')),
    )
    .join('')
}
const submit = (title) => `<button class="btn primary" type="submit" form="form">${title}</button>`
const cancel = () => textBtn('close', '取消')
function search() {
  const s = query.trim().toLowerCase()
  const rows = [...dashboard.inbox, ...tasks('done')].filter((t) =>
    [t.displayTitle || t.title, t.detail, agent(t.session)?.name, agent(t.session)?.project]
      .join(' ')
      .toLowerCase()
      .includes(s),
  )
  const agents = state.agents.filter(
    (a) => !a.removed && [a.name, a.project, a.workspace].join(' ').toLowerCase().includes(s),
  )
  $('#results').innerHTML =
    `<h3>待办 · ${rows.length}</h3>${rows.slice(0, 50).map(taskRow).join('')}<h3>Agent · ${agents.length}</h3>${agents.map(agentRow).join('')}`
}
// The board keeps its filters and scroll position while a conversation occupies
// the main pane. Dialogs (e.g. search or a related task) have a separate lifetime.
const sessionPage = $('#sessionPage')
function mountSession(a, tools, content, footer) {
  sessionPage.className = tools ? 'live-session' : 'event-session'
  sessionPage.innerHTML = `
    <header class="session-head">
      ${button('sidebar', '收起或展开导航', 'panel-left', 'bare desktop')}
      ${button('back', '返回列表', 'chevron-left', 'bare back')}
      <h1 class="chat-title" id="sessionTitle">${logo(a, 'mini')}<span><b>${esc(a.project)}</b><small>${esc([a.name, address(a)].filter(Boolean).join(' · '))}</small></span></h1>
      <span id="agentState">${dot(a)}${esc(statusLabel(a))}</span>
      <span class="grow"></span>
      ${tools}
      <div class="head-actions">${button('search', '搜索', 'search', 'bare')}${manageButton(a)}</div>
    </header>
    <div class="session-body body">${content}</div>
    ${footer ? '<div class="session-footer">' + footer + '</div>' : ''}`
}
function showSession(id, fromHistory = false) {
  const a = agent(id)
  if (dialog.open) dismiss()
  if ($('#toast').dataset.question === id) $('#toast').hidden = true
  if (!a || activeSession?.id === id) return
  hideMenu()
  const listTop = activeSession?.listTop ?? $('#main').scrollTop
  if (!fromHistory) {
    // One Back goes to the list even after switching between many agents.
    const method = activeSession ? 'replaceState' : 'pushState'
    history[method]({ shepherdSession: id, page }, '', location.pathname + '?view=' + page)
  }
  activeSession?.dispose?.()
  activeSession = { id, listTop }
  document.body.classList.add('in-session')
  $('#content').hidden = true
  sessionPage.hidden = false
  renderNavigation()
  $('#sidebar [aria-current=page]')?.scrollIntoView({ block: 'nearest' })
  mountAgent(a)
  $('#main').focus({ preventScroll: true })
}
function leaveSession(removed = false) {
  if (!activeSession) return
  const { listTop } = activeSession
  activeSession.dispose?.(removed)
  activeSession = null
  sessionPage.replaceChildren()
  sessionPage.hidden = true
  $('#content').hidden = false
  document.body.classList.remove('in-session')
  renderNavigation()
  $('#main').scrollTop = listTop
  void refreshUsage()
  $('#main').focus({ preventScroll: true })
}
function backToBoard() {
  if (!activeSession) return
  if (history.state?.shepherdSession === activeSession.id && history.length > 1) history.back()
  else leaveSession()
}
function restorePage() {
  if (!state) return
  hideMenu()
  if (dialog.open) dismiss()
  const id = history.state?.shepherdSession
  const target = history.state?.page || new URLSearchParams(location.search).get('view')
  if (page !== target && Object.hasOwn(pages, target)) {
    page = target
    filter = 'all'
    collapsed.clear()
    render()
  }
  if (id && agent(id) && !agent(id).removed) showSession(id, true)
  else leaveSession()
}
window.addEventListener('popstate', restorePage)
function mountAgent(a) {
  const id = a.id
  if (isHerdr(a) && state.herdrSessions && a.status !== 'offline') {
    Object.assign(
      activeSession,
      openSession({
        a,
        root: sessionPage,
        mount: (tools, body, footer) => mountSession(a, tools, body, footer),
        request,
        icon,
        esc,
        address,
        statusLabel,
        refreshBoard: () => refresh(true),
        updateContext: (n) => paintUsage(id, n),
        entry: () => dashboard.byId.get(id),
        taskRow,
      }),
    )
    return
  }
  const mode = state.mode
  activeSession.lease = a.lease
  const manual = a.control === 'manual',
    online = a.status !== 'offline'
  const msgs = state.events.filter(
    (e) =>
      e.session === id &&
      ['note', 'answer', 'question', 'approval', 'waiting', 'stop', 'start'].includes(e.type),
  )
  const connected = state.canReply && online && !isHerdr(a)
  const controls = connected
    ? textBtn(
        manual ? 'release' : 'take',
        manual ? '归还控制权' : '接管会话',
        manual ? 'undo-2' : 'hand',
        'btn',
        id,
      )
    : ''
  const reply =
    connected && manual
      ? `<form id="reply"><textarea name="reply" rows="3" required maxlength="4000" placeholder="${mode === 'demo' ? '模拟回复，不会发送给真实 Agent' : '回复到当前 DSH 会话'}"></textarea>
        <div>${controls}<button class="btn primary" type="submit">${icon('send', 15)}发送回复</button></div></form>`
      : controls
  mountSession(
    a,
    '',
    `<p class="muted">${isHerdr(a) ? 'Herdr 只读' : manual ? '人工接管' : '未接管'}</p>
        <p class="hint">${!online ? '原会话已断开，保留未结事项并禁止发送。' : isHerdr(a) ? '仅同步执行状态，未读取终端正文。请回到 Herdr 对应终端查看和回复。' : mode === 'demo' ? '演示会话，接管和回复仅在演示空间生效。' : !state.canReply ? '只读会话。当前未开启向 Agent 发送消息的权限。' : manual ? '人工接管中。归还前仅允许人工回复。' : '接管后可发送文字回复，其他会话不受影响。'}</p>
        <h3>关联待办</h3>${
          state.tasks
            .filter((t) => t.session === id && t.status !== 'done')
            .map(taskRow)
            .join('') || '<span class="muted">已全部处理</span>'
        }
        <h3>${isHerdr(a) ? '最近状态变化' : '最近对话与事件'}</h3><div id="conversation">${messages(msgs)}</div>`,
    reply,
  )
  function messages(msgs) {
    return `${msgs.map((e) => `<article class="message ${e.human ? 'human' : ''}"><small>${e.human ? '我' : e.type === 'answer' ? '程序输入' : esc(a.name)} · ${fmt(e.ts, true)}</small><p>${esc(e.text)}</p></article>`).join('') || '<small>等待下一条事件</small>'}`
  }
  const box = $('#conversation')
  request('conversation?session=' + encodeURIComponent(a.id))
    .then((items) => {
      if (box.isConnected)
        box.innerHTML = messages(
          items.filter((event, i) => !(event.type === 'stop' && items[i + 1]?.text === event.text)),
        )
    })
    .catch(() => {
      if (box.isConnected) box.prepend('较早的消息加载失败')
    })
}
function openView(type, id) {
  if (type === 'agent') return showSession(id)
  const t = task(id),
    a = agent(t?.session)
  view = { type, id, rev: t?.rev }
  const mode = state.mode
  switch (type) {
    case 'install-core':
      void installDialog(view)
      break
    case 'rename':
    case 'delete':
      void manageDialog(view)
      break
    case 'launch':
      void launchDialog(view)
      break
    case 'detail': {
      if (!t) return dismiss()
      const done = t.status === 'done'
      const info = a ? agentRow(a) : '<small class="muted">个人待办 · 未关联会话</small>'
      const history = state.events.filter((e) => e.task === t.id)
      panel(
        '待办详情',
        `<div class="tags">${tag(groups[group(t)][1], 'purple')}${kinds[t.kind] !== groups[group(t)][1] ? tag(kinds[t.kind]) : ''}${t.blocked ? tag('已阻塞', 'red') : ''}</div>
       <h2 class="subject">${esc(t.displayTitle || t.title)}</h2><div class="muted">${fmt(t.created, true)} 创建 · ${done ? '已处理' : '已等待 ' + age(t.created)}</div>
       ${t.detail ? `<p class="detail">${esc(t.detail)}</p>` : ''}
       ${t.kind === 'approval' ? '<p class="hint">标记完成仅记录处理结果，不会授权或执行任何操作。</p>' : ''}
       ${done ? `<p class="hint">闭合依据 · ${esc(t.reason)}</p>` : t.until ? `<p class="hint">将在 ${fmt(t.until, true)} 重新提醒</p>` : ''}
       <h3>来源</h3>${info}
       <div class="actions">${a ? textBtn('agent', '查看会话', 'messages-square', 'btn', a.id) : ''}
       ${done ? '' : textBtn('edit', '编辑', 'pencil', 'btn', id)}${t.kind === 'review' && !done ? textBtn('promote', '转为待办', 'plus', 'btn', id) : ''}</div>
       <h3>处理记录</h3><div id="history">${timeline(history)}</div>`,
        done
          ? textBtn('reopen', '恢复待办', 'undo-2', 'btn primary', id)
          : (t.status === 'later'
              ? textBtn('reopen', '提前恢复', 'rotate-ccw', 'btn', id)
              : textBtn('snooze', '暂缓', 'clock-3', 'btn', id)) +
              textBtn('done', '标记完成', 'check', 'btn primary', id),
        true,
      )
      const historyBox = $('#history')
      request('history?task=' + encodeURIComponent(id))
        .then((items) => {
          if (historyBox.isConnected) historyBox.innerHTML = timeline(items)
        })
        .catch(() => {
          if (historyBox.isConnected) historyBox.prepend('较早的记录加载失败')
        })
      break
    }
    case 'create':
    case 'edit':
    case 'promote': {
      const adding = type === 'create',
        promote = type === 'promote'
      panel(
        adding ? '新建待办' : promote ? '转为待办' : '编辑待办',
        `<form id="form">
       <label>待办标题<input name="title" maxlength="240" required autofocus placeholder="下一步需要做什么？" value="${esc(promote ? '' : t?.title)}"></label>
       ${adding ? `<label>关联会话<select name="session">${choose([['', '个人待办'], ...state.agents.map((a) => [a.id, a.name + ' · ' + a.project + ' · ' + a.id.slice(-5)])])}</select></label>` : ''}
       ${
         promote
           ? ''
           : `<label>补充说明<textarea name="detail" rows="4" maxlength="6000" placeholder="记录相关背景、依赖或恢复线索">${esc(t?.detail)}</textarea></label>
       <label class="checkbox"><input type="checkbox" name="priority" ${t?.priority ? 'checked' : ''}>优先处理</label>`
       }
       ${adding ? '<label class="checkbox"><input type="checkbox" name="waiting">正在等其他人或 Agent 回复</label>' : ''}
      </form>`,
        cancel() + submit(adding ? '创建待办' : '保存'),
      )
      break
    }
    case 'snooze': {
      const tomorrow = new Date()
      tomorrow.setDate(tomorrow.getDate() + 1)
      tomorrow.setHours(9, 0, 0, 0)
      panel(
        '暂缓待办',
        `<p class="muted">${esc(t.displayTitle || t.title)}</p>${options(
          [
            [15, '15 分钟后'],
            [60, '1 小时后'],
            [180, '3 小时后'],
            [0, '明天上午 9 点'],
          ].map(([m, s]) => ['later', s, 'clock-3', m ? Date.now() + m * 60000 : tomorrow.getTime()]),
        )}
        <form id="form"><label>自定义提醒时间<input name="when" type="datetime-local" required></label></form>`,
        cancel() + submit('确认暂缓'),
      )
      break
    }
    case 'more':
      panel(
        '更多操作',
        options([
          ['detail', '查看详情', 'file-text', id],
          ...(t.status === 'done'
            ? [['reopen', '恢复待办', 'undo-2', id]]
            : [
                ['edit', '编辑待办', 'pencil', id],
                [t.until ? 'reopen' : 'snooze', t.until ? '提前恢复' : '暂缓', 'clock-3', id],
                ...(t.kind === 'review' ? [['promote', '转为待办', 'plus', id]] : []),
                ['quick', '标记完成', 'check', id],
              ]),
        ]),
      )
      break
    case 'sort':
      panel(
        '排序方式',
        options(
          [
            ['smart', '智能排序'],
            ['new', '最新优先'],
            ['old', '最早优先'],
          ].map(([k, v]) => ['order', v, 'arrow-up-down', k, sort === k]),
        ),
      )
      break
    case 'devices':
      if (mode !== 'control') return dismiss()
      panel(
        '已配对设备',
        `<p>共 ${state.access.devices} 台设备已配对，本机登录有效至 ${fmt(state.access.expires, true)}。</p>
        <p class="hint">在启动牧羊人的电脑上用 <code>shepherd pair</code> 获取新码。源码目录中用 <code>./shepherd pair</code>，通过 npm 启动时用 <code>npm run pair</code>。</p>
        ${textBtn('logout', '退出当前设备', 'log-out', 'option')}
        ${textBtn('revoke', '退出所有设备', 'lock-keyhole', 'option')}`,
      )
      break
    case 'revoke':
      panel(
        '退出所有设备？',
        '<p>所有设备都需要重新配对，未使用的配对码也会失效。Herdr 中的任务会继续运行。</p>',
        cancel() + textBtn('logout', '确认退出', '', 'btn primary', 'all'),
      )
      break
    case 'space':
      if (mode === 'control') return openView('devices')
      panel(
        '工作空间',
        mode === 'dsh'
          ? '<p>当前使用 DSH 已登录的工作空间。</p>'
          : `<a href="/shepherd/" class="option">${icon('hard-drive')}本地空间 ${mode === 'local' ? icon('check') : ''}</a>
       <a href="/shepherd/demo/" class="option">${icon('layers')}演示空间 ${mode === 'demo' ? icon('check') : ''}</a>
       <p class="hint">两个空间的数据独立保存。演示空间的模拟操作不会发送给真实 Agent。</p>`,
      )
      break
    case 'settings': {
      const s = state.settings,
        quiet = s.quietUntil > Date.now()
      panel(
        '偏好设置',
        `<form id="form">
        <label>阻塞升级提醒<select name="threshold">${choose(
          [15, 30, 60, 120].map((n) => [n, n + ' 分钟后']),
          s.threshold,
        )}</select></label>
        <label>定时简报<select name="interval">${choose(
          [
            [0, '关闭'],
            [30, '每 30 分钟'],
            [60, '每小时'],
            [120, '每 2 小时'],
            [240, '每 4 小时'],
          ],
          s.interval,
        )}</select></label>
        <label>免打扰<select name="quiet">${choose([...(quiet ? [[-1, '保持至 ' + fmt(s.quietUntil, true)]] : []), [0, '关闭'], [60, '1 小时'], [240, '4 小时'], [480, '8 小时']], quiet ? -1 : 0)}</select></label>
        <label class="checkbox"><input type="checkbox" name="notifications" ${notifications() ? 'checked' : ''}>页面在线时显示浏览器通知</label>
        <p class="hint">待核对事项仅在看板展示。免打扰结束后，仍未处理的紧急事项会再次检查。</p>
        <p class="muted">模型辅助 · ${state.model ? '已配置' : '未开启，仅使用行为和事件规则'}<br>会话回复 · ${mode === 'demo' ? '模拟通道' : state.herdrSessions ? 'Herdr 自动接管，发送后归还' : state.canReply ? '已启用，需接管' : '只读'}</p>
      </form>
      ${mode === 'control' ? textBtn('devices', '已配对设备', 'shield-check', 'option') : mode === 'dsh' ? '' : textBtn('space', '切换工作空间', 'layers', 'option desktop')}`,
        cancel() + submit('保存设置'),
      )
      break
    }
    case 'search':
      query = ''
      panel(
        '搜索工作台',
        `<input name="search" autofocus placeholder="搜索待办、项目或 Agent"><div id="results"></div>`,
      )
      search()
      break
    case 'notices':
      panel(
        '通知中心',
        state.notices
          .map(
            (n) =>
              `<button class="notice ${n.seen ? '' : 'unread'}" data-do="${n.session ? 'agent' : task(n.task) ? 'detail' : 'brief'}" data-id="${esc(n.session || n.task)}"><b>${esc(n.title)}</b><small>${fmt(n.ts, true)}</small><p>${esc(n.body)}</p></button>`,
          )
          .join('') || empty('暂无新通知', '紧急提醒与定时简报将出现在这里。'),
        textBtn('read', '全部标为已读', 'check-check'),
        true,
      )
      break
    case 'brief': {
      const focus = tasks('mine').sort(
        (a, b) => Number(overdue(b)) - Number(overdue(a)) || b.priority - a.priority,
      )
      panel(
        '工作简报',
        `<div class="report"><b>${state.agents.filter((a) => a.status === 'working').length} 个 Agent 执行中 · ${focus.length} 项等我处理</b>
        <p>${focus.filter(overdue).length} 项阻塞超时，${tasks('waiting').length} 项等待外部回复，${tasks('later').length} 项已暂缓。</p></div>
        <h3>建议先处理</h3>${focus.map(taskRow).join('') || '<span class="muted">暂无需要处理的事项</span>'}
        <h3>需要核对的会话</h3>${tasks('review').map(taskRow).join('') || '<span class="muted">暂无待核对会话</span>'}
        <h3>接下来的提醒</h3>${
          tasks('later')
            .sort((a, b) => a.until - b.until)
            .map(taskRow)
            .join('') || '<span class="muted">暂无暂缓事项</span>'
        }`,
        textBtn('settings', '提醒设置', 'settings'),
        true,
      )
    }
  }
}
function toast(message, cb) {
  clearTimeout(timer)
  undo = cb
  const box = $('#toast')
  delete box.dataset.question
  box.hidden = false
  box.innerHTML = `<span>${esc(message)}</span>${cb ? textBtn('undo', '撤销', 'undo-2', '') : ''}`
  timer = setTimeout(() => (box.hidden = true), 4800)
}
const notifKey = () => location.pathname + 'notify'
const notifications = () =>
  localStorage.getItem(notifKey()) === 'yes' && window.Notification?.permission === 'granted'
async function request(endpoint, data) {
  const response = await fetch(
    'api/' + endpoint,
    data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Shepherd': '1' },
          body: JSON.stringify(data),
        }
      : {},
  )
  const value = await response.json().catch(() => null)
  if (!response.ok || !value) {
    if (response.status === 401 && (value?.pair || state?.mode === 'control')) leaveControl()
    const error = Error(value?.error || '请求失败')
    error.status = response.status
    throw error
  }
  return value
}
function leaveControl() {
  document.body.hidden = true
  location.replace('/shepherd/')
}
async function logout(all) {
  if (state.mode !== 'control') return
  busy = true
  try {
    await request('logout', { all })
    leaveControl()
  } catch (error) {
    toast(error.message)
  } finally {
    busy = false
  }
}
async function refresh(force = false) {
  const ticket = ++stamp
  try {
    const fresh = await request('state?archive=' + archivePage + '&events=' + eventPage)
    if (ticket !== stamp) return
    $('#offline').hidden = true
    const key = JSON.stringify(fresh) + Math.floor(Date.now() / 60000)
    if (refreshKey === key && !force) return void refreshUsage()
    const initial = !state
    const arrivals = newNotices(state?.notices, fresh.notices)
    state = fresh
    if (initial && state.mode === 'dsh') fitDrawer()
    dashboard = organizeSessions(state)
    for (const id of usage.keys())
      if (!state.canContext || !agent(id) || agent(id).status === 'offline') usage.delete(id)
    if (!Object.hasOwn(pages, page)) page = state.herdr || state.herdrSessions ? 'agents' : 'inbox'
    if (filter === 'review' && state.herdrSessions && !tasks('review').length) filter = 'all'
    archivePage = fresh.archivePage
    eventPage = fresh.eventPage
    refreshKey = key
    const box = $('#toast')
    if (box.dataset.question && !agent(box.dataset.question)?.pendingQuestion) box.hidden = true
    const question = arrivals.find(
      (n) => n.kind === 'question' && n.session && n.session !== activeSession?.id,
    )
    if (question && box.hidden && !dialog.open && state.settings.quietUntil <= Date.now()) {
      toast(question.body + ' · ' + question.title)
      box.dataset.question = question.session
      box.insertAdjacentHTML('beforeend', textBtn('agent', '查看问题', '', '', question.session))
    }
    if (arrivals.length && notifications() && state.settings.quietUntil < Date.now()) {
      for (const n of arrivals) {
        try {
          const notice = new Notification(n.title, {
            body: n.body,
            tag: 'shepherd-' + n.id,
            icon: 'logo.svg',
          })
          if (n.session)
            notice.onclick = () => {
              window.focus()
              if (agent(n.session)?.pendingQuestion) showSession(n.session)
              notice.close()
            }
        } catch {}
      }
    }
    render()
    if (activeSession?.refresh && agent(activeSession.id)?.removed) closeRemoved(activeSession.id)
    if (activeSession) {
      const action = sessionPage.querySelector('.chat-more')
      if (action) {
        action.hidden =
          !fresh.canManage || !agent(activeSession.id) || agent(activeSession.id).status === 'offline'
        if (action.hidden && trigger === action) hideMenu()
        else if (!action.hidden) action.setAttribute('aria-label', manageLabel(agent(activeSession.id)))
      }
    }
    if (initial && history.state?.shepherdSession) restorePage()
    else if (activeSession?.refresh) activeSession.refresh()
    else if (activeSession) {
      const input = sessionPage.querySelector('[name=reply]')
      const a = agent(activeSession.id)
      if (a && !(input && (input.value || input === document.activeElement))) {
        const y = sessionPage.querySelector('.body').scrollTop
        mountAgent(a)
        sessionPage.querySelector('.body').scrollTop = y
      }
    }
    void refreshUsage()
    if (!force && dialog.open && ['detail', 'notices', 'brief'].includes(view?.type)) {
      const y = dialog.querySelector('.body').scrollTop
      openView(view.type, view.id)
      dialog.querySelector('.body').scrollTop = y
    }
  } catch (e) {
    $('#offline').textContent = '连接失败，正在重试 · ' + e.message
    $('#offline').hidden = false
  }
}
async function change(data, msg, revisit) {
  if (busy) return
  const prior = task(data.id)
  busy = true
  try {
    await request('action', data)
    await refresh(true)
    if (revisit) {
      if (activeSession?.id === data.session && !activeSession.refresh && agent(data.session))
        mountAgent(agent(data.session))
    } else dismiss()
    const current = task(data.id)
    const restore =
      (data.op === 'done' || data.op === 'snooze') && current?.rev === data.rev + 1
        ? () =>
            change(
              {
                op: prior.until && prior.until > Date.now() ? 'snooze' : 'reopen',
                id: data.id,
                rev: current.rev,
                until: prior.until,
              },
              '已撤销',
            )
        : null
    toast(msg, restore)
  } catch (e) {
    let note = dialog.querySelector('.error')
    if (!dialog.open) toast(e.message)
    else {
      if (!note) {
        note = document.createElement('p')
        note.className = 'error'
        dialog.querySelector('.modalhead').after(note)
      }
      note.textContent = e.message
    }
  } finally {
    busy = false
  }
}
function click(el) {
  const { do: op, id } = el.dataset
  const t = task(id)
  switch (op) {
    case 'confirm-core':
      return void installCore()
    case 'logout':
      return void logout(id === 'all')
    case 'manage':
      return showMenu(el)
    case 'rename':
    case 'delete':
      hideMenu(true)
      return openView(op, id)
    case 'back':
      backToBoard()
      break
    case 'page':
      if (activeSession && page === id) return backToBoard()
      leaveSession()
      page = id
      history.replaceState(null, '', location.pathname + '?view=' + page)
      filter = 'all'
      collapsed.clear()
      render()
      $('#main').scrollTo(0, 0)
      void refreshUsage()
      if (archivePage || eventPage) {
        archivePage = 0
        eventPage = 0
        refresh(true)
      }
      break
    case 'prev':
    case 'next': {
      const delta = op === 'prev' ? -1 : 1
      if (page === 'events') eventPage = Math.max(0, eventPage + delta)
      else archivePage = Math.max(0, archivePage + delta)
      refresh(true).then(() => $('#main').scrollTo(0, 0))
      break
    }
    case 'sidebar':
      document.body.classList.toggle('compact')
      break
    case 'filter':
      filter = id
      collapsed.clear()
      render()
      break
    case 'unread': {
      if (collapsed.delete('unread')) render()
      const group = $('#main [data-stage="unread"]')
      group?.querySelector('.grouptitle').focus({ preventScroll: true })
      group?.scrollIntoView({ block: 'start' })
      break
    }
    case 'fold':
      if (collapsed.has(id)) collapsed.delete(id)
      else collapsed.add(id)
      render()
      break
    case 'order':
      sort = id
      dismiss()
      render()
      break
    case 'close':
      dismiss()
      break
    case 'retry-herdr':
      el.disabled = true
      void request('herdr/retry', {})
        .then((result) => {
          toast(result.connected ? 'Herdr 已连接' : herdrHelp(result).title)
          return refresh(true)
        })
        .catch((error) => toast(error.message))
        .finally(() => {
          el.disabled = false
        })
      break
    case 'refresh':
      refresh(true)
      break
    case 'undo':
      undo?.()
      break
    case 'read':
      change({ op }, '通知已读')
      break
    case 'release':
    case 'take':
      change(
        { op, session: id, lease: activeSession?.lease },
        op === 'take' ? '已接管会话' : '已归还控制权',
        true,
      )
      break
    case 'quick':
      if (t.kind === 'approval') {
        openView('detail', id)
        break
      }
    case 'done':
    case 'reopen':
      change(
        {
          op: op === 'quick' ? 'done' : op,
          id,
          rev: Number(el.closest('[data-rev]')?.dataset.rev ?? (view?.id === id ? view.rev : t.rev)),
        },
        op === 'reopen' ? '已恢复待办' : '已完成待办',
      )
      break
    case 'later':
      change({ op: 'snooze', id: view.id, rev: view.rev, until: Number(id) }, '已暂缓待办')
      break
    default:
      openView(op, id)
  }
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-do]')
  if (el && !busy) click(el)
  else if (e.target === dialog && !view?.submitting) {
    const r = dialog.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss()
  }
})
dialog.addEventListener('cancel', (e) => {
  if (view?.submitting) return e.preventDefault()
  view = null
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && activeSession && !dialog.open && !e.isComposing && !e.defaultPrevented) {
    e.preventDefault()
    return backToBoard()
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && state && !dialog.open) {
    e.preventDefault()
    openView('search')
  }
  if (e.target.matches('[role=button]') && ['Enter', ' '].includes(e.key)) {
    e.preventDefault()
    e.target.click()
  }
})
dialog.addEventListener('input', (e) => {
  if (e.target.name === 'search') {
    query = e.target.value
    search()
  }
})
sessionPage.addEventListener('submit', (e) => {
  e.preventDefault()
  if (e.target.id !== 'reply' || !activeSession) return
  const { id, lease } = activeSession
  change(
    { op: 'reply', session: id, lease, text: new FormData(e.target).get('reply') },
    state.mode === 'demo' ? '已模拟回复' : '已提交回复',
    true,
  )
})
dialog.addEventListener('submit', async (e) => {
  e.preventDefault()
  const { id, rev, type: op } = view
  const values = Object.fromEntries(new FormData(e.target))
  if (op === 'rename' || op === 'delete') return submitManage(view, values)
  if (op === 'launch') return startSession(view, values)
  if (op === 'settings') {
    const quiet = Number(values.quiet)
    const enabled =
      values.notifications && window.Notification && (await Notification.requestPermission()) === 'granted'
    localStorage.setItem(notifKey(), enabled ? 'yes' : 'no')
    return change(
      {
        op,
        settings: {
          threshold: +values.threshold,
          interval: +values.interval,
          quietUntil: quiet < 0 ? state.settings.quietUntil : quiet ? Date.now() + quiet * 60000 : 0,
        },
      },
      values.notifications && !enabled ? '已保存，浏览器通知权限不可用' : '设置已保存',
    )
  }
  if (op === 'snooze') return change({ op, id, rev, until: new Date(values.when).getTime() }, '已暂缓待办')
  if (op === 'create') {
    filter = 'all'
    collapsed.clear()
  }
  change({ op, id, rev, ...values }, op === 'create' ? '已创建待办' : '已更新待办')
})
refresh()
window.addEventListener('pagehide', () => {
  if (state?.mode === 'control') document.body.hidden = true
})
window.addEventListener('pageshow', (e) => {
  if (e.persisted && state?.mode === 'control') location.reload()
})
setInterval(() => {
  if (!busy && !launching) refresh()
}, 5000)
window.addEventListener('focus', () => {
  if (!busy && !launching) refresh()
})
