// Single source of truth for Codex, Antigravity and Claude Code behavior across server and UI.

const commandHints = {
  model: '选择模型',
  effort: '思考强度',
  status: '会话状态',
  context: '上下文用量',
  permissions: '会话权限',
  compact: '压缩上下文',
  clear: '重置会话',
  new: '新对话',
  usage: '查看配额',
  help: '快捷键与帮助',
  plan: '计划模式',
  review: '代码审查',
  diff: '查看改动',
  mcp: 'MCP 工具',
  skills: '技能',
  ps: '后台终端',
  rename: '重命名',
}

export const PROVIDERS = {
  Codex: {
    app: 'Codex',
    coreApps: ['codex'],
    cliBin: 'codex',
    fgNames: ['codex'],
    badge: 'codex',
    commands: [
      'model',
      'permissions',
      'compact',
      'new',
      'status',
      'diff',
      'plan',
      'review',
      'mcp',
      'skills',
      'ps',
      'rename',
    ],
    resetCommand: 'new',
    contextCommand: 'status',
    interruptKey: '\x1b',
    interruptTitle: '停止生成 (Esc)',
    hasEffort: false,
    permissionLabel: '会话权限',
    permissionCommand: 'permissions',
    permissionKey: null,
    workingDefault: 'steer',
    workingAlternate: 'queue',
    alternateLabel: '排队发送',
    alternateIcon: 'clock',
    workingHint: 'Enter 直接发送 · ⌘ / Ctrl + Enter 排队',
    keys: { send: '\r', queue: '\t', steer: '\r' },
  },
  Antigravity: {
    app: 'Antigravity',
    coreApps: ['antigravity', 'antigravity-cli'],
    cliBin: 'agy',
    fgNames: ['agy'],
    badge: 'agy',
    commands: ['model', 'effort', 'compact', 'clear', 'context', 'usage', 'help'],
    resetCommand: 'clear',
    contextCommand: 'context',
    interruptKey: '\x03',
    interruptTitle: '停止生成 (Ctrl+C)',
    hasEffort: true,
    permissionLabel: '切换权限模式 ⇧ Tab',
    permissionCommand: null,
    permissionKey: '\x1b[Z',
    workingDefault: 'queue',
    workingAlternate: 'steer',
    alternateLabel: '用 Alt + M 发送',
    alternateIcon: 'zap',
    workingHint: 'Enter 默认 · ⌘ / Ctrl + Enter 另一方式',
    keys: { send: '\r', queue: '\r', steer: '\x1bm' },
  },
  'Claude Code': {
    app: 'Claude Code',
    coreApps: ['claude-code'],
    cliBin: 'claude',
    fgNames: ['claude'],
    badge: 'cc',
    commands: ['model', 'permissions', 'compact', 'clear', 'context', 'usage', 'help', 'status'],
    resetCommand: 'clear',
    contextCommand: 'context',
    interruptKey: '\x03',
    interruptTitle: '停止生成 (Ctrl+C)',
    hasEffort: false,
    permissionLabel: '切换权限模式 ⇧ Tab',
    permissionCommand: null,
    permissionKey: '\x1b[Z',
    workingDefault: 'queue',
    workingAlternate: 'steer',
    alternateLabel: '插队发送',
    alternateIcon: 'zap',
    workingHint: 'Enter 排队 · ⌘ / Ctrl + Enter 插队',
    keys: { send: '\r', queue: '\r', steer: '\x1b[13;5u' },
  },
}

export const PROVIDER_LIST = Object.keys(PROVIDERS)

const coreAppIndex = new Map()
for (const provider of Object.values(PROVIDERS)) {
  for (const name of provider.coreApps) coreAppIndex.set(name, provider)
}

export function providerByApp(app) {
  return PROVIDERS[app] || null
}

export function providerByCoreApp(coreApp) {
  return coreAppIndex.get(coreApp) || null
}

export function providerCommands(app) {
  const provider = providerByApp(app)
  if (!provider) return []
  return provider.commands.map((k) => [k, commandHints[k]])
}

export const ALLOWED_ATTACHMENT_EXTS = [
  'txt',
  'md',
  'pdf',
  'csv',
  'json',
  'log',
  'ts',
  'js',
  'py',
  'yaml',
  'xml',
  'zip',
  'html',
  'css',
  'docx',
  'xlsx',
]
