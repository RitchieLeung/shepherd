import { parsePermissions, permissionMode, controlPermissions } from './herdr-permissions.js'
import { createHmac, randomBytes } from 'node:crypto'
import { check, InputError, required } from './board.js'
import { exchange } from './herdr-socket.js'
import { contextPercent } from './herdr-context.js'
import { imagePreviews } from './previews.js'
import { transcriptPage } from './transcript.js'
import { historyPaging } from './herdr-history.js'
import { commandFor } from '../public/commands.js'
import {
  attachmentFiles,
  putAttachments,
  submitInput,
  emptyComposer,
  emptyAgyComposer,
  emptyClaudeComposer,
  modelLabel,
  stableScreen,
  workingFooter,
  pendingInputs,
} from './herdr-media.js'

import { parseMenu, controlModel, pendingModel, previewModels } from './herdr-models.js'

const changed = '会话已变化，请刷新并核对当前内容'
const uncertain = '未能确认送达，请先核对会话内容，避免重复发送'
const active = (row) => row?.agent_session?.value
const sameTurn = (a, b) =>
  a.completion_seq === b.completion_seq &&
  a.state_change_seq === b.state_change_seq &&
  a.agent_status === b.agent_status &&
  active(a) === active(b)
// Codex acknowledges editing a completed turn by moving done -> idle.
// Only accept that transition after we have pasted into the empty input.
export const pasteTransition = (a, b) =>
  a.agent_status === 'done' &&
  b.agent_status === 'idle' &&
  a.completion_seq === b.completion_seq &&
  active(a) === active(b) &&
  b.state_change_seq >= a.state_change_seq
const modalText = (text) =>
  /\besc (?:to )?(?:close|back|cancel|dismiss|exit)\b/i.test(text.trimEnd().split('\n').slice(-4).join(' '))

export function sessionAccess({ board, path, signal, rowFor, project, onContext }) {
  const key = randomBytes(32)
  const previews = imagePreviews()
  const pending = new Set(),
    scrolling = new Set(),
    menus = new Map()
  // Remote Core relays can omit the foreground PID. In that case require
  // the live root-program OSC report, a pinned terminal + turn, and the
  // complete Codex composer (or a command just submitted by this owner).
  const nativeTarget = (row) =>
    (row.report === 'Codex' ||
      (['Antigravity', 'Claude Code'].includes(row.report) && !!active(row) && row.reported)) &&
    Number.isSafeInteger(row.cols) &&
    row.cols > 0 &&
    Number.isSafeInteger(row.rows) &&
    row.rows > 0 &&
    (!!active(row) ||
      (row.remote && !row.foreground && row.reported && Number.isSafeInteger(row.state_change_seq)))
  function ownMenu(session, row) {
    const pending = menus.get(session)
    return (
      !!pending &&
      pending.expires > Date.now() &&
      pending.id === row.terminal_id &&
      pending.turn === row.completion_seq
    )
  }
  const rpc = (method, params, timeout = 6000) =>
    exchange(path, method, params, { signal, core: true, timeout })
  function route(session) {
    const row = rowFor(session)
    check(!signal.aborted && row && board.agent(session)?.status !== 'offline', changed, 409)
    return row
  }
  function identity(session, target, raw) {
    const row = project(raw),
      binding = route(session)
    check(
      row &&
        row.address === target.address &&
        row.terminal_id === target.terminal_id &&
        row.agent === target.agent &&
        row.agent !== 'Agent' &&
        binding.terminal_id === target.terminal_id &&
        (!active(target) || active(row) === active(target)) &&
        (!binding.owner || active(row) === binding.owner) &&
        (active(row) || (row.remote && !row.foreground && row.report)),
      changed,
      409,
    )
    return row
  }
  async function inspect(session, target) {
    return identity(session, target, await rpc('terminal.get', { terminal: target.address }))
  }
  function sign(session, row, text, lease) {
    return createHmac('sha256', key)
      .update(
        JSON.stringify([
          session,
          lease,
          row.terminal_id,
          active(row),
          row.thread,
          row.agent_status,
          row.reported,
          row.cols,
          row.rows,
          row.completion_seq,
          row.state_change_seq,
          text,
        ]),
      )
      .digest('base64url')
  }
  // Agy displays a prioritized message in the same place until its next
  // step. Keep only a signed receipt so the same item cannot be promoted twice.
  const prioritized = new Map()
  function queueReceipt(session, row, text) {
    const items = pendingInputs(text, row)
    if (!items) return
    return {
      proof: sign(session, row, ['queue', items]),
      count: row.agent === 'Claude Code' ? undefined : items.length,
    }
  }
  function inputRevision(session, row, text, lease, canFollowup) {
    const scope = canFollowup ? ['working', row.agent, row.address, row.cwd, workingFooter(text, row)] : text
    return sign(session, row, scope, lease)
  }
  function rememberMenu(session, row, menuToken, purpose = 'model') {
    for (const [id, entry] of menus) if (entry.expires < Date.now()) menus.delete(id)
    menus.set(session, {
      id: row.terminal_id,
      turn: row.completion_seq,
      menuToken,
      purpose,
      expires: Date.now() + 15 * 60 * 1000,
    })
  }
  async function snapshot({ session, history, lease, menuToken, cursor }, includeChat = false) {
    const target = route(session),
      past = history === true
    try {
      const before = await inspect(session, target)
      const paging = historyPaging(sign, session, before, past ? cursor : undefined)
      const result = await rpc(
        'terminal.read',
        { terminal: target.address, lines: past ? paging.lines : 0 },
        past ? 35000 : 6000,
      )
      check(typeof result.text === 'string', '未能读取会话', 502)
      const rawText = result.text
      if (!past || paging.original) result.text = stableScreen(rawText, before.agent)
      const page =
        includeChat || paging.original
          ? await transcriptPage(before, result.text, paging.original ? cursor.offset : undefined)
          : undefined
      const row = await inspect(session, before)
      const a = board.agent(session)
      const status = row.agent_status
      const complete = result.complete === true && result.text.length <= 160000
      if (past) {
        check(
          sameTurn(before, row) &&
            row.cols === before.cols &&
            row.rows === before.rows &&
            before.thread === row.thread &&
            before.cwd === row.cwd,
          changed,
          409,
        )
        if (paging.original) check(page && complete && row.report, changed, 409)
        const historyData = paging.original
          ? { text: result.text, messages: page.messages, historyPage: paging.messages(page, result.text) }
          : paging.terminal(result)
        if (paging.original) previews.grant(page.messages)
        return {
          row,
          data: {
            ...historyData,
            complete,
            status,
            turn: row.completion_seq,
            ready: false,
            canCompact: false,
            canAttach: false,
            canModel: false,
            manual: !!a.lease,
            mine: !!a.lease && a.lease === lease,
          },
        }
      }
      const codex = row.agent === 'Codex'
      const usable =
        complete &&
        !!row.report &&
        sameTurn(before, row) &&
        Number.isSafeInteger(row.completion_seq) &&
        !!result.text.trim()
      const contextUsed = usable && includeChat && row.reported ? contextPercent(row, result.text) : undefined
      if (usable && includeChat) onContext?.(session, row, contextUsed)
      const selectable = usable && ['idle', 'done'].includes(status)
      const picker =
        selectable && (codex || row.agent === 'Antigravity')
          ? parseMenu(result.text, row) || parsePermissions(result.text, row)
          : undefined
      const overlay =
        !!picker || (selectable && (codex || row.agent === 'Antigravity') && modalText(result.text))
      const verified =
        usable && !overlay && before.thread === row.thread && before.cwd === row.cwd
          ? page?.messages
          : undefined
      if (verified) previews.grant(verified)
      const agy = row.agent === 'Antigravity'
      const claude = row.agent === 'Claude Code'
      const empty = claude
        ? emptyClaudeComposer(result.text, row.cols, status === 'working')
        : agy
          ? emptyAgyComposer(result.text, row.cols)
          : codex && emptyComposer(result.text)
      const draft = (codex || agy || claude) && !empty && !overlay
      const owner = menus.get(session)?.menuToken
      const purpose = picker?.kind === 'permissions' ? 'permissions' : 'model'
      const canDismiss =
        !!overlay &&
        nativeTarget(row) &&
        ownMenu(session, row) &&
        !a.lease &&
        (!owner || (owner === menuToken && !!picker && menus.get(session)?.purpose === purpose))
      const canSubmitNative = usable && empty && !overlay && nativeTarget(row)
      const canResume = (codex || agy) && selectable && !empty && !overlay && !a.lease && nativeTarget(row)
      const resumeModel = canResume && pendingModel(result.text, row)
      const resumeEffort = agy && canResume && pendingModel(result.text, row, '/effort')
      const canAttach = (codex || agy || claude) && canSubmitNative
      const mode = canSubmitNative ? permissionMode(result.text, row) : undefined
      const modelMenu = canDismiss && owner ? picker : undefined
      if (!overlay && !pending.has(session)) menus.delete(session)
      const ready =
        usable &&
        !overlay &&
        !draft &&
        ((status === 'idle' && (!claude || canSubmitNative)) || (status === 'done' && canSubmitNative))
      const canFollowup = !!(
        status === 'working' &&
        row.reported &&
        canSubmitNative &&
        nativeTarget(before) &&
        before.thread === row.thread &&
        before.cwd === row.cwd &&
        before.cols === row.cols &&
        before.rows === row.rows &&
        Number.isSafeInteger(row.state_change_seq) &&
        !modalText(result.text)
      )
      const queue = canFollowup ? queueReceipt(session, row, result.text) : undefined
      if (status !== 'working' || (canFollowup && !queue && !pending.has(session)))
        prioritized.delete(session)
      const revision = inputRevision(session, row, result.text, a.lease, canFollowup)
      return {
        row,
        decorated: rawText !== result.text,
        data: {
          text: result.text.slice(-160000),
          messages: verified,
          historyPage: verified ? paging.messages(page, result.text) : undefined,
          complete,
          turn: row.completion_seq,
          status,
          ready,
          canFollowup,
          queue: queue?.proof === prioritized.get(session) ? undefined : queue,
          revision,
          overlay,
          draft,
          canAttach,
          canCompact: ready && canSubmitNative && (!a.lease || a.lease === lease),
          contextUsed,
          model: modelLabel(result.text, row),
          resumeModel,
          permissionMode: mode,
          canPermissions: !!(ready && canSubmitNative && !a.lease && (codex || mode)),
          resumeEffort,
          canModel: resumeModel || !!((codex || agy) && ready && canAttach && !a.lease),
          canEffort: agy && (resumeEffort || !!(ready && canAttach && !a.lease)),
          modelMenu,
          canDismiss,
          manual: !!a.lease,
          mine: !!a.lease && a.lease === lease,
          pending: pending.has(session),
        },
      }
    } catch (e) {
      if (e instanceof InputError) throw e
      throw new InputError('Herdr 暂时无法读取该会话，请刷新重试', 502)
    }
  }
  async function read(input) {
    const { session, history } = input
    check(!scrolling.has(session), '正在读取历史，请稍后再试', 409)
    if (input.previewModels === true) {
      const row = route(session)
      check(history !== true && ['Codex', 'Antigravity'].includes(row.agent), changed, 409)
      return { choices: await previewModels(row.agent) }
    }
    if (history !== true) return (await snapshot(input, true)).data
    check(!pending.has(session), '正在提交，请稍后查看历史', 409)
    scrolling.add(session)
    try {
      return (await snapshot(input)).data
    } finally {
      scrolling.delete(session)
    }
  }

  async function nativeInput(
    session,
    row,
    snap,
    { files = [], text = '', escape = false, choice, permission, confirmed, delivery },
  ) {
    if (escape) check(snap.canDismiss && !snap.modelMenu, '没有可关闭的菜单', 409)
    else if (!choice)
      check(
        (delivery ? snap.canFollowup : snap.ready) && nativeTarget(row),
        '无法确认输入框，已阻止发送',
        409,
      )
    else if (permission) {
      const opening = choice === 'open' || choice === 'nextMode'
      check(row.agent === 'Codex' ? choice !== 'nextMode' : choice === 'nextMode', changed, 409)
      check(
        opening ? snap.canPermissions : snap.modelMenu?.kind === 'permissions',
        '请等待会话空闲并核对权限菜单',
        409,
      )
    } else {
      const allowed =
        choice === 'open'
          ? snap.canModel
          : choice === 'openEffort'
            ? snap.canEffort
            : snap.modelMenu && snap.modelMenu.kind !== 'permissions'
      check(allowed, '当前无法切换模型，请核对会话', 409)
    }
    let expected = row
    const verify = (raw, pasted = false) => {
      const now = identity(session, row, raw)
      if (pasted && pasteTransition(expected, now)) expected = now
      check(
        sameTurn(expected, now) &&
          nativeTarget(now) &&
          (!delivery || (now.reported && now.thread === row.thread && now.cwd === row.cwd)) &&
          now.cols === row.cols &&
          now.rows === row.rows,
        changed,
        409,
      )
    }
    const current = async (initial) => {
      const screen = await rpc('terminal.read', { terminal: row.address, lines: 0 })
      if (typeof screen.text === 'string') screen.text = stableScreen(screen.text, row.agent)
      check(
        screen.complete &&
          typeof screen.text === 'string' &&
          (!initial ||
            (delivery
              ? !modalText(screen.text) && workingFooter(screen.text, row) === workingFooter(snap.text, row)
              : screen.text === snap.text)),
        changed,
        409,
      )
      if (initial && delivery === 'promote')
        check(
          snap.queue && queueReceipt(session, row, screen.text)?.proof === snap.queue.proof,
          '排队消息已变化，请刷新',
          409,
        )
      verify(await rpc('terminal.get', { terminal: row.address }), !initial)
      return screen.text
    }
    verify(await rpc('terminal.get', { terminal: row.address }))
    if (permission) return controlPermissions({ path, signal, row, verify, current, choice, confirmed })
    if (choice) return controlModel({ path, signal, row, verify, current, choice })
    const upload = await putAttachments(rpc, row.address, files, text)
    const after = await submitInput({ path, signal, row, ...upload, verify, current, escape, delivery })
    if (row.agent === 'Antigravity' && delivery) {
      const receipt = after && queueReceipt(session, row, after)
      if (delivery !== 'queue' && receipt) prioritized.set(session, receipt.proof)
      else prioritized.delete(session)
    }
    if (escape || delivery) return false
    try {
      const now = await inspect(session, row)
      return now.agent_status === 'working' || now.completion_seq > snap.turn
    } catch {
      throw new InputError(uncertain, 502)
    }
  }

  async function action({
    op,
    session,
    revision,
    lease,
    text,
    images = [],
    files: documents = [],
    choice,
    menuToken,
    confirmed,
    delivery,
    queueProof,
  }) {
    const promote = delivery === 'promote'
    if (promote)
      check(
        ['take', 'reply'].includes(op) &&
          text === undefined &&
          Array.isArray(images) &&
          !images.length &&
          Array.isArray(documents) &&
          !documents.length,
        '插队不能附带新消息',
      )
    check(
      delivery === undefined ||
        (['take', 'retake', 'reply'].includes(op) && ['queue', 'steer', 'promote'].includes(delivery)),
      '无效的发送方式',
    )
    const target = route(session)
    check(!pending.has(session), '当前会话正在提交，请勿重复操作', 409)
    if (op === 'release') {
      board.action({ op, session, lease })
      return { ok: true }
    }
    check(!scrolling.has(session), '正在读取历史，请稍后再试', 409)
    let command,
      files = []
    if (op === 'reply') board.target(session, lease)
    if (op === 'reply' && !promote) {
      files = attachmentFiles(images, documents)
      check(
        typeof text === 'string' && !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text) && !/^\s*!/m.test(text),
        '不支持 Shell 命令或控制键',
      )
      text = files.length && !text.trim() ? '' : required(text, 4000)
      if (['Codex', 'Antigravity', 'Claude Code'].includes(target.agent))
        check(
          !/^(?:['"]?)(?:[^\s]+|[.~\/][^\n]*|['"][^\n]*)\.(?:png|jpe?g|webp|bmp|gif|tiff?)(?:['"]?)$/i.test(
            text,
          ),
          '请点「＋」上传图片',
        )
      if (text.startsWith('/')) {
        command = commandFor(text, target.agent)
        check(
          command &&
            !files.length &&
            (target.agent === 'Codex' || !['/model', '/effort'].includes(command.name)),
          '请从 / 列表中选择命令，命令不能附带附件',
        )
      }
      if (files.length)
        check(['Codex', 'Antigravity', 'Claude Code'].includes(target.agent), '此会话不支持附件')
    }
    pending.add(session)
    try {
      const { row, data: snap, decorated } = await snapshot({ session, lease, menuToken })
      check(snap.revision === revision, changed, 409)
      if (promote) check(snap.queue && snap.queue.proof === queueProof, '排队消息已变化，请刷新', 409)
      if (op === 'permissions' || op === 'model') {
        const permission = op === 'permissions'
        check(typeof choice === 'string' && choice.length > 0 && choice.length <= 80, '无效的菜单选项')
        const opening = choice === 'open' || choice === 'openEffort'
        try {
          const result = await nativeInput(session, row, snap, { choice, permission, confirmed })
          if (permission && !opening) {
            menus.delete(session)
            const after = await snapshot({ session })
            return { ok: true, revision: after.data.revision, permissionMode: after.data.permissionMode }
          }
          // Claim only the menu we just verified. A second tab may read the
          // terminal, but cannot select or cancel the first tab's menu.
          if (opening) menuToken = randomBytes(24).toString('base64url')
          rememberMenu(session, row, menuToken, op)
          const after = await snapshot({ session, menuToken })
          if (!after.data.overlay) menus.delete(session)
          return {
            ok: true,
            ...result,
            revision: after.data.revision,
            menuToken: after.data.modelMenu ? menuToken : undefined,
          }
        } catch (e) {
          if (e instanceof InputError) throw e
          throw new InputError(
            permission ? '未能确认权限状态，请查看终端' : '未能确认模型切换，请刷新并核对终端',
            502,
          )
        }
      }
      if (op === 'dismiss') {
        check(snap.canDismiss && !snap.modelMenu, '没有可关闭的菜单', 409)
        menus.delete(session)
        await nativeInput(session, row, snap, { escape: true })
        return { ok: true }
      }
      check(delivery ? snap.canFollowup : snap.ready, changed, 409)
      check(!delivery || !command, '请等待当前任务结束后再使用命令', 409)
      if (op === 'take' || op === 'retake') {
        return board.atomic(() => {
          if (op === 'retake') board.action({ op: 'release', session, lease: board.agent(session).lease })
          board.action({ op: 'take', session })
          const token = board.agent(session).lease
          return {
            ok: true,
            lease: token,
            revision: inputRevision(session, row, snap.text, token, snap.canFollowup),
          }
        })
      }
      check(op === 'reply', '无效的操作')
      if (command?.name === '/compact') check(snap.canCompact, '请等待终端输入框空闲后再压缩', 409)
      if (files.length) check(snap.canAttach, '请在可核实的输入框中发送', 409)
      board.target(session, lease)
      // Bind the receipt to the turn verified by the signed screen *before*
      // sending. The mirror can already be working by the time delivery returns.
      const observed = route(session)
      const result =
        !command && observed.completion_seq === snap.turn && ['idle', 'done'].includes(observed.agent_status)
          ? board.unreadResult(session)
          : undefined
      board.action({ op: 'release', session, lease })
      let started = false
      try {
        // A decorated Codex prompt never becomes quiescent for terminal.send.
        // Use the same empty-prompt + echo checks as image submissions.
        if (
          delivery ||
          row.agent === 'Claude Code' ||
          files.length ||
          snap.status === 'done' ||
          decorated ||
          (command && row.agent === 'Antigravity')
        ) {
          started = await nativeInput(session, row, snap, { files, text, delivery })
        } else {
          const sent = await rpc('terminal.send', { terminal: row.address, text, if: 'idle' }, 15000)
          check(!signal.aborted && sent.status === snap.status && sent.turn === snap.turn, uncertain, 502)
          started = sent.started === true
        }
        if (delivery) {
          board.log(session, 'sent', delivery === 'queue' ? '已向终端提交排队消息' : '已向终端提交插队消息')
          return { ok: true, started: false, delivery }
        }
        if (started && result) board.confirmReply(result)
        if (command && command.name !== '/compact') rememberMenu(session, row)
        board.log(
          session,
          'sent',
          command
            ? '已提交 ' + row.agent + ' 斜杠命令'
            : started
              ? 'Herdr 已接收人工回复，开始执行'
              : '已提交到 Herdr，尚未确认开始执行',
        )
        return { ok: true, started, command: command?.name }
      } catch (e) {
        if (e instanceof InputError) throw e
        throw new InputError(uncertain, 502)
      }
    } finally {
      pending.delete(session)
      // A queue may disappear between take and reply. Drop only our
      // one-shot ticket if the preflight check rejected the promotion.
      if (promote && op === 'reply' && lease && board.agent(session)?.lease === lease)
        board.action({ op: 'release', session, lease })
    }
  }
  async function exclusive(session, fn) {
    route(session)
    check(!pending.has(session) && !scrolling.has(session), '会话正在提交或读取历史，请稍后再试。', 409)
    pending.add(session)
    try {
      return await fn()
    } finally {
      pending.delete(session)
    }
  }
  return { read, action, exclusive, preview: previews.read }
}
