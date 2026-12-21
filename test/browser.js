import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createSocket } from 'node:net'
import { start } from '../src/server.js'
const dir = mkdtempSync(join(tmpdir(), 'shepherd-browser-'))
const endpoint = join(mkdtempSync('/tmp/shph-ui-'), 'core.sock')
const fixture = createSocket((conn) => {
  conn.on('error', () => {})
  conn.once('data', (data) => {
    const { id, method } = JSON.parse(data)
    const terminals = [
      {
        address: 't1',
        state: 'live',
        status: { app: 'codex', state: 'done' },
        pid: 11,
        created_ms: 1,
        turn: 2,
        cwd: '/hidden/project',
      },
      {
        address: 'private.address/t1',
        state: 'live',
        status: { app: 'antigravity', state: 'working' },
        pid: 21,
        created_ms: 2,
        turn: 4,
        cwd: '/hidden/project',
      },
    ]
    conn.write(JSON.stringify({ jsonrpc: '2.0', id, result: { seq: 1, terminals } }) + '\n')
    if (method !== 'events.subscribe') conn.end()
  })
}).listen(endpoint)
await once(fixture, 'listening')
const server = start(dir, 0, { core: endpoint })
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port + '/shepherd/'
const browser = await chromium.launch()
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: width < 600 ? 844 : 960 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    })
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
    const checkWidth = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.goto(base + 'demo/')
    await page.locator('.row').first().waitFor()
    await checkWidth()
    if (width > 900) {
      await click('偏好设置')
      await click('切换工作空间')
      assert.equal(await page.getByRole('link', { name: '本地空间' }).getAttribute('href'), '/shepherd/')
      await click('关闭')
    }
    if (process.env.SCREENSHOTS)
      await page.screenshot({ path: process.env.SCREENSHOTS + '/' + width + '.png', fullPage: true })
    await page.locator('.row').first().click()
    await checkWidth()
    if (process.env.SCREENSHOTS)
      await page.screenshot({ path: process.env.SCREENSHOTS + '/detail' + width + '.png' })
    await click('暂缓')
    await click('1 小时后')
    await page.getByText('已暂缓待办').waitFor()
    await click('撤销')
    await page.locator('.row').first().click()
    await click('查看会话')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await click('接管会话')
    await page.locator('[name=reply]').fill('先保留旧接口')
    await click('发送回复')
    await page.getByText('先保留旧接口', { exact: true }).first().waitFor()
    await click('归还控制权')
    await page.keyboard.press('Escape')
    await page.goto(base + '?view=agents')
    await page.getByText('Herdr 已连接', { exact: true }).waitFor()
    await page.locator('main .agentcard').first().waitFor()
    assert.equal(await page.locator('main .agentcard').count(), 2)
    await checkWidth()
    await page.locator('main .agentcard').filter({ hasText: '未读' }).click()
    await page
      .locator('main #sessionPage')
      .getByText(/本机 · t1/)
      .first()
      .waitFor()
    assert.equal(await page.getByRole('button', { name: '接管会话' }).count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /private.address|hidden/)
    await page.keyboard.press('Escape')
    await page.goto(base)
    await page.locator('main [data-stage=unread] .agentcard').waitFor()
    await click('我的待办')
    await click('新建待办')
    const title = '检查重启 <test> ' + width
    await page.locator('[name=title]').fill(title)
    await click('创建待办')
    await page.getByText(title, { exact: true }).first().waitFor()
    await page.reload()
    await page.getByText(title, { exact: true }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: '标记完成' }).click()
    await page.getByText('已完成待办').waitFor()
    await click('撤销')
    await page.getByText(title, { exact: true }).first().waitFor()
    await checkWidth()
    assert.deepEqual(errors, [])
    if (width === 1440) {
      await click('搜索')
      await page.locator('input[name=search]').fill(title)
      await page.locator('#results .row').first().click()
      await click('编辑')
      await page.locator('[name=title]').fill('很早以前的修改')
      const snapshot = await (await page.request.get(base + 'api/state')).json()
      const item = snapshot.tasks.find((t) => t.title === title)
      const changed = await page.request.post(base + 'api/action', {
        headers: { 'X-Shepherd': '1' },
        data: { op: 'edit', id: item.id, rev: item.rev, title: '来自其他窗口的修改' },
      })
      assert.ok(changed.ok())
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.locator('main').getByText('来自其他窗口的修改', { exact: true }).waitFor()
      await click('保存')
      await page.locator('dialog .error').waitFor()
      const fresh = await (await page.request.get(base + 'api/state')).json()
      assert.equal(fresh.tasks.find((t) => t.id === item.id).status, 'open')
    }
    await page.close()
    console.log(width + 'px browser flow passed')
  }
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  fixture.close()
  rmSync(join(endpoint, '..'), { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
}
