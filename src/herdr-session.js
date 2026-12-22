import { claudeQuestion, sameClaudeForm, validClaudeAnswer, selectClaudeAnswer } from './claude-question.js'
import { parsePermissions, permissionMode, permissionHint, controlPermissions } from './herdr-permissions.js'
import { terminalMenu, controlMenu } from './herdr-menu.js'
import { agyPrompt, selectPrompt, codexQuestion, selectCodexAnswer, validAnswerText } from './herdr-prompt.js'
import { setTimeout as delay } from 'node:timers/promises'
import { createHmac, randomBytes } from 'node:crypto'
import { check, InputError, required } from './board.js'
import { exchange } from './herdr-socket.js'
import { contextPercent } from './herdr-context.js'
import { imagePreviews } from './previews.js'
import { transcriptPage } from './transcript.js'
import { historyPaging } from './herdr-history.js'
import { agySurvey } from '../public/chat-status.js'
import { commandFor } from '../public/commands.js'
import {
  attachmentFiles,
  putAttachments,
  submitInput,
  recoveryEditor,
  emptyComposer,
  emptyAgyComposer,
  emptyClaudeComposer,
  modelLabel,
  stableScreen,
  workingFooter,
  pendingInputs,
  withViewer,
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
  const submittedPrompts = new Map()
  // A released lease can only identify its own interrupted paste. Keep
  // short-lived keyed digests, never a draft, terminal snapshot or lease.
  const interrupted = new Map()
  function echoSignature(session, row, lease, editor) {
    return sign(session, row, ['unsent', row.address, row.agent, row.cwd, editor.footer, editor.body], lease)
  }
  function rememberPaste(session, row, lease, screen, text) {
    const editor = recoveryEditor(screen, row)
    if (!lease || !editor) return
    const now = Date.now()
    for (const [id, item] of interrupted) if (now >= item.expires) interrupted.delete(id)
    interrupted.set(session, {
      status: row.agent_status,
      sequence: row.state_change_seq,
      owner: sign(session, row, ['sender'], lease),
      proof: echoSignature(session, row, lease, { footer: editor.footer, body: text }),
      waitUntil: now + 6000,
      expires: now + 5 * 60 * 1000,
    })
  }
  function lateEcho(session, row, lease, screen) {
    const attempt = interrupted.get(session)
    const now = Date.now()
    if (!attempt || now >= attempt.expires || !lease) return
    // A delayed done -> idle acknowledgement may arrive after detaching.
    // Sign the original status, then pin the newly observed sequence.
    const original = { ...row, agent_status: attempt.status, state_change_seq: attempt.sequence }
    if (attempt.owner !== sign(session, original, ['sender'], lease)) return
    if (!sameTurn(original, row) && !(now < attempt.waitUntil && pasteTransition(original, row))) return
    const editor = recoveryEditor(screen, row, true)
    if (editor && echoSignature(session, original, lease, editor) === attempt.proof) {
      attempt.status = row.agent_status
      attempt.sequence = row.state_change_seq
      attempt.owner = sign(session, row, ['sender'], lease)
      attempt.proof = echoSignature(session, row, lease, editor)
      attempt.verified = true
      return { resumeReply: editor.body }
    }
    if (attempt.verified) interrupted.delete(session)
    else if (now < attempt.waitUntil) return { waitingEcho: true }
  }
  // Codex flattens a pinned question, and wraps an ordinary one. A matching
  // send can settle the boundary even if a *later* reply bullet is visible.
  // Keep one keyed fingerprint per session, never text or a replayable input.
  const codexEchoes = new Map()
  const compactEcho = (s) => s.normalize('NFC').replace(/\s+/gu, '')
  const echoProof = (session, row, text) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['echo', session, row.terminal_id, active(row), row.thread, text]))
      .digest('base64url')
  function rememberCodexEcho(session, row, text) {
    const value = compactEcho(text)
    for (const [id, entry] of codexEchoes) if (entry.expires <= Date.now()) codexEchoes.delete(id)
    codexEchoes.set(session, {
      proof: echoProof(session, row, value),
      length: value.length,
      turn: row.completion_seq,
      expires: Date.now() + 30 * 60 * 1000,
    })
  }
  function codexEchoRows(session, row, screen) {
    const echo = codexEchoes.get(session)
    if (!echo || !screen.startsWith('› ')) return
    if (echo.expires <= Date.now() || row.completion_seq < echo.turn || row.completion_seq > echo.turn + 1) {
      codexEchoes.delete(session)
      return
    }
    const lines = screen.split('\n')
    let value = compactEcho(lines[0].slice(2))
    let count = 1
    while (value.length < echo.length && count < lines.length) {
      const next = lines[count++]
      if (next.trim() && !next.startsWith('  ')) return
      value += compactEcho(next)
    }
    if (value.length === echo.length && echo.proof === echoProof(session, row, value)) return count
  }
  function queueReceipt(session, row, text) {
    const items = pendingInputs(text, row)
    if (!items) return
    return {
      proof: sign(session, row, ['queue', items]),
      count: row.agent === 'Claude Code' ? undefined : items.length,
    }
  }
  function surveyProof(session, row, text) {
    // Account reset timers change even while the same survey is waiting.
    const screen = text.trimEnd().replace(/\(↻ [^()\n]+\)(?=[^\n]*$)/g, '(↻)')
    return sign(session, row, ['survey', row.cwd, screen])
  }
  function inputRevision(session, row, text, lease, canFollowup) {
    const scope = canFollowup ? ['working', row.agent, row.address, row.cwd, workingFooter(text, row)] : text
    if (canFollowup && row.agent === 'Codex') scope.push(codexQuestion(text, 'working')?.identity)
    return sign(session, row, scope, lease)
  }
  function rememberMenu(session, row, menuToken) {
    for (const [id, entry] of menus) if (entry.expires < Date.now()) menus.delete(id)
    menus.set(session, {
      id: row.terminal_id,
      turn: row.completion_seq,
      menuToken,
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
      const fallback = selectable && !picker && terminalMenu(result.text, row)
      const overlay = !!picker || !!fallback
      const verified =
        usable && !overlay && before.thread === row.thread && before.cwd === row.cwd
          ? page?.messages
          : undefined
      if (verified) previews.grant(verified)
      const agy = row.agent === 'Antigravity'
      const claude = row.agent === 'Claude Code'
      const survey =
        agy &&
        selectable &&
        !overlay &&
        !row.reportKind &&
        !before.reportKind &&
        agySurvey(result.text.trimEnd().split('\n'))
      let interaction,
        promptProof,
        canSkipSurvey = false
      if (
        ((agy && (status === 'blocked' || survey)) ||
          ((codex || claude) &&
            row.reported &&
            before.reported &&
            before.thread === row.thread &&
            ((codex && status === 'working' && !modalText(result.text)) ||
              (status === 'blocked' &&
                row.reportKind === 'question' &&
                before.reportKind === 'question')))) &&
        usable &&
        nativeTarget(before) &&
        nativeTarget(row) &&
        !a.lease &&
        Number.isSafeInteger(row.state_change_seq) &&
        row.cols === before.cols &&
        row.rows === before.rows &&
        row.cwd === before.cwd
      ) {
        if (survey) {
          promptProof = surveyProof(session, row, result.text)
          canSkipSurvey = submittedPrompts.get(session) !== promptProof
        } else {
          const prompt = agy
            ? agyPrompt(result.text)
            : claude
              ? claudeQuestion(result.text)
              : codexQuestion(result.text, status)
          if (prompt) {
            const { identity, selected, ...details } = prompt
            promptProof = sign(session, row, ['prompt', row.cwd, identity])
            if (submittedPrompts.get(session) !== promptProof) interaction = details
          }
        }
      }
      if (status !== 'blocked' && usable && !promptProof && !pending.has(session))
        submittedPrompts.delete(session)
      const empty = claude
        ? emptyClaudeComposer(result.text, row.cols, status === 'working')
        : agy
          ? emptyAgyComposer(result.text, row.cols)
          : codex && emptyComposer(result.text)
      const draft = (codex || agy || claude) && !empty && !overlay && !interaction && !canSkipSurvey
      const owned = ownMenu(session, row)
      const owner = owned ? menus.get(session).menuToken : undefined
      const purpose = !picker ? 'terminal' : picker.kind === 'permissions' ? 'permissions' : 'model'
      const available =
        overlay &&
        nativeTarget(before) &&
        nativeTarget(row) &&
        !a.lease &&
        before.cols === row.cols &&
        before.rows === row.rows &&
        before.cwd === row.cwd &&
        before.thread === row.thread
      const canDismiss = available && owned && !!owner && owner === menuToken
      const resumeMenu = available && !canDismiss ? purpose : undefined
      const canSubmitNative = usable && empty && !overlay && nativeTarget(row)
      const canResume = (codex || agy) && selectable && !empty && !overlay && !a.lease && nativeTarget(row)
      const resumeModel = canResume && pendingModel(result.text, row)
      const resumeEffort = agy && canResume && pendingModel(result.text, row, '/effort')
      const resumePermissions = codex && canResume && permissionHint(result.text)
      const canAttach = (codex || agy || claude) && canSubmitNative
      const mode = canSubmitNative ? permissionMode(result.text, row) : undefined
      const modelMenu = canDismiss ? picker : undefined
      if (!overlay && !pending.has(session)) menus.delete(session)
      const recovery =
        selectable &&
        !a.lease &&
        !overlay &&
        !interaction &&
        !canSkipSurvey &&
        !row.reportKind &&
        nativeTarget(before) &&
        nativeTarget(row) &&
        !modalText(result.text) &&
        before.thread === row.thread &&
        before.cwd === row.cwd &&
        before.cols === row.cols &&
        before.rows === row.rows
          ? lateEcho(session, row, lease, result.text)
          : undefined
      const ready =
        !recovery &&
        usable &&
        !overlay &&
        !draft &&
        !canSkipSurvey &&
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
      // The spinner above a live question changes every second. Bind a
      // decision to the signed question itself, never to streamed output.
      const revision = overlay
        ? sign(session, row, ['menu', row.cwd, result.text, owner])
        : (codex || claude || survey) && promptProof && !canFollowup
          ? promptProof
          : inputRevision(session, row, result.text, a.lease, canFollowup)
      return {
        row,
        promptProof,
        decorated: rawText !== result.text,
        data: {
          ...recovery,
          interaction,
          canSkipSurvey,
          text: result.text.slice(-160000),
          messages: verified,
          echoedRows:
            includeChat && codex && usable && !overlay && !verified
              ? codexEchoRows(session, row, result.text)
              : undefined,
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
          canPermissions: resumePermissions || !!(ready && canSubmitNative && !a.lease && (codex || mode)),
          resumePermissions,
          resumeMenu,
          menuOwned: !!(resumeMenu && owner),
          menuActions: canDismiss && fallback ? fallback.actions : undefined,
          menuForm: canDismiss && fallback ? fallback.form : undefined,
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
    { files = [], text, menuAction, choice, permission, confirmed, delivery, lease, resume },
  ) {
    if (menuAction) check(snap.canDismiss && !snap.modelMenu, '没有可操作的菜单', 409)
    else if (!choice)
      check(
        (resume
          ? !!snap.resumeReply && snap.resumeReply === text
          : delivery
            ? snap.canFollowup
            : snap.ready) && nativeTarget(row),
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
          now.thread === row.thread &&
          now.cwd === row.cwd &&
          (!delivery || now.reported) &&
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
    if (menuAction)
      return controlMenu({ path, signal, row, verify, current, choice: menuAction, text, confirmed })
    if (permission) return controlPermissions({ path, signal, row, verify, current, choice, confirmed })
    if (choice) return controlModel({ path, signal, row, verify, current, choice })
    let after
    if (resume) {
      await withViewer(path, signal, row, verify, async (write) => {
        const screen = await current(true)
        check(
          !board.agent(session).lease && lateEcho(session, row, lease, screen)?.resumeReply === text,
          changed,
          409,
        )
        // Consume before the only key. Transport failures after this point
        // have uncertain delivery and must never offer another Return.
        interrupted.delete(session)
        write('\r')
        await delay(550, undefined, { signal })
      })
    } else {
      const upload = await putAttachments(rpc, row.address, files, text)
      after = await submitInput({
        path,
        signal,
        row,
        ...upload,
        verify,
        current,
        delivery,
        unverified:
          !files.length && !delivery && !text.startsWith('/')
            ? () => rememberPaste(session, expected, lease, snap.text, text)
            : undefined,
      })
    }
    if (row.agent === 'Antigravity' && delivery) {
      const receipt = after && queueReceipt(session, row, after)
      if (delivery !== 'queue' && receipt) prioritized.set(session, receipt.proof)
      else prioritized.delete(session)
    }
    if (delivery) return false
    try {
      const now = await inspect(session, row)
      return now.agent_status === 'working' || now.completion_seq > snap.turn
    } catch {
      throw new InputError(uncertain, 502)
    }
  }

  async function answerPrompt(session, row, snap, proof, choice, answer) {
    const codex = row.agent === 'Codex'
    const claude = row.agent === 'Claude Code'
    const navigation = choice === 'open' || choice === 'back'
    const prompt = snap.interaction
    const matches = (now) =>
      nativeTarget(now) &&
      sameTurn(row, now) &&
      now.cols === row.cols &&
      now.rows === row.rows &&
      now.cwd === row.cwd &&
      (!(codex || claude || snap.canSkipSurvey) ||
        (now.reported && now.thread === row.thread && now.reportKind === row.reportKind)) &&
      !board.agent(session)?.lease
    const verify = (raw) => check(matches(identity(session, row, raw)), changed, 409)
    const read = async () => {
      const screen = await rpc('terminal.read', { terminal: row.address, lines: 0 })
      check(screen.complete === true && typeof screen.text === 'string', changed, 409)
      verify(await rpc('terminal.get', { terminal: row.address }))
      return stableScreen(screen.text, row.agent)
    }
    // A live screen may be newer than the dashboard. Only a matching,
    // unedited automatic reminder is eligible to close on receipt.
    const reminder =
      row.agent_status === 'blocked' &&
      sameTurn(row, route(session)) &&
      board.one(
        "SELECT id,rev FROM tasks WHERE session=? AND status='open' AND kind IN ('approval','question') AND blocked=1 AND manual=0 AND priority=0 AND count=1",
        session,
      )
    const uncertainPrompt = '未能确认操作结果，请核对终端，勿重复提交。'
    try {
      await withViewer(path, signal, row, verify, async (write) => {
        const current = await read()
        check(submittedPrompts.get(session) !== proof, changed, 409)
        const commit = () => submittedPrompts.set(session, proof)
        if (!codex && !claude) {
          if (snap.canSkipSurvey) {
            check(
              choice === 'skip' &&
                agySurvey(current.trimEnd().split('\n')) &&
                surveyProof(session, row, current) === proof,
              changed,
              409,
            )
            commit()
            // AGY handles the digit directly. A newline would land in the editor.
            write('0')
            return
          }
          check(current === snap.text, changed, 409)
          return selectPrompt(current, choice, write, read, commit, signal)
        }
        const live = claude ? claudeQuestion(current) : codexQuestion(current, row.agent_status)
        check(live && sign(session, row, ['prompt', row.cwd, live.identity]) === proof, changed, 409)
        if (claude) return selectClaudeAnswer(live, choice, answer, write, read, commit, signal)
        if (navigation) {
          if (choice === 'open')
            check(
              !modalText(current) && workingFooter(current, row) === workingFooter(snap.text, row),
              changed,
              409,
            )
          write(choice === 'open' ? '\x1b[1;2D' : '\x1b[1;2C')
          return
        }
        return selectCodexAnswer(live, choice, answer, write, read, commit, signal)
      })
      for (let i = 0; i < 18; i++) {
        await delay(120, undefined, { signal })
        if (snap.canSkipSurvey) {
          const { row: next, data } = await snapshot({ session })
          check(
            next.terminal_id === row.terminal_id &&
              next.address === row.address &&
              next.agent === row.agent &&
              !next.reportKind &&
              (sameTurn(row, next) || pasteTransition(row, next)) &&
              nativeTarget(next) &&
              next.cols === row.cols &&
              next.rows === row.rows &&
              next.cwd === row.cwd &&
              !data.manual,
            changed,
            409,
          )
          if (!data.complete || agySurvey(data.text.trimEnd().split('\n'))) continue
          check(
            data.ready &&
              emptyAgyComposer(data.text, next.cols) &&
              workingFooter(data.text, next) === snap.text.trimEnd().split('\n').at(-2),
            changed,
            409,
          )
          return { ok: true, revision: data.revision }
        }
        const after = await inspect(session, row)
        if (claude && sameTurn(after, row)) {
          // All tabs and the final review share one blocked Herdr turn.
          // Do not close the reminder until Claude actually resumes.
          if (prompt.count > 1 && !prompt.submitAll) {
            const next = claudeQuestion(await read())
            if (sameClaudeForm(prompt, next) && (next.submitAll || next.detail !== prompt.detail)) {
              return { ok: true, more: true, review: !!next.submitAll }
            }
          }
          continue
        }
        if (codex && sameTurn(after, row)) {
          const screen = await read()
          const next = codexQuestion(screen, row.agent_status)
          if (navigation) {
            if (next?.kind === (choice === 'open' ? 'async' : 'queued')) return { ok: true }
            continue
          }
          // Working is also the state *before* an async response. Wait for
          // the native editor to return, or for a verified next question.
          if (next?.kind === 'blocking' && next.remaining < prompt.remaining) {
            board.log(session, 'sent', '已确认 Codex 问卷中的一项')
            return { ok: true, more: true }
          }
          if (
            !(
              prompt.kind === 'async' &&
              (emptyComposer(screen) || (next?.kind === 'async' && next.count < prompt.count))
            )
          )
            continue
        }
        if (navigation) break
        if (
          after.reported &&
          after.report === row.report &&
          ['working', 'idle', 'done'].includes(after.agent_status)
        ) {
          board.atomic(() => {
            const task = reminder && board.task(reminder.id)
            if (task && task.rev === reminder.rev && task.status === 'open' && !task.manual)
              board.finish(task, '已在会话中处理交互提示')
            board.log(session, 'sent', '已向 ' + row.agent + ' 提交本次选择')
          })
          return { ok: true }
        }
        if (!sameTurn(after, row)) break
      }
      if (navigation) throw new InputError('未能核对问题界面，请在终端查看。', 409)
      throw new InputError(uncertainPrompt, 502)
    } catch (e) {
      if (e instanceof InputError && submittedPrompts.get(session) !== proof) throw e
      if (snap.canSkipSurvey) throw new InputError('未能确认终端输入框为空，消息未发送。请核对终端。', 409)
      throw new InputError(uncertainPrompt, 502)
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
    resume = false,
  }) {
    check(
      resume === false ||
        (resume === true && op === 'reply' && !delivery && typeof lease === 'string' && !!lease),
      changed,
      409,
    )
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
    if (op === 'reply' && !resume) board.target(session, lease)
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
            command.name !== '/permissions' &&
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
      const { row, data: snap, decorated, promptProof } = await snapshot({ session, lease, menuToken })
      check(snap.revision === revision, changed, 409)
      if (op === 'interact') {
        const prompt = snap.interaction
        const valid = snap.canSkipSurvey
          ? choice === 'skip'
          : prompt &&
            (choice === 'open'
              ? prompt.kind === 'queued' && snap.canFollowup
              : choice === 'back'
                ? prompt.kind === 'async'
                : Number.isInteger(choice) && prompt.choices.some((c) => c.index === choice))
        const free = prompt?.kind === 'async' && Number.isInteger(choice) && choice === prompt.freeform
        check(
          confirmed === true &&
            !delivery &&
            (prompt?.kind === 'claude'
              ? validClaudeAnswer(prompt, choice, text)
              : free
                ? validAnswerText(text)
                : text === undefined && valid) &&
            !lease &&
            !menuToken &&
            Array.isArray(images) &&
            !images.length &&
            Array.isArray(documents) &&
            !documents.length &&
            promptProof,
          '请重新核对交互选项。',
          409,
        )
        return await answerPrompt(session, row, snap, promptProof, choice, text)
      }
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
            return {
              ok: true,
              ...result,
              revision: after.data.revision,
              permissionMode: after.data.permissionMode,
            }
          }
          // Claim only the menu we just verified. A second tab may read the
          // terminal, but cannot select or cancel the first tab's menu.
          if (opening) menuToken = randomBytes(24).toString('base64url')
          rememberMenu(session, row, menuToken)
          const after = await snapshot({ session, menuToken })
          if (!after.data.overlay) menus.delete(session)
          return {
            ok: true,
            ...result,
            revision: after.data.revision,
            menuToken: after.data.overlay ? menuToken : undefined,
          }
        } catch (e) {
          if (e instanceof InputError) throw e
          throw new InputError(
            permission ? '未能确认权限状态，请查看终端' : '未能确认模型切换，请刷新并核对终端',
            502,
          )
        }
      }
      if (op === 'menu' || op === 'dismiss') {
        check(
          !lease && Array.isArray(images) && !images.length && Array.isArray(documents) && !documents.length,
          changed,
          409,
        )
        if (op === 'menu' && choice === 'resume') {
          check(snap.resumeMenu && confirmed === true && text === undefined, changed, 409)
          // Explicit recovery changes the signed revision, without sending
          // input. An old tab cannot act on, or auto-close, the reclaimed menu.
          const token = randomBytes(24).toString('base64url')
          rememberMenu(session, row, token)
          return { ok: true, menuToken: token }
        }
        const menuAction = op === 'dismiss' ? 'dismiss' : choice
        check(
          snap.canDismiss && !snap.modelMenu && (op === 'dismiss' || snap.menuActions?.includes(choice)),
          changed,
          409,
        )
        const result = await nativeInput(session, row, snap, { menuAction, text, confirmed })
        // Esc can return to a parent menu. Keep control until the composer
        // actually returns, including when the next screen is a picker.
        const after = await snapshot({ session, menuToken })
        if (!after.data.overlay) menus.delete(session)
        return {
          ok: true,
          ...result,
          revision: after.data.revision,
          menuToken: after.data.overlay ? menus.get(session)?.menuToken : undefined,
        }
      }
      if (resume)
        check(
          snap.draft && snap.resumeReply && snap.resumeReply === text && !command && !files.length,
          changed,
          409,
        )
      else check(delivery ? snap.canFollowup : snap.ready, changed, 409)
      check(!delivery || !command, '请等待当前任务结束后再使用命令', 409)
      if (op === 'take' || op === 'retake') {
        interrupted.delete(session)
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
      if (!resume) board.target(session, lease)
      // Bind the receipt to the turn verified by the signed screen *before*
      // sending. The mirror can already be working by the time delivery returns.
      const observed = route(session)
      const result =
        !command && observed.completion_seq === snap.turn && ['idle', 'done'].includes(observed.agent_status)
          ? board.unreadResult(session)
          : undefined
      if (!resume) board.action({ op: 'release', session, lease })
      let started = false
      try {
        // A decorated Codex prompt never becomes quiescent for terminal.send.
        // Use the same empty-prompt + echo checks as image submissions.
        if (
          resume ||
          delivery ||
          row.agent === 'Claude Code' ||
          files.length ||
          snap.status === 'done' ||
          decorated ||
          (command && row.agent === 'Antigravity')
        ) {
          started = await nativeInput(session, row, snap, { files, text, delivery, lease, resume })
        } else {
          const sent = await rpc('terminal.send', { terminal: row.address, text, if: 'idle' }, 15000)
          check(!signal.aborted && sent.status === snap.status && sent.turn === snap.turn, uncertain, 502)
          started = sent.started === true
        }
        if (row.agent === 'Codex' && started && !command && !files.length)
          rememberCodexEcho(session, row, text)
        if (delivery) {
          board.log(session, 'sent', delivery === 'queue' ? '已向终端提交排队消息' : '已向终端提交插队消息')
          return { ok: true, started: false, delivery }
        }
        if (started && result) board.confirmReply(result)
        // Bind slash-command menus to their opener, just like a picker. A
        // later read of a normal composer will discard this short-lived claim.
        const commandToken =
          command && command.name !== '/compact' ? randomBytes(24).toString('base64url') : undefined
        if (commandToken) rememberMenu(session, row, commandToken)
        board.log(
          session,
          'sent',
          command
            ? '已提交 ' + row.agent + ' 斜杠命令'
            : started
              ? 'Herdr 已接收人工回复，开始执行'
              : '已提交到 Herdr，尚未确认开始执行',
        )
        return { ok: true, started, command: command?.name, menuToken: commandToken }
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
