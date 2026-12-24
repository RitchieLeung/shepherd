import { documentName, imageType } from './attachments.js'
import { composerTools, permissionLabel } from './composer-tools.js'
import { contextControl } from './context.js'
import { commandsFor, commandFor, effortLabel } from './commands.js'
import { conversationStore } from './conversation.js'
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
    <section id="interaction" aria-label="需要确认" aria-live="polite" hidden></section>
    <pre id="screen" hidden aria-label="原始终端"></pre></div>
    ${tool('jump', '回到最新消息', 'arrow-down')}`,
    `<div class="composer">
    <div id="historyBar" hidden><span role="status"></span><button id="backLive">${icon('arrow-down', 15)}回到最新</button></div>
    <details class="linked" hidden><summary></summary><div id="relatedRows"></div></details>
    <div id="controlReceipt" class="chat-status" hidden></div>
    <div id="resultActions" hidden>
      <button id="seen" hidden>${icon('check', 15)}标为已读</button>
      <button id="remember">${icon('plus', 15)}记为待办</button>
    </div>
    <div id="followupEditor" hidden>
      <input name="followup" aria-label="待办标题" maxlength="240" placeholder="接下来要跟进什么？">
      <button id="cancelFollowup">取消</button><button id="saveFollowup">保存待办</button>
    </div>
    <div class="reply-note"><div class="reply-copy"><span id="feedback" role="status" hidden></span><span id="guidance"></span>
    <span id="draftLimit" role="status" hidden></span>
    <button id="makeAttachment" type="button" hidden>转为文本附件</button>
    <button id="skipSurvey" type="button" hidden>跳过评价</button>
    <button id="reviewDetails" data-do="detail" hidden>查看提醒详情</button>
    <button id="accept" hidden>确认最新内容</button><button id="retake" hidden>重新接管</button>
    <button id="giveBack" hidden>归还控制权</button>
    <div id="menuActions" hidden></div><button id="dismissMenu" hidden>关闭菜单</button></div>
    <button type="button" id="steer" hidden title="优先处理已排队的消息" aria-keyshortcuts="Meta+Enter Control+Enter" aria-describedby="guidance">${icon('zap', 14)}插队</button></div>
    <div id="plannedModel" hidden><span></span><button id="confirmModel" type="button">确认切换</button><button id="cancelModel" type="button">取消</button></div>
    <div id="compose">
    <section id="modelPicker" aria-label="模型选择" hidden></section>
    <div id="hints" role="listbox" aria-label="斜杠命令" hidden></div>
    <div id="attachments" hidden></div>
    <textarea name="reply" rows="1" aria-label="回复内容" placeholder="给 ${esc(a.name)} 发消息…" autocomplete="off" enterkeyhint="send" aria-controls="hints" aria-autocomplete="list"></textarea>
    <div class="session-actions">
    <input type="file" id="picker" hidden multiple>
    ${supported ? '<button type="button" id="moreButton" class="chat-tool" aria-label="更多会话操作" title="更多会话操作" aria-expanded="false" aria-controls="plusMenu">' + icon('plus', 21) + '</button><section id="plusMenu" aria-label="更多会话操作" hidden></section>' : ''}
    ${native ? `<button type="button" id="modelButton" aria-label="切换模型" aria-expanded="false" aria-controls="modelPicker"><span>选择模型</span>${icon('chevron-down', 14)}</button>` : ''}
    <span class="grow"></span><small id="keyTip">Enter 发送 · Shift + Enter 换行</small>
    <button type="button" id="contextButton" hidden aria-expanded="false" aria-controls="contextDetails"></button>
    <div id="contextDetails" hidden>
      <section id="contextSummary"></section>
      <button type="button" id="compactContext" disabled aria-describedby="compactReason">${icon('minimize-2', 15)}压缩上下文</button>
      <small id="compactReason" hidden></small>
    </div>
    <button id="interrupt" type="button" class="chat-send" title="停止生成 (Ctrl+C)" aria-label="停止生成" aria-keyshortcuts="Control+C" hidden></button>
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
    interrupt = $('interrupt'),
    steer = $('steer'),
    picker = $('picker'),
    hints = $('hints'),
    modelButton = $('modelButton'),
    models = $('modelPicker'),
    attachments = $('attachments')
  const conversation = conversationStore(session, request)
  let chatWaiting = true
  let snap,
    displayedReview,
    editing,
    saving = false,
    relatedKey = '',
    revision,
    history = false,
    historyTop = 0,
    historyError = '',
    syncLost = false,
    offerFile = false,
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
    decision,
    answerDraft,
    interactionKey,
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
      reset: (fromCommand) => act(fromCommand ? 'resetCommand' : 'reset'),
      closeHints,
    })
  function note(text, error = false) {
    if (stopped) return
    clearTimeout(feedbackTimer)
    offerFile = false
    updateLimit()
    $('feedback').textContent = text
    $('feedback').hidden = !text
    $('feedback').classList.toggle('warning', error)
    if (text && !error)
      feedbackTimer = setTimeout(() => {
        if (!stopped) note('')
      }, 4000)
  }
  const wrongTarget = () => uploads.length > 0 && snap?.canAttach === false && !snap?.canSkipSurvey
  const hasContent = () => !!draft.value.trim() || uploads.length > 0
  const tooLong = () => draft.value.trim().length > 4000
  function updateLimit() {
    const visible = !$('compose').hidden
    const long = visible && tooLong()
    const full = uploads.length >= 3
    $('draftLimit').hidden = !long
    const message = long ? '超过 4000 字符，已保留全文。' + (full ? '请缩短内容或移除一个附件。' : '') : ''
    if ($('draftLimit').textContent !== message) $('draftLimit').textContent = message
    $('makeAttachment').hidden = !visible || full || (!long && !offerFile)
    $('makeAttachment').disabled = loadingFiles || submitting || saving || draft.readOnly
  }
  function resize() {
    draft.style.height = 'auto'
    draft.style.height = Math.min(145, draft.scrollHeight) + 'px'
  }
  const jump = $('jump')
  const newContent = document.createElement('span')
  newContent.textContent = '有新内容'
  newContent.hidden = true
  jump.append(newContent)
  function updateReadingPosition() {
    const latest = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48
    const review = entry()?.review
    jump.hidden = latest || history
    if (jump.hidden) newContent.hidden = true
    jump.setAttribute(
      'aria-label',
      newContent.hidden ? '回到最新消息' : newContent.textContent + '，回到最新消息',
    )
    $('seen').hidden =
      !latest ||
      !displayedReview ||
      displayedReview.id !== review?.id ||
      displayedReview.rev !== review.rev ||
      !snap?.complete ||
      !(terminal ? snap.text.trim() : !chatWaiting && conversation.current?.messages.length) ||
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
  function renderClaudeQuestion(box, prompt, locked) {
    const { multiple, choices, count, submitAll, freeform } = prompt
    const key = snap.revision
    answerDraft ??= { revision: key, picks: prompt.checked || [], text: '' }
    if (interactionKey !== key) {
      interactionKey = key
      const type = multiple ? 'checkbox' : 'radio'
      const options = submitAll
        ? ''
        : choices
            .map(
              ({ index, label, description }) =>
                `<label class="ask-option"><input name="claude-choice" type="${type}" value="${index}">
        <span>${esc(label)}${description ? `<small>${esc(description)}</small>` : ''}</span></label>`,
            )
            .join('') +
          `<div class="ask-option"><input name="claude-choice" type="${type}" value="${freeform}" aria-label="其他">
        <input type="text" aria-label="自定义回答" placeholder="其他回答…" autocomplete="off" maxlength="500"></div>`
      box.innerHTML = `<div class="interaction-heading">${icon('hand', 19)}
          <strong>${submitAll ? '核对 Claude Code 回答' : 'Claude Code 提问'}</strong><span class="grow"></span>
          <small>${count > 1 ? '共 ' + count + ' 题' : ''}${multiple ? (count > 1 ? ' · ' : '') + '可多选' : ''}</small></div>
        <pre>${esc(prompt.detail)}</pre>
        ${options}
        <div class="ask-actions"><button type="button" class="btn primary" data-claude>${submitAll ? '确认提交全部' : count > 1 ? '确认本题' : '确认提交'}</button></div>`
      if (!submitAll) {
        const items = Array.from(box.querySelectorAll('[name=claude-choice]'))
        const field = box.querySelector('input[type=text]')
        field.value = answerDraft.text
        for (const item of items) item.checked = answerDraft.picks.includes(Number(item.value))
        const update = () => {
          answerDraft = {
            revision: key,
            text: field.value,
            picks: items.filter((el) => el.checked).map((el) => Number(el.value)),
          }
          renderClaudeQuestion(box, prompt, false)
        }
        for (const item of items) item.onchange = update
        field.oninput = () => {
          items.at(-1).checked = !!field.value.trim()
          update()
        }
      }
    }
    for (const el of box.querySelectorAll('input')) el.disabled = !!locked
    const { picks, text } = answerDraft
    box.querySelector('[data-claude]').disabled =
      !!locked || (!submitAll && (!picks.length || (picks.includes(freeform) && !text.trim())))
  }
  function renderInteraction(locked) {
    const box = $('interaction')
    const prompt = snap?.fullAccessPending && !snap.modelMenu ? { kind: 'access' } : snap?.interaction
    box.hidden = !prompt || history || terminal
    if (!prompt || history || terminal || decision?.revision !== snap.revision) decision = undefined
    if (answerDraft?.revision !== snap?.revision) answerDraft = undefined
    if (box.hidden) {
      interactionKey = undefined
      box.replaceChildren()
      return
    }
    box.classList.toggle('agent-question', !!prompt.question || prompt.kind === 'claude')
    box.classList.toggle('agy-question', prompt.kind === 'agy-question')
    box.classList.toggle('quota-card', prompt.kind === 'quota')
    if (prompt.kind === 'access') {
      const key = JSON.stringify([snap.revision, snap.resumeMenu])
      if (interactionKey !== key) {
        menuConfirmation = undefined
        interactionKey = key
        box.innerHTML = `<div class="interaction-heading">${icon('shield-check', 17)}<strong>Codex 正在等待权限确认</strong></div>
          <p>此会话正在申请完全访问。${snap.resumeMenu ? '你可以继续核对或取消。接管菜单不会授权。' : '请先核对终端和会话控制权。'}</p>
          ${snap.resumeMenu ? `<div class="interaction-actions"><button type="button" class="btn primary" data-menu="resume">${snap.menuOwned ? '接管菜单' : '继续选择权限'}</button></div>` : ''}`
      }
      const button = box.querySelector('button')
      if (button) button.disabled = !!locked
      return
    }
    if (prompt.kind === 'stop-task') {
      if (interactionKey !== snap.revision) {
        interactionKey = snap.revision
        box.innerHTML = `<div class="interaction-heading">${icon('square-terminal', 17)}<strong>停止当前任务？</strong></div>
          <p>${prompt.canCancel ? '停止后会留在当前 Codex 会话，网页草稿会保留。' : '终端选中了离开会话的选项。请先返回，再点停止生成。'}</p>
          <div class="interaction-actions"><button type="button" class="btn" data-nav="continueTask">继续执行</button>
          ${prompt.canCancel ? '<button type="button" class="btn primary" data-nav="cancelTask">停止并留在会话</button>' : ''}</div>`
      }
      for (const button of box.querySelectorAll('button')) button.disabled = !!locked
      return
    }
    if (prompt.kind === 'update') {
      const key = JSON.stringify([snap.revision, prompt.sent])
      if (interactionKey !== key) {
        interactionKey = key
        box.innerHTML = `<div class="interaction-heading">${icon('refresh-cw', 17)}<strong>Codex 有新版本</strong></div>
          <p>${esc(prompt.from)} → ${esc(prompt.to)}</p>
          <div class="interaction-actions"><button type="button" class="btn primary" data-nav="skipUpdate">${prompt.sent ? '等待 Codex 启动…' : '跳过本次更新'}</button>
          <span>继续使用当前版本。需要升级时请在 Herdr 中操作。</span></div>`
      }
      box.querySelector('button').disabled = !!locked || !!prompt.sent
      return
    }
    if (prompt.kind === 'quota') {
      if (interactionKey !== snap.revision) {
        interactionKey = snap.revision
        box.innerHTML = `<div class="interaction-heading">${icon('clock-3', 17)}
          <strong>预计 ${esc(prompt.reset)} 恢复额度</strong></div>
          <div class="interaction-actions">
            <button type="button" class="btn" data-nav="later">稍后再试</button>
            <button type="button" class="btn primary" data-nav="switch">切换模型</button>
          </div>`
      }
      for (const button of box.querySelectorAll('button')) button.disabled = !!locked
      return
    }
    if (prompt.kind === 'claude') return renderClaudeQuestion(box, prompt, locked)
    const key = JSON.stringify([snap.revision, decision?.index])
    if (interactionKey !== key) {
      interactionKey = key
      const chosen = decision?.text
        ? { label: decision.text }
        : prompt.choices.find((item) => item.index === decision?.index)
      const confirm = prompt.submitAll
        ? '确认提交全部'
        : prompt.question
          ? prompt.kind === 'agy-question' && prompt.count > 1
            ? '确认本题'
            : '确认提交'
          : chosen?.index === 0
            ? '确认允许'
            : '确认拒绝'
      const buttons = chosen
        ? `<button type="button" class="btn" data-return>返回选择</button>
           <button type="button" class="btn primary" data-confirm>${confirm}</button>`
        : prompt.choices
            .map(
              ({ index, label }) =>
                `<button type="button" class="btn ${!prompt.question && index === 0 ? 'primary' : ''}" data-answer="${index}">${esc(label)}</button>`,
            )
            .join('')
      const free = !chosen && Number.isInteger(prompt.freeform)
      const title = !prompt.question
        ? esc(a.name) + ' 请求' + esc(prompt.title)
        : (codex ? 'Codex' : 'Antigravity') +
          ' 提问' +
          (prompt.count > 1 ? ' · ' + prompt.number + ' / ' + prompt.count : '')
      const pageLinks =
        !chosen && prompt.kind === 'agy-question' && (prompt.previous || prompt.next)
          ? `<span class="grow"></span>${prompt.previous ? '<button type="button" data-nav="previous">上一题</button>' : ''}${prompt.next ? '<button type="button" data-nav="next">下一题</button>' : ''}`
          : ''
      const warning = prompt.hiddenLines
        ? '命令已隐藏 ' +
          prompt.hiddenLines +
          ' 行。' +
          (prompt.expandable ? '展开核对后再允许。' : '请在 Herdr 核对全文。')
        : prompt.incomplete
          ? '终端仅显示部分命令。请在 Herdr 核对全文。'
          : ''
      box.innerHTML =
        prompt.kind === 'queued'
          ? `<div class="interaction-heading">${icon('hand', 18)}
        <strong>Codex 有 ${prompt.count} 个问题待回答</strong><span class="grow"></span>
        <button type="button" class="btn primary" data-nav="open">查看问题</button></div>`
          : `<div class="interaction-heading">${icon(prompt.question ? 'hand' : 'shield-check', 19)}
        <strong>${title}</strong>
        ${pageLinks}${!chosen && prompt.kind === 'async' ? '<span class="grow"></span><button type="button" data-nav="back">稍后回答</button>' : ''}</div>
        <pre>${esc(prompt.detail)}</pre>
        ${warning ? '<p>' + esc(warning) + '</p>' : ''}
        ${chosen ? `<p aria-live="polite">已选「${esc(chosen.label)}」${prompt.question ? '' : '，不更改后续权限'}。</p>` : ''}
        <div class="interaction-actions">${!chosen && prompt.expandable ? '<button type="button" class="btn primary" data-nav="expand">展开命令</button>' : ''}${buttons}</div>
        ${
          free
            ? `<div class="question-write"><input type="text" aria-label="自定义回答" placeholder="${prompt.choices.length ? '其他回答…' : '输入回答…'}" maxlength="500" autocomplete="off">
        <button type="button" class="btn" data-write>继续</button></div>`
            : ''
        }`
      const field = box.querySelector('input')
      if (field) {
        field.value = answerDraft?.text || ''
        field.oninput = () => {
          answerDraft = { revision: snap.revision, text: field.value }
        }
        field.onkeydown = (e) => {
          if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault()
            box.querySelector('[data-write]').click()
          }
        }
      }
    }
    for (const el of box.querySelectorAll('button,input')) el.disabled = !!locked
  }
  $('interaction').onclick = async (e) => {
    const button = e.target.closest('button')
    if (button?.dataset.menu && snap?.fullAccessPending && snap.resumeMenu && !terminal)
      return menuAction(button)
    if (
      !button ||
      button.disabled ||
      !snap?.interaction ||
      stopped ||
      submitting ||
      history ||
      terminal ||
      editing ||
      saving ||
      loadingFiles ||
      snap.pending
    )
      return
    const navigation = button.dataset.nav
    if (button.hasAttribute('data-claude')) {
      if (answerDraft?.revision !== snap.revision) return
      const { multiple, freeform, submitAll } = snap.interaction
      const { revision, picks } = answerDraft
      const text = picks.includes(freeform) ? answerDraft.text.trim() : undefined
      if (text && /^[!/]/.test(text)) return note('回答不能以 ! 或 / 开头。', true)
      decision = { revision, index: submitAll ? 0 : multiple ? picks : picks[0], text }
    } else if (!navigation && !button.hasAttribute('data-confirm')) {
      const choice = snap.interaction.choices.find((c) => c.index === Number(button.dataset.answer))
      decision = choice ? { revision: snap.revision, index: choice.index } : undefined
      if (button.hasAttribute('data-write')) {
        const text = $('interaction').querySelector('input').value.trim()
        if (!text || /^[!/]/.test(text)) return note('请输入回答，不能以 ! 或 / 开头。', true)
        decision = { revision: snap.revision, index: snap.interaction.freeform, text }
      }
      controls()
      $('interaction').scrollIntoView({ block: 'nearest' })
      return
    }
    if ((!navigation && (!decision || decision.revision !== snap.revision)) || e.detail > 1) return
    const {
      index,
      revision: shown,
      text,
    } = navigation ? { index: navigation, revision: snap.revision } : decision
    submitting = true
    ++serial
    updating = false
    note('')
    controls()
    try {
      const result = await request('action', {
        op: 'interact',
        session,
        revision: shown,
        choice: index,
        text,
        confirmed: true,
      })
      if (navigation === 'skipUpdate') note('已请求跳过本次更新')
      if (snap.interaction.kind === 'quota') menuToken = result.menuToken
      if (!navigation)
        note(
          result?.review
            ? '请核对全部回答'
            : result?.more
              ? '已确认，请继续下一题'
              : snap.interaction.question
                ? '已提交回答'
                : '已提交本次选择',
        )
    } catch (error) {
      note(error.message, true)
    } finally {
      decision = undefined
      submitting = false
      if (!stopped) await load(false, true)
      await refreshBoard()
    }
  }
  let menuRevision, menuConfirmation
  function renderMenuActions(locked) {
    const el = $('menuActions')
    el.hidden = history || !terminal || !(snap?.resumeMenu || snap?.menuActions?.length)
    if (snap?.fullAccessPending && !terminal) {
      menuRevision = snap.revision
      el.replaceChildren()
      return
    }
    if (el.hidden) {
      if (!snap?.overlay) menuRevision = menuConfirmation = undefined
      return
    }
    if (menuRevision !== snap.revision || !el.childElementCount) {
      menuRevision = snap.revision
      menuConfirmation = undefined
      const labels = {
        resume: snap.menuOwned
          ? '接管菜单'
          : snap.resumeMenu === 'permissions'
            ? '继续选择权限'
            : snap.resumeMenu === 'model'
              ? '继续选择模型'
              : '继续操作',
        up: '↑',
        down: '↓',
        left: '←',
        right: '→',
        pageUp: '上一页',
        pageDown: '下一页',
        select: '选择当前项',
        toggle: '切换启用状态',
        insert: '插入到草稿',
        submit: snap.menuForm === 'Name thread' ? '确认改名' : '开始审查',
      }
      const field = snap.menuForm === 'Name thread' ? '新会话名称' : '自定义审查要求'
      el.innerHTML =
        (snap.menuForm
          ? '<input maxlength="240" autocomplete="off" aria-label="' +
            field +
            '" placeholder="' +
            field +
            '">'
          : '') +
        (snap.resumeMenu ? ['resume'] : snap.menuActions)
          .map((k) => '<button type="button" data-menu="' + esc(k) + '">' + esc(labels[k]) + '</button>')
          .join('')
    }
    for (const child of el.children) child.disabled = !!locked
  }
  $('menuActions').onclick = (e) => menuAction(e.target.closest('[data-menu]'))
  async function menuAction(button) {
    if (
      !button ||
      button.disabled ||
      submitting ||
      !snap ||
      snap.revision !== menuRevision ||
      history ||
      stopped
    )
      return
    const choice = button.dataset.menu
    if ((choice === 'resume' && snap.menuOwned) || choice === 'toggle') {
      if (menuConfirmation !== choice) {
        menuConfirmation = choice
        button.textContent = choice === 'resume' ? '确认从其他页面接管' : '确认立即更改'
        return
      }
    }
    const text = $('menuActions').querySelector('input')?.value.trim()
    if (choice === 'submit' && !text) return note('请先填写内容。', true)
    const previous = snap.revision
    submitting = true
    ++serial
    updating = false
    note('')
    controls()
    try {
      const result = await request('action', {
        op: 'menu',
        session,
        choice,
        revision: previous,
        menuToken,
        confirmed: true,
        text,
      })
      if (stopped) return
      menuToken = result.menuToken
      if (result.skill) {
        draft.value = result.skill + ' ' + draft.value
        revision = result.revision
        resize()
      } else if (hasContent() && revision === previous && result.revision) revision = result.revision
    } catch (e) {
      if (!stopped) note(e.message, true)
    } finally {
      submitting = false
      if (!stopped) await load(false, true)
    }
  }
  function canResumeReply() {
    return (
      !!snap?.resumeReply &&
      leases.has(session) &&
      !uploads.length &&
      !history &&
      normalizedCommand(draft.value) === snap.resumeReply
    )
  }
  function controls() {
    const mine = snap?.mine && leases.has(session),
      other = snap?.manual && !mine
    const resume = canResumeReply()
    const stale = !resume && hasContent() && revision !== snap?.revision
    const menu = snap?.modelMenu || preview
    const locked = submitting || saving || snap?.pending || syncLost
    const ready = !!snap?.ready && !locked && !history
    const canFollowup = !!snap?.canFollowup && !locked && !history
    const survey = agy && snap?.canSkipSurvey && !history && !syncLost
    const sendable = ready || canFollowup || ((survey || resume) && !locked)
    $('skipSurvey').hidden = !survey || !!locked || !!editing || loadingFiles
    const current = entry()
    const state = snap?.fullAccessPending ? 'blocked' : snap?.status || current?.agent.status || a.status
    renderInteraction(locked || editing || loadingFiles)
    const pendingQuestion =
      snap && !history && !syncLost ? !!snap.interaction?.question : !!current?.agent.pendingQuestion
    const dot = pendingQuestion
      ? 'attention'
      : ['idle', 'done'].includes(state)
        ? current?.review
          ? 'unread'
          : 'idle'
        : state
    $('agentState').innerHTML =
      `<i class="dot ${esc(dot)}"></i>${esc(statusLabel({ ...a, status: state, pendingQuestion }))}`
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
    $('resultActions').hidden = !snap || history || !!editing || !!snap?.overlay || !!snap?.interaction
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
    const page = terminal ? snap?.historyPage : conversation.current?.historyPage
    const noRecord = !terminal && !page?.next && !page?.reason
    const reading = history && updating
    const end = {
      start: '已到可读取的最早记录',
      partial: 'Herdr 仅返回了部分历史',
      limit: '已到本次回读上限',
      working: '正在执行，空闲后可查看更早的消息',
      unavailable: 'Herdr 暂时只能读取当前屏幕',
    }[page?.reason]
    $('historyEdge').hidden = noRecord || !snap || !!snap.overlay || !!menu || state === 'update'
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
    $('past').hidden = noRecord || history || !!end || state === 'update'
    $('latest').hidden = !history
    for (const id of ['past', 'latest', 'reload']) $(id).disabled = !!locked || (updating && history)
    if (editing || menu || loadingFiles || !snap || snap.overlay) $('past').disabled = true
    if (syncLost) $('reload').disabled = false
    $('showChat').disabled = $('showRaw').disabled = reading
    $('accept').hidden = !(stale && sendable && !other)
    $('retake').hidden = !(sendable && other)
    $('giveBack').hidden = history || !mine || !!locked
    $('dismissMenu').hidden = !!menu || !snap?.canDismiss || !!locked || history
    renderMenuActions(locked || editing || loadingFiles)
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
    $('compose').hidden =
      (!!snap?.overlay && !menu) || history || (!!snap?.interaction && snap.interaction.kind !== 'queued')
    draft.readOnly = !!(submitting || saving || snap?.pending || menu)
    updateLimit()
    const input = normalizedCommand(draft.value)
    const command = native && !uploads.length && input
    const working = state === 'working' && supported
    const previewCommand = command === '/model'
    const queue = working && !input.startsWith('/') && snap?.queue?.proof
    interrupt.hidden = !working || !snap?.canInterrupt || history || !!menu
    interrupt.disabled = interrupt.hidden || !!locked || !!editing || loadingFiles
    steer.hidden =
      !queue || !snap?.canFollowup || history || !!menu || !!editing || !!planned || !!other || !!stale
    const sendLabel = resume ? '继续发送' : queue ? '排队发送' : '发送回复'
    if (send.title !== sendLabel) {
      send.title = sendLabel
      send.setAttribute('aria-label', sendLabel)
      $('keyTip').textContent = queue ? 'Enter 排队 · Shift + Enter 换行' : 'Enter 发送 · Shift + Enter 换行'
    }
    send.disabled =
      tooLong() ||
      !!menu ||
      !!planned ||
      !!locked ||
      !!editing ||
      !!other ||
      loadingFiles ||
      (supported && !uploads.length && commandFor(input, a.name)?.name === '/clear'
        ? !snap?.canReset || stale
        : codex && command === '/permissions'
          ? !snap?.canPermissions
          : agy && command === '/effort'
            ? !snap?.canEffort
            : command === '/model'
              ? !(snap?.canModel || snap?.status === 'working')
              : !sendable || !!stale || !hasContent() || wrongTarget() || (working && input.startsWith('/')))
    steer.disabled = steer.hidden || !canFollowup || loadingFiles
    $('plannedModel').hidden = !planned || !!menu || history || !!snap?.interaction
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
                ? snap.fullAccessPending && snap.resumeMenu
                  ? ''
                  : !terminal
                    ? '切回终端可操作菜单。'
                    : snap.resumeMenu || snap.menuActions?.length
                      ? ''
                      : snap.canDismiss
                        ? a.name + ' 菜单已打开。'
                        : '请在 Herdr 中操作或关闭此菜单。'
                : snap.interaction
                  ? terminal
                    ? '切回对话可处理此请求。'
                    : ''
                  : state === 'working'
                    ? workingHint()
                    : state === 'blocked'
                      ? '无法核对当前提示，请在 Herdr 中处理。处理后会自动恢复。'
                      : snap.resumePermissions
                        ? '点击「＋ → 会话权限」继续选择。'
                        : snap.resumeEffort
                          ? '终端已输入 /effort，点击下方按钮继续。'
                          : snap.resumeModel
                            ? '终端已输入 /model，点模型名继续选择。'
                            : survey
                              ? stale
                                ? '会话有更新，确认后可发送。'
                                : hasContent() && !input.startsWith('/')
                                  ? '发送时会自动跳过评价。'
                                  : 'agy 邀请你评价 CLI。'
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
    let guidance = hint
    if (syncLost) guidance = '同步中断，正在重试。'
    else if (!locked && !history) {
      if (snap?.controlsOffline) guidance = '原始消息可读，正在重新连接终端。'
      else if (snap?.waitingEcho) guidance = '正在核对终端草稿，请稍候…'
      else if (state === 'quota' && ready && !hint && !menu)
        guidance = snap.canModel ? '可切换模型，或等额度恢复后再试。' : '请等额度恢复后再试。'
      else if (snap?.resumeReply)
        guidance = resume
          ? '已核对终端草稿，再次发送即可提交，不会重复粘贴。'
          : '与终端草稿不一致，恢复原文并移除附件后可继续发送。'
    }
    $('guidance').textContent = guidance
    $('guidance').hidden = !guidance
    $('showChat').setAttribute('aria-pressed', String(!terminal))
    $('showRaw').setAttribute('aria-pressed', String(terminal))
    const receipt = $('controlReceipt')
    const info = snap?.receipt
    receipt.hidden = terminal || history || !info || !!snap?.interaction
    if (!receipt.hidden) {
      receipt.className = 'chat-status chat-' + info.kind
      const label = info.text + (info.detail ? ' · ' + info.detail : '')
      if (receipt.textContent !== label) receipt.textContent = label
    }
    $('syncText').classList.toggle('waiting', !terminal && !history && chatWaiting && !!conversation.current)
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
    if (c.name === '/permissions' && snap?.canPermissions) return changePermission('open', false, true)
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
    options = commandsFor(a.name).filter(
      (c) => c.name.startsWith(query) || (c.name === '/clear' && '/new'.startsWith(query)),
    )
    if (query === '/new') return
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
    // Multiple edits can happen before ResizeObserver sees the smaller
    // composer. Measure the actual reading position before layout changes.
    const pinned = !history && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48
    if (offerFile) note('')
    if (!hasContent()) revision = undefined
    else if (!revision) revision = snap?.revision
    if (menu) suggest()
    resize()
    controls()
    if (pinned) {
      feed.scrollTop = feed.scrollHeight
      updateReadingPosition()
    }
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
      return true
    } catch {
      if (!stopped) note('无法读取附件。', true)
    } finally {
      loadingFiles = false
      if (!stopped) updateDraft()
    }
  }
  // A terminal can drop rows at the top as it appends at the bottom.
  // Keep the first surviving visible message at the same viewport offset.
  function readingAnchor() {
    const view = feed.getBoundingClientRect()
    const visible = []
    for (const row of chat.children) {
      const rect = row.getBoundingClientRect()
      if (rect.top >= view.bottom) break
      if (rect.bottom > view.top) visible.push([row, rect.top])
    }
    return () => {
      for (const [row, y] of visible) {
        if (row.parentNode !== chat) continue
        feed.scrollTop += row.getBoundingClientRect().top - y
        break
      }
    }
  }
  async function load(past = false, force = false, keepPosition = false) {
    if (
      stopped ||
      submitting ||
      (history && updating) ||
      (!force && (updating || history || document.hidden))
    )
      return
    const rawHistory = past && (history ? liveView : terminal)
    const cursor = past
      ? (rawHistory ? (history ? snap?.historyPage : undefined) : conversation.current?.historyPage)?.next
      : undefined
    if (past && !rawHistory && !cursor) return
    const n = ++serial
    let received = false
    updating = true
    const switched = history !== past
    if (switched && past) liveView = terminal
    if (switched && !past) {
      terminal = liveView
      chatPosition = undefined
    }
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
      // Native history never touches the terminal. Live controls and
      // conversation have separate failure modes and independent sources.
      const [screenResult, recordResult] = await Promise.allSettled([
        past && !rawHistory
          ? { ...snap, ready: false, historyPage: undefined }
          : request('screen', {
              session,
              history: past,
              controlsOnly: true,
              cursor: rawHistory ? cursor : undefined,
              lease: leases.get(session),
              menuToken,
            }),
        rawHistory ? undefined : conversation.read(cursor, force || switched),
      ])
      if (stopped || n !== serial) return
      const fatal = (r) => r.status === 'rejected' && r.reason?.status >= 400 && r.reason.status < 500
      if (fatal(screenResult)) throw screenResult.reason
      if (fatal(recordResult) || (past && recordResult.status === 'rejected')) throw recordResult.reason
      const offline = screenResult.status === 'rejected'
      if (offline && (past || (!recordResult.value?.messages && !conversation.current)))
        throw screenResult.reason
      const data = offline
        ? { text: '', controlsOffline: true, complete: false, ready: false, status: a.status }
        : screenResult.value
      const previousRecord = conversation.current
      const records = rawHistory ? conversation.current : conversation.accept(recordResult.value, past)
      chatWaiting = !records || !!records.waiting
      received = true
      const content = terminal ? raw : chat
      const height = content.offsetHeight
      const top = feed.scrollTop
      if (rawHistory && data.historyPage?.prepend) data.text += snap.text
      const follow = (force && !keepPosition) || !snap || feed.scrollHeight - top - feed.clientHeight < 48
      const reconnecting = syncLost
      syncLost = offline
      if (data.waitingEcho || data.resumeReply) {
        if (!snap?.waitingEcho && !snap?.resumeReply) note('')
      } else if (!past && !data.controlsOffline && !data.mine && !data.pending) leases.delete(session)
      if (data.model) modelName = data.model
      if (data.interaction?.kind === 'stop-task' && snap?.interaction?.kind !== 'stop-task') terminal = false
      if (data.status === 'update' && snap?.status !== 'update') terminal = false
      if (data.fullAccessPending) {
        if (!snap?.fullAccessPending || data.modelMenu) terminal = false
        if (!snap?.fullAccessPending) note('')
      } else if (data.overlay && !data.modelMenu) terminal = true
      else if (snap?.overlay && !snap?.modelMenu) terminal = false
      if (!snap && !past && !switched && !revision && hasContent() && data.ready) revision = data.revision
      if (
        !past &&
        !switched &&
        !chatWaiting &&
        records?.sourceId &&
        records.sourceId === previousRecord?.sourceId &&
        records.recordId === previousRecord.recordId &&
        data.draftContext &&
        data.draftContext === snap?.draftContext &&
        revision &&
        revision === snap.revision &&
        snap.ready &&
        data.ready &&
        !reconnecting
      )
        revision = data.revision
      snap = data
      if (!past) updateContext(data.contextUsed)
      displayedReview = past || data.overlay ? undefined : review
      const rawChanged = raw.textContent !== data.text.trimEnd()
      if (rawChanged) raw.textContent = data.text.trimEnd()
      const key = records?.messages
        ? JSON.stringify(records.messages)
        : 'pending:' + !!data.text + ':' + recordResult.status
      let changed = false,
        restore
      if (!rawHistory && painted !== key) {
        if (!past && !follow && top > 0 && !terminal && !chat.hidden) restore = readingAnchor()
        painted = key
        if (!records?.messages) {
          const reason =
            recordResult.status === 'rejected' ? '暂时无法读取原始消息' : '未能核对这个窗口的原始消息'
          chat.innerHTML = `<div class="chat-empty"><p>${reason}，正在自动重试。</p>
            ${data.text ? '<button type="button" class="btn" id="viewTerminal">查看实时终端</button>' : ''}
            <button type="button" class="btn" id="retryTranscript">重新同步</button></div>`
          if (data.text) $('viewTerminal').onclick = () => $('showRaw').click()
          $('retryTranscript').onclick = () => $('reload').click()
        } else changed = paintChat(chat, records.messages, { icon, esc, notify: note, agent: a.name })
      }
      $('syncText').textContent = past ? '历史记录' : chatWaiting ? '同步中…' : '原始消息'
      newContent.textContent = data.interaction?.question ? '有问题待回答' : '有新内容'
      if (!past && !follow && (data.interaction?.question || (terminal ? rawChanged : changed)))
        newContent.hidden = false
      show(
        terminal,
        !past &&
          follow &&
          (terminal
            ? rawChanged
            : changed || switched || (force && !keepPosition) || !!data.interaction || !!data.receipt),
      )
      restore?.()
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
      // Keep the last screen for reading on transport errors only. Never
      // reuse it for writes, or on access/session changes (4xx).
      syncLost = !received && !!snap && (!e.status || e.status >= 500)
      if (syncLost) {
        $('syncText').textContent = '上次画面'
        return
      }
      snap = undefined
      conversation.clear()
      painted = ''
      if (!past) updateContext(undefined)
      $('syncText').textContent = '同步失败'
      raw.textContent = chat.textContent = e.message
      controls()
    } finally {
      if (!stopped && n === serial) {
        updating = false
        controls()
        if (past) historyTop = feed.scrollTop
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
    if (saving || stopped || submitting || syncLost) return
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
  async function changePermission(choice, confirmed = false, fromCommand = false) {
    if (!snap || stopped || syncLost || submitting || saving || loadingFiles || history || editing) return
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
      if (fromCommand) {
        draft.value = ''
        revision = undefined
        resize()
      }
      if (hasContent() && revision === previous) revision = result.revision
      if (result.notice) note(result.notice)
      else if (choice !== 'open' && choice !== 'cancel')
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
        const live = await request('screen', { session, menuToken, controlsOnly: true })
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
    if (!snap || stopped || submitting || syncLost || history) return
    if (op === 'interrupt' && (interrupt.hidden || interrupt.disabled || composing)) return
    const skipping = op === 'skipSurvey'
    if (skipping && ($('skipSurvey').hidden || composing)) return
    const compacting = op === 'compact'
    if (compacting && ($('compactContext').disabled || composing)) return
    const resetting = op === 'reset' || op === 'resetCommand'
    if (resetting && (!snap.canReset || composing || loadingFiles || editing || saving || snap.pending))
      return
    if (
      op === 'resetCommand' &&
      (uploads.length || commandFor(normalizedCommand(draft.value), a.name)?.name !== '/clear')
    )
      return
    const replying = op === 'reply'
    const resume = replying && canResumeReply()
    const promoting = op === 'promote'
    const sending = replying || compacting || promoting || resetting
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
      if (!uploads.length && commandFor(text, a.name)?.name === '/clear') return tools.askReset(true)
      if (text === '/permissions' && codex && !uploads.length) return changePermission('open', false, true)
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
      if (op === 'interrupt') {
        await request('action', { session, op, revision: rev })
        return note('已请求停止生成')
      }
      if (skipping || (replying && snap.canSkipSurvey)) {
        const skipped = await post('interact', rev, { choice: 'skip', confirmed: true })
        if (stopped) return
        if (!skipped.ok || !skipped.revision) return note('未能核对输入框，请查看终端。', true)
        if (revision === rev) revision = skipped.revision
        rev = skipped.revision
        if (skipping) return note('已跳过评价')
      }
      if (sending && !snap.mine && !resume) {
        const taken = await post('take', rev)
        leases.set(session, taken.lease)
        rev = taken.revision
        if (stopped) {
          await post('release', rev)
          return
        }
      }
      // Native controls must never submit the local draft or attachments.
      const data = promoting
        ? await post('reply', rev)
        : resetting
          ? await post('reply', rev, { text: '/clear', confirmed: true })
          : compacting
            ? await post('reply', rev, { text: '/compact', images: [] })
            : await post(
                op,
                rev,
                replying
                  ? {
                      resume: resume || undefined,
                      text: normalizedCommand(draft.value),
                      images: uploads.filter((f) => f.image).map((f) => f.url),
                      files: uploads.filter((f) => !f.image).map((f) => ({ name: f.name, data: f.url })),
                    }
                  : op === 'dismiss'
                    ? { menuToken }
                    : {},
              )
      if (data.lease) leases.set(session, data.lease)
      else leases.delete(session)
      if (replying || op === 'resetCommand') drafts.delete(session)
      if (resetting) {
        conversation.clear()
        painted = ''
        chat.replaceChildren()
      }
      if (stopped) return
      if (replying) {
        menuToken = data.menuToken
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
      if (resetting) {
        if (op === 'resetCommand') {
          draft.value = ''
          revision = undefined
          resize()
        }
        planned = undefined
        menuToken = undefined
        terminal = false
        note('已提交 /clear，正在刷新对话。')
      }
      if (compacting) note('已提交压缩，用量会自动更新。')
      if (op === 'dismiss') {
        menuToken = data.menuToken
        terminal = false
      }
    } catch (e) {
      if (!stopped)
        note(
          op === 'interrupt' && (!e.status || e.status >= 500)
            ? '未能确认停止结果，请核对会话。'
            : sending && (!e.status || e.status >= 500)
              ? '送达情况未确认，请先核对会话，避免重复发送。'
              : e.message,
          true,
        )
      if (!stopped && replying && e.status === 422 && draft.value.trim()) offerFile = true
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
    // Keep browser copy and IME operations local.
    if (
      e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === 'c' &&
      !e.repeat &&
      !interrupt.disabled &&
      draft.selectionStart === draft.selectionEnd &&
      !window.getSelection()?.toString()
    ) {
      e.preventDefault()
      return void act('interrupt')
    }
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
    if (e.isComposing || e.keyCode === 229 || document.querySelector('dialog[open]')) return
    if (supported && tools.keys(e)) return
    if (
      native &&
      !models.hidden &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      (e.target === document.body || e.target === modelButton || models.contains(e.target)) &&
      ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)
    ) {
      const choices = Array.from(models.querySelectorAll('.model-options button:enabled'))
      if (!choices.length) return
      e.preventDefault()
      const i = choices.indexOf(document.activeElement)
      const last = choices.length - 1
      const at =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? last
            : e.key === 'ArrowUp'
              ? i <= 0
                ? last
                : i - 1
              : (i + 1) % choices.length
      choices[at].focus({ preventScroll: true })
      choices[at].scrollIntoView({ block: 'nearest' })
      return
    }
    if (e.key === 'Escape' && (snap?.modelMenu || preview)) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat)
        void selectModel(codex && snap?.modelMenu && snap.modelMenu.kind !== 'model' ? 'back' : 'cancel')
    }
  }
  document.addEventListener('keydown', escapeMenu, true)
  root.addEventListener('pointerdown', outside)
  if (supported) {
    $('makeAttachment').onclick = async () => {
      const body = draft.value
      if (!body.trim() || $('makeAttachment').hidden) return
      const file = new File([body], '消息.txt', { type: 'text/plain' })
      if ((await addAttachments([file])) && !stopped && draft.value === body) {
        draft.value = '请阅读附件「消息.txt」中的消息并回复。'
        updateDraft()
        draft.select()
      }
    }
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
  let chatPosition
  $('showChat').onclick = () => {
    if (!terminal) return
    show(false, chatPosition == null)
    if (chatPosition != null) feed.scrollTop = chatPosition
    if (history) historyTop = feed.scrollTop
    chatPosition = undefined
    updateReadingPosition()
  }
  $('showRaw').onclick = () => {
    if (terminal) return
    chatPosition = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 1 ? undefined : feed.scrollTop
    show(true, true)
    if (history) historyTop = feed.scrollTop
  }
  $('older').onclick = $('past').onclick = () => load(true, true)
  const backToLive = () => load(false, true)
  $('backLive').onclick = $('latest').onclick = backToLive
  $('reload').onclick = () => load(false, true, !history)
  $('skipSurvey').onclick = () => act('skipSurvey')
  $('giveBack').onclick = () => act('release')
  $('retake').onclick = () => act('retake')
  $('dismissMenu').onclick = () => act('dismiss')
  $('accept').onclick = () => {
    revision = snap.revision
    controls()
  }
  interrupt.onclick = (e) => {
    if (e.detail <= 1) void act('interrupt')
  }
  send.onclick = () => act('reply')
  steer.onclick = () => act('promote')
  $('jump').onclick = () => {
    feed.scrollTop = feed.scrollHeight
    updateReadingPosition()
  }
  // The live jump button hides near the bottom. History exits only at the
  // actual edge, after downward movement beyond our own restored position.
  const atHistoryEnd = () =>
    history && !updating && !stopped && feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 2
  feed.onscroll = () => {
    if (stopped) return
    const down = feed.scrollTop > historyTop
    historyTop = feed.scrollTop
    if (down && atHistoryEnd()) return backToLive()
    updateReadingPosition()
  }
  // A short history (or a view already at the end) cannot scroll further.
  // Count a deliberate downward wheel or upward swipe there, never a tap.
  let swipe
  feed.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && e.deltaY > Math.abs(e.deltaX) && atHistoryEnd()) void backToLive()
    },
    { passive: true },
  )
  feed.addEventListener(
    'touchstart',
    (e) => {
      swipe = e.touches.length === 1 && atHistoryEnd() ? e.touches[0] : undefined
    },
    { passive: true },
  )
  feed.addEventListener(
    'touchend',
    (e) => {
      const start = swipe
      swipe = undefined
      const end = e.changedTouches[0]
      if (
        start &&
        end &&
        !e.touches.length &&
        start.clientY - end.clientY > Math.max(18, Math.abs(start.clientX - end.clientX)) &&
        atHistoryEnd()
      )
        void backToLive()
    },
    { passive: true },
  )
  const resume = () => {
    if (!history && !document.hidden) void load(false, true, true)
  }
  document.addEventListener('visibilitychange', resume)
  // iOS can resize only the visual viewport when the keyboard opens.
  const viewport = window.visualViewport
  function fitKeyboard() {
    if (!viewport || stopped || viewport.scale !== 1) return
    const follow = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 48
    root.style.height = viewport.height + 'px'
    root.style.top = viewport.offsetTop + 'px'
    if (follow && !history) feed.scrollTop = feed.scrollHeight
  }
  viewport?.addEventListener('resize', fitKeyboard)
  viewport?.addEventListener('scroll', fitKeyboard)
  fitKeyboard()
  // A growing draft, attachments and the soft keyboard all resize the feed.
  // Use its previous height so typing alone cannot detach a pinned reader.
  let previousHeight = feed.clientHeight
  const sizeObserver = new ResizeObserver(() => {
    if (stopped) return
    const pinned = feed.scrollHeight - feed.scrollTop - previousHeight < 48
    previousHeight = feed.clientHeight
    if (pinned && !history) feed.scrollTop = feed.scrollHeight
    updateReadingPosition()
  })
  sizeObserver.observe(feed)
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
    if (!removed && snap?.modelMenu && !snap.fullAccessPending && !submitting) cancelOnClose(snap.revision)
    stopped = true
    renderContext(undefined, true)
    clearTimeout(feedbackTimer)
    clearInterval(timer)
    sizeObserver.disconnect()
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
    conversation.clear()
    painted = ''
    raw.textContent = chat.textContent = attachments.textContent = draft.value = ''
  }
  return { refresh, dispose }
}
