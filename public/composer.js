import { $, el, icon, btn, action, toast } from './board.js'
import { stage, commands, submissionKey } from './model.js'
import { ALLOWED_ATTACHMENT_EXTS, providerByApp } from './providers.js'
import { releaseWriter, submitOnce } from './transport.js'

const drafts = new Map()

export function saveDraft(sessionId, text, images) {
  if (!sessionId) return
  if (text || images.length) drafts.set(sessionId, { text, images })
  else drafts.delete(sessionId)
}

export function loadDraft(sessionId) {
  return drafts.get(sessionId) || null
}

export function createComposer({
  getActive,
  getCurrent,
  isReading,
  notice,
  activity,
  keyboard,
  acquire,
  send,
  latest,
  startCompact,
  hasCompacting,
  clearCompacting,
}) {
  const draft = $('#draft')
  let sel = 0

  function updateForm() {
    const v = getActive()
    const row = getCurrent()
    const reading = isReading()
    draft.style.height = 'auto'
    draft.style.height = (draft.scrollHeight || 32) + 'px'
    $('#send').disabled = !v?.online || v.busy || v.preparing || !(draft.value.trim() || v.images.length)
    const caption = v?.busy ? '发送中' : v?.images.length && !reading ? '粘贴' : '发送'
    activity()
    $('#send').ariaLabel = $('#send').title = caption
    $('#add').disabled = !!(v?.busy || v?.preparing)
    const hint = $('#hint')
    if (hint && row) {
      const bang = !v?.blocked && draft.value.startsWith('!')
      hint.classList.toggle('warn', bang)
      if (bang) {
        hint.textContent = '! 开头将作为本地终端命令执行（不发给模型）'
      } else {
        const provider = providerByApp(row.app)
        hint.textContent = v?.working
          ? provider?.workingHint || 'Enter 排队 · ⌘ / Ctrl + Enter 插队'
          : 'Enter 发送 · Shift + Enter 换行'
      }
    }
    $('#previews').replaceChildren(
      ...(v?.images || []).map((src, i) => {
        const b = el('button')
        b.title = '移除附件'
        if (typeof src === 'string') {
          const image = el('img')
          image.src = src
          b.append(image)
        } else b.append(icon('paperclip'), el('small', '', src.name))
        b.append(el('span', '', '×'))
        b.onclick = () => {
          if (!v.busy) {
            v.images.splice(i, 1)
            updateForm()
          }
        }
        return b
      }),
    )
  }

  function hints() {
    const row = getCurrent()
    const box = $('#hints')
    const list =
      row && /^\/[\w-]*$/.test(draft.value)
        ? commands(row.app).filter(([k]) => k.startsWith(draft.value.slice(1)))
        : []
    box.hidden = !list.length
    box.replaceChildren(
      ...list.map(([k, t], i) =>
        btn(
          '/' + k + '　' + t,
          '',
          () => {
            draft.value = '/' + k
            box.hidden = true
            draft.focus()
            updateForm()
          },
          i === sel ? 'chosen' : '',
        ),
      ),
    )
    box.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' })
  }

  async function submit(command, alternate = false) {
    const v = getActive()
    const row = getCurrent()
    const reading = isReading()
    if (!v || !row || (reading && v.blocked)) return
    const text = command ?? draft.value,
      media = !command && v.images.length
    if (!v.online || v.busy || v.preparing || (!text.trim() && !media)) return

    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) return notice('输入包含控制字符，请移除后再发。')
    const slash = !media && text.startsWith('/') && !text.includes('\n')
    const working = v.working && !slash && !v.attention && reading
    // Core's quiet-output startup gate never settles during welcome animations.
    // Use the guarded chat transaction only once the TUI enables paste.
    const firstPrompt = row.state === 'idle' && row.turn === 0 && v.term.modes.bracketedPasteMode
    // terminal.send also cannot guard the done state.
    const native =
      !!command ||
      slash ||
      media ||
      v.attention ||
      !reading ||
      v.peek ||
      working ||
      firstPrompt ||
      row.state === 'done'
    const provider = providerByApp(row.app)
    const delivery = working
      ? alternate
        ? provider?.workingAlternate || 'steer'
        : provider?.workingDefault || 'queue'
      : 'send'
    const sendFiles = media && reading
    if (sendFiles && (v.attention || v.peek || !v.term.modes.bracketedPasteMode)) {
      return notice(
        v.attention || v.peek
          ? '请先处理或关闭终端菜单，再发送附件。'
          : '终端还没准备好接收附件，请稍后再试。',
      )
    }
    const reset = slash && ['/new', '/clear'].includes(text.trim())
    if (reset && reading && v.working) return toast('请先等待当前操作结束')
    const compact = reading && slash && text.trim().split(/\s+/)[0] === '/compact'
    if (compact && (v.working || hasCompacting(row.id) || v.peek)) return toast('请先等待当前操作结束')
    if (v.attention && reading && slash) {
      keyboard(true)
      return notice('请先完成当前终端提示。')
    }

    v.busy = true
    v.uploading = sendFiles
    const pending = compact ? startCompact(row) : null
    updateForm()
    notice()
    $('#hints').hidden = true
    try {
      if (native) {
        if (reading && slash && !compact) {
          v.resetting = reset
          keyboard(true)
        }
        try {
          await acquire(v)
        } catch {
          throw Object.assign(Error('writer unavailable'), { stage: 'refused' })
        }
        if (media) {
          await send(v, {
            expected: { turn: row.turn, state: row.state },
            files: v.images.map((s) =>
              typeof s === 'string' ? s.split(',')[1] : { ext: s.ext, data: s.data },
            ),
            caption: text,
            delivery: sendFiles ? delivery : undefined,
          })
          if (!sendFiles) toast('已粘贴到终端，按 Enter 提交')
        } else {
          if (!v.term.modes.bracketedPasteMode && text.includes('\n')) return notice('请逐行输入。')
          const expected = { turn: row.turn, state: row.state }
          const plain = slash || !v.term.modes.bracketedPasteMode
          if (!v.attention && (!v.working || (reading && !slash))) {
            // Keep paste and submit in the same request even on slow networks.
            await send(v, { caption: text, plain, delivery, expected })
          } else {
            const payload = plain ? text : '\x1b[200~' + text + '\x1b[201~'
            await send(v, { text: payload, expected })
            await new Promise((resolve) => setTimeout(resolve, 230))
            if (getActive() !== v) return
            await send(v, { text: submissionKey(row.app, delivery), expected })
          }
        }
      } else {
        const ticket = v.ticket
        const sent = await submitOnce((requestId) =>
          action(
            'message',
            { id: row.id, state: row.state, turn: row.turn, text, ticket, requestId },
            AbortSignal.timeout(85000),
          ),
        )
        if (getActive() === v && sent.started === false) toast('已提交，暂未收到开始信号。可在终端查看。')
      }
      if (getActive() !== v) return
      if (!command) {
        if ((!media || sendFiles) && stage(row) === 'unread')
          action('read', { id: row.id, turn: row.turn }).catch(() => {})
        if (draft.value === text) draft.value = ''
        v.images.length = 0
      }
      v.dirty = true
      latest()
    } catch (error) {
      if (reset && error.stage === 'refused' && getActive() === v && isReading() && !v.blocked)
        keyboard(false)
      if (pending) clearCompacting(row.id, pending)
      if (getActive() === v) {
        if (error.stage === 'pasted') {
          keyboard(true)
          notice('终端状态已变化，已写入内容但未按回车。请勿重复粘贴。')
        } else if (error.stage === 'refused') notice('未写入终端，草稿已保留。请检查会话状态。')
        else notice('连接中断，无法确认是否送达。草稿已保留，请勿重复发送。')
      }
    } finally {
      v.busy = false
      v.uploading = false
      if (getActive() === v) {
        // Do not keep a hidden exclusive input stream open after a chat send.
        if (v.ticket && (document.hidden || (isReading() && !v.peek && !v.attention))) releaseWriter(v)
        updateForm()
      }
    }
  }

  async function addAttachments(files) {
    const v = getActive()
    if (!v?.online || v.busy || v.preparing) return
    v.preparing = true
    updateForm()
    try {
      for (const file of files) {
        if (v.images.length >= 4 || file.size > 12 * 1024 * 1024) throw Error('limit')
        if (!file.type.startsWith('image/')) {
          const dotIdx = file.name.lastIndexOf('.')
          const ext = dotIdx > 0 ? file.name.slice(dotIdx + 1).toLowerCase() : ''
          if (!ALLOWED_ATTACHMENT_EXTS.includes(ext)) return notice('暂不支持该文件类型。')
          const data = await new Promise((resolve, reject) => {
            const f = new FileReader()
            f.onload = () => resolve(f.result.split(',')[1])
            f.onerror = reject
            f.readAsDataURL(file)
          })
          if (v !== getActive() || v.busy) return
          if (
            data.length > 8 * 1024 * 1024 ||
            v.images.reduce((n, i) => n + (i.data || i).length, data.length) > 11 * 1024 * 1024
          )
            throw Error('limit')
          v.images.push({ ext, data, name: file.name })
          updateForm()
          continue
        }
        const image = await createImageBitmap(file)
        const ratio = Math.min(1, 2000 / Math.max(image.width, image.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.width * ratio))
        canvas.height = Math.max(1, Math.round(image.height * ratio))
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = 'white'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
        image.close()
        if (v !== getActive() || v.busy) return
        const url = canvas.toDataURL('image/jpeg', 0.91)
        if (
          url.length > 8 * 1024 * 1024 ||
          v.images.reduce((n, i) => n + (i.data || i).length, url.length) > 11 * 1024 * 1024
        )
          throw Error('limit')
        v.images.push(url)
        updateForm()
      }
    } catch {
      if (v === getActive()) notice('附件无法读取或过大，每批最多 4 个。')
    } finally {
      v.preparing = false
      if (v === getActive()) updateForm()
    }
  }

  $('#send').onclick = () => submit()
  draft.oninput = () => {
    sel = 0
    updateForm()
    hints()
  }
  draft.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return
    const box = $('#hints')
    if (!box.hidden) {
      const count = box.childElementCount
      if (e.key === 'Escape') {
        box.hidden = true
        return
      }
      if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        sel = (sel + count + (e.key === 'ArrowDown' ? 1 : -1)) % count
        hints()
        return
      }
      const row = getCurrent()
      if (
        e.key === 'Tab' ||
        (e.key === 'Enter' && !e.shiftKey && row && !commands(row.app).some(([k]) => draft.value === '/' + k))
      ) {
        e.preventDefault()
        box.children[sel]?.click()
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit(undefined, e.metaKey || e.ctrlKey)
    }
  }
  $('#file').onchange = (e) => {
    addAttachments(Array.from(e.target.files))
    e.target.value = ''
  }
  draft.onpaste = (e) => {
    if (e.clipboardData.files.length) {
      e.preventDefault()
      addAttachments([...e.clipboardData.files])
    }
  }

  return { updateForm, submit, hints }
}
