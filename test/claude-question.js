// Native AskUserQuestion screens. The active tab is highlighted only by colour.
const rule = '─'.repeat(100)
export const ask = [
  rule,
  '  Ask · 环境',
  '',
  '  要在哪里验证这次改动？',
  '  ❯ 1. 本地模拟 (Recommended)',
  '       使用隔离环境跑一遍。',
  '    2. 测试环境',
  '       只在测试环境中做验证。',
  '    3. Type something else',
  '',
  '  ↑/↓ to navigate · enter to select · esc to cancel',
].join('\n')
export const multiple = [
  rule,
  '  Ask  环境 ✔   测试   Submit',
  '',
  '  需要做哪些测试？',
  '  ❯ 1. [ ] 单元测试',
  '           核对输入和输出。',
  '    2. [ ] 浏览器测试',
  '           检查桌面和手机布局。',
  '    3. [ ] Type something else',
  '       Next',
  '',
  '  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel',
].join('\n')
export const review = [
  rule,
  '  Ask  环境 ✔   测试 ✔   Submit',
  '',
  '  环境:  测试环境',
  '  测试:  单元测试, 浏览器测试',
  '',
  '  ❯ 1. Submit answers',
  '    2. Cancel',
  '',
  '  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel',
].join('\n')
