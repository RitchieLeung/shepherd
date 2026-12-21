export const isSessionResult = (t) =>
  t.session?.startsWith('herdr:') &&
  t.status === 'open' &&
  t.kind === 'review' &&
  !t.manual &&
  !t.priority &&
  !t.blocked

// One automatic review is the durable unread flag for a Herdr session.
// Reuse it across turns. Do not mark an approval, reminder or edited task
// complete just because a terminal started working again.
export function organizeSessions({ agents, tasks, herdrSessions }) {
  const byId = new Map()
  for (const a of agents) {
    const stage =
      a.status === 'offline'
        ? 'offline'
        : a.status === 'working'
          ? 'working'
          : ['done', 'idle'].includes(a.status)
            ? 'idle'
            : 'attention'
    byId.set(a.id, { agent: a, stage, related: [] })
  }
  let unreadCount = 0
  const inbox = []
  for (const t of tasks) {
    if (t.status === 'done') continue
    const entry = byId.get(t.session)
    const result = entry && entry.stage !== 'offline' && isSessionResult(t)
    if (result && entry.stage === 'idle') {
      unreadCount++
      entry.stage = 'unread'
      entry.review = t
    }
    if (result) {
      if (!herdrSessions) entry.related.push(t)
      continue
    }
    entry?.related.push(t)
    inbox.push(t)
  }
  return { byId, inbox, unreadCount }
}
