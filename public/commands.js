// Exact Codex CLI commands offered to the human operator. This is also
// the server allowlist. No shell or account/approval commands.
export const commands = [
  ['status', '查看会话配置和用量'],
  ['diff', '查看工作区改动'],
  ['plan', '进入计划模式', true],
  ['review', '审查代码改动', true],
  ['clear', '在当前窗口开始新对话（/new）'],
  ['compact', '压缩当前对话上下文'],
  ['model', '查看模型与推理设置'],
  ['permissions', '调整当前会话权限'],
  ['mcp', '列出 MCP 工具'],
  ['skills', '查看可用技能'],
  ['ps', '查看后台终端'],
  ['rename', '重命名当前会话', true],
].map(([name, hint, args]) => ({ name: '/' + name, hint, args: !!args }))
export function commandFor(text, agent = 'Codex') {
  if (/[\r\n]/.test(text)) return
  if (text === '/new') text = '/clear'
  return commandsFor(agent).find(
    (c) => c.name === text || (c.args && text.startsWith(c.name + ' ') && text.slice(c.name.length).trim()),
  )
}
const compact = commands.find((c) => c.name === '/compact')
const clear = commands.find((c) => c.name === '/clear')
const agyCommands = [
  ['/model', '选择模型'],
  ['/effort', '调整当前模型的思考强度'],
  ['/context', '查看上下文使用情况'],
  [compact.name, compact.hint],
  [clear.name, clear.hint],
  ['/usage', '查看模型配额'],
  ['/help', '查看命令和快捷键'],
].map(([name, hint]) => ({ name, hint, args: false }))

// Translate known labels only. Available levels and focus come from the target CLI.
const levels = { none: '关闭', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' }
export function effortLabel(level) {
  if (Object.hasOwn(levels, level)) return levels[level] + ' (' + level + ')'
}
export function effortReceipt(prompt, output) {
  if (prompt !== '> /effort') return
  const result = output?.match(/^  ⎿ +(.+)$/)?.[1]
  if (/^Effort isn't adjustable for [\p{L}\d][\p{L}\d ._()+/-]{0,70}\.$/u.test(result))
    return { unavailable: true, text: '当前模型暂时无法调整思考强度' }
  if (result === 'Exited /effort command') return { text: '已取消调整思考强度' }
  const level = result?.match(/^Effort set to ([a-z]+)$/)?.[1]
  if (effortLabel(level)) return { level, text: '思考强度 · ' + effortLabel(level) }
}
export function commandsFor(agent) {
  return agent === 'Antigravity'
    ? agyCommands
    : agent === 'Codex'
      ? commands
      : agent === 'Claude Code'
        ? [compact, clear]
        : []
}
