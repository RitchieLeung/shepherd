// Only the transcript endpoint feeds the reading pane. A control repaint,
// an unknown dialog or a failed poll can never replace saved messages.
export function conversationStore(session, request) {
  let live, archive
  const read = (cursor, force = false) =>
    request('transcript', {
      session,
      cursor,
      recordId: cursor || force ? undefined : live?.recordId,
    })
  function accept(result, older = false) {
    if (older) {
      if (
        !result?.historyPage?.prepend ||
        !Array.isArray(result.messages) ||
        result.sourceId !== live?.sourceId
      )
        throw new Error('记录已更新，请回到最新消息')
      archive = { ...result, messages: [...result.messages, ...(archive || live).messages] }
      return archive
    }
    archive = undefined
    if (result?.scope && live?.scope !== result.scope) live = undefined
    if (result?.state === 'ready' && result.sourceId) {
      if (result.unchanged && live?.recordId === result.recordId && live.sourceId === result.sourceId)
        return live
      if (Array.isArray(result.messages)) {
        const { sourceId, scope, recordId, messages, historyPage } = result
        live = { sourceId, scope, recordId, messages, historyPage }
        return live
      }
    }
    return { messages: live?.messages, waiting: true, scope: live?.scope }
  }
  return {
    read,
    accept,
    get current() {
      return archive || live
    },
    clear() {
      live = archive = undefined
    },
  }
}
