import { documentName, imageType } from './attachments.js'
import { composerTools, permissionLabel } from './composer-tools.js'
import { contextControl } from './context.js'
import { commandsFor, commandFor, effortLabel } from './commands.js'
import { paintChat } from './chat.js'

// Kept in this tab only. No message bodies, attachments or lease keys in storage.
const leases = new Map()
const drafts = new Map()
const pendingReplies = new Map()
export function forgetSession(id) {
  leases.delete(id)
  drafts.delete(id)
}
export function openSession({
  a,
  root,
  mount,
  request,
  icon,
  esc,
  address,
  statusLabel,
  refreshBoard,
  updateContext,
  entry,
  taskRow,
}) {
  const session = a.id,
    codex = a.name === 'Codex',
    agy = a.name === 'Antigravity',
    native = codex || agy,
    supported = native || a.name === 'Claude Code'
  const tool = (id, label, glyph, cls = 'chat-tool') =>
    `<button type="button" class="${cls}" id="${id}" title="${label}" aria-label="${label}">${icon(glyph, 17)}</button>`
  mount(
    `<div class="session-bar"><div class="switcher"><button id="showChat" aria-pressed="true">对话</button><button id="showRaw" aria-pressed="false">终端</button></div>
    <span id="syncText"></span><span class="grow"></span>
    ${tool('past', '查看历史', 'history')}${tool('latest', '返回实时', 'radio')}${tool('reload', '刷新会话', 'refresh-cw')}</div>`,
    `<div id="feed" tabindex="0" aria-label="会话消息">
    <div class="history-edge" id="historyEdge" hidden>
      <button id="older">${icon('arrow-up', 14)}<span>加载更早的消息</span></button>
      <span id="historyEnd" hidden></span>
    </div>
    <div id="chat"><p class="chat-empty">正在载入对话…</p></div>
    <pre id="screen" hidden aria-label="原始终端"></pre></div>
    ${tool('jump', '回到最新消息', 'arrow-down')}`,
    `<div class="composer">
    <div id="historyBar" hidden><span role="status"></span><button id="backLive">${icon('arrow-down', 15)}回到最新</button></div>
    <details class="linked" hidden><summary></summary><div id="relatedRows"></div></details>
    <div id="resultActions" hidden>
      <button id="seen" hidden>${icon('check', 15)}标为已读</button>
      <button id="remember">${icon('plus', 15)}记为待办</button>
    </div>
    <div id="followupEditor" hidden>
      <input name="followup" aria-label="待办标题" maxlength="240" placeholder="接下来要跟进什么？">
      <button id="cancelFollowup">取消</button><button id="saveFollowup">保存待办</button>
    </div>
    <div class="reply-note"><div class="reply-copy"><span id="feedback" role="status" hidden></span><span id="guidance"></span>
    <button id="reviewDetails" data-do="detail" hidden>查看提醒详情</button>
    <button id="accept" hidden>确认最新内容</button><button id="retake" hidden>重新接管</button>
    <button id="giveBack" hidden>归还控制权</button><button id="dismissMenu" hidden>关闭菜单</button></div>
    <button type="button" id="steer" hidden title="优先处理已排队的消息" aria-keyshortcuts="Meta+Enter Control+Enter" aria-describedby="guidance">${icon('zap', 14)}插队</button></div>
    <div id="plannedModel" hidden><span></span><button id="confirmModel" type="button">确认切换</button><button id="cancelModel" type="button">取消</button></div>
    <div id="compose">
    <section id="modelPicker" aria-label="模型选择" hidden></section>
    <div id="hints" role="listbox" aria-label="斜杠命令" hidden></div>
    <div id="attachments" hidden></div>
    <textarea name="reply" rows="1" aria-label="回复内容" placeholder="给 ${esc(a.name)} 发消息…" autocomplete="off" maxlength="4000" enterkeyhint="send" aria-controls="hints" aria-autocomplete="list"></textarea>
    <div class="session-actions">
    <input type="file" id="picker" hidden multiple>
    ${supported ? '<button type="button" id="moreButton" class="chat-tool" aria-label="添加附件或修改权限" title="添加附件或修改权限" aria-expanded="false" aria-controls="plusMenu">' + icon('plus', 21) + '</button><section id="plusMenu" aria-label="附件和权限" hidden></section>' : ''}
    ${native ? `<button type="button" id="modelButton" aria-label="切换模型" aria-expanded="false" aria-controls="modelPicker"><span>选择模型</span>${icon('chevron-down', 14)}</button>` : ''}
    <span class="grow"></span><small id="keyTip">Enter 发送 · Shift + Enter 换行</small>
    <button type="button" id="contextButton" hidden aria-expanded="false" aria-controls="contextDetails"></button>
    <div id="contextDetails" hidden>
      <section id="contextSummary"></section>
      <button type="button" id="compactContext" disabled aria-describedby="compactReason">${icon('minimize-2', 15)}压缩上下文</button>
      <small id="compactReason" hidden></small>
    </div>
    ${tool('sendReply', '发送回复', 'arrow-up', 'chat-send')}
    </div></div></div>`,
  )
  const $ = (id) => root.querySelector('#' + id)
  const renderContext = contextControl(root, native || a.name === 'Claude Code' ? a.name : 'Agent', () =>
    act('compact'),
  )
  const feed = $('feed'),
    chat = $('chat'),
    raw = $('screen'),
    draft = root.querySelector('[name=reply]'),
    send = $('sendReply'),
    steer = $('steer'),
    picker = $('picker'),
    hints = $('hints'),
    modelButton = $('modelButton'),
    models = $('modelPicker'),
    attachments = $('attachments')
  let snap,
    displayedReview,
    editing,
    saving = false,
    relatedKey = '',
    revision,
    history = false,
    historyError = '',
    terminal = false,
    liveView = false,
    stopped = false,
    updating = false,
    submitting = false,
    serial = 0,
    composing = false,
    loadingFiles = false,
    uploads = [],
    options = [],
    selection = 0,
    painted = '',
    preview,
    planned,
    menuToken,
    modelKey = '',
    modelName = '',
    effortModel = '',
    modelBusy = false,
    feedbackTimer
  const tools =
    supported &&
    composerTools({
      root,
      agent: a.name,
      icon,
      esc,
      chooseFile: () => picker.click(),
      change: changePermission,
      closeHints,
    })
  function note(text, error = false) {
    if (stopped) return
    clearTimeout(feedbackTimer)
    $('feedback').textContent = text
    $('feedback').hidden = !text
    $('feedback').classList.toggle('warning', error)
    if (text && !error)
      feedbackTimer = setTimeout(() => {
        if (!stopped) note('')
      }, 4000)
  }
  const wrongTarget = () => uploads.length > 0 && snap?.canAttach === false
  const hasContent = () => !!draft.value.trim() || uploads.length > 0
  function resize() {
    draft.style.height = 'auto'
    draft.style.height = Math.min(145, draft.scrollHeight) + 'px'
  }
  function updateReadingPosition() {
    const latest = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48
    const review = entry()?.review
    $('jump').hidden = latest || history
    $('seen').hidden =
      !latest ||
      !displayedReview ||
      displayedReview.id !== review?.id ||
      displayedReview.rev !== review.rev ||
      !snap?.complete ||
      !snap.text.trim() ||
      !['idle', 'done'].includes(snap.status)
  }
  const effortNames = {
    Low: '低',
    Medium: '中',
    High: '高',
    'Extra high': '超高',
    Persistent: '持续推理',
    'More reasoning…': '更多思考强度',
    Max: 'Max',
    Ultra: 'Ultra',
    Minimal: '最低',
    None: '关闭',
  }
  function renderModels(menu, locked) {
    if (!native) return
    const label =
      modelBusy && !menu
        ? '正在读取设置…'
        : snap?.resumeEffort
          ? '继续选择思考强度'
          : modelName || (snap?.status === 'working' ? '预选模型' : '选择模型')
    modelButton.firstElementChild.textContent = label
    modelButton.title = label === '选择模型' ? label : '切换模型 · ' + label
    modelButton.setAttribute('aria-expanded', String(!!menu))
    models.hidden = !menu
    const key = JSON.stringify(menu)
    if (modelKey !== key) {
      modelKey = key
      models.replaceChildren()
      if (menu?.kind !== 'advanced') effortModel = menu?.model || ''
      if (menu) {
        const effort = menu.kind !== 'model'
        const slider = agy && effort
        const title = menu.preview ? '预选下一轮模型' : effort ? '选择思考强度' : '选择模型'
        models.setAttribute('aria-label', title)
        const step = codex && !menu.preview ? `<span class="model-step">${effort ? 2 : 1} / 2</span>` : ''
        const scope = menu.preview
          ? '本机列表供预选，空闲后会与当前会话核对。'
          : codex
            ? [effortModel, '仅当前会话', menu.kind === 'advanced' && '消耗更多额度']
                .filter(Boolean)
                .join(' · ')
            : slider
              ? '同时更新 agy 后续会话的默认思考强度'
              : '同时设为 agy 后续会话的默认模型'
        const page = (action, text) =>
          `<button type="button" class="model-page" data-choice="${action}">${text}</button>`
        models.innerHTML = `<div class="model-head">${codex && effort ? '<button data-choice="back" aria-label="返回上一级">' + icon('chevron-left', 17) + '</button>' : ''}<b>${title}</b>${step}<span class="grow"></span><button data-choice="cancel" aria-label="${slider ? '取消选择思考强度' : '取消选择模型'}">${icon('x', 16)}</button></div>
        <p>${esc(scope)}</p>
        <div class="model-options">${menu.previous ? page('previous', '查看前面的模型') : ''}
        ${
          menu.items
            .map(
              ({ name, current }) => `<button class="model-option" type="button" data-choice="${esc(name)}">
         <span>${esc(slider ? effortLabel(name) : effort ? effortNames[name] || name : name)}</span>${current ? icon('check', 16) : name === 'More reasoning…' ? icon('chevron-right', 15) : ''}</button>`,
            )
            .join('') ||
          (menu.loading ? '<p>正在读取模型…</p>' : '<p>暂时无法读取列表，空闲后可查看原生菜单。</p>')
        }
        ${menu.more ? page('next', '更多模型…') : ''}</div>`
      }
    }
    for (const button of models.querySelectorAll('button')) button.disabled = !!locked
  }
  function controls() {
    const mine = snap?.mine && leases.has(session),
      other = snap?.manual && !mine
    const stale = hasContent() && revision !== snap?.revision
    const menu = snap?.modelMenu || preview
    const locked = submitting || saving || snap?.pending
    const ready = !!snap?.ready && !locked && !history
    const canFollowup = !!snap?.canFollowup && !locked && !history
    const sendable = ready || canFollowup
    const current = entry()
    const state = snap?.status || current?.agent.status || a.status
    const dot = ['idle', 'done'].includes(state) ? (current?.review ? 'unread' : 'idle') : state
    $('agentState').innerHTML = `<i class="dot ${esc(dot)}"></i>${esc(statusLabel({ ...a, status: state }))}`
    const related = current?.related || []
    const key = JSON.stringify([
      current?.agent.project,
      current?.agent.tab,
      related.map((t) => [t.id, t.rev]),
    ])
    if (relatedKey !== key) {
      relatedKey = key
      const linked = root.querySelector('.linked')
      linked.hidden = !related.length
      linked.querySelector('summary').textContent = '关联待办 · ' + related.length
      $('relatedRows').innerHTML = related.map(taskRow).join('')
    }
    $('resultActions').hidden = !snap || history || !!editing || !!snap?.overlay
    $('reviewDetails').hidden =
      history ||
      !current?.review ||
      (!snap && updating) ||
      !!(snap?.complete && snap.text.trim() && !snap.overlay)
    $('reviewDetails').dataset.id = current?.review?.id || ''
    $('seen').disabled = $('remember').disabled = !!locked
    $('followupEditor').hidden = !editing
    $('saveFollowup').textContent = editing?.conflict ? '另建待办' : '保存待办'
    $('saveFollowup').disabled = $('cancelFollowup').disabled = !!locked
    const page = terminal && snap?.messages ? undefined : snap?.historyPage
    const reading = history && updating
    const end = {
      start: '已到可读取的最早记录',
      partial: 'Herdr 仅返回了部分历史',
      limit: page?.limitLines ? '已到 Herdr 全屏回读上限（' + page.limitLines + ' 行）' : '已到本次回读上限',
      working: '正在执行，空闲后可查看更早的消息',
      unavailable: 'Herdr 暂时只能读取当前屏幕',
    }[page?.reason]
    $('historyEdge').hidden = !snap || !!snap.overlay || !!menu
    $('historyEnd').hidden = !end
    $('historyEnd').textContent = end || ''
    $('older').hidden = !!end
    $('older').disabled = !!locked || !!editing || loadingFiles || reading
    $('older').querySelector('span').textContent = reading
      ? '正在加载…'
      : historyError
        ? '重试'
        : terminal
          ? '加载更早的终端记录'
          : '加载更早的消息'
    $('historyBar').hidden = !history
    $('historyBar').querySelector('span').textContent = reading
      ? '正在加载更早的消息…'
      : historyError ||
        (page?.reason === 'working' || page?.reason === 'unavailable' ? end : '正在查看历史，已暂停更新')
    $('backLive').disabled = reading
    $('past').hidden = history || !!end
    $('latest').hidden = !history
    for (const id of ['past', 'latest', 'reload']) $(id).disabled = !!locked || (updating && history)
    if (editing || menu || loadingFiles || !snap || snap.overlay) $('past').disabled = true
    $('showChat').disabled = $('showRaw').disabled = reading
    $('accept').hidden = !(stale && sendable && !other)
    $('retake').hidden = !(sendable && other)
    $('giveBack').hidden = history || !mine || !!locked
    $('dismissMenu').hidden = !!menu || !snap?.canDismiss || !!locked || history
    const compactReason =
      state === 'working'
        ? '会话空闲后可压缩'
        : other
          ? '另一页面已接管'
          : snap?.draft
            ? '请先处理终端里的草稿或菜单'
            : locked || loadingFiles
              ? '正在提交，请稍候'
              : editing
                ? '请先结束待办编辑'
                : !ready || !snap?.canCompact
                  ? '等待终端就绪'
                  : ''
    renderContext(
      snap?.contextUsed,
      history || !!menu || !!snap?.overlay || !(native || a.name === 'Claude Code'),
      compactReason,
    )
    $('compose').hidden = (!!snap?.overlay && !menu) || history
    draft.readOnly = !!locked || !!menu
    const input = normalizedCommand(draft.value)
    const command = native && !uploads.length && input
    const working = state === 'working' && supported
    const previewCommand = command === '/model'
    const queue = working && !input.startsWith('/') && snap?.queue?.proof
    steer.hidden =
      !queue || !snap?.canFollowup || history || !!menu || !!editing || !!planned || !!other || !!stale
    const sendLabel = queue ? '排队发送' : '发送回复'
    if (send.title !== sendLabel) {
      send.title = sendLabel
      send.setAttribute('aria-label', sendLabel)
      $('keyTip').textContent = queue ? 'Enter 排队 · Shift + Enter 换行' : 'Enter 发送 · Shift + Enter 换行'
    }
    send.disabled =
      !!menu ||
      !!planned ||
      !!locked ||
      !!editing ||
      !!other ||
      loadingFiles ||
      (agy && command === '/effort'
        ? !snap?.canEffort
        : command === '/model'
          ? !(snap?.canModel || snap?.status === 'working')
          : !sendable || !!stale || !hasContent() || wrongTarget() || (working && input.startsWith('/')))
    steer.disabled = steer.hidden || !canFollowup || loadingFiles
    $('plannedModel').hidden = !planned || !!menu || history
    $('plannedModel').querySelector('span').textContent = planned ? '已预选 ' + planned : ''
    $('confirmModel').disabled = !!locked || !!editing || !snap?.canModel
    $('confirmModel').textContent =
      snap?.status === 'working' ? '等待空闲' : codex ? '选择思考强度' : '确认设为默认'
    $('cancelModel').disabled = !!locked
    const permissions = menu?.kind === 'permissions'
    if (supported)
      tools.update(
        snap,
        locked || loadingFiles || editing,
        history || (!!menu && !permissions) || (!!snap?.overlay && !menu),
      )
    if (native) {
      modelButton.disabled =
        permissions ||
        !!locked ||
        loadingFiles ||
        !!editing ||
        (!menu && !snap?.canModel && !snap?.resumeEffort && snap?.status !== 'working')
      renderModels(permissions ? undefined : menu, locked)
    }
    function workingHint() {
      if (other) return '另一页面已接管。'
      if (!snap.canFollowup)
        return snap.draft
          ? '正在执行，终端中有草稿或菜单，请在 Herdr 中核对。'
          : '正在执行，等待终端输入框就绪。'
      if (stale) return '会话已变化，确认最新内容后可发送。'
      if (previewCommand) return '正在执行，可先预选模型。'
      if (input.startsWith('/')) return '正在执行，空闲后可使用命令。'
      if (!queue) return '正在执行'
      const count = snap.queue.count
      if (!count) return '有消息排队中，插队会一并发送'
      if (count === 1) return '1 条消息排队中'
      return count + ' 条消息排队中，' + (codex ? '插队会优先发送最后一条' : '插队会一并发送')
    }
    const hint =
      menu || modelBusy
        ? ''
        : locked
          ? '正在提交…'
          : history
            ? ''
            : !snap
              ? '正在同步…'
              : snap.overlay
                ? snap.canDismiss
                  ? a.name + ' 菜单已打开。'
                  : '请在 Herdr 中操作或关闭此菜单。'
                : state === 'working'
                  ? workingHint()
                  : state === 'blocked'
                    ? '需要在 Herdr 中处理交互提示。'
                    : snap.resumeEffort
                      ? '终端已输入 /effort，点击下方按钮继续。'
                      : snap.resumeModel
                        ? '终端已输入 /model，点模型名继续选择。'
                        : snap.draft
                          ? '终端中有草稿或菜单，请在 Herdr 中核对。'
                          : !ready
                            ? '暂时只读，等待终端就绪。'
                            : other
                              ? '另一页面已接管。'
                              : wrongTarget()
                                ? '当前终端无法安全接收附件。'
                                : stale
                                  ? '写草稿时会话有更新，确认后可发送。'
                                  : ''
    $('guidance').textContent = hint
    $('guidance').hidden = !hint
    $('showChat').setAttribute('aria-pressed', String(!terminal))
    $('showRaw').setAttribute('aria-pressed', String(terminal))
    raw.hidden = !terminal
    chat.hidden = terminal
    updateReadingPosition()
  }
  function show(source, follow = false) {
    terminal = source
    controls()
    if (follow) feed.scrollTop = feed.scrollHeight
    updateReadingPosition()
  }
  function closeHints() {
    hints.hidden = true
    options = []
    draft.removeAttribute('aria-activedescendant')
    draft.setAttribute('aria-expanded', 'false')
  }
  function choose(i) {
    const c = options[i]
    if (!c) return
    if (c.name === '/effort' && snap?.canEffort && !modelButton.disabled)
      return selectModel('openEffort', true)
    if (c.name === '/model' && !modelButton.disabled && !snap?.resumeEffort) return selectModel('open', true)
    draft.value = c.name + (c.args ? ' ' : '')
    closeHints()
    draft.focus()
    updateDraft(false)
  }
  function normalizedCommand(value) {
    const text = value.trim()
    const slash = text.replace(/^\\(?=[a-z]+$)/i, '/')
    return commandFor(slash, a.name) ? slash : text
  }
  function suggest() {
    closeHints()
    if (composing || !/^[\\/][a-z]*$/i.test(draft.value) || uploads.length) return
    const query = '/' + draft.value.slice(1).toLowerCase()
    options = commandsFor(a.name).filter((c) => c.name.startsWith(query))
    if (!options.length || options[0].name === query) return closeHints()
    hints.innerHTML = options
      .map(
        (c, i) =>
          `<button type="button" role="option" id="cmd-${i}" tabindex="-1"><b>${c.name}</b><span>${c.hint}</span>${icon('corner-down-left', 14)}</button>`,
      )
      .join('')
    hints.hidden = false
    draft.setAttribute('aria-expanded', 'true')
    Array.from(hints.children).forEach((b, i) => {
      b.onmousedown = (e) => e.preventDefault()
      b.onclick = () => choose(i)
    })
    highlight(0)
  }
  function highlight(i) {
    selection = (i + options.length) % options.length
    Array.from(hints.children).forEach((b, j) => b.setAttribute('aria-selected', String(j === selection)))
    const el = hints.children[selection]
    draft.setAttribute('aria-activedescendant', el.id)
    el.scrollIntoView({ block: 'nearest' })
  }
  function updateDraft(menu = true) {
    if (!hasContent()) revision = undefined
    else if (!revision) revision = snap?.revision
    if (menu) suggest()
    resize()
    controls()
  }
  function previews() {
    attachments.hidden = !uploads.length
    attachments.innerHTML = uploads
      .map(({ name, image, size, url }, i) => {
        const label = image ? '图片 ' + (i + 1) : '文件 ' + name
        const content = image
          ? '<img src="' + esc(url) + '" alt="待发送' + label + '">'
          : '<span class="file-chip">' +
            icon('file-text', 21) +
            '<span><b>' +
            esc(name) +
            '</b><small>' +
            (size < 1024
              ? size + ' B'
              : size < 1048576
                ? Math.ceil(size / 1024) + ' KiB'
                : (size / 1048576).toFixed(1) + ' MiB') +
            '</small></span></span>'
        return (
          '<div>' +
          content +
          '<button type="button" aria-label="移除' +
          esc(label) +
          '">' +
          icon('x', 13) +
          '</button></div>'
        )
      })
      .join('')
    attachments.querySelectorAll('button').forEach(
      (b, i) =>
        (b.onclick = () => {
          if (submitting) return
          uploads.splice(i, 1)
          previews()
          updateDraft()
        }),
    )
  }
  async function addAttachments(input) {
    if (stopped || !supported || loadingFiles || submitting || history || snap?.overlay) return
    const files = Array.from(input)
    if (!files.length) return
    if (files.length + uploads.length > 3) return note('一次最多发送 3 个附件。', true)
    if (files.some((f) => !f.size)) return note('不能发送空文件。', true)
    if (files.some((f) => !imageType(f) && (!documentName(f.name) || f.type.startsWith('image/'))))
      return note('请选择文件或 PNG、JPEG、WebP 图片。', true)
    if ([...files, ...uploads].reduce((n, f) => n + f.size, 0) > 6 * 1024 * 1024)
      return note('附件合计不能超过 6 MiB。', true)
    closeHints()
    loadingFiles = true
    controls()
    try {
      const urls = await Promise.all(
        files.map(
          (file) =>
            new Promise((resolve, reject) => {
              const r = new FileReader()
              r.onload = () => {
                const type = imageType(file)
                const data = r.result.split(',')[1]
                resolve({
                  name: file.name,
                  size: file.size,
                  image: !!type,
                  url: type ? 'data:' + type + ';base64,' + data : data,
                })
              }
              r.onerror = reject
              r.readAsDataURL(file)
            }),
        ),
      )
      if (stopped) return
      uploads.push(...urls)
      previews()
      note('')
      draft.focus()
    } catch {
      if (!stopped) note('无法读取附件。', true)
    } finally {
      loadingFiles = false
      if (!stopped) updateDraft()
    }
  }
  async function load(past = false, force = false) {
    if (
      stopped ||
      submitting ||
      (history && updating) ||
      (!force && (updating || history || document.hidden))
    )
      return
    const cursor = past && !(terminal && snap?.messages) ? snap?.historyPage?.next : undefined
    const n = ++serial
    updating = true
    const switched = history !== past
    if (switched && past) liveView = terminal
    if (switched && !past) terminal = liveView
    history = past
    historyError = ''
    if (past || switched || !snap) {
      $('syncText').textContent = past ? '回读中…' : '同步中…'
      if (!past) snap = undefined
      closeHints()
      controls()
    }
    try {
      // Bind each acknowledgement to the record from before the screen read.
      // The server rejects that revision if a later turn arrived in the meantime.
      const review = entry()?.review
      const data = await request('screen', {
        session,
        history: past,
        cursor,
        lease: leases.get(session),
        menuToken,
      })
      if (stopped || n !== serial) return
      const content = terminal ? raw : chat
      const height = content.offsetHeight
      const top = feed.scrollTop
      if (past && data.historyPage?.prepend) {
        if (data.messages) data.messages = [...data.messages, ...snap.messages]
        else data.text += snap.text
      }
      const follow = force || !snap || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 65
      if (!data.mine) leases.delete(session)
      if (data.model) modelName = data.model
      if (data.overlay && !data.modelMenu) terminal = true
      else if (snap?.overlay && !snap?.modelMenu) terminal = false
      snap = data
      if (!past) updateContext(data.contextUsed)
      displayedReview = past || data.overlay ? undefined : review
      if (raw.textContent !== data.text.trimEnd()) raw.textContent = data.text.trimEnd()
      const key = JSON.stringify(data.messages || data.text)
      if (data.modelMenu && !painted) chat.textContent = '请选择一项或关闭菜单，返回对话。'
      if (!data.modelMenu && painted !== key) {
        painted = key
        paintChat(chat, data, { icon, esc, notify: note, agent: a.name })
      }
      $('syncText').textContent = past ? '历史记录' : data.messages ? '原始消息' : '终端同步'
      show(terminal, !past && follow)
      if (past) {
        // Open just above the first live row. Subsequent pages should not
        // move the lines the reader is looking at.
        const delta = content.offsetHeight - height
        feed.scrollTop = switched ? Math.max(0, delta - feed.clientHeight * 0.35) : top + delta
      }
    } catch (e) {
      if (stopped || n !== serial) return
      if (past) {
        historyError = e.message
        $('syncText').textContent = '回读失败'
        return
      }
      snap = undefined
      painted = ''
      if (!past) updateContext(undefined)
      $('syncText').textContent = '同步失败'
      raw.textContent = chat.textContent = e.message
      controls()
    } finally {
      if (!stopped && n === serial) {
        updating = false
        controls()
      }
    }
  }
  const followup = root.querySelector('[name=followup]')
  function closeFollowup() {
    editing = undefined
    followup.value = ''
    controls()
  }
  async function saveTask(markRead) {
    if (saving || stopped || submitting) return
    updateReadingPosition()
    const result = markRead ? displayedReview : editing?.conflict ? undefined : editing?.review
    if (markRead && (!result || $('seen').hidden || history)) return
    const title = followup.value.trim()
    if (!markRead && !title) return followup.focus()
    saving = true
    let conflict = false
    controls()
    try {
      await request(
        'action',
        result
          ? { op: markRead ? 'seen' : 'promote', session, id: result.id, rev: result.rev, title }
          : { op: 'create', session, title },
      )
      if (!stopped) {
        displayedReview = undefined
        closeFollowup()
        note(markRead ? '已标为已读' : '已记入我的待办')
      }
    } catch (e) {
      if (!stopped) {
        conflict = e.status === 409
        if (!conflict) note(e.message, true)
      }
    } finally {
      await refreshBoard()
      saving = false
      if (!stopped) {
        if (conflict && editing && result) {
          const existing = entry()?.related.find((t) => t.id === result.id && t.kind === 'manual')
          if (existing?.title === title) {
            closeFollowup()
            note('这条结果已记入待办，无需重复保存。')
          } else {
            editing.conflict = true
            note(
              existing
                ? '这条结果已有待办，可查看关联待办。'
                : '原记录已变化。要保留输入的内容，可另建待办。',
              true,
            )
          }
        } else if (conflict) note('记录有更新，请核对最新会话。', true)
        controls()
        if (!history) void load(false, true)
      }
    }
  }
  $('seen').onclick = () => saveTask(true)
  $('remember').onclick = () => {
    updateReadingPosition()
    editing = { review: $('seen').hidden ? undefined : displayedReview }
    controls()
    followup.focus()
  }
  $('cancelFollowup').onclick = closeFollowup
  $('saveFollowup').onclick = () => saveTask(false)
  followup.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) void saveTask(false)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (!saving) closeFollowup()
    }
  }
  async function changePermission(choice, confirmed = false) {
    if (!snap || stopped || submitting || saving || loadingFiles || history || editing) return
    const previous = snap.revision
    if (choice === 'open' || choice === 'nextMode') {
      if (!snap.canPermissions) return
    } else if (snap.modelMenu?.kind !== 'permissions') return
    submitting = true
    ++serial
    updating = false
    closeHints()
    draft.blur()
    note('')
    controls()
    try {
      const result = await request('action', {
        op: 'permissions',
        session,
        revision: previous,
        choice,
        confirmed,
        menuToken,
      })
      menuToken = result.menuToken
      if (stopped) {
        if (menuToken) cancelOnClose(result.revision, 'permissions')
        return
      }
      if (hasContent() && revision === previous) revision = result.revision
      if (choice !== 'open' && choice !== 'cancel')
        note('当前权限 · ' + permissionLabel(result.permissionMode || choice))
    } catch (e) {
      if (!stopped) note(e.message, true)
    } finally {
      submitting = false
      if (!stopped) await load(false, true)
    }
  }
  // Menu actions use the revision of the displayed native screen. The
  // browser never sends draft text or attachments to the model selector.
  function cancelOnClose(rev, op = snap?.modelMenu?.kind === 'permissions' ? 'permissions' : 'model') {
    void request('action', { op, session, choice: 'cancel', revision: rev, menuToken }).catch(() => {})
  }
  async function selectModel(choice, fromCommand = false, preferred) {
    if (preview) {
      if (preview.items.some((x) => x.name === choice)) planned = choice
      preview = undefined
      controls()
      return
    }
    if (
      !snap ||
      submitting ||
      stopped ||
      history ||
      saving ||
      loadingFiles ||
      !native ||
      modelButton.disabled
    )
      return
    if (choice === 'open' && snap.status === 'working') {
      closeHints()
      draft.blur()
      if (fromCommand) {
        draft.value = ''
        revision = undefined
        resize()
      }
      note('')
      const sheet = (preview = { kind: 'model', items: [], preview: true, loading: true })
      controls()
      try {
        const { choices } = await request('screen', { session, previewModels: true })
        if (stopped || preview !== sheet) return
        sheet.items = choices.map((name) => ({ name }))
      } catch {
        if (!stopped && preview === sheet) note('读取模型列表失败，请稍后重试。', true)
      } finally {
        if (!stopped && preview === sheet) {
          sheet.loading = false
          controls()
        }
      }
      return
    }
    const previous = snap.revision
    submitting = modelBusy = true
    ++serial
    updating = false
    draft.blur()
    closeHints()
    note('')
    controls()
    try {
      let result = await request('action', { session, op: 'model', revision: previous, choice, menuToken })
      menuToken = result.menuToken
      if (choice === 'open') planned = undefined
      if (preferred && menuToken && !stopped) {
        const live = await request('screen', { session, menuToken })
        if (
          !stopped &&
          live.revision === result.revision &&
          live.modelMenu?.kind === 'model' &&
          live.modelMenu.items.some((o) => o.name === preferred)
        ) {
          result = await request('action', {
            session,
            op: 'model',
            revision: live.revision,
            choice: preferred,
            menuToken,
          })
          menuToken = result.menuToken
        } else if (!stopped) note('请从当前会话的可用模型中选择。')
      }
      if (stopped) {
        if (menuToken) cancelOnClose(result.revision)
        return
      }
      if (fromCommand) {
        draft.value = ''
        revision = undefined
        resize()
      }
      if (hasContent() && revision === previous) revision = result.revision
      if (result.notice) note(result.notice)
      else if (result.model) note('当前模型 · ' + result.model)
    } catch (e) {
      if (!stopped) note(e.message, true)
    } finally {
      submitting = modelBusy = false
      if (!stopped) await load(false, true)
    }
  }
  if (native) {
    $('confirmModel').onclick = () => {
      if (planned && snap?.canModel) void selectModel('open', false, planned)
    }
    $('cancelModel').onclick = () => {
      planned = undefined
      controls()
    }
    modelButton.onclick = () =>
      selectModel(snap?.modelMenu || preview ? 'cancel' : snap?.resumeEffort ? 'openEffort' : 'open')
    models.onclick = (e) => {
      const button = e.target.closest('button[data-choice]')
      if (button) void selectModel(button.dataset.choice)
    }
  }
  async function act(op, priority = false) {
    if (!snap || stopped || submitting || history) return
    const compacting = op === 'compact'
    if (compacting && ($('compactContext').disabled || composing)) return
    const replying = op === 'reply'
    const promoting = op === 'promote'
    const sending = replying || compacting || promoting
    if (promoting && (steer.hidden || steer.disabled || composing || !snap.queue?.proof)) return
    if (priority && !snap.canFollowup) return
    const mode = promoting
      ? 'promote'
      : (replying || op === 'retake') && snap.canFollowup
        ? priority
          ? 'steer'
          : 'queue'
        : undefined
    if (replying) {
      if (send.disabled || composing) return
      const text = normalizedCommand(draft.value)
      if (text === '/effort' && agy && !uploads.length) return selectModel('openEffort', true)
      if (text === '/model' && native && !uploads.length) {
        if (modelButton.disabled) return note('请在会话空闲且输入框可用时切换模型。', true)
        return selectModel('open', true)
      }
      if (text.startsWith('/') && (!commandFor(text, a.name) || uploads.length))
        return note('请选择列表中的命令，命令不能附带附件。', true)
      if (/^\s*!/m.test(text)) return note('不支持直接运行 Shell 命令。', true)
    }
    const delivery = sending && Promise.withResolvers()
    if (delivery) pendingReplies.set(session, delivery.promise)
    submitting = true
    ++serial
    updating = false
    closeHints()
    controls()
    note('')
    const post = (action, rev = snap.revision, extra = {}) =>
      request('action', {
        session,
        op: action,
        lease: leases.get(session),
        revision: rev,
        delivery: action === 'release' ? undefined : mode,
        queueProof: promoting && action !== 'release' ? snap.queue.proof : undefined,
        ...extra,
      })
    try {
      let rev = snap.revision
      if (sending && !snap.mine) {
        const taken = await post('take')
        leases.set(session, taken.lease)
        rev = taken.revision
        if (stopped) {
          await post('release', rev)
          return
        }
      }
      // Queue promotion and compaction must never submit the local draft.
      const data = promoting
        ? await post('reply', rev)
        : compacting
          ? await post('reply', rev, { text: '/compact', images: [] })
          : await post(
              op,
              rev,
              replying
                ? {
                    text: normalizedCommand(draft.value),
                    images: uploads.filter((f) => f.image).map((f) => f.url),
                    files: uploads.filter((f) => !f.image).map((f) => ({ name: f.name, data: f.url })),
                  }
                : {},
            )
      if (data.lease) leases.set(session, data.lease)
      else leases.delete(session)
      if (replying) drafts.delete(session)
      if (stopped) return
      if (replying) {
        uploads = []
        previews()
        draft.value = ''
        revision = undefined
        resize()
        note(
          data.delivery === 'queue'
            ? ''
            : data.delivery === 'steer'
              ? '已向终端提交插队消息'
              : data.command
                ? data.command + ' 已提交'
                : data.started
                  ? '已发送'
                  : '已提交，请核对终端回显。',
        )
        if (
          data.command &&
          ['/help', '/usage', '/context', '/status', '/diff', '/model', '/mcp', '/skills', '/ps'].includes(
            data.command,
          )
        )
          terminal = true
      }
      if (compacting) note('已提交压缩，用量会自动更新。')
      if (op === 'dismiss') terminal = false
    } catch (e) {
      if (!stopped)
        note(
          sending && (!e.status || e.status >= 500)
            ? '送达情况未确认，请先核对会话，避免重复发送。'
            : e.message,
          true,
        )
    } finally {
      if (delivery) {
        pendingReplies.delete(session)
        delivery.resolve()
      }
      submitting = false
      if (!stopped) {
        void refreshBoard()
        await load(false, true)
      }
    }
  }
  draft.oninput = () => {
    if (!composing) updateDraft()
  }
  draft.oncompositionstart = () => {
    composing = true
    closeHints()
  }
  draft.oncompositionend = () => {
    composing = false
    updateDraft()
  }
  let softBreak = false
  // Some mobile keyboards only emit beforeinput for their Send key.
  draft.onbeforeinput = (e) => {
    if (
      !['insertLineBreak', 'insertParagraph'].includes(e.inputType) ||
      composing ||
      e.isComposing ||
      softBreak ||
      !e.cancelable
    )
      return
    e.preventDefault()
    if (!hints.hidden) choose(selection)
    else void act('reply')
  }
  draft.onkeydown = (e) => {
    softBreak = e.key === 'Enter' && e.shiftKey
    if (composing || e.isComposing || e.keyCode === 229) return
    if (!hints.hidden) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        return closeHints()
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        return highlight(selection + (e.key === 'ArrowDown' ? 1 : -1))
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        return choose(selection)
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (e.repeat) return
      const priority = snap?.status === 'working' && (e.ctrlKey || e.metaKey)
      if (priority && !hasContent()) void act('promote')
      else void act('reply', priority)
    }
  }
  draft.onkeyup = () => {
    softBreak = false
  }
  const outside = (e) => {
    if (supported) tools.outside(e)
    if (snap?.modelMenu?.kind === 'permissions') return
    if (!hints.contains(e.target) && e.target !== draft) closeHints()
    if (
      (snap?.modelMenu || preview) &&
      !models.contains(e.target) &&
      !modelButton.contains(e.target) &&
      !e.target.closest('[data-do="close"], [data-do="manage"]')
    )
      void selectModel('cancel')
  }
  const escapeMenu = (e) => {
    if (supported && tools.keys(e)) return
    if (e.key === 'Escape' && !document.querySelector('dialog[open]') && (snap?.modelMenu || preview)) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat)
        void selectModel(codex && snap?.modelMenu && snap.modelMenu.kind !== 'model' ? 'back' : 'cancel')
    }
  }
  document.addEventListener('keydown', escapeMenu, true)
  root.addEventListener('pointerdown', outside)
  if (supported) {
    picker.onchange = () => {
      void addAttachments(picker.files)
      picker.value = ''
    }
    draft.onpaste = (e) => {
      if (e.clipboardData?.files.length) {
        e.preventDefault()
        void addAttachments(e.clipboardData.files)
      }
    }
  }
  const drag = (e) => {
    e.preventDefault()
    if (e.type === 'drop') void addAttachments(e.dataTransfer.files)
  }
  root.addEventListener('dragover', drag)
  root.addEventListener('drop', drag)
  $('showChat').onclick = () => show(false, true)
  $('showRaw').onclick = () => show(true, true)
  $('older').onclick = $('past').onclick = () => load(true, true)
  $('backLive').onclick = $('latest').onclick = $('reload').onclick = () => load(false, true)
  $('giveBack').onclick = () => act('release')
  $('retake').onclick = () => act('retake')
  $('dismissMenu').onclick = () => act('dismiss')
  $('accept').onclick = () => {
    revision = snap.revision
    controls()
  }
  send.onclick = () => act('reply')
  steer.onclick = () => act('promote')
  $('jump').onclick = () => {
    feed.scrollTop = feed.scrollHeight
    updateReadingPosition()
  }
  feed.onscroll = () => {
    if (!stopped) updateReadingPosition()
  }
  const resume = () => {
    if (!history && !document.hidden) void load(false, true)
  }
  document.addEventListener('visibilitychange', resume)
  // iOS can resize only the visual viewport when the keyboard opens.
  const viewport = window.visualViewport
  function fitKeyboard() {
    if (!viewport || stopped || viewport.scale !== 1) return
    const follow = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 65
    root.style.height = viewport.height + 'px'
    root.style.top = viewport.offsetTop + 'px'
    if (follow) feed.scrollTop = feed.scrollHeight
  }
  viewport?.addEventListener('resize', fitKeyboard)
  viewport?.addEventListener('scroll', fitKeyboard)
  fitKeyboard()
  const timer = setInterval(() => load(), 3000)
  // If the user returns before a send finishes, never offer the same message
  // twice. Restore a draft only after the previous request has settled.
  function start() {
    if (stopped) return
    submitting = false
    const saved = drafts.get(session)
    if (saved) {
      drafts.delete(session)
      draft.value = saved.text
      uploads = saved.uploads
      revision = saved.revision
      planned = saved.planned
      previews()
      resize()
    }
    void load(false, true)
  }
  const pending = pendingReplies.get(session)
  if (pending) {
    submitting = true
    controls()
    pending.then(start)
  } else start()
  function refresh() {
    const agent = entry()?.agent
    if (!agent) return
    root.querySelector('.chat-title b').textContent = agent.project
    root.querySelector('.chat-title small').textContent = agent.name + ' · ' + address(agent)
    controls()
  }
  function dispose(removed = false) {
    if (!removed && snap?.modelMenu && !submitting) cancelOnClose(snap.revision)
    stopped = true
    renderContext(undefined, true)
    clearTimeout(feedbackTimer)
    clearInterval(timer)
    viewport?.removeEventListener('resize', fitKeyboard)
    viewport?.removeEventListener('scroll', fitKeyboard)
    root.style.removeProperty('height')
    root.style.removeProperty('top')
    document.removeEventListener('visibilitychange', resume)
    document.removeEventListener('keydown', escapeMenu, true)
    root.removeEventListener('pointerdown', outside)
    root.removeEventListener('dragover', drag)
    root.removeEventListener('drop', drag)
    if (!removed && (hasContent() || planned))
      drafts.set(session, { text: draft.value, uploads, revision, planned })
    uploads = []
    snap = undefined
    painted = ''
    raw.textContent = chat.textContent = attachments.textContent = draft.value = ''
  }
  return { refresh, dispose }
}
