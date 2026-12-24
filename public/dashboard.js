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
      a.status === 'offline' || a.status === 'quota'
        ? a.status
        : a.pendingQuestion
          ? 'attention'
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

export function herdrHelp(h) {
  if (h.connected) {
    if (h.count) return
    return {
      title: '还没有运行中的 Agent',
      message: '在 Herdr 的终端里启动 Codex、Antigravity 或 Claude Code，会话就会出现在这里。',
    }
  }
  switch (h.issue) {
    case 'checking':
      return { title: '正在检查 Herdr 连接', message: '可以先使用待办。' }
    case 'missing':
      return {
        title: '未检测到 Herdr',
        message: '在运行牧羊人的电脑上安装并打开 Herdr，即可查看本机和远端的 Agent。',
        download: 'https://herdr.dev/download/',
      }
    case 'stopped':
      return {
        title: 'Herdr 服务未就绪',
        message: '请在运行牧羊人的电脑上打开 Herdr。若已打开，请检查 Herdr 中的 Core 服务。',
      }
    case 'coreStopped':
      return {
        title: 'Herdr Core 未连接',
        message:
          '在主机上执行 herdr-core server start。通过牧羊人安装的 Core 也可以用 ~/.local/bin/herdr-core server start 启动。',
      }
    case 'socket':
      return {
        title: '未连上指定的 Herdr 服务',
        message: '请打开 Herdr，并核对 SHEPHERD_HERDR_CORE_SOCKET 指向的服务地址。修改配置后需重启牧羊人。',
      }
    case 'legacy':
      return { title: 'Herdr TUI 未连接', message: '请启动 Herdr TUI 并核对 SHEPHERD_HERDR_SOCKET。' }
    case 'permission':
      return { title: '无法访问 Herdr', message: '请确认牧羊人和 Herdr 由同一用户运行，并检查连接权限。' }
    default:
      return {
        title: 'Herdr 连接中断',
        message: '请检查 Herdr 服务是否可用，以及配置的地址和服务版本是否匹配。',
      }
  }
}
