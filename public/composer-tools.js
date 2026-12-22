const modes = { manual: '手动确认', edits: '自动接受编辑', plan: '计划模式', auto: '自动模式' }
const permissions = {
  'Ask for approval': ['按需确认', '工作区内可编辑和执行命令，联网或越界写入前询问。'],
  'Approve for me': ['自动审批', '仅在检测到潜在风险时询问。'],
  'Full Access': ['完全访问', '可未经确认读写工作区外的文件、运行命令和联网。'],
  'Read Only': ['只读', '可读取工作区，编辑或联网前询问。'],
}
export function permissionLabel(name) {
  return modes[name] || permissions[name]?.[0]
}
export function composerTools({ root, agent, icon, esc, chooseFile, change, closeHints }) {
  const button = root.querySelector('#moreButton')
  const panel = root.querySelector('#plusMenu')
  let view = '',
    selected,
    snapshot,
    lastKey,
    locked = false
  const focusFirst = () => panel.querySelector('button:enabled')?.focus({ preventScroll: true })
  const header = (text, back) =>
    '<div class="model-head">' +
    (back
      ? '<button type="button" data-task="back" aria-label="返回">' + icon('chevron-left', 17) + '</button>'
      : '') +
    '<b>' +
    text +
    '</b><span class="grow"></span><button type="button" data-task="close" aria-label="关闭菜单">' +
    icon('x', 16) +
    '</button></div>'
  function draw() {
    const menu = snapshot?.modelMenu
    const mode = permissionLabel(snapshot?.permissionMode)
    const key = JSON.stringify([
      view,
      selected,
      menu,
      snapshot?.canPermissions,
      snapshot?.canAttach,
      snapshot?.ready,
      mode,
      snapshot?.status,
      snapshot?.draft,
    ])
    panel.hidden = !view
    button.setAttribute('aria-expanded', String(!!view))
    if (key !== lastKey) {
      lastKey = key
      panel.classList.toggle('expanded', !!view && view !== 'main')
      if (!view) panel.replaceChildren()
      else if (view === 'main') {
        const hint = snapshot?.canPermissions
          ? mode || ''
          : snapshot?.status === 'working'
            ? '执行中'
            : snapshot?.draft
              ? '终端有输入'
              : '暂不可用'
        panel.innerHTML =
          '<button type="button" data-task="attach" ' +
          (snapshot?.ready && !snapshot.canAttach ? 'data-blocked' : '') +
          '>' +
          icon('image', 18) +
          '添加图片和文件</button>' +
          '<button type="button" aria-label="会话权限" data-task="permissions" ' +
          (snapshot?.canPermissions ? '' : 'data-blocked') +
          '>' +
          icon('shield-check', 18) +
          '会话权限<span class="grow"></span><small>' +
          hint +
          '</small>' +
          icon('chevron-right', 15) +
          '</button>'
      } else if (view === 'modes') {
        panel.innerHTML =
          header('会话权限', true) +
          '<p>当前为' +
          mode +
          '。按 ' +
          esc(agent) +
          ' 的 Shift+Tab 顺序切换一次，可能放宽操作权限。</p>' +
          '<button class="apply" type="button" data-task="cycle">切换到下一模式</button>'
      } else if (selected) {
        const danger = selected === 'Full Access'
        const [name, detail] = permissions[selected]
        panel.innerHTML =
          header('切换到「' + name + '」？', true) +
          '<p>仅当前 Codex 会话。' +
          detail +
          (danger ? ' 请确认你信任该工作区和正在执行的任务。' : '') +
          '</p>' +
          '<button type="button" class="apply ' +
          (danger ? 'danger' : '') +
          '" data-task="confirm">' +
          (danger ? '确认开启完全访问' : '确认切换') +
          '</button>'
      } else if (menu?.kind === 'permissions') {
        panel.innerHTML =
          header('会话权限', false) +
          (menu.items.some((item) => item.current) ? '' : '<p>Codex 未标明当前权限，选择后需确认。</p>') +
          '<div class="permission-list">' +
          menu.items
            .map(({ name, current }) => {
              const [title, detail] = permissions[name]
              return (
                '<button type="button" data-permission="' +
                esc(name) +
                '" aria-pressed="' +
                !!current +
                '"><span><b>' +
                title +
                '</b><small>' +
                detail +
                '</small></span>' +
                (current ? icon('check', 17) : '') +
                '</button>'
              )
            })
            .join('') +
          '</div>'
      }
    }
    for (const el of panel.querySelectorAll('button')) el.disabled = locked || el.hasAttribute('data-blocked')
  }
  function show(next) {
    view = next
    selected = undefined
    draw()
  }
  function close() {
    if (locked) return
    if (view === 'codex') void change('cancel')
    else show('')
  }
  function back() {
    if (selected) show('codex')
    else if (view === 'modes') show('main')
    else return close()
    focusFirst()
  }
  button.onclick = () => {
    if (view) return close()
    closeHints()
    button.focus({ preventScroll: true })
    show('main')
  }
  panel.onclick = (e) => {
    const target = e.target.closest('button')
    if (!target || locked || target.disabled) return
    const { task, permission } = target.dataset
    if (permission) {
      if (target.getAttribute('aria-pressed') === 'true') return close()
      selected = permission
      draw()
      focusFirst()
    } else if (task === 'attach') {
      show('')
      chooseFile()
    } else if (task === 'permissions') {
      if (agent === 'Codex') {
        show('')
        void change('open')
      } else {
        show('modes')
        focusFirst()
      }
    } else if (task === 'confirm' && selected) void change(selected, true)
    else if (task === 'cycle' && view === 'modes') {
      show('')
      void change('nextMode')
    } else if (task === 'back') back()
    else if (task === 'close') close()
  }
  function keys(e) {
    if (!view) return false
    if (e.key === 'Escape') {
      if (!e.repeat && !locked) back()
      if (!view) button.focus({ preventScroll: true })
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const list = Array.from(panel.querySelectorAll('button:enabled'))
      const i = list.indexOf(document.activeElement)
      list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
    } else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  return {
    keys,
    outside(e) {
      if (
        view &&
        !button.contains(e.target) &&
        !panel.contains(e.target) &&
        !e.target.closest('[data-do="close"], [data-do="manage"]')
      )
        close()
    },
    update(snap, disabled, hidden) {
      const previous = snapshot
      snapshot = snap
      locked = !!disabled
      const opened = snap?.modelMenu?.kind === 'permissions'
      button.disabled = locked || hidden
      if (
        hidden ||
        (view === 'codex' && !opened) ||
        (view === 'modes' && (!snap?.canPermissions || previous?.revision !== snap.revision))
      )
        show('')
      else if (opened && (view !== 'codex' || previous?.revision !== snap.revision)) {
        show('codex')
        if (!locked) focusFirst()
      } else draw()
    },
  }
}
