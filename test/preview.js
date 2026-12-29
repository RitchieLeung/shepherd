import { sandbox, web } from './fixture.js'
import { chromium } from 'playwright'
const cleanup = []
const t = {
  after(fn) {
    cleanup.push(fn)
  },
}
try {
  const b = sandbox(t)
  for (const app of ['codex', 'antigravity', 'claude-code'])
    b.run(
      '/bin/sh',
      '-c',
      `printf '\\033]7501;state=blocked:app=${app}:kind=question\\007\\033[?2004h\\033[36m● 正在核对变更\\033[0m\\r\\n\\r\\n以下内容已准备就绪，请选择下一步操作。\\r\\n\\r\\n\\033[7m  1. 查看变更\\033[0m\\r\\n  2. 继续编辑\\r\\n  3. 稍后提醒\\r\\n\\r\\n\\033[90m↑ / ↓ 选择 · Enter 确认 · Esc 退出\\033[0m\\r\\n';stty raw -echo;cat`,
    )
  const base = await web(t, b.socket)
  const browser = await chromium.launch()
  cleanup.push(() => browser.close())
  const p = await browser.newPage()
  p.on('pageerror', (e) => console.log(e.message))
  await p.goto(base + 'panel')
  await p.locator('.session').first().click()
  await p
    .locator('#promptScreen')
    .getByText(/查看变更/)
    .waitFor()
  for (const [width, height] of [
    [1120, 740],
    [390, 780],
  ]) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(480)
    await p.screenshot({ path: '/tmp/shepherd-live-' + width + '.png' })
  }
} finally {
  for (const f of cleanup.reverse()) await f()
}
