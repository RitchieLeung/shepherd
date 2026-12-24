import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Board } from '../src/board.js'
import { HerdrMirror } from '../src/herdr.js'
import { handler } from '../src/http.js'

const browser = await chromium.launch()
try {
  for (const width of [390, 1440, 320]) {
    const board = new Board()
    const mirror = new HerdrMirror(board, 'fixture')
    const rows = [
      ['Codex', '发布检查', 'blocked'],
      ['Antigravity', '移动端布局', 'done'],
      ['Codex', '会话同步', 'done'],
      ['Antigravity', '设计系统', 'working'],
      ['Codex', '消息通知', 'working'],
      ['Claude Code', '素材整理', 'idle'],
    ].map(([agent, project, agent_status], i) => ({
      agent,
      cwd: '/work/' + project,
      terminal_id: 'demo' + i,
      pane_id: (i % 2 ? '远端 1a2b' : '本机') + ' · t' + (i + 1),
      agent_status,
      state_change_seq: i,
      completion_seq: 1,
      ts: Date.now() - 60000 * (i + 1),
    }))
    mirror.sync(rows)
    const session = board.state().agents.find((a) => a.project === '移动端布局').id
    const update = (status, turn) => {
      Object.assign(rows[1], {
        agent_status: status,
        completion_seq: turn,
        state_change_seq: ++rows[1].state_change_seq,
      })
      mirror.sync(rows)
    }
    const opened = []
    let mode = 'normal'
    let pendingQuestion = false
    let workspace = false
    const launches = []
    const herdr = {
      launcher: {
        spaces: () => ({
          ticket: 'one-use',
          spaces: [
            { id: 'local', host: '本机', name: '项目A' },
            { id: 'remote', host: '远端 1a2b', name: '远端验收&设计', active: true },
          ],
        }),
        async launch(input) {
          launches.push(input)
          await new Promise((resolve) => setTimeout(resolve, input.name === '后台验证' ? 800 : 180))
          if (input.name === '异常') throw Error('private')
          return { session }
        },
      },
      status: { connected: true, source: 'desktop', count: 6, remote: 3 },
      present({ tasks, agents, notices }) {
        const agent = agents.find((a) => a.id === session)
        if (pendingQuestion) {
          agent.pendingQuestion = true
          notices.unshift({
            id: 'ask',
            kind: 'question',
            session,
            title: 'Codex 有问题待回答',
            body: agent.project,
            ts: 1,
            seen: false,
          })
        }
        if (workspace && agent.status !== 'offline') {
          agent.project = '移动端布局&验收'
          agent.tab = '评审'
        }
        const blocked = tasks.find((t) => t.blocked && !t.manual)
        if (blocked) blocked.displayTitle = '客户端&验收 · Codex 等待确认'
      },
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
                  { role: 'user', text: '检查移动端布局' },
                  {
                    role: 'assistant',
                    text:
                      (mode === 'long' ? '历史消息。\n\n'.repeat(90) : '') +
                      '已完成第 ' +
                      rows[1].completion_seq +
                      ' 轮测试。\n\n- 支持横屏\n- 输入框保持可见',
                  },
                ],
          }
        },
        read({ session, history }) {
          opened.push(session)
          if (mode === 'error') throw Error('unavailable')
          const { status } = board.agent(session)
          return {
            status,
            ready: status === 'done' && !history,
            complete: mode !== 'partial',
            revision: 'turn' + rows[1].completion_seq,
            text:
              (mode === 'long' ? '  历史消息。\n\n'.repeat(90) : '') +
              '> 检查移动端布局\n● Ran 3 commands (ctrl+o to expand)\n\n  已完成第 ' +
              rows[1].completion_seq +
              ' 轮测试。\n\n  • 支持横屏\n  • 输入框保持可见',
          }
        },
        action() {
          throw Error('No real session actions expected')
        },
      },
    }
    const server = createServer(handler({ board, herdr, admit: () => undefined })).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const page = await browser.newPage({
      viewport: { width, height: width > 500 ? 990 : 844 },
      locale: 'zh-CN',
    })
    try {
      const errors = []
      page.setDefaultTimeout(4000)
      page.on('pageerror', (e) => errors.push(e.message))
      const home = 'http://127.0.0.1:' + server.address().port + '/shepherd/'
      if (width === 390) {
        // DSH reserves a full row for its floating sidebar toggle in drawer mode.
        const host = new URL('/host', home).href
        await page.route(host, (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><style>
              body { margin:0; --dsh-frame-leading-clearance:48px }
              main { display:flex; flex-direction:column; box-sizing:border-box; height:100dvh; padding-top:48px }
              iframe { width:100%; height:100%; min-height:0; flex:1 1 auto; border:0 }
              button { border:0; background:white; color:#535867; font-size:18px; position:absolute; z-index:1; left:12px; top:11px; width:28px; height:28px }
            </style><body data-sidebar-drawer><main data-global-panel>
            <iframe src="/shepherd/"></iframe></main><button aria-label="打开侧边栏">☰</button></body>`,
          }),
        )
        await page.goto(host)
        const panel = page.frameLocator('iframe')
        await panel.locator('main .agentcard').first().waitFor()
        for (const w of [374, 320, 390]) {
          await page.setViewportSize({ width: w, height: 700 })
          const bounds = await panel.getByRole('heading', { name: /全部 Agent/ }).boundingBox()
          assert.ok(bounds.x >= 48 && bounds.y + bounds.height <= 50, JSON.stringify(bounds))
          assert.ok((await panel.locator('.grouptitle').first().boundingBox()).y < 120)
          assert.equal(
            await panel.locator('#bottom').evaluate((el) => el.getBoundingClientRect().bottom),
            700,
          )
          assert.ok(await panel.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth))
          if (process.env.SCREENSHOTS)
            await page.screenshot({ path: process.env.SCREENSHOTS + '/drawer' + w + '.png' })
        }
        await panel.getByRole('button', { name: '搜索', exact: true }).click()
        await panel.locator('dialog[open]').waitFor()
        await panel.getByRole('button', { name: '关闭', exact: true }).click()
        await panel.locator('main .agentcard').filter({ hasText: '移动端布局' }).click()
        const back = panel.getByRole('button', { name: '返回列表' })
        assert.ok((await back.boundingBox()).x >= 40)
        await back.click()
        await panel.locator('.phone-title').waitFor()
        opened.length = 0
        await page.locator('button').click()
        await page.setViewportSize({ width: 1000, height: 700 })
        await page.waitForFunction(() => document.querySelector('iframe').getBoundingClientRect().top === 48)
        await page.setViewportSize({ width, height: 844 })
      }
      const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
      const refresh = async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      }
      const locate = (stage) =>
        page.locator('main [data-stage="' + stage + '"] .agentcard').filter({ hasText: '移动端布局' })
      const checkWidth = async () =>
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              (!document.querySelector('dialog').open ||
                document.querySelector('dialog').scrollWidth <= innerWidth),
          ),
        )
      const shot = async (name) => {
        if (process.env.SCREENSHOTS)
          await page.screenshot({
            path: process.env.SCREENSHOTS + '/' + name + width + '.png',
            fullPage: true,
          })
      }
      await page.goto(home)
      await page.locator('main .agentcard').first().waitFor()
      assert.deepEqual(await page.locator('main .grouptitle strong').allTextContents(), [
        '等我介入',
        '未读',
        '正在工作',
        '空闲',
      ])
      assert.equal(await page.locator('main .agentcard').count(), 6)
      assert.equal(opened.length, 0)
      assert.equal(await locate('unread').locator('.status').textContent(), '未读')
      assert.equal(await page.locator('main [data-stage="unread"] .count').textContent(), '2')
      assert.deepEqual(await page.locator('main [data-stage="working"] .status').allTextContents(), [
        '正在工作',
        '正在工作',
      ])
      await checkWidth()
      await shot('board')
      if (width > 900) {
        // A short window forces both columns to overflow, as in the DSH panel.
        await page.setViewportSize({ width, height: 580 })
        const list = page.locator('.sideagents')
        const main = page.locator('main')
        const anchors = () =>
          page.evaluate(() =>
            ['.brand', '#sidebar nav', '.sidehead', '#sidebar [data-do=settings]', '#header'].map(
              (s) => document.querySelector(s).getBoundingClientRect().top,
            ),
          )
        const initial = await anchors()
        assert.ok(await list.evaluate((el) => el.scrollHeight > el.clientHeight && el.clientHeight > 0))
        assert.equal(await page.locator('#sidebar [data-do=space]').count(), 0)
        assert.ok(
          await page
            .locator('#sidebar [data-do=settings]')
            .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
        )
        await list.hover()
        await page.mouse.wheel(0, 500)
        await page.waitForFunction(() => document.querySelector('.sideagents').scrollTop > 0)
        const offset = await list.evaluate((el) => el.scrollTop)
        assert.equal(await main.evaluate((el) => el.scrollTop), 0)
        await main.hover()
        await page.mouse.wheel(0, 300)
        await page.waitForFunction(() => document.querySelector('main').scrollTop > 0)
        assert.deepEqual(await anchors(), initial)
        const mainOffset = await main.evaluate((el) => el.scrollTop)
        workspace = true
        await refresh()
        await list.getByText('移动端布局&验收', { exact: true }).waitFor()
        assert.equal(await list.evaluate((el) => el.scrollTop), offset)
        assert.equal(await main.evaluate((el) => el.scrollTop), mainOffset)
        workspace = false
        await refresh()
        await list.getByText('移动端布局', { exact: true }).waitFor()
        await click('我的待办')
        await click('全部 Agent')
        assert.equal(await main.evaluate((el) => el.scrollTop), 0)
        assert.equal(await list.evaluate((el) => el.scrollTop), offset)
        await page.setViewportSize({ width, height: 990 })
      } else {
        await click('DSH 空间')
        await page.getByText('当前使用 DSH 已登录的工作空间。').waitFor()
        await click('关闭')
        await page.setViewportSize({ width, height: 650 })
        await page.locator('main').evaluate((el) => el.scrollTo(0, el.scrollHeight))
        assert.ok(await page.locator('main').evaluate((el) => el.scrollTop > 0))
        assert.equal(await page.locator('#header').evaluate((el) => el.getBoundingClientRect().top), 0)
        assert.ok(
          await page.locator('#bottom').evaluate((el) => el.getBoundingClientRect().bottom === innerHeight),
        )
        await click('全部 Agent')
        assert.equal(await page.locator('main').evaluate((el) => el.scrollTop), 0)
        await page.setViewportSize({ width, height: 844 })
      }
      assert.ok(await page.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight))
      await click('新建会话')
      await page.getByRole('radio', { name: 'Claude Code' }).waitFor({ state: 'attached' })
      assert.equal(await page.locator('select[name=space]').inputValue(), 'remote')
      assert.equal(await page.getByRole('radio', { name: 'Codex' }).isChecked(), true)
      await page.locator('.agent-choice').filter({ hasText: 'Claude Code' }).click()
      await page.locator('[name=name]').fill('移动端验收')
      await refresh()
      await checkWidth()
      await shot('launch')
      await click('取消')
      assert.equal(launches.length, 0)
      await click('新建会话')
      await page.locator('.agent-choice').filter({ hasText: 'Antigravity' }).click()
      await page.locator('[name=name]').fill('新会话')
      await click('创建会话')
      assert.ok(await page.locator('dialog button[type=submit]').isDisabled())
      await page.locator('.chat-title b').filter({ hasText: '移动端布局' }).waitFor()
      await page.locator('#chat .markdown').waitFor()
      assert.deepEqual(launches, [
        { space: 'remote', agent: 'Antigravity', name: '新会话', ticket: 'one-use' },
      ])
      await click('返回列表')
      await locate('unread').waitFor()
      opened.length = 0
      if (width === 390) {
        await click('新建会话')
        await page.locator('[name=name]').fill('异常')
        await click('创建会话')
        await page.locator('dialog [role=alert]').waitFor()
        assert.equal(await page.locator('dialog [type=submit]:enabled').count(), 0)
        await click('关闭')
        assert.equal(launches.length, 2)
        await click('新建会话')
        await page.locator('[name=name]').fill('后台验证')
        await click('创建会话')
        await page.locator('.modalfoot [data-do=close]').click()
        await page.locator('dialog').waitFor({ state: 'hidden' })
        assert.equal(await page.locator('main [data-do=launch]').isDisabled(), true)
        await page.locator('#toast').filter({ hasText: '已创建' }).waitFor()
        assert.equal(await page.locator('main [data-do=launch]').isEnabled(), true)
        assert.equal(launches.length, 3)
        assert.equal(opened.length, 0)
      }
      const unreadTotal = page.locator('main .unread-total')
      assert.equal(await unreadTotal.textContent(), '未读 2')
      const badge = page.locator((width > 900 ? '#sidebar' : '#bottom') + ' [data-id="agents"] .unread-badge')
      assert.equal(await badge.textContent(), '2')
      await page.locator('main [data-stage="unread"] .grouptitle').click()
      assert.equal(await locate('unread').count(), 0)
      await unreadTotal.click()
      await locate('unread').waitFor()
      assert.equal(opened.length, 0)
      await locate('unread').click()
      await page.locator('#chat .markdown').waitFor()
      await page.getByRole('button', { name: '标为已读' }).waitFor()
      await checkWidth()
      assert.equal(await page.locator('#agentState').textContent(), '未读')
      await shot('result')
      await click('返回列表')
      await locate('unread').click()
      const draft = page.locator('[name=reply]')
      await draft.fill('这条草稿还没发')
      if (width === 390) {
        workspace = true
        await refresh()
        await page.locator('.chat-title b').filter({ hasText: '移动端布局&验收' }).waitFor()
        assert.equal(await draft.inputValue(), '这条草稿还没发')
        assert.equal(await locate('unread').locator('b').textContent(), '移动端布局&验收')
        assert.match(await page.locator('.chat-title small').textContent(), /t2 · 评审/)
        assert.match(
          await page
            .locator('.agentlink')
            .filter({ hasText: '移动端布局&验收' })
            .locator('small')
            .textContent(),
          /t2 · 评审/,
        )
        mirror.disconnect()
        await refresh()
        await page
          .locator('.chat-title b')
          .filter({ hasText: /^移动端布局$/ })
          .waitFor()
        assert.doesNotMatch(await page.locator('.chat-title small').textContent(), /评审/)
        assert.equal(await draft.inputValue(), '这条草稿还没发')
        mirror.sync(rows)
        await refresh()
        await page.locator('.chat-title b').filter({ hasText: '移动端布局&验收' }).waitFor()
      }
      await click('标为已读')
      await locate('idle').waitFor({ state: 'attached' })
      assert.equal(await page.locator('#agentState').textContent(), '空闲')
      assert.equal(await unreadTotal.textContent(), '未读 1')
      assert.equal(await badge.textContent(), '1')
      assert.equal(await page.locator('main [data-stage="unread"] .count').textContent(), '1')
      assert.equal(await draft.inputValue(), '这条草稿还没发')
      await click('返回列表')
      await locate('idle').waitFor()
      const other = board.state().tasks.find((t) => t.session !== session && t.kind === 'review')
      board.action({ op: 'seen', session: other.session, id: other.id, rev: other.rev })
      await page.reload()
      await locate('idle').waitFor()
      assert.equal(await unreadTotal.textContent(), '未读 0')
      assert.equal(await badge.count(), 0)
      assert.equal(await page.locator('main [data-stage="unread"]').count(), 0)
      assert.equal(await locate('idle').locator('.status').textContent(), '空闲')
      update('working', 1)
      await refresh()
      await locate('working').waitFor()
      assert.equal(await locate('working').locator('.status').textContent(), '正在工作')
      pendingQuestion = true
      await refresh()
      await locate('attention').locator('.status').filter({ hasText: '待回答' }).waitFor()
      assert.equal(board.agent(session).status, 'working')
      assert.equal(
        await page.locator('#sidebar .agentlink[data-id="' + session + '"] .dot.attention').count(),
        1,
      )
      await page.locator('#toast [data-do="agent"]').click()
      assert.equal(await page.locator('#toast').isVisible(), false)
      await click('返回列表')
      await locate('attention').waitFor()
      pendingQuestion = false
      await refresh()
      await locate('working').waitFor()
      update('done', 2)
      await refresh()
      await locate('unread').waitFor()
      assert.equal(await locate('unread').locator('.status').textContent(), '未读')
      await locate('unread').click()
      await page.getByRole('button', { name: '标为已读' }).waitFor()
      update('done', 3)
      await click('标为已读')
      await page
        .locator('#feedback')
        .filter({ hasText: /更新|变化/ })
        .waitFor()
      assert.equal(board.state().tasks.find((t) => t.session === session && t.status === 'open').count, 2)
      await click('刷新会话')
      await page
        .locator('#chat')
        .getByText(/第 3 轮/)
        .waitFor()
      await click('查看历史')
      await page.locator('#backLive:enabled').waitFor()
      assert.ok(await page.locator('#chat').isVisible())
      assert.ok(await page.locator('#screen').isHidden())
      assert.equal(await page.getByRole('button', { name: '标为已读' }).count(), 0)
      await click('返回实时')
      await draft.fill('追问草稿')
      await click('记为待办')
      await page.locator('[name=followup]').fill('周五检查横屏')
      await click('保存待办')
      await page.locator('.linked').filter({ hasText: '周五检查横屏' }).waitFor({ state: 'attached' })
      await locate('idle').waitFor({ state: 'attached' })
      assert.equal(await draft.inputValue(), '追问草稿')
      await click('返回列表')
      await locate('idle').waitFor()
      update('working', 3)
      await refresh()
      await locate('working').waitFor()
      update('done', 4)
      await refresh()
      await locate('unread').waitFor()
      await click('我的待办')
      await page.locator('main .row').filter({ hasText: '周五检查横屏' }).waitFor()
      assert.equal(await page.locator('main .row').count(), 2)
      assert.equal(await page.locator('main .row').filter({ hasText: '待核对' }).count(), 0)
      await page.reload()
      await page.locator('main .row').filter({ hasText: '周五检查横屏' }).waitFor()
      if (width === 390) {
        await page.locator('main .row').filter({ hasText: '客户端&验收' }).click()
        assert.equal(await page.locator('.subject').textContent(), '客户端&验收 · Codex 等待确认')
        await click('编辑')
        assert.equal(await page.locator('[name=title]').inputValue(), '发布检查 · Codex 等待确认')
        await page.locator('[name=detail]').fill('补记说明')
        await click('保存')
        await page.locator('dialog').waitFor({ state: 'hidden' })
        assert.equal(board.state().tasks.find((t) => t.blocked).detail, '补记说明')
        assert.doesNotMatch(JSON.stringify(board.state()), /客户端&验收/)
        await click('全部 Agent')
        for (const m of ['error', 'partial']) {
          mode = m
          await locate('unread').click()
          await click('查看提醒详情')
          await page.getByRole('button', { name: '转为待办' }).waitFor()
          await click('关闭')
          assert.ok(await page.locator('#sessionPage').isVisible())
          await click('返回列表')
          await locate('unread').waitFor()
        }
        mode = 'long'
        await locate('unread').click()
        const seen = page.getByRole('button', { name: '标为已读' })
        await seen.waitFor()
        await page.locator('#feed').evaluate((el) => (el.scrollTop = 0))
        await page.getByRole('button', { name: '回到最新消息' }).waitFor()
        assert.equal(await seen.isVisible(), false)
        update('done', 5)
        await refresh()
        await page
          .locator('#chat')
          .getByText(/第 5 轮/)
          .waitFor({ timeout: 7500 })
        assert.equal(await seen.isVisible(), false)
        await click('有新内容，回到最新消息')
        await seen.waitFor()
        await click('记为待办')
        await page.locator('[name=followup]').fill('确认平板兼容')
        const existing = board
          .state()
          .tasks.find((t) => t.kind === 'review' && t.session === session && t.status === 'open')
        board.action({ op: 'promote', id: existing.id, rev: existing.rev, title: '确认平板兼容' })
        await click('保存待办')
        await page.locator('#feedback').filter({ hasText: '已记入待办' }).waitFor()
        assert.equal(await page.locator('[name=followup]').isVisible(), false)
        assert.equal(board.state().tasks.filter((t) => t.title === '确认平板兼容').length, 1)
      }
      assert.deepEqual(errors, [])
      assert.ok(opened.every((id) => id === session))
      console.log(width, 'px grouped sessions, read, stale turn, history, pin and persistent tasks passed')
    } finally {
      await page.close()
      server.close()
      board.close()
    }
  }
} finally {
  await browser.close()
}
