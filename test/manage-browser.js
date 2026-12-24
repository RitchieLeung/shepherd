import { chromium } from 'playwright'
import { once } from 'node:events'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { handler } from '../src/http.js'
import { Board, InputError } from '../src/board.js'
import { HerdrMirror } from '../src/herdr.js'

const browser = await chromium.launch()
try {
  for (const width of [1440, 390, 320]) {
    const board = new Board()
    const mirror = new HerdrMirror(board, 'test')
    const rows = [
      ['Codex', 'atlas-desktop', 'done'],
      ['Codex', 'atlas-desktop', 'idle'],
      ['Codex', '检索&索引库', 'idle'],
      ['Antigravity', '文档搜索&后台', 'working'],
      ['Claude Code', 'demo-console', 'idle'],
      ['Codex', 'docs-site', 'done'],
      ['Antigravity', 'workspace', 'idle'],
      ['Antigravity', 'design-kit', 'idle'],
    ].map(([agent, project, agent_status], i) => ({
      agent,
      cwd: '/demo/' + project,
      terminal_id: 't' + i,
      pane_id: (i < 2 ? '本机' : '远端 1a2b') + ' · t' + (i + 1),
      agent_status,
      state_change_seq: i + 1,
      completion_seq: 1,
    }))
    const ids = [...mirror.sync(rows).keys()]
    const session = ids[0]
    let title = '',
      scope = 'pane',
      fail = false
    const calls = []
    let used = 76
    const submits = []
    const herdr = {
      context: async () =>
        Object.fromEntries(ids.slice(0, 7).map((id, i) => [id, [used, 0, 19, 87, 42, 94, 31][i]])),
      manager: {
        prepare: ({ session: id, op }) => {
          assert.ok(ids.includes(id))
          return {
            name: title,
            workspace: 'atlas-desktop',
            scope,
            status: board.agent(id).status,
            ticket: 'ticket',
          }
        },
        async apply(input) {
          calls.push(input)
          await new Promise((resolve) => setTimeout(resolve, 160))
          if (fail) throw new InputError('会话或窗口已变化，请重新打开菜单核对。', 409)
          if (input.op === 'rename') title = input.name
          else {
            board.detach(input.session)
            board.log(input.session, 'removed', '已删除会话')
          }
          return { ok: true }
        },
      },
      launcher: {},
      sessions: {
        transcript({ session, cursor }) {
          return {
            state: 'ready',
            sourceId: session,
            scope: session,
            historyPage: cursor ? { prepend: true, reason: 'start' } : { next: { kind: 'messages' } },
            messages: cursor
              ? [{ role: 'assistant', text: '更早的历史' }]
              : [
                  { role: 'user', text: '检查这轮改动，告诉我还有什么要处理。' },
                  {
                    role: 'assistant',
                    text: '已完成本轮检查，相关测试全部通过。\n\n- 桌面和手机布局正常\n- 未读状态在刷新后保留\n\n可以继续下一轮。',
                  },
                ],
          }
        },
        action(input) {
          if (input.op === 'take') return { ok: true, lease: 'compact', revision: 'checked' }
          submits.push(input)
          used = 12
          return { ok: true, started: true, command: '/compact' }
        },
        read: ({ session: id }) => ({
          ready: true,
          status: board.agent(id).status,
          complete: true,
          revision: 'demo',
          canCompact: true,
          contextUsed: id === session ? used : undefined,
          text: '› 检查这轮改动，告诉我还有什么要处理。\n\n• 已完成本轮检查，相关测试全部通过。\n\n  - 桌面和手机布局正常\n  - 未读状态在刷新后保留\n\n  可以继续下一轮。\n\n› Ask Codex to do anything\n  GPT-5 default · ~/demo',
        }),
      },
      present: ({ agents }) => {
        if (title)
          Object.assign(
            agents.find((a) => a.id === session),
            { project: title, workspace: 'atlas-desktop' },
          )
      },
      status: { connected: true, source: 'desktop', count: 8, remote: 6 },
    }
    const server = createServer(handler({ board, herdr, admit: () => undefined })).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const page = await browser.newPage({
      viewport: { width, height: width > 900 ? 900 : 830 },
      locale: 'zh-CN',
    })
    page.setDefaultTimeout(3500)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const shot = async (name) => {
      if (process.env.SCREENSHOTS)
        await page.screenshot({ path: process.env.SCREENSHOTS + '/' + name + width + '.png' })
    }
    try {
      const byId = (id) => '[data-id="' + id + '"]'
      const more = (id) =>
        page.locator((width > 900 ? '#sidebar' : '#sessionPage') + ' [data-do=manage]' + byId(id))
      const chatTitle = page.locator('.chat-title b')
      const menu = page.locator('#sessionMenu')
      const item = (name) => menu.getByText(name, { exact: true }).click()
      const dialog = page.locator('dialog')
      const submit = dialog.locator('button[type=submit]')
      const cancel = () => dialog.getByText('取消', { exact: true }).click()
      const open = async (id = session) => {
        await more(id).click()
        await menu.waitFor()
      }
      await page.goto('http://127.0.0.1:' + server.address().port + '/shepherd/')
      const card = page.locator('main .agentcard' + byId(session))
      await card.waitFor()
      const usage = card.locator('.context-value')
      await usage.filter({ hasText: '76%' }).waitFor()
      const allMeters = page.locator('#content .context-cell')
      assert.equal(await allMeters.count(), 8)
      assert.equal(await page.locator('#content ' + byId(ids[1]) + ' .context-value').textContent(), '0%')
      assert.equal(await page.locator('#content ' + byId(ids[7]) + ' .context-value').textContent(), '—')
      assert.ok(
        await page
          .locator('main .agentcard')
          .evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth + 1)),
      )
      await shot('context-board')
      if (width > 900) {
        await open(ids[1])
        assert.equal(await page.locator('#sessionPage').isVisible(), false)
        await page.keyboard.press('Escape')
        await menu.waitFor({ state: 'hidden' })
        await more(session).focus()
        await page.keyboard.press('Enter')
        await menu.waitFor()
        await page.keyboard.press('ArrowDown')
        assert.equal(await page.evaluate(() => document.activeElement.textContent), '删除会话')
        await page.keyboard.press('Escape')
      }
      await card.click()
      const draft = page.locator('[name=reply]')
      await page.locator('#chat .markdown').waitFor()
      await draft.fill('这条草稿还没发')
      const ctx = page.locator('#contextButton')
      await ctx.filter({ hasText: '76%' }).waitFor()
      await ctx.click()
      await page.locator('#contextDetails').filter({ hasText: '剩余 24%' }).waitFor()
      await shot('context-chat')
      await page.keyboard.press('Escape')
      assert.ok(await page.locator('#contextDetails').isHidden())
      await ctx.click()
      await page.keyboard.press('Tab')
      const compact = page.getByRole('button', { name: '压缩上下文', exact: true })
      assert.ok(await compact.evaluate((b) => b === document.activeElement))
      await page.keyboard.press('Escape')
      assert.ok(await ctx.evaluate((b) => b === document.activeElement))
      await ctx.click()
      await compact.click()
      await page.locator('#feedback').filter({ hasText: '已提交压缩' }).waitFor()
      assert.ok(await page.locator('#contextDetails').isHidden())
      assert.deepEqual(submits, [
        { session, op: 'reply', revision: 'checked', lease: 'compact', text: '/compact', images: [] },
      ])
      await ctx.filter({ hasText: '12%' }).waitFor()
      assert.equal(await draft.inputValue(), '这条草稿还没发')
      assert.equal(await page.locator('#agentState').textContent(), '未读')
      assert.equal(await usage.textContent(), '12%')
      await page.locator('#past').click()
      await page.locator('#chat').waitFor()
      await page.getByRole('button', { name: '回到最新', exact: true }).waitFor()
      assert.ok(await ctx.isHidden())
      await page.locator('#latest').click()
      await ctx.filter({ hasText: '12%' }).waitFor()
      assert.equal(calls.length, 0)
      await open()
      await shot('menu')
      await page.keyboard.press('Escape')
      assert.ok(await draft.isVisible())
      await open()
      await item('重命名')
      const field = dialog.locator('[name=name]')
      await field.waitFor()
      await field.fill('发布检查 & 验收')
      await shot('rename')
      await field.press('Enter')
      await chatTitle.filter({ hasText: '发布检查 & 验收' }).waitFor()
      assert.deepEqual(calls[0], { op: 'rename', session, ticket: 'ticket', name: '发布检查 & 验收' })
      assert.equal(await draft.inputValue(), '这条草稿还没发')
      assert.equal(await page.locator('#agentState').textContent(), '未读')
      assert.equal(await card.locator('b').textContent(), title)
      assert.equal(
        await page.locator('#sidebar .agentlink' + byId(ids[1]) + ' b').textContent(),
        'atlas-desktop',
      )
      assert.ok(await page.evaluate(() => document.querySelector('#sessionPage').scrollWidth <= innerWidth))
      await open()
      await item('删除会话')
      await submit.waitFor()
      await shot('delete')
      await cancel()
      assert.equal(calls.length, 1)
      assert.equal(await draft.inputValue(), '这条草稿还没发')
      scope = 'space'
      await open()
      await item('删除会话')
      await submit.waitFor()
      assert.match(await submit.textContent(), /关闭工作区/)
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await shot('last')
      fail = true
      await submit.click()
      await dialog.locator('[role=alert]').waitFor()
      await dialog.getByLabel('关闭', { exact: true }).click()
      assert.equal(await draft.inputValue(), '这条草稿还没发')
      assert.equal(calls[1].confirm, 'space')
      fail = false
      scope = 'pane'
      if (width > 900) {
        await open(ids[1])
        await item('删除会话')
        await submit.click()
        await dialog.waitFor({ state: 'hidden' })
        assert.equal(calls.at(-1).session, ids[1])
        assert.equal(await draft.inputValue(), '这条草稿还没发')
      }
      await open()
      await item('删除会话')
      await submit.click()
      assert.ok(await submit.isDisabled())
      await page.locator('#content').waitFor()
      await dialog.waitFor({ state: 'hidden' })
      await card.waitFor({ state: 'detached' })
      assert.deepEqual(calls.at(-1), { session, op: 'delete', ticket: 'ticket', confirm: 'pane' })
      assert.equal(await page.locator('main [data-stage=offline]').count(), 0)
      assert.equal(await more(session).count(), 0)
      assert.deepEqual(errors, [])
      console.log(width, 'px rename, keyboard, draft, scope, cancel, changed target and removal passed')
    } finally {
      await page.close()
      server.close()
      board.close()
    }
  }
} finally {
  await browser.close()
}
