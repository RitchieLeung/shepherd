import { basename, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Board, check, required, clip } from './board.js'
import { herdrConfig, connectHerdr, isHerdr } from './herdr.js'
import { handler } from './http.js'
import { analyze, modelConfig } from './analysis.js'

export const name = 'shepherd'
export const inject = ['webServer', 'connection', 'agents']
const visible = (m) =>
  m?.content
    ?.filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n') || ''

export function turnOutput(previous, more) {
  return clip([previous, more].filter(Boolean).join('\n'))
}

export function dshEvent(session, event, last = '') {
  const { type, seq, data, time: ts } = event
  const base = {
    session: session.id,
    pane: session.id,
    name: 'DSH',
    project: basename(session.header.cwd || '') || 'DSH',
    id: 'dsh:' + session.id + ':' + seq,
    seq,
    ts,
  }
  switch (type) {
    case 'turn/start':
      return { ...base, type: 'start' }
    case 'user/message':
      return { ...base, type: 'answer', human: data.source?.kind === 'user', text: visible(data) }
    case 'assistant/message':
      return { ...base, type: 'note', text: visible(data.message) }
    case 'turn/end':
      return {
        ...base,
        type: 'stop',
        blocked: ['blocked', 'error'].includes(data.reason.kind),
        text: last || '本轮结束 · ' + data.reason.kind,
      }
    default:
      return null
  }
}

export function deliver(board, agents, live, { session, lease, text }) {
  board.target(session, lease)
  const agent = agents.get(session)
  check(
    agent &&
      agent === live.get(session) &&
      agent.id === session &&
      agent.session.id === session &&
      !agent.session.header.parentSession &&
      agent.session.header.origin !== 'subagent',
    '会话身份已变更或为子会话，已阻止发送',
    409,
  )
  const content = Object.freeze([Object.freeze({ type: 'text', text: required(text, 4000) })])
  agent.followup(
    Object.freeze({ id: randomUUID(), role: 'user', content, source: Object.freeze({ kind: 'user' }) }),
  )
  board.log(session, 'sent', '已提交人工回复，等待会话接收')
}

export function ownerRejection(admission) {
  if (admission.rejection !== undefined) return admission.rejection
  return admission.peer?.principal?.kind === 'owner' ? undefined : 403
}

export function apply(ctx, config = {}) {
  const board = new Board(
    resolve(config.database || process.env.SHEPHERD_DSH_DB || '.data/shepherd-dsh.sqlite'),
  )
  const live = new Map(),
    last = new Map(),
    stop = new AbortController(),
    model = config.herdrOnly ? undefined : modelConfig()
  const allow = !config.herdrOnly && process.env.SHEPHERD_ALLOW_REPLY === '1'
  const send = allow ? (data) => deliver(board, ctx.agents, live, data) : undefined
  const herdr = connectHerdr(
    board,
    config.herdrCoreSocket
      ? {
          core: config.herdrCoreSocket,
          sessions: config.herdrSessions === true,
          launch: config.herdrLaunch === true,
          manage: config.herdrManage === true,
          context: config.herdrContext === true,
        }
      : herdrConfig(),
  )
  const route = handler({
    board,
    herdr,
    admit: (req) => ownerRejection(ctx.connection.admit(req)),
    send,
    model,
  })
  const tick = setInterval(() => board.tick(), 30000)
  tick.unref()
  ctx.effect(
    () => () => {
      clearInterval(tick)
      stop.abort()
      herdr?.close()
      board.close()
    },
    'shepherd: storage',
  )
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: '/shepherd', handler: route }),
    'shepherd: dashboard',
  )
  for (const a of board.state().agents) if (!isHerdr(a.id)) board.detach(a.id)
  if (config.herdrOnly) return
  function attached({ agent }) {
    if (agent.session.header.parentSession || agent.session.header.origin === 'subagent') return
    if (live.get(agent.id) === agent) return
    live.set(agent.id, agent)
    board.ingest({
      type: 'attached',
      id: randomUUID(),
      session: agent.id,
      name: 'DSH',
      project: basename(agent.session.header.cwd || '') || 'DSH',
      working: agent.status === 'running',
    })
  }
  ctx.on('agent/created', attached)
  ctx.on('agent/disposed', ({ agent }) => {
    if (live.get(agent.id) !== agent) return
    live.delete(agent.id)
    last.delete(agent.id)
    board.ingest({ type: 'detach', session: agent.id, id: randomUUID() })
  })
  ctx.on('session/event', (s, e) => {
    if (live.get(s.id)?.session !== s) return
    const event = dshEvent(s, e, last.get(s.id))
    if (!event || !board.ingest(event)) return
    if (event.type === 'start') last.delete(s.id)
    if (event.type === 'note') last.set(s.id, turnOutput(last.get(s.id), event.text))
    if (event.type === 'stop' || event.human) void analyze(board, s.id, model, stop.signal)
  })
  for (const agent of ctx.agents.list()) attached({ agent })
}
