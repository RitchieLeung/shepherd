import { conversations } from './conversation.js'
import { claudeQuestion, sameClaudeForm, validClaudeAnswer, selectClaudeAnswer } from './claude-question.js'
import { parsePermissions, permissionMode, permissionHint, controlPermissions } from './herdr-permissions.js'
import { codexUpdate, stopDialog, terminalMenu, controlMenu } from './herdr-menu.js'
import {
  agyPrompt,
  commandPrompt,
  selectPrompt,
  codexQuestion,
  selectCodexAnswer,
  validAnswerText,
} from './herdr-prompt.js'
import { setTimeout as delay } from 'node:timers/promises'
import { createHmac, randomBytes } from 'node:crypto'
import { check, InputError, required } from './board.js'
import { exchange } from './herdr-socket.js'
import { contextPercent } from './herdr-context.js'
import { imagePreviews } from './previews.js'
import { gatewayPage, scrolledViewport } from './herdr-gateway.js'
import { historyPaging, terminalHistory } from './herdr-history.js'
import { agyQuota, agySurvey, codexWorking, terminalMarkers } from '../public/chat-status.js'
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

// Ctrl+C at an idle prompt can discard a draft or exit the CLI. Require
// both a live working report and the native busy cue beside an empty editor.
function interruptCue(text, agent) {
  const lines = text.trimEnd().split('\n')
  if (agent === 'Antigravity') return /[│|] Working$/.test(lines.at(-2))
  if (agent === 'Claude Code') return /\besc to interrupt(?: · ← for agents)?$/.test(lines.at(-1))
  if (agent !== 'Codex') return false
  const editor = lines.findLastIndex((line) => /^\s*›/.test(line))
  return lines.slice(Math.max(0, editor - 24), editor).some((line) => codexWorking.test(line))
}

export function sessionAccess({ board, path, signal, rowFor, project, onContext }) {
  const key = randomBytes(32)
  const previews = imagePreviews()
  // No transcript or terminal text is retained. A viewport change may
  // acknowledge "done" as "idle" without advancing the conversation.
  const pins = new Map()
  function viewIdentity(session, row) {
    const phase = ['idle', 'done'].includes(row.agent_status) ? 'settled' : row.agent_status
    return createHmac('sha256', key)
      .update(
        JSON.stringify([
          session,
          row.terminal_id,
          row.agent,
          active(row),
          row.thread,
          row.cwd,
          row.completion_seq,
          phase,
        ]),
      )
      .digest('base64url')
  }
  const pending = new Set(),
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
        (active(row) ||
          (row.remote && !row.foreground && row.report) ||
          (binding.update &&
            target.starting &&
            row.starting &&
            binding.spaceId === row.spaceId &&
            binding.tabId === row.tabId)),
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
  // Resizing the terminal changes the input revision, not the running turn.
  const stopRequests = new Map()
  const stopId = (row) => JSON.stringify([row.terminal_id, row.completion_seq, row.state_change_seq])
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
  // Bind the actual terminal input (including uploaded document references)
  // to this session. Keep a keyed digest only, never a replayable input.
  const echoes = new Map()
  const compactEcho = (s) => s.normalize('NFC').replace(/\s+/gu, '')
  const echoProof = (session, row, text) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['echo', session, row.terminal_id, active(row), row.thread, text]))
      .digest('base64url')
  function rememberEcho(session, row, text) {
    if (!text || text.startsWith('/')) return
    const value = compactEcho(text)
    for (const [id, entry] of echoes) if (entry.expires <= Date.now()) echoes.delete(id)
    echoes.set(session, {
      proof: echoProof(session, row, value),
      length: value.length,
      turn: row.completion_seq,
      expires: Date.now() + 30 * 60 * 1000,
    })
  }
  function echoRows(session, row, screen) {
    const echo = echoes.get(session)
    if (!echo) return
    if (echo.expires <= Date.now() || row.completion_seq < echo.turn || row.completion_seq > echo.turn + 1) {
      echoes.delete(session)
      return
    }
    const lines = screen.split('\n')
    const marker = row.agent === 'Codex' ? /^› / : row.agent === 'Antigravity' ? /^> / : /^❯[ \u00a0]/
    // Look behind the editor, even when a scroll indicator or older
    // messages precede the prompt. Only whole rows count as a match.
    for (let start = lines.length - 1; start >= 0; start--) {
      if (!marker.test(lines[start])) continue
      let value = compactEcho(lines[start].slice(2))
      let end = start + 1
      while (value.length < echo.length && end < lines.length) {
        const next = lines[end]
        if (next.trim() && !next.startsWith('  ')) break
        value += compactEcho(next)
        end++
      }
      if (value.length === echo.length && echo.proof === echoProof(session, row, value))
        return { echoedStart: start, echoedRows: end - start }
    }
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
  async function snapshot(
    { session, history, lease, menuToken, cursor, nativeKey, controlsOnly },
    includeChat = false,
  ) {
    const target = route(session),
      past = history === true
    try {
      const before = await inspect(session, target)
      check(!past || !before.starting, '请先处理启动提示', 409)
      const viewId = viewIdentity(session, before)
      const paging = historyPaging(sign, session, before, past ? cursor : undefined, viewId)
      const prior = pins.get(session)
      const bound = prior?.viewId === viewId && prior.until > Date.now() ? prior : undefined
      if (past) {
        let historyData,
          complete = true
        if (paging.original) {
          // Cursor and file fingerprint are checked independently of the TUI.
          const page = await gatewayPage(before, '', cursor.offset, rpc, bound)
          check(page && before.report, changed, 409)
          historyData = { text: '', messages: page.messages, historyPage: paging.messages(page) }
        } else {
          let archive
          try {
            archive = await terminalHistory(
              path,
              signal,
              before,
              (raw) => identity(session, before, raw),
              paging.lines,
            )
          } catch (e) {
            if (e instanceof InputError || signal.aborted) throw e
          }
          if (!archive) {
            const screen = await rpc('terminal.read', { terminal: target.address, lines: 0 })
            archive = { ...screen, how: 'screen', complete: false }
          }
          complete = archive.complete
          historyData = paging.terminal(archive)
        }
        const row = await inspect(session, before)
        check(
          viewIdentity(session, row) === viewId &&
            !row.starting &&
            (paging.original ||
              (sameTurn(before, row) && row.cols === before.cols && row.rows === before.rows)),
          changed,
          409,
        )
        if (paging.original && !row.remote && row.agent === 'Codex') previews.grant(historyData.messages)
        const a = board.agent(session)
        return {
          row,
          data: {
            ...historyData,
            complete,
            status: row.agent_status,
            turn: row.completion_seq,
            ready: false,
            canCompact: false,
            canReset: false,
            canInterrupt: false,
            canAttach: false,
            canModel: false,
            manual: !!a.lease,
            mine: !!a.lease && a.lease === lease,
          },
        }
      }
      let result
      try {
        result = await rpc('terminal.read', { terminal: target.address, lines: 0 })
      } catch (error) {
        if (!includeChat || signal.aborted || before.starting) throw error
      }
      if (
        includeChat &&
        !before.starting &&
        (!result?.complete || !result.text?.trim() || result.text.length > 160000)
      ) {
        const page = await gatewayPage(before, '', undefined, rpc)
        if (page?.source) {
          const row = await inspect(session, before)
          check(
            viewIdentity(session, row) === viewId && row.reported && row.report === row.agent,
            changed,
            409,
          )
          if (!row.remote && row.agent === 'Codex') previews.grant(page.messages)
          // Only the process-bound log is available. Never mint a revision,
          // lease, or interaction from a transcript.
          return {
            row,
            data: {
              viewId,
              text: '',
              messages: page.messages,
              historyPage: paging.messages(page),
              sourceId: sign(session, {}, ['source', viewId, page.source]),
              recordId: sign(session, {}, [viewId, page.binding]),
              status: row.agent_status,
              turn: row.completion_seq,
              ready: false,
              complete: false,
              controlsOffline: true,
              canInterrupt: false,
              canAttach: false,
              canFollowup: false,
              pending: pending.has(session),
            },
          }
        }
      }
      check(typeof result?.text === 'string', '未能读取会话', 502)
      const rawText = result.text
      result.text = stableScreen(rawText, before.agent)
      const scrolled = scrolledViewport(before.agent, result.text)
      const pin = scrolled || before.agent === 'Antigravity' || bound?.source ? bound : undefined
      // Reuse only this tab's already rendered messages while the exact same
      // terminal, screen and turn remain visible. Never cache chat text here.
      const token = (expires) =>
        expires + '.' + sign(session, before, ['native', before.cwd, result.text, expires])
      const expires = typeof nativeKey === 'string' ? Number(nativeKey.split('.')[0]) : 0
      const reuse =
        includeChat &&
        before.agent_status !== 'working' &&
        expires > Date.now() &&
        nativeKey === token(expires)
      const page =
        !reuse && includeChat && result.complete === true && result.text.length <= 160000
          ? await gatewayPage(before, result.text, undefined, rpc, pin)
          : undefined
      const row = await inspect(session, before)
      const a = board.agent(session)
      const status = row.agent_status
      const complete = result.complete === true && result.text.length <= 160000
      // A startup menu has no editor and may have no OSC report yet.
      // Only the exact modal can grant a single Escape, never normal input.
      const update =
        complete &&
        row.agent === 'Codex' &&
        ['idle', 'unknown', 'blocked'].includes(status) &&
        !row.reportKind &&
        sameTurn(before, row) &&
        before.starting === row.starting &&
        before.cols === row.cols &&
        before.rows === row.rows &&
        before.cwd === row.cwd &&
        before.spaceId === row.spaceId &&
        before.tabId === row.tabId &&
        Number.isSafeInteger(row.cols) &&
        row.cols > 0 &&
        Number.isSafeInteger(row.rows) &&
        row.rows > 0 &&
        (row.starting || (nativeTarget(row) && row.reported)) &&
        codexUpdate(result.text)
      if (update && !a.lease) {
        const proof = sign(session, row, [
          'update',
          row.report,
          row.address,
          row.cwd,
          row.spaceId,
          row.tabId,
          result.text,
        ])
        const sent = submittedPrompts.get(session) === proof
        return {
          row,
          promptProof: proof,
          data: {
            text: result.text,
            complete,
            turn: row.completion_seq,
            status: 'update',
            interaction: { ...update, ...(sent ? { sent: true } : {}) },
            revision: proof,
            ready: false,
            canAttach: false,
            canInterrupt: false,
            canFollowup: false,
            pending: pending.has(session),
          },
        }
      }
      // Do not expose shell content if the relay still lacks a foreground
      // and the startup screen has already gone away.
      check(!row.starting || active(row), changed, 409)
      const codex = row.agent === 'Codex'
      const usable =
        complete &&
        !!row.report &&
        sameTurn(before, row) &&
        Number.isSafeInteger(row.completion_seq) &&
        !!result.text.trim()
      const contextUsed =
        usable && (includeChat || controlsOnly) && row.reported ? contextPercent(row, result.text) : undefined
      const limited = status === 'quota'
      const quota =
        usable &&
        limited &&
        row.agent === 'Antigravity' &&
        agyQuota(result.text.trimEnd().split('\n'), row.cols)
      const stop =
        codex && status === 'working' && !row.reportKind && !before.reportKind && stopDialog(result.text)
      const selectable =
        usable &&
        !quota &&
        (['idle', 'done'].includes(status) ||
          (limited && row.reported && before.reported && !row.reportKind && !before.reportKind))
      const picker =
        selectable && (codex || row.agent === 'Antigravity')
          ? parseMenu(result.text, row) || (!limited && parsePermissions(result.text, row))
          : undefined
      const fallback = selectable && !picker && terminalMenu(result.text, row)
      const overlay = !!picker || !!fallback
      const stable =
        usable &&
        !overlay &&
        before.thread === row.thread &&
        before.cwd === row.cwd &&
        before.cols === row.cols &&
        before.rows === row.rows
      const verified = stable ? page?.messages : undefined
      if (includeChat && stable && viewIdentity(session, row) === viewId) {
        if (verified && page.binding && ['done', 'idle', 'working'].includes(status)) {
          pins.delete(session)
          if (pins.size >= 128) pins.delete(pins.keys().next().value)
          pins.set(session, {
            viewId,
            binding: page.binding,
            source: page.source,
            proof: page.proof,
            until: Date.now() + 30 * 60 * 1000,
          })
        } else if (prior && (prior.viewId !== viewId || (!reuse && !scrolled && !pin))) pins.delete(session)
      }
      if (verified && !row.remote && row.agent === 'Codex') previews.grant(verified)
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
        ((agy && (status === 'blocked' || survey || (quota && !row.reportKind && !before.reportKind))) ||
          ((codex || claude) &&
            row.reported &&
            before.reported &&
            before.thread === row.thread &&
            ((codex && status === 'working' && (stop || !modalText(result.text))) ||
              (status === 'blocked' &&
                ['question', 'permission'].includes(row.reportKind) &&
                before.reportKind === row.reportKind)))) &&
        usable &&
        nativeTarget(before) &&
        nativeTarget(row) &&
        !a.lease &&
        Number.isSafeInteger(row.state_change_seq) &&
        row.cols === before.cols &&
        row.rows === before.rows &&
        row.cwd === before.cwd
      ) {
        if (stop) {
          promptProof = sign(session, row, ['stop-task', row.cwd, result.text])
          interaction = stop
        } else if (quota) {
          promptProof = surveyProof(session, row, result.text)
          if (submittedPrompts.get(session) !== promptProof)
            interaction = { kind: 'quota', start: quota.start, reset: quota.reset }
        } else if (survey) {
          promptProof = surveyProof(session, row, result.text)
          canSkipSurvey = submittedPrompts.get(session) !== promptProof
        } else {
          const prompt = agy
            ? agyPrompt(result.text)
            : status === 'blocked' && row.reportKind === 'permission'
              ? commandPrompt(result.text, row.agent)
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
      if (usable && (includeChat || controlsOnly))
        onContext?.(session, row, contextUsed, !!interaction?.question)
      if (status !== 'blocked' && usable && !promptProof && !pending.has(session))
        submittedPrompts.delete(session)
      const empty = claude
        ? emptyClaudeComposer(result.text, row.cols, status === 'working')
        : agy
          ? emptyAgyComposer(result.text, row.cols)
          : codex && emptyComposer(result.text)
      const draft = (codex || agy || claude) && !empty && !overlay && !interaction && !canSkipSurvey && !quota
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
        ((status === 'idle' && (!claude || canSubmitNative)) ||
          ((status === 'done' || (limited && selectable && !modalText(result.text))) && canSubmitNative))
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
      const canInterrupt =
        canFollowup &&
        before.reported &&
        !a.lease &&
        !row.reportKind &&
        !before.reportKind &&
        stopRequests.get(session) !== stopId(row) &&
        interruptCue(result.text, row.agent)
      // Typed control receipts stay outside the conversation and its history.
      const receipt =
        controlsOnly && usable && !scrolled && !overlay && !interaction
          ? [
              ...(terminalMarkers(result.text.trimEnd().split('\n'), row.agent)?.statuses?.values() || []),
            ].findLast((m) => ['compacted', 'effort', 'queued'].includes(m?.kind))
          : undefined
      const queue = canFollowup ? queueReceipt(session, row, result.text) : undefined
      if (status !== 'working' || (canFollowup && !queue && !pending.has(session)))
        prioritized.delete(session)
      // This only links a browser draft across a repaint of the very same
      // saved turn. All actions still require the exact fresh signed screen.
      const editor =
        ready &&
        !interaction &&
        !a.lease &&
        canSubmitNative &&
        ['idle', 'done'].includes(status) &&
        (verified || reuse || controlsOnly) &&
        recoveryEditor(result.text, row)
      const draftContext =
        editor && (controlsOnly || page?.binding || bound?.binding)
          ? sign(session, {}, [
              'draft',
              viewId,
              controlsOnly ? viewId : page?.binding || bound.binding,
              row.cols,
              row.rows,
              editor.footer,
              editor.body,
            ])
          : undefined
      // Bind decisions to the signed question, never the spinner above it.
      const revision = overlay
        ? sign(session, row, ['menu', row.cwd, result.text, owner])
        : (codex || claude || survey || quota || interaction?.kind === 'agy-question') &&
            promptProof &&
            !canFollowup
          ? promptProof
          : inputRevision(session, row, result.text, a.lease, canFollowup)
      return {
        row,
        promptProof,
        decorated: rawText !== result.text,
        data: {
          ...recovery,
          receipt,
          interaction,
          canSkipSurvey,
          text: result.text.slice(-160000),
          viewId: stable && viewIdentity(session, row) === viewId ? viewId : undefined,
          scrolled: scrolled || !!(verified && page.earlier),
          sourceId: verified && page.source ? sign(session, {}, ['source', viewId, page.source]) : undefined,
          recordId: verified && page.binding ? sign(session, {}, [viewId, page.binding]) : undefined,
          messages: verified,
          stream: verified && !interaction ? page.stream : undefined,
          draftContext,
          ...(stable && reuse
            ? { sameMessages: true, nativeKey }
            : verified && page.binding && status !== 'working'
              ? { nativeKey: token(Date.now() + 30000) }
              : {}),
          ...(includeChat && usable && !overlay && !verified && !reuse
            ? echoRows(session, row, result.text)
            : undefined),
          historyPage: verified ? paging.messages(page) : undefined,
          complete,
          turn: row.completion_seq,
          status,
          ready,
          canFollowup,
          canInterrupt,
          queue: queue?.proof === prioritized.get(session) ? undefined : queue,
          revision,
          overlay,
          draft,
          canAttach,
          canCompact: ready && canSubmitNative && (!a.lease || a.lease === lease),
          canReset: ready && canSubmitNative && !interaction && (!a.lease || a.lease === lease),
          contextUsed,
          model: modelLabel(result.text, row),
          resumeModel,
          permissionMode: mode,
          canPermissions: resumePermissions || !!(ready && canSubmitNative && !a.lease && (codex || mode)),
          resumePermissions,
          resumeMenu,
          fullAccessPending: !!picker?.fullAccess,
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
  const records = conversations({ board, route, inspect, rpc, sign, previews })
  async function read(input) {
    const { session, history } = input
    if (input.previewModels === true) {
      const row = route(session)
      check(history !== true && ['Codex', 'Antigravity'].includes(row.agent), changed, 409)
      return { choices: await previewModels(row.agent) }
    }
    return (await snapshot(input, history !== true && !input.controlsOnly)).data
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
    let after,
      submitted = text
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
      const images =
        row.agent === 'Antigravity' ? '' : upload.paths.map((_, i) => '[Image #' + (i + 1) + ']').join('')
      submitted = images + upload.text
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
    if (delivery) {
      if (delivery !== 'promote') rememberEcho(session, row, submitted)
      return false
    }
    try {
      const now = await inspect(session, row)
      const started = now.agent_status === 'working' || now.completion_seq > snap.turn
      if (started) rememberEcho(session, row, submitted)
      return started
    } catch {
      throw new InputError(uncertain, 502)
    }
  }

  async function answerPrompt(session, row, snap, proof, choice, answer) {
    const codex = row.agent === 'Codex'
    const claude = row.agent === 'Claude Code'
    const navigation = choice === 'open' || choice === 'back'
    const prompt = snap.interaction
    const expand = choice === 'expand'
    const agyQuestion = prompt?.kind === 'agy-question'
    const pageDelta = choice === 'next' ? 1 : choice === 'previous' ? -1 : 0
    const matches = (now) =>
      nativeTarget(now) &&
      sameTurn(row, now) &&
      now.cols === row.cols &&
      now.rows === row.rows &&
      now.cwd === row.cwd &&
      now.reportKind === row.reportKind &&
      (!(codex || claude || snap.canSkipSurvey || prompt?.kind === 'quota') ||
        (now.reported && now.thread === row.thread)) &&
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
        if (prompt?.kind === 'command') {
          check(current === snap.text, changed, 409)
          return selectPrompt(current, choice, write, read, commit, signal, (screen) =>
            commandPrompt(screen, row.agent),
          )
        }
        if (!codex && !claude) {
          if (prompt?.kind === 'quota') {
            const before = agyQuota(current.trimEnd().split('\n'), row.cols)
            check(before && surveyProof(session, row, current) === proof, changed, 409)
            if (choice === 'later') {
              commit()
              write('\x1b')
              return
            }
            // Never press Return on Upgrade or Add credits, even if the
            // native focus changes while waiting for a remote redraw.
            const distance = 2 - before.selected
            if (distance) write((distance > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(distance)))
            for (let i = 0; i < 15; i++) {
              if (distance) await delay(100, undefined, { signal })
              const next = agyQuota((await read()).trimEnd().split('\n'), row.cols)
              check(next && next.reset === before.reset && next.footer === before.footer, changed, 409)
              if (next.selected === 2) {
                commit()
                write('\r')
                return
              }
              check(distance, changed, 409)
            }
            throw new InputError('未能核对切换模型选项，未提交。', 409)
          }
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
          if (agyQuestion) {
            const live = agyPrompt(current)
            check(
              live?.question && sign(session, row, ['prompt', row.cwd, live.identity]) === proof,
              changed,
              409,
            )
            if (pageDelta) {
              check(live[choice] === true, changed, 409)
              write(pageDelta > 0 ? '\x1b[C' : '\x1b[D')
              return
            }
          } else check(current === snap.text, changed, 409)
          if (expand) {
            check(agyPrompt(current)?.expandable, changed, 409)
            write('\x07')
            return
          }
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
        if (expand) {
          const current = await read()
          const next = agyPrompt(current)
          if (next?.title === '运行命令' && !next.hiddenLines) return { ok: true }
          continue
        }
        if (prompt?.kind === 'quota') {
          const { row: next, data } = await snapshot({ session })
          check(
            next.terminal_id === row.terminal_id &&
              next.completion_seq === row.completion_seq &&
              active(next) === active(row) &&
              next.cwd === row.cwd &&
              nativeTarget(next) &&
              !data.manual,
            changed,
            409,
          )
          if (
            choice === 'switch' &&
            data.resumeMenu === 'model' &&
            parseMenu(data.text, next)?.kind === 'model'
          ) {
            const menuToken = randomBytes(24).toString('base64url')
            rememberMenu(session, next, menuToken)
            return { ok: true, menuToken }
          }
          if (data.ready && emptyAgyComposer(data.text, next.cols)) return { ok: true }
          continue
        }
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
        if (agyQuestion && after.agent_status === 'blocked' && prompt.count > 1) {
          // AGY may repaint the same blocked turn or emit a new status timestamp
          // between questions. Keep the automatic reminder until the CLI resumes.
          const { row: now, data } = await snapshot({ session })
          const next = data.interaction
          check(
            now.terminal_id === row.terminal_id &&
              now.completion_seq === row.completion_seq &&
              now.thread === row.thread &&
              now.cwd === row.cwd &&
              active(now) === active(row),
            changed,
            409,
          )
          if (
            next?.kind === 'agy-question' &&
            next.count === prompt.count &&
            (pageDelta ? next.number === prompt.number + pageDelta : next.number !== prompt.number)
          ) {
            if (!pageDelta) submittedPrompts.delete(session)
            return { ok: true, more: true }
          }
          continue
        }
        if (pageDelta) break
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
      if (expand) throw new InputError('未能确认命令已展开。未提交审批，请查看终端。', 409)
      if (navigation || pageDelta) throw new InputError('未能核对问题界面，请在终端查看。', 409)
      throw new InputError(uncertainPrompt, 502)
    } catch (e) {
      if (e instanceof InputError && submittedPrompts.get(session) !== proof) throw e
      if (snap.canSkipSurvey) throw new InputError('未能确认终端输入框为空，消息未发送。请核对终端。', 409)
      throw new InputError(uncertainPrompt, 502)
    }
  }

  async function skipUpdate(session, row, proof) {
    const verify = (raw) => {
      const now = identity(session, row, raw)
      check(
        sameTurn(row, now) &&
          now.starting === row.starting &&
          now.report === row.report &&
          now.cols === row.cols &&
          now.rows === row.rows &&
          now.spaceId === row.spaceId &&
          now.tabId === row.tabId,
        changed,
        409,
      )
    }
    try {
      await withViewer(path, signal, row, verify, async (write) => {
        const fresh = await snapshot({ session })
        check(
          fresh.data.interaction?.kind === 'update' &&
            fresh.promptProof === proof &&
            !fresh.data.interaction.sent,
          changed,
          409,
        )
        submittedPrompts.set(session, proof)
        write('\x1b')
        await delay(350, undefined, { signal })
      })
      return { ok: true }
    } catch (e) {
      if (e instanceof InputError) throw e
      throw new InputError('未能确认是否跳过更新，请刷新会话。', 502)
    }
  }

  async function handleStop(session, row, proof, choice) {
    const verify = (raw) => {
      const now = identity(session, row, raw)
      check(
        sameTurn(row, now) &&
          now.cwd === row.cwd &&
          now.thread === row.thread &&
          now.reported &&
          !now.reportKind &&
          now.cols === row.cols &&
          now.rows === row.rows,
        changed,
        409,
      )
    }
    await withViewer(path, signal, row, verify, async (write) => {
      const { data, promptProof } = await snapshot({ session })
      check(
        data.interaction?.kind === 'stop-task' &&
          promptProof === proof &&
          (choice === 'continueTask' || (choice === 'cancelTask' && data.interaction.canCancel)),
        changed,
        409,
      )
      write(choice === 'continueTask' ? '\x1b' : '\r')
      if (choice === 'continueTask') stopRequests.delete(session)
      else stopRequests.set(session, stopId(row))
      await delay(230, undefined, { signal })
    })
    return { ok: true }
  }

  async function interrupt(session, row, snap) {
    const verify = (raw) => {
      const now = identity(session, row, raw)
      check(
        nativeTarget(now) &&
          sameTurn(row, now) &&
          now.reported &&
          !now.reportKind &&
          now.thread === row.thread &&
          now.cwd === row.cwd &&
          now.cols === row.cols &&
          now.rows === row.rows,
        changed,
        409,
      )
    }
    try {
      await withViewer(path, signal, row, verify, async (write) => {
        // Attaching can take time on a remote machine. Recheck the actual
        // editor and turn after the attach and send only one literal key.
        const { data } = await snapshot({ session })
        check(data.canInterrupt && data.revision === snap.revision, changed, 409)
        stopRequests.set(session, stopId(row))
        // Codex advertises Esc to interrupt. Ctrl+C can open an exit dialog.
        write(row.agent === 'Codex' && !data.scrolled ? '\x1b' : '\x03')
        await delay(200, undefined, { signal })
      })
      board.log(session, 'sent', '已请求停止生成')
      return { ok: true }
    } catch (e) {
      if (e instanceof InputError) throw e
      throw new InputError('未能确认停止结果，请核对会话。', 502)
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
        if (command?.name === '/clear') {
          check(confirmed === true && !delivery, '请先确认在当前窗口开始新对话', 409)
          text = command.name
        }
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
      if (op === 'interrupt') {
        check(
          snap.canInterrupt &&
            !lease &&
            !menuToken &&
            choice === undefined &&
            text === undefined &&
            Array.isArray(images) &&
            images.length === 0 &&
            Array.isArray(documents) &&
            documents.length === 0,
          '无法确认当前仍在生成，请刷新会话',
          409,
        )
        return await interrupt(session, row, snap)
      }
      if (op === 'interact') {
        const prompt = snap.interaction
        const valid =
          prompt?.kind === 'stop-task'
            ? choice === 'continueTask' || (choice === 'cancelTask' && prompt.canCancel)
            : snap.canSkipSurvey
              ? choice === 'skip'
              : prompt?.kind === 'update'
                ? choice === 'skipUpdate' && !prompt.sent
                : prompt?.kind === 'quota'
                  ? choice === 'switch' || choice === 'later'
                  : prompt &&
                    (choice === 'next' || choice === 'previous'
                      ? prompt.kind === 'agy-question' && prompt[choice] === true
                      : choice === 'expand'
                        ? prompt.expandable === true
                        : choice === 'open'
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
        if (prompt?.kind === 'stop-task') return await handleStop(session, row, promptProof, choice)
        if (prompt?.kind === 'update') return await skipUpdate(session, row, promptProof)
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
      const reset = command?.name === '/clear'
      if (reset) check(snap.canReset, '请等待终端输入框空闲后再开始新对话', 409)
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
          reset ||
          delivery ||
          row.agent === 'Claude Code' ||
          files.length ||
          snap.status === 'done' ||
          snap.status === 'quota' ||
          decorated ||
          (command && row.agent === 'Antigravity')
        ) {
          started = await nativeInput(session, row, snap, { files, text, delivery, lease, resume })
        } else {
          const sent = await rpc('terminal.send', { terminal: row.address, text, if: 'idle' }, 15000)
          check(!signal.aborted && sent.status === snap.status && sent.turn === snap.turn, uncertain, 502)
          started = sent.started === true
          if (started && !command) rememberEcho(session, row, text)
        }
        if (delivery) {
          board.log(session, 'sent', delivery === 'queue' ? '已向终端提交排队消息' : '已向终端提交插队消息')
          return { ok: true, started: false, delivery }
        }
        if (reset) {
          records.forget(session)
          pins.delete(session)
          echoes.delete(session)
          interrupted.delete(session)
          prioritized.delete(session)
          submittedPrompts.delete(session)
          menus.delete(session)
        }
        if (started && result) board.confirmReply(result)
        // Bind slash-command menus to their opener, just like a picker. A
        // later read of a normal composer will discard this short-lived claim.
        const commandToken =
          command && !reset && command.name !== '/compact' ? randomBytes(24).toString('base64url') : undefined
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
    check(!pending.has(session), '会话正在提交，请稍后再试。', 409)
    pending.add(session)
    try {
      return await fn()
    } finally {
      pending.delete(session)
    }
  }
  return { read, transcript: records.read, action, exclusive, preview: previews.read }
}
