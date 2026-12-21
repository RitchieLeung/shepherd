const valid = (n) => Number.isInteger(n) && n >= 0 && n <= 100
const tone = (n) => (!valid(n) ? 'missing' : n >= 90 ? 'high' : n >= 75 ? 'warm' : 'normal')
const label = (n) => (valid(n) ? '上下文已用 ' + n + '%，剩余 ' + (100 - n) + '%' : '上下文用量暂不可用')
function bar(n) {
  return `<svg class="context-track" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="6" rx="3"/><rect width="${valid(n) ? n : 0}" height="6" rx="3"/></svg>`
}
function ring(n) {
  return `<svg class="context-ring" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.8"/><circle cx="10" cy="10" r="7.8" pathLength="100" stroke-dasharray="${valid(n) ? n : 0} 100" transform="rotate(-90 10 10)"/></svg>`
}
const number = (n) => '<span class="context-value">' + (valid(n) ? n + '%' : '—') + '</span>'
export function meter(n, side) {
  return `<span class="context-meter ${tone(n)}" title="${label(n)}" role="img" aria-label="${label(n)}">${side ? bar(n) : '<span>上下文</span>' + bar(n) + number(n)}</span>`
}
export function contextControl(root, agent, onCompact) {
  const button = root.querySelector('#contextButton')
  const detail = root.querySelector('#contextDetails')
  const summary = root.querySelector('#contextSummary')
  const compact = root.querySelector('#compactContext')
  const reason = root.querySelector('#compactReason')
  function outside(e) {
    if (!button.contains(e.target) && !detail.contains(e.target)) toggle(false)
  }
  function toggle(open) {
    if (open === !detail.hidden) return
    detail.hidden = !open
    button.setAttribute('aria-expanded', String(open))
    for (const event of ['pointerdown', 'focusin']) {
      if (open) document.addEventListener(event, outside, true)
      else document.removeEventListener(event, outside, true)
    }
  }
  button.onclick = () => {
    button.focus({ preventScroll: true })
    toggle(detail.hidden)
  }
  const dismiss = () => {
    toggle(false)
    button.focus({ preventScroll: true })
  }
  button.onkeydown = detail.onkeydown = (e) => {
    if (e.key === 'Escape' && !detail.hidden) {
      e.preventDefault()
      e.stopPropagation()
      dismiss()
    }
  }
  compact.onclick = () => {
    if (detail.hidden || compact.disabled) return
    dismiss()
    onCompact()
  }
  let previous
  return (n, hidden, disabledReason) => {
    button.hidden = hidden
    if (hidden) toggle(false)
    compact.disabled = !!disabledReason
    reason.textContent = disabledReason || ''
    reason.hidden = !disabledReason
    if (previous === n && button.childElementCount) return
    previous = n
    button.className = 'context-meter ' + tone(n)
    button.setAttribute('aria-label', label(n))
    button.innerHTML = ring(n) + number(n)
    summary.innerHTML =
      '<strong>上下文用量</strong>' +
      (valid(n)
        ? `<span class="context-meter ${tone(n)}">${bar(n)}</span><div>已用 ${n}%<span>剩余 ${100 - n}%</span></div><small>来自 ${agent} 状态栏</small>`
        : '<p>当前状态栏没有可识别的上下文用量。</p>')
  }
}
