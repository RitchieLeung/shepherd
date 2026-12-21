import { randomUUID } from 'node:crypto'
export function seed(board) {
  if (board.one('SELECT 1 FROM events LIMIT 1')) return
  const now = board.clock()
  const agents = [
    ['codex-api', 'Codex', 'gateway-api'],
    ['claude', 'Claude Code', 'atlas-web'],
    ['agy', 'Antigravity', 'mobile-app'],
    ['codex-cli', 'Codex', 'devtools-cli'],
    ['dsh', 'DeepSeek', 'design-system'],
  ]
  function event(i, minutes, type, text, more = {}) {
    const [session, name, project] = agents[i]
    board.ingest({ id: randomUUID(), session, name, project, type, text, ts: now - minutes * 60000, ...more })
  }
  event(0, 66, 'start', '检查新旧版 API 响应结构')
  event(0, 60, 'note', '需要确认三个问题：存储方案、旧版本兼容策略、公共接口是否允许变更。')
  event(0, 55, 'answer', '先用 SQLite，保留上个版本的兼容逻辑。', { human: true })
  event(
    0,
    46,
    'approval',
    '前两个问题已确认。新接口使用 cursor 替换 page 参数会影响两个客户端。是否允许修改公共接口？',
    { title: '确认公共接口的兼容方案', blocked: true, priority: true },
  )
  event(1, 40, 'start', '整理登录与权限逻辑')
  event(3, 37, 'stop', '已完成 24 个测试，其中 2 个用例因缺少本地配置被跳过。', {
    title: '核对命令行工具的测试结果',
  })
  event(3, 33, 'start', '再次运行筛选后的测试')
  event(3, 32, 'stop', '已补跑 2 个测试，全部通过。请核对后归档。')
  event(2, 28, 'waiting', '需后端返回最终字段定义，才能继续实现消息列表。', { title: '等待后端确认消息字段' })
  event(4, 24, 'stop', '已把颜色变量迁移到统一令牌，输出了对照清单。', { title: '检查设计变量迁移结果' })
  event(1, 19, 'question', '刷新令牌失效时，应该回到登录页还是弹出登录窗口？', {
    title: '选择登录过期后的跳转方式',
  })
  event(2, 8, 'question', '首次启动时要请求通知权限吗？也可以等用户主动订阅后再询问。', {
    title: '确定首次启动的通知权限时机',
  })
  event(4, 6, 'start', '继续检查深色模式下的对比度')
  event(3, 4, 'start', '生成构建产物')
  const later = board.action({
    op: 'create',
    session: 'claude',
    title: '复查移动端布局与断点',
    detail: '在窄屏下检查侧栏、表格和长标题的显示。',
  })
  board.action({ op: 'snooze', id: later, rev: 1, until: now + 2 * 3600000 })
}
