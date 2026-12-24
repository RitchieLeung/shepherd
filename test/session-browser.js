import { screenMessages } from '../public/chat.js'
import { terminalTables } from '../public/chat-tables.js'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Board } from '../src/board.js'
import { handler } from '../src/http.js'
import { claudeQuestion } from '../src/claude-question.js'
import { ask, multiple, review } from './claude-question.js'
import { claudeScreen } from './claude-screen.js'
import { agyForm, foldedCommand, toolPrompt, survey, quotaScreen } from './agy-prompt.js'
import { agyQuota } from '../public/chat-status.js'
import { agyPrompt, codexQuestion } from '../src/herdr-prompt.js'
import { pending as queuedQuestion, liveQuestion } from './codex-question.js'
import {
  codexScreen,
  agyScreen,
  pinnedTable,
  pinnedProse,
  decoratedPrompt,
  filePrompt,
} from './table-screens.js'
const board = new Board()
for (const [i, name] of ['Codex', 'Antigravity', 'Claude Code'].entries())
  board.ingest({
    session: 'herdr:' + i,
    pane: 'herdr:' + (i ? '本机' : '远端 201c') + ' · t' + (i + 1),
    name,
    project: 'shepherd',
    type: 'attached',
    id: 'a' + i,
  })
let reads = 0,
  version,
  lease,
  working,
  queue,
  terminalSample,
  codexLabel,
  selection
const submissions = [],
  followups = []
const title = '移动端的验证结果'
const previewPath = '/Users/example/Documents/Codex/2026-12-18/demo/outputs/手机 效果.png'
const previewKey = 'a'.repeat(48)
const statusSample = [
  '› [Image #1] 上下文这里再加个压缩按钮吧',
  '',
  '▸ Worked for 10m 20s • 2:23 PM',
  '',
  '• 已上线，刷新牧羊人即可。',
  '',
  '  点击上下文圆环，选择「压缩上下文」。',
  '',
  '  • 支持 Codex、agy 和 Claude Code。',
  '  • 压缩时保留输入框里的草稿和图片。',
  '  • 完成后自动刷新用量。',
  '',
  '  [查看效果](https://example.org/demo)',
  '',
  '• Context compacted · 1m 13s',
  '',
  '  ↳ Recap: 已在对话输入框旁增加上下文用量，支持 Codex、agy 和 Claude Code。点击圆环可压缩上下',
  '           文，完成后自动刷新用量。已验证手机和桌面端的显示效果，草稿和图片都会保留。',
  '',
  '› Ask Codex to do anything',
  '  ? for shortcuts',
].join('\n')
let opened = 0
let block,
  decisions = 0
let stopDialog, questionScreen, claudeAsk, surveyOpen, quotaOpen, updateOpen
const content =
  '### ' +
  title +
  '\n\n保留了 **原始消息** 和 `Markdown`，表格在手机上也可以横向滚动。\n\n| 场景 | 结果 | 用时 |\n| :--- | :--- | ---: |\n| 本机会话 | 通过 | 1.2 s |\n| 远端回执 | 通过 | 2.4 s |\n\n```js\nconst ready = await session.check()\n```\n\n可以继续验证图片和命令了。\n\n[查看桌面效果](https://example.org/demo?a=1&b=2) · [查看手机效果](<' +
  previewPath +
  '>)'
const herdr = {
  status: { connected: true, source: 'desktop', count: 3, remote: 1 },
  sessions: {
    // Feed old Markdown/recap fixtures as typed messages. The browser
    // must not read them from the screen endpoint.
    transcript({ session, cursor, recordId }) {
      const sourceId = session,
        scope = session
      const codex = session === 'herdr:0',
        cc = session === 'herdr:2'
      const snap = this.read({
        session,
        history: !!cursor,
        cursor: cursor?.fixture === 'first' ? undefined : cursor,
      })
      if (snap.interaction || snap.canSkipSurvey || snap.status === 'blocked')
        return { state: 'syncing', scope }
      const messages =
        snap.messages ||
        screenMessages(snap.text, codex ? 'Codex' : cc ? 'Claude Code' : 'Antigravity').map((m) =>
          m.role === 'assistant' ? { ...m, text: terminalTables(m.text) } : m,
        )
      const revision = snap.nativeKey || undefined
      const historyPage = cursor
        ? cc
          ? { prepend: true, reason: 'start' }
          : snap.historyPage
        : { next: codex ? { kind: 'messages' } : { fixture: 'first' } }
      if (cursor?.fixture === 'first' && !cc) {
        historyPage.prepend = true
        messages.splice(messages.findIndex((m) => m.role === 'user' && m.text.includes('验证本机工作区')))
      }
      if (cc && cursor) messages.length = 0
      return {
        state: 'ready',
        scope,
        sourceId,
        recordId: revision,
        historyPage,
        unchanged: !!revision && recordId === revision,
        messages: recordId && recordId === revision ? undefined : messages,
      }
    },
    preview(id) {
      assert.equal(id, previewKey)
      opened++
      return {
        type: 'image/png',
        data: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        ),
      }
    },
    read({ session, history: past, cursor, lease: token, menuToken, previewModels, nativeKey }) {
      if (previewModels)
        return {
          choices:
            session === 'herdr:0' ? ['GPT-6.3-Astra', 'GPT-6.2-Sol'] : ['Gemini Neon', 'Gemini Carbon'],
        }
      reads++
      if (stopDialog && session === 'herdr:0')
        return {
          status: 'working',
          revision: 'stop-task',
          text: '› 1. Cancel task     Stop the current task and stay in Codex\n   2. Run in background\n   3. Exit\n enter select · esc back',
          interaction: { kind: 'stop-task', canCancel: true },
        }
      if (session === 'herdr:0' && updateOpen && !past)
        return {
          status: 'update',
          revision: 'upgrade',
          text: 'Update available · 0.178.0 → 0.179.0\n› 1. Update now\n  enter continue · esc skip',
          interaction: { kind: 'update', start: 0, from: '0.178.0', to: '0.179.0' },
        }
      if (session === 'herdr:0' && questionScreen && !past) {
        const text =
          '› 先检查本地临时存储。\n\n• 我会先核对用量，再验证超限和恢复两种情况。\n\n' + questionScreen
        const interaction = codexQuestion(text, 'working')
        return {
          status: 'working',
          complete: true,
          ready: false,
          canFollowup: interaction.kind === 'queued',
          text,
          revision: questionScreen === queuedQuestion ? 'pending' : 'question',
          interaction,
        }
      }
      if (session === 'herdr:1' && quotaOpen && !past) {
        const text = quotaScreen()
        const { start, reset } = agyQuota(text.split('\n'))
        return {
          text,
          status: 'quota',
          ready: false,
          complete: true,
          revision: 'quota',
          interaction: { kind: 'quota', start, reset },
        }
      }
      if (session === 'herdr:1' && surveyOpen && !past)
        return {
          text: survey,
          status: 'done',
          ready: false,
          canSkipSurvey: true,
          contextUsed: 22,
          model: 'Neon High',
          revision: 'survey',
          complete: true,
          canAttach: false,
        }
      if (session === 'herdr:1' && block && !past) {
        return {
          status: 'blocked',
          complete: true,
          ready: false,
          text: block,
          revision: String(version),
          interaction: agyPrompt(block),
        }
      }
      if (session === 'herdr:2' && claudeAsk && !past) {
        const text = '❯ 帮我检查刚才的改动。\n\n● 先确认验证范围。\n\n' + claudeAsk
        return {
          text,
          interaction: claudeQuestion(text),
          status: 'blocked',
          ready: false,
          complete: true,
          revision: claudeAsk === ask ? 'single' : claudeAsk === multiple ? 'multi' : 'review',
        }
      }
      if (session === 'herdr:2')
        return {
          text: claudeScreen,
          status: working ? 'working' : 'done',
          complete: true,
          ready: !working && !past,
          canReset: !working && !past,
          canFollowup: working && !past,
          canInterrupt: working && !past,
          queue,
          contextUsed: 2,
          canAttach: !past,
          canPermissions: !past,
          permissionMode: 'auto',
          revision: working ? String(version) + (lease || '') : 'cc',
        }
      const codex = session === 'herdr:0'
      const archive = (start) =>
        Array.from({ length: 12 }, (_, i) => `> 第 ${start + i} 轮检查\n● 这轮已经完成，结果已记录。\n`).join(
          '\n',
        )
      if (past && cursor?.kind === 'messages') {
        return {
          text: '终端画面',
          messages: [{ role: 'user', text: '更早的原始消息' }],
          historyPage: { prepend: true, reason: 'start' },
        }
      }
      if (past && !codex && cursor) {
        assert.equal(cursor.proof, 'next')
        return { text: archive(1), historyPage: { prepend: true, reason: 'start' } }
      }
      const text = codex
        ? (past ? '› 更早的对话\n' : '') +
          '› 核对手机上的会话\n• 已经完成\n› Ask Codex to do anything\n  for shortcuts'
        : (past ? archive(13) : '') +
          [
            '> 验证本机工作区',
            '● Ran tests',
            '  └ 2 passed',
            '● Ran 3 commands (1 failed) (ctrl+o to expand)',
            '',
            '  本机工作区',
            '',
            '  • 结果已保存',
            '',
            '─'.repeat(60),
            '> /compact',
            '',
            '─'.repeat(40) + ' Conversation compacted ' + '─'.repeat(40),
            '                674 steps summarized · context 332.3k → ~23.5k (3.4k summary) · took 31s',
          ].join('\n')
      const messages =
        codex && !past && !terminalSample
          ? [
              { role: 'user', text: '帮我确认一下手机端和远端的会话同步。' },
              { role: 'status', kind: 'worked', text: '耗时 10 分 20 秒 · 14:23' },
              {
                role: 'assistant',
                previews: { [encodeURI(previewPath)]: previewKey },
                text:
                  content +
                  (version > 1
                    ? '\n\n第 ' +
                      version +
                      ' 轮更新。<img src=x onerror=alert(1)> [链接](javascript:alert(1)) ![泄漏](https://private.invalid/image.png)'
                    : ''),
              },
              { role: 'status', kind: 'compacted', text: '上下文已压缩 · 1 分 13 秒' },
            ]
          : undefined
      const cacheKey = messages ? 'native-' + version : undefined
      const reuse = !!cacheKey && nativeKey === cacheKey
      return {
        status: working ? 'working' : 'idle',
        text: terminalSample || text,
        nativeKey: cacheKey,
        sameMessages: reuse,
        messages: reuse ? undefined : messages,
        historyPage: reuse
          ? undefined
          : messages
            ? { next: { kind: 'messages' } }
            : !codex && past
              ? { next: { proof: 'next' } }
              : undefined,
        revision: past ? undefined : String(version) + (lease || ''),
        complete: true,
        ready: !working && !past && !selection,
        canPermissions: !working && !past && !selection,
        permissionMode: codex ? undefined : 'auto',
        canCompact: !working && !past && !selection,
        canReset: !working && !past && !selection,
        contextUsed: 51,
        canAttach: !past && !selection,
        canFollowup: working && !past && !selection,
        canInterrupt: working && !past && !selection,
        queue,
        model: codex ? codexLabel : 'Neon Med',
        canModel: !working && !past && !selection,
        canEffort: !codex && !working && !past && !selection,
        overlay: !!selection,
        modelMenu: menuToken === 'selector' ? selection : undefined,
        manual: !!lease,
        mine: !!lease && token === lease,
      }
    },
    action(a) {
      if (stopDialog) {
        assert.deepEqual(a, {
          session: 'herdr:0',
          revision: 'stop-task',
          op: 'interact',
          choice: 'continueTask',
          confirmed: true,
        })
        stopDialog = false
        return { ok: true }
      }
      if (updateOpen) {
        assert.deepEqual(a, {
          op: 'interact',
          session: 'herdr:0',
          revision: 'upgrade',
          confirmed: true,
          choice: 'skipUpdate',
        })
        updateOpen = false
        return { ok: true }
      }
      if (a.op === 'interact' && quotaOpen) {
        assert.deepEqual(a, {
          op: 'interact',
          session: 'herdr:1',
          choice: 'later',
          revision: 'quota',
          confirmed: true,
        })
        quotaOpen = false
        return { ok: true }
      }
      if (a.op === 'interact' && surveyOpen) {
        assert.deepEqual(a, {
          op: 'interact',
          session: 'herdr:1',
          choice: 'skip',
          revision: 'survey',
          confirmed: true,
        })
        surveyOpen = false
        return { ok: true, revision: String(version) }
      }
      if (a.op === 'interact' && a.session === 'herdr:0') {
        assert.equal(a.confirmed, true)
        if (a.choice === 'open') questionScreen = liveQuestion
        else if (a.choice === 'back') questionScreen = queuedQuestion
        else {
          assert.equal(a.choice, 2)
          assert.equal(a.text, '请使用本地验证')
          questionScreen = undefined
        }
        return { ok: true }
      }
      if (a.op === 'interact' && a.session === 'herdr:2') {
        assert.equal(a.confirmed, true)
        if (claudeAsk === ask) {
          assert.equal(a.choice, 2)
          assert.equal(a.text, '只在本地验证')
          claudeAsk = undefined
        } else if (claudeAsk === multiple) {
          assert.deepEqual(a.choice, [0, 1])
          assert.equal(a.text, undefined)
          claudeAsk = review
          return { ok: true, more: true, review: true }
        } else {
          assert.equal(a.revision, 'review')
          assert.equal(a.choice, 0)
          claudeAsk = undefined
        }
        return { ok: true }
      }
      if (a.op === 'interact' && a.choice === 'expand') {
        assert.deepEqual(a, {
          op: 'interact',
          session: 'herdr:1',
          choice: 'expand',
          confirmed: true,
          revision: String(version),
        })
        assert.equal(block, foldedCommand())
        block = foldedCommand(0, true)
        version++
        return { ok: true }
      }
      if (a.op === 'interact') {
        assert.deepEqual(a, {
          op: 'interact',
          session: 'herdr:1',
          choice: 3,
          confirmed: true,
          revision: String(version),
        })
        block = undefined
        decisions++
        return { ok: true }
      }
      if (a.op === 'permissions') {
        assert.ok(!a.images && !a.files && !a.text)
        if (a.choice === 'nextMode') return { ok: true, revision: String(version), permissionMode: 'plan' }
        if (a.choice === 'open') {
          selection = {
            kind: 'permissions',
            selected: 0,
            items: ['Ask for approval', 'Approve for me', 'Full Access', 'Read Only'].map((name, i) => ({
              name,
              current: i === 0,
            })),
          }
          return { ok: true, menuToken: 'selector', revision: String(version) }
        }
        assert.equal(a.menuToken, 'selector')
        if (a.choice !== 'cancel') assert.ok(a.confirmed && a.choice === 'Read Only')
        selection = undefined
        return { ok: true, revision: String(version) }
      }
      if (a.op === 'model') {
        assert.equal(a.images, undefined)
        assert.equal(a.text, undefined)
        if (a.choice === 'openEffort') {
          assert.notEqual(a.session, 'herdr:0')
          selection = {
            kind: 'effort',
            model: 'Neon Med',
            items: ['low', 'medium', 'high', 'xhigh'].map((name) => ({ name, current: name === 'medium' })),
            selected: 1,
          }
          return { ok: true, menuToken: 'selector', revision: String(version) }
        }
        if (a.choice === 'open' || a.choice === 'back') {
          if (a.choice === 'back') assert.equal(a.menuToken, 'selector')
          const names =
            a.session === 'herdr:0'
              ? ['GPT-6.3-Astra', 'GPT-6.2-Sol', 'GPT-6.2-Astra', 'GPT-6.1 Terra', 'GPT-6.1-Sol']
              : [
                  'Gemini Neon',
                  'Gemini Carbon',
                  'Gemini Helium',
                  'Gemini Hydrogen',
                  'Orchestrator',
                  'Claude Opus 5.5',
                  'Claude Sonnet 5.5',
                ]
          selection = {
            kind: 'model',
            items: names.map((name, i) => ({
              name,
              current: a.session === 'herdr:0' ? codexLabel.startsWith(name + ' ') : !i,
            })),
            selected: 0,
          }
          return { ok: true, menuToken: 'selector', revision: String(version) }
        }
        if (selection?.items.some((row) => row.name === a.choice)) {
          assert.equal(a.menuToken, 'selector')
          if (a.session === 'herdr:0') {
            if (selection.kind === 'model') {
              selection = {
                kind: 'effort',
                model: a.choice,
                selected: 3,
                items: ['Low', 'Medium', 'High', 'Extra high', 'Persistent', 'More reasoning…'].map(
                  (name) => ({
                    name,
                    current: codexLabel === a.choice + ' xhigh' && name === 'Extra high',
                  }),
                ),
              }
              return { ok: true, menuToken: 'selector', revision: String(version) }
            }
            codexLabel = selection.model + ' ' + a.choice.toLowerCase()
          }
          selection = undefined
          return {
            ok: true,
            model: a.session === 'herdr:0' ? codexLabel : a.choice,
            revision: String(version),
          }
        }
        assert.equal(a.choice, 'cancel')
        assert.equal(a.menuToken, 'selector')
        selection = undefined
        return { ok: true, revision: String(version) }
      }
      if (a.op === 'interrupt') {
        assert.ok(working)
        assert.deepEqual(a, { op: 'interrupt', revision: String(version), session: a.session })
        working = false
        return { ok: true }
      }
      if (working) {
        assert.ok(['queue', 'steer', 'promote'].includes(a.delivery))
        if (a.delivery === 'promote') {
          assert.equal(a.queueProof, queue.proof)
          assert.equal(a.text, undefined)
          assert.equal(a.images, undefined)
          assert.equal(a.files, undefined)
        }
        if (a.op === 'take') {
          assert.equal(a.revision, String(version))
          lease = 'queue-ticket'
          return { lease, revision: String(version) + lease }
        }
        assert.equal(a.op, 'reply')
        assert.equal(a.lease, 'queue-ticket')
        assert.equal(a.revision, String(version) + lease)
        lease = undefined
        followups.push(a)
        queue =
          a.delivery === 'queue'
            ? { proof: 'live-queue', count: a.session === 'herdr:2' ? undefined : 1 }
            : undefined
        return { ok: true, delivery: a.delivery, started: false }
      }
      assert.equal(a.session, 'herdr:0')
      if (a.op === 'take') {
        assert.equal(a.revision, String(version))
        lease = 'next'
        return { lease, revision: String(version) + lease }
      }
      assert.equal(a.op, 'reply')
      assert.equal(a.lease, lease)
      assert.equal(a.revision, String(version) + lease)
      if (a.text === '/clear') {
        assert.equal(a.confirmed, true)
        assert.equal(a.files, undefined)
        assert.equal(a.images, undefined)
        assert.equal(a.delivery, undefined)
        lease = undefined
        return { ok: true, command: '/clear' }
      }
      if (a.text === '/compact') {
        assert.deepEqual(a.images, [])
        lease = undefined
        return { ok: true, command: '/compact' }
      }
      submissions.push(a)
      version++
      lease = undefined
      return { ok: true, started: true }
    },
  },
}
const server = createServer(handler({ board, herdr, admit: () => undefined })).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch()
try {
  for (const width of [320, 390, 1440]) {
    version = 1
    codexLabel = 'GPT-6.3-Astra xhigh'
    working = false
    const page = await browser.newPage({
      viewport: { width, height: width === 320 ? 640 : width === 390 ? 844 : 940 },
      locale: 'zh-CN',
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => {
      if (r.url().includes('/api/') && r.status() >= 400) errors.push('Unexpected status ' + r.status())
    })
    page.on('request', (r) => {
      if (r.url().includes('private.invalid')) errors.push('external image')
    })
    page.setDefaultTimeout(4700)
    const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
    async function scrollBackToLive() {
      const feed = page.locator('#feed')
      const bar = page.locator('#historyBar')
      await bar.waitFor()
      await page.locator('#backLive:enabled').waitFor()
      // The history read, view switch or a near-bottom scroll must not exit.
      await feed.evaluate((el) => {
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 18)
      })
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
      assert.ok(await bar.isVisible())
      const area = await feed.boundingBox()
      await page.mouse.move(area.x + 6, area.y + area.height / 2)
      await page.mouse.wheel(0, 220)
      await bar.waitFor({ state: 'hidden' })
      await page.locator('#compose textarea:not([readonly])').waitFor()
      assert.ok(await feed.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 2))
    }
    async function verifyIndependentScroll(agent) {
      const feed = page.locator('#feed'),
        chat = page.locator('#chat')
      const screen = page.locator('#screen')
      const original = await chat.innerHTML()
      let stage = 0
      const handler = async (route) => {
        const response = await route.fetch()
        const data = await response.json()
        data.text =
          stage === 1
            ? 'Herdr 已滚动 · 旧内容'
            : stage === 4
              ? '上滚时的历史'
              : stage === 9
                ? '一整屏没有重叠的旧回复'
                : '新的回合已经完成'
        // Even unexpected fields on the control channel must be ignored.
        data.messages = [{ role: 'user', text: '1. Cancel task' }]
        data.stream = [{ role: 'assistant', text: 'terminal noise' }]
        await route.fulfill({ response, json: data })
      }
      const transcript = async (route) => {
        if (!stage) return route.continue()
        const data = {
          scope: agent === 'agy' ? 'herdr:1' : agent === 'cc' ? 'herdr:2' : 'herdr:0',
          sourceId: 'fixture',
          state: 'ready',
        }
        if (stage === 10) data.scope = 'different-process'
        if ([1, 4, 8, 9, 10].includes(stage)) data.state = 'syncing'
        else
          data.messages = [
            {
              role: 'assistant',
              text:
                stage === 3
                  ? '生成中最新段落'
                  : stage === 5
                    ? '仍在上滚时写入的新回复'
                    : stage === 2
                      ? '新的回合已经完成'
                      : '新增回复' + stage,
            },
          ]
        await route.fulfill({ json: data })
      }
      await page.route('**/api/transcript', transcript)
      await page.route('**/api/screen', handler)
      try {
        const refreshed = page.waitForResponse(
          (r) => r.url().endsWith('/api/screen') && r.request().postDataJSON()?.nativeKey == null,
        )
        await page.locator('#reload').click()
        await refreshed
        await page.waitForTimeout(100)
        const top = await feed.evaluate((el) => {
          el.scrollTop = 80
          return el.scrollTop
        })
        stage = 1
        if (width !== 390) await page.locator('#reload').click()
        await page.waitForFunction(() =>
          document.querySelector('#screen').textContent.includes('Herdr 已滚动'),
        )
        assert.equal(await chat.innerHTML(), original, agent)
        assert.equal(await feed.evaluate((el) => el.scrollTop), top, agent)
        assert.ok(await page.locator('#jump span').isHidden())
        await click('终端')
        assert.match(await screen.innerText(), /旧内容/)
        await click('对话')
        assert.equal(await chat.innerHTML(), original)
        assert.equal(await feed.evaluate((el) => el.scrollTop), top, agent)
        stage = 3
        await page.locator('#reload').click()
        await chat.getByText('生成中最新段落', { exact: false }).waitFor()
        const working = await chat.innerHTML()
        stage = 4
        await page.locator('#reload').click()
        await page.waitForFunction(() =>
          document.getElementById('screen').textContent.includes('上滚时的历史'),
        )
        assert.equal(await chat.innerHTML(), working)
        stage = 5
        await page.locator('#reload').click()
        await chat.getByText('仍在上滚时写入的新回复', { exact: false }).waitFor()
        for (stage of [6, 7, 8]) {
          await page.locator('#reload').click()
          await page.waitForFunction(
            (value) => document.getElementById('screen').textContent.includes(value),
            '新的回合已经完成',
          )
          await chat.getByText('新增回复' + Math.min(stage, 7), { exact: true }).waitFor()
        }
        stage = 9
        await page.locator('#reload').click()
        await page.waitForFunction(() => document.getElementById('screen').textContent.includes('没有重叠'))
        assert.match(await chat.innerText(), /新增回复7/)
        stage = 2
        await page.locator('#reload').click()
        await chat.getByText('新的回合已经完成').waitFor()
        stage = 10
        await page.locator('#reload').click()
        await chat.getByText(/未能核对/).waitFor()
        assert.doesNotMatch(await chat.innerText(), /新的回合已经完成|Cancel task|terminal noise/)
        await chat.getByRole('button', { name: '查看实时终端' }).click()
        await screen.waitFor()
        await click('对话')
        stage = 2
        await chat.getByRole('button', { name: '重新同步' }).click()
        await chat.getByText('新的回合已经完成').waitFor()
      } finally {
        await page.unroute('**/api/screen', handler)
        await page.unroute('**/api/transcript', transcript)
        await page.locator('#reload').click()
        await page.waitForFunction((html) => document.getElementById('chat').innerHTML === html, original)
      }
    }
    const initialImages = opened
    const before = reads,
      count = submissions.length
    await page.goto('http://127.0.0.1:' + server.address().port + '/shepherd/?view=agents')
    const card = page.locator('main .agentcard').filter({ hasText: '远端' })
    await card.waitFor()
    assert.equal(reads, before)
    await card.click()
    await page
      .locator('#chat h3')
      .getByText(title)
      .or(page.getByRole('heading', { name: title }))
      .first()
      .waitFor()
    assert.equal(await page.locator('#chat tbody tr').count(), 2)
    assert.equal(await page.locator('#chat pre code').count(), 1)
    assert.equal(await page.locator('#chat strong').innerText(), '原始消息')
    if (width === 390) {
      const conditional = await page.waitForResponse(
        (r) => r.url().endsWith('/api/transcript') && !!r.request().postDataJSON()?.recordId,
        { timeout: 7000 },
      )
      assert.equal((await conditional.json()).unchanged, true)
      await page.locator('#syncText').filter({ hasText: '原始消息' }).waitFor({ state: 'attached' })
      assert.equal(await page.locator('#chat strong').innerText(), '原始消息')
    }
    await verifyIndependentScroll('codex')
    const draft = page.getByRole('textbox', { name: '回复内容' })
    await draft.waitFor()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.ok(await page.locator('main #chat').isVisible())
    assert.ok(await card.isHidden())
    assert.ok(await page.locator('#bottom').isHidden())
    assert.equal(await page.locator('#sidebar [aria-current=page]').getAttribute('data-id'), 'herdr:0')
    const bounds = await page.locator('#sessionPage').boundingBox()
    assert.equal(bounds.y, 0)
    assert.equal(bounds.height, page.viewportSize().height)
    assert.equal(
      bounds.width,
      width - (width > 900 ? (await page.locator('#sidebar').boundingBox()).width : 0),
    )
    const shot = (name) =>
      process.env.SCREENSHOTS
        ? page.screenshot({
            animations: 'disabled',
            path: process.env.SCREENSHOTS + '/' + name + width + '.png',
          })
        : null
    assert.equal(await page.locator('#slash').count(), 0)
    await page.getByRole('button', { name: '切换模型' }).waitFor()
    const desktopLink = page.getByRole('link', { name: '查看桌面效果' })
    const mobileLink = page.getByRole('link', { name: '查看手机效果' })
    assert.equal(await desktopLink.getAttribute('href'), 'https://example.org/demo?a=1&b=2')
    assert.equal(await mobileLink.getAttribute('target'), '_blank')
    assert.equal(await mobileLink.evaluate((a) => getComputedStyle(a).textDecorationLine), 'underline')
    assert.equal(opened, initialImages)
    await shot('chat')
    const more = page.getByRole('button', { name: '更多会话操作' })
    assert.equal(await more.count(), 1)
    await more.click()
    const filesOption = page.getByRole('button', { name: '添加图片和文件' })
    await filesOption.waitFor()
    await shot('plus')
    await click('新对话')
    await shot('reset')
    await page.keyboard.press('Escape')
    await filesOption.waitFor()
    assert.equal(lease, undefined)
    await page.keyboard.press('Escape')
    assert.ok(await filesOption.isHidden())
    await more.click()
    const pendingFile = page.waitForEvent('filechooser')
    await filesOption.click()
    await (
      await pendingFile
    ).setFiles({ name: '需求文档.md', mimeType: 'text/markdown', buffer: Buffer.from('# 文档') })
    await page.locator('#attachments').getByText('需求文档.md').waitFor()
    await draft.fill('帮我看一下这份需求文档。')
    await more.click()
    await click('新对话')
    await click('确认开始新对话')
    await page.locator('#feedback').filter({ hasText: '/clear' }).waitFor()
    assert.equal(await draft.inputValue(), '帮我看一下这份需求文档。')
    assert.ok(await page.locator('#attachments').getByText('需求文档.md').isVisible())
    await more.click()
    await click('会话权限')
    const permissions = page.locator('#plusMenu')
    await permissions.getByText('完全访问', { exact: true }).waitFor()
    await shot('permissions')
    await permissions.getByText('完全访问', { exact: true }).click()
    await permissions.getByText('确认开启完全访问', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await permissions.getByText('只读', { exact: true }).click()
    await permissions.getByText('确认切换', { exact: true }).click()
    await permissions.waitFor({ state: 'hidden' })
    await page.locator('textarea:not([readonly])').waitFor()
    assert.equal(await draft.inputValue(), '帮我看一下这份需求文档。')
    await click('移除文件 需求文档.md')
    await draft.fill('')
    const checkStatus = async () => {
      const rows = page.locator('#chat > .chat-status')
      assert.deepEqual(await rows.locator('span').allTextContents(), [
        '耗时 10 分 20 秒 · 14:23',
        '上下文已压缩 · 1 分 13 秒',
      ])
      assert.equal(await page.locator('.chat-user + .chat-worked + .markdown + .chat-compacted').count(), 1)
      assert.ok(await rows.evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth)))
      assert.doesNotMatch(await page.locator('#chat').innerText(), /Worked for|Context compacted/)
    }
    await checkStatus()
    terminalSample = statusSample
    await click('刷新会话')
    await page.getByRole('link', { name: '查看效果' }).waitFor()
    await checkStatus()
    assert.equal(await page.locator('.chat-user').innerText(), '图片 1 上下文这里再加个压缩按钮吧')
    assert.equal(await page.locator('#chat .markdown li').count(), 3)
    await shot('codex-status')
    const recap = page.locator('#chat > .chat-recap')
    const toggle = recap.locator('summary')
    const body = recap.locator('.recap-body')
    assert.ok(await body.isHidden())
    assert.equal(await toggle.locator('.recap-preview').isVisible(), true)
    assert.doesNotMatch(await page.locator('#chat').innerText(), /↳ Recap:/)
    assert.ok(await recap.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await toggle.click()
    assert.match(await body.innerText(), /可压缩上下文，完成后/)
    assert.ok(await recap.locator('.recap-preview').isHidden())
    await page.waitForFunction(() => {
      const feed = document.querySelector('#feed').getBoundingClientRect()
      const row = document.querySelector('.chat-recap').getBoundingClientRect()
      return row.top >= feed.top - 1 && row.bottom <= feed.bottom + 1 && !window.scrollY
    })
    await shot('codex-recap')
    terminalSample = statusSample.replace(
      '› Ask Codex',
      '• 后续回复仍然可见。\n• Working (40s • esc to interrupt)\n  └ Tip: Use /agents to open the agent command center.\n\n› Ask Codex',
    )
    await click('刷新会话')
    await page.locator('#chat > .markdown').filter({ hasText: '后续回复仍然可见' }).waitFor()
    assert.ok(await body.isVisible())
    await toggle.press('Enter')
    assert.ok(await body.isHidden())
    assert.equal(await page.locator('#chat > .markdown').last().innerText(), '后续回复仍然可见。')
    assert.doesNotMatch(
      await page.locator('#chat').innerText(),
      /esc to interrupt|└ Tip:|agent command center/,
    )
    await shot('codex-tip')
    await click('终端')
    assert.equal(await page.locator('#screen').innerText(), terminalSample)
    await click('对话')
    const checkGrid = async (name, sample, title) => {
      terminalSample = sample
      await click('刷新会话')
      const grid = page.locator('#chat table')
      await grid.locator('th').filter({ hasText: title }).waitFor()
      assert.equal(await grid.locator('tbody tr').count(), 2)
      assert.equal(await grid.locator('td').count(), 6)
      assert.equal(await page.locator('#chat pre, #chat .code-head').count(), 0)
      assert.ok(await page.locator('#chat').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.ok(await grid.evaluate((el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1))
      const cell = grid.locator('td').nth(name === 'codex' ? 4 : 1)
      assert.match(await cell.innerText(), name === 'codex' ? /旧账号的数据$/ : /写入磁盘造成额外开销/)
      assert.ok(await cell.evaluate((el) => getComputedStyle(el).whiteSpace === 'normal'))
      await page.locator('#feed').evaluate((el) => (el.scrollTop = 0))
      await shot(name + '-table')
      await click('终端')
      assert.equal(await page.locator('#screen').innerText(), sample)
      await click('对话')
      terminalSample = false
    }
    await checkGrid('codex', codexScreen, 'MR')
    terminalSample = pinnedTable
    await click('刷新会话')
    const pinned = page.locator('#chat .chat-user + article.markdown')
    await pinned.getByRole('columnheader', { name: '核心能力' }).waitFor()
    assert.deepEqual(await page.locator('#chat .chat-user').allTextContents(), [
      '现在这几个功能可以交给大家试用了吗？',
    ])
    assert.equal(await pinned.locator('tbody tr').count(), 3)
    assert.equal(await pinned.locator('li').count(), 2)
    assert.doesNotMatch(await page.locator('#chat').innerText(), /━|─/)
    assert.ok(await page.locator('#chat').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.locator('#feed').evaluate((el) => (el.scrollTop = 0))
    await shot('codex-pinned-table')
    terminalSample = pinnedProse
    await click('刷新会话')
    await pinned.getByRole('columnheader', { name: '文件' }).waitFor()
    assert.deepEqual(await page.locator('#chat .chat-user').allTextContents(), [
      pinnedProse.split('\n')[0].slice(2),
    ])
    assert.equal(await pinned.locator('table').count(), 2)
    assert.equal(await pinned.locator('h3').count(), 2)
    assert.equal(await pinned.locator('li').count(), 2)
    assert.match(await pinned.innerText(), /^我核查了/)
    assert.doesNotMatch(await page.locator('#chat').innerText(), /━|─/)
    assert.ok(await page.locator('#chat').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.locator('#feed').evaluate((el) => (el.scrollTop = 0))
    await shot('codex-pinned-prose')
    terminalSample = decoratedPrompt
    await click('刷新会话')
    await pinned.getByRole('heading', { name: '接下来的安排' }).waitFor()
    assert.equal(await pinned.locator('table').count(), 1)
    assert.deepEqual(await page.locator('#chat .chat-user').allTextContents(), [filePrompt + '\n📎 消息.txt'])
    assert.doesNotMatch(await page.locator('#chat').innerText(), /‹|herdr-core|shepherd-|━|─/)
    await page.locator('#feed').evaluate((el) => (el.scrollTop = 0))
    await shot('codex-file-reply')
    await click('终端')
    assert.equal(await page.locator('#screen').textContent(), decoratedPrompt)
    await click('对话')
    terminalSample = false
    await draft.fill('草稿仍在')
    updateOpen = true
    await click('刷新会话')
    await page.getByText('Codex 有新版本').waitFor()
    assert.equal(await page.locator('#agentState').innerText(), '有新版本')
    assert.ok(await draft.isHidden())
    assert.ok(await page.locator('#past').isHidden())
    assert.doesNotMatch(await page.locator('#chat').innerText(), /Update now/)
    await shot('codex-update')
    await click('终端')
    assert.match(await page.locator('#screen').innerText(), /esc skip/)
    await click('对话')
    await click('跳过本次更新')
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '草稿仍在')
    await draft.fill('')
    questionScreen = queuedQuestion
    await click('刷新会话')
    const questionBox = page.locator('#interaction')
    const openQuestion = questionBox.getByText('查看问题')
    await openQuestion.waitFor()
    await page.locator('#agentState').filter({ hasText: '待回答' }).waitFor()
    for (const hover of [false, true]) {
      if (hover) await openQuestion.hover()
      await page.waitForFunction(() => {
        const button = document.querySelector('#interaction [data-nav=open]')
        return button && getComputedStyle(button).color === 'rgb(255, 255, 255)'
      })
    }
    assert.doesNotMatch(await page.locator('#chat').innerText(), /Queued follow-up|shift\+←/)
    assert.ok(await page.locator('#steer').isHidden())
    await shot('codex-pending-question')
    await draft.fill('保留草稿')
    await click('查看问题')
    await questionBox.getByText('本地模拟').waitFor()
    assert.match(await page.locator('#agentState').innerText(), /待回答/)
    assert.ok(await draft.isHidden())
    await shot('codex-answer')
    await click('稍后回答')
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '保留草稿')
    await click('查看问题')
    await click('测试环境')
    await click('返回选择')
    const questionInput = page.getByRole('textbox', { name: '自定义回答' })
    await questionInput.fill('请使用本地验证')
    await click('刷新会话')
    assert.equal(await questionInput.inputValue(), '请使用本地验证')
    await questionInput.press('Enter')
    await questionBox.getByText('确认提交').waitFor()
    assert.equal(questionScreen, liveQuestion)
    await click('确认提交')
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '保留草稿')
    await draft.fill('')
    await click('刷新会话')
    await mobileLink.waitFor()
    await draft.fill('回来看这条草稿')
    const [imageTab] = await Promise.all([page.context().waitForEvent('page'), mobileLink.click()])
    await imageTab.locator('img').waitFor()
    assert.equal(await imageTab.locator('img').evaluate((img) => img.naturalWidth), 1)
    await imageTab.close()
    assert.equal(opened, initialImages + 1)
    assert.equal(await draft.inputValue(), '回来看这条草稿')
    await draft.fill('')
    async function checkReading(agent) {
      const feed = page.locator('#feed')
      const output = page.locator('#chat details.tool-activity')
      const indicator = page.locator('#jump')
      const send = page.locator('#sendReply')
      const text = '正文'.repeat(2050) + '最后一行'
      await draft.fill(text)
      assert.equal((await draft.inputValue()).length, text.length)
      assert.ok(await send.isDisabled())
      await draft.press('Enter')
      await click('转为文本附件')
      await page.locator('#attachments .file-chip').waitFor()
      assert.match(await draft.inputValue(), /消息.txt/)
      await page.locator('#attachments button').click()
      await draft.fill('')
      let offline = false
      const messages = [
        { role: 'user', text: '验证滚动位置' },
        { role: 'activity', text: 'Ran checks\n输出内容' },
        { role: 'assistant', text: '可选中的文字\n\n' + '一段很长的回复\n\n'.repeat(40) },
      ]
      const route = async (r) => {
        if (offline) return r.abort()
        const data = await (await r.fetch()).json()
        await r.fulfill({ json: { ...data, unchanged: false, messages } })
      }
      await page.route('**/api/transcript', route)
      const network = (r) => (offline ? r.abort() : r.continue())
      await page.route('**/api/screen', network)
      await click('刷新会话')
      await output.waitFor()
      // Refresh preserves the previous reader position. Start this resize
      // check at the bottom regardless of the preceding history scenario.
      await feed.evaluate((el) => (el.scrollTop = el.scrollHeight))
      await draft.fill('第一行\n第二行\n第三行\n第四行\n第五行')
      await page.waitForFunction(() => {
        const el = document.querySelector('#feed')
        return el.scrollHeight - el.scrollTop - el.clientHeight < 2
      })
      await feed.evaluate((el) => (el.scrollTop = 0))
      await output.locator('summary').click()
      await output.locator('pre').waitFor()
      await feed.evaluate((el) => (el.scrollTop = 155))
      const at = await feed.evaluate((el) => el.scrollTop)
      const toolY = (await output.boundingBox()).y
      await page.getByText('可选中的文字').evaluate((el) => window.getSelection().selectAllChildren(el))
      messages.shift()
      messages.at(-1).text += '新进展'
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await page.getByText('新进展').waitFor()
      assert.ok(await output.locator('pre').isVisible())
      assert.equal(await page.evaluate(() => window.getSelection().toString().trim()), '可选中的文字')
      assert.ok(Math.abs((await output.boundingBox()).y - toolY) < 2)
      assert.ok((await feed.evaluate((el) => el.scrollTop)) < at)
      await indicator.filter({ hasText: '有新内容' }).waitFor()
      await shot(agent + '-reading')
      offline = true
      await click('刷新会话')
      await page.getByText(/同步中断/).waitFor()
      assert.ok(await output.locator('pre').isVisible())
      assert.ok(await send.isDisabled())
      await draft.fill('恢复后继续')
      offline = false
      await click('刷新会话')
      await page.locator('#sendReply:enabled').waitFor()
      assert.equal(await draft.inputValue(), '恢复后继续')
      assert.ok(Math.abs((await output.boundingBox()).y - toolY) < 2)
      await indicator.click()
      await indicator.waitFor({ state: 'hidden' })
      await draft.fill('')
      await page.unroute('**/api/screen', network)
      await page.unroute('**/api/transcript', route)
      await click('刷新会话')
      await page.getByText('新进展').waitFor({ state: 'detached' })
    }
    async function checkResume(agent) {
      const message = '执行过半，只重试尚未完成的部分'
      const ops = []
      let phase = 'ready'
      const actions = async (route) => {
        const { op, lease, resume, text } = route.request().postDataJSON()
        ops.push(op)
        if (op === 'take') return route.fulfill({ json: { lease: 'receipt', revision: 'taken' } })
        assert.equal(lease, 'receipt')
        assert.equal(text, message)
        if (!resume) {
          phase = 'wait'
          return route.abort()
        }
        phase = 'sent'
        return route.fulfill({ json: { ok: true, started: true } })
      }
      const screen = async (route) => {
        if (phase === 'sent') return route.continue()
        const data = await (await route.fetch()).json()
        if (phase === 'wait' || phase === 'draft') {
          assert.equal(route.request().postDataJSON().lease, 'receipt')
          Object.assign(data, {
            ready: false,
            revision: 'echo',
            draft: true,
            waitingEcho: phase === 'wait',
            resumeReply: phase === 'draft' ? message : undefined,
          })
        }
        await route.fulfill({ json: data })
      }
      await page.route('**/api/action', actions)
      await page.route('**/api/screen', screen)
      await draft.fill(message)
      await draft.press('Enter')
      await page.locator('#guidance').filter({ hasText: '正在核对终端草稿' }).waitFor()
      assert.ok(await page.locator('#sendReply').isDisabled())
      phase = 'draft'
      await click('刷新会话')
      await page.getByRole('button', { name: '继续发送', exact: true }).waitFor()
      assert.ok(await page.locator('#feedback').isHidden())
      await shot(agent + '-resume')
      await draft.fill(message + '。')
      assert.ok(await page.locator('#sendReply').isDisabled())
      await draft.fill(message)
      assert.deepEqual(ops, ['take', 'reply'])
      // The draft clears before the post-send refresh. Keep the route registered
      // until that request completes, before the next scenario replaces it.
      const refreshed = page.waitForResponse(
        (response) => phase === 'sent' && response.url().endsWith('/api/screen') && response.ok(),
      )
      await draft.press('Enter')
      await refreshed
      await page.waitForFunction(() => document.querySelector('[name=reply]').value === '')
      assert.deepEqual(ops, ['take', 'reply', 'reply'])
      assert.equal(phase, 'sent')
      await page.unroute('**/api/action', actions)
      await page.unroute('**/api/screen', screen)
    }
    const checkFollowups = async (agent) => {
      await draft.fill('/ne')
      await page.getByRole('option').filter({ hasText: '/new' }).waitFor()
      await draft.fill('/new')
      await draft.press('Enter')
      await page.locator('#plusMenu [data-task="confirmReset"]').waitFor()
      await click('关闭菜单')
      assert.equal(await draft.inputValue(), '/new')
      assert.equal(lease, undefined)
      await draft.fill('')
      await checkResume(agent)
      await checkReading(agent)
      working = true
      await click('刷新会话')
      const priority = page.locator('#steer')
      const guidance = page.locator('#guidance')
      await guidance.filter({ hasText: '正在执行' }).waitFor()
      assert.ok(await priority.isHidden())
      assert.doesNotMatch(await page.locator('.composer').innerText(), /排队|插队/)
      const send = page.locator('#sendReply')
      assert.ok(await send.locator('svg').isVisible())
      assert.equal(await send.innerText(), '')
      if (process.env.SCREENSHOTS) await page.locator('#feedback').waitFor({ state: 'hidden' })
      await shot(agent + '-empty')
      await more.click()
      assert.ok(await page.locator('#plusMenu [data-task="reset"]').isDisabled())
      await page.keyboard.press('Escape')
      await draft.fill('/compact')
      assert.ok(await send.isDisabled())
      assert.ok(await priority.isHidden())
      await draft.fill('完成后请补一份测试报告')
      await page.locator('#sendReply:enabled').waitFor()
      assert.ok(await priority.isHidden())
      assert.doesNotMatch(await page.locator('#keyTip').textContent(), /排队|插队/)
      if (process.env.SCREENSHOTS) await page.locator('#feedback').waitFor({ state: 'hidden' })
      await shot(agent + '-working')
      const n = followups.length
      if (agent === 'agy') await send.click()
      else await draft.press('Enter')
      await page.locator('.reply-note #steer:enabled').waitFor()
      assert.equal(await draft.inputValue(), '')
      assert.equal(followups[n].text, '完成后请补一份测试报告')
      assert.equal(followups[n].delivery, 'queue')
      assert.match(await guidance.innerText(), /排队/)
      assert.equal(await page.locator('#compose #steer').count(), 0)
      assert.ok(await page.locator('.session-actions').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await shot(agent + '-queued')
      const [hint, button, composer] = await Promise.all(
        ['#guidance', '#steer', '#compose'].map((id) => page.locator(id).boundingBox()),
      )
      assert.ok(button.x >= hint.x + hint.width - 1 && button.y + button.height <= composer.y)
      assert.ok(button.y <= hint.y + hint.height && button.y + button.height >= hint.y)
      assert.ok(button.x + button.width <= width)
      if (agent !== 'cc') await draft.fill('这条只是草稿')
      await priority.click()
      await priority.waitFor({ state: 'hidden' })
      assert.equal(followups[n + 1].delivery, 'promote')
      assert.equal(await draft.inputValue(), agent === 'cc' ? '' : '这条只是草稿')
      await guidance.filter({ hasText: '正在执行' }).waitFor()
      assert.doesNotMatch(await guidance.innerText(), /排队|插队/)
      await draft.fill('请先检查移动端')
      await draft.press(agent === 'cc' ? 'Meta+Enter' : 'Control+Enter')
      await page.locator('textarea[name=reply]:not([readonly])').waitFor()
      assert.equal(followups[n + 2].delivery, 'steer')
      assert.equal(followups[n + 2].text, '请先检查移动端')
      assert.equal(followups.length, n + 3)
      queue = { proof: 'outside', count: 2 }
      await click('刷新会话')
      await priority.waitFor()
      assert.match(await guidance.innerText(), agent === 'codex' ? /最后一条/ : /一并发送/)
      queue = undefined
      await click('刷新会话')
      await priority.waitFor({ state: 'hidden' })
      const stop = page.getByRole('button', { name: '停止生成', exact: true })
      await stop.waitFor()
      await draft.fill('网页草稿')
      await draft.selectText()
      await draft.press('Control+c')
      assert.ok(await stop.isVisible())
      assert.ok(working)
      await draft.press('ArrowRight')
      if (agent === 'cc') await draft.press('Control+c')
      else await stop.click()
      await stop.waitFor({ state: 'hidden' })
      assert.equal(working, false)
      assert.equal(await draft.inputValue(), '网页草稿')
      await draft.fill('')
      await page.locator('#sendReply[aria-label=发送回复]').waitFor()
      assert.ok(await send.locator('svg').isVisible())
      assert.equal(await send.getAttribute('aria-label'), '发送回复')
    }
    await checkFollowups('codex')
    await draft.fill('停止前草稿')
    stopDialog = true
    await click('刷新会话')
    await page.locator('#interaction [data-nav=cancelTask]').waitFor()
    assert.doesNotMatch(await page.locator('#chat').innerText(), /Cancel task|Run in background|enter select/)
    assert.ok(await page.locator('#chat h3').isVisible())
    await click('继续执行')
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '停止前草稿')
    await draft.fill('')
    const preview = async (name) => {
      working = true
      await click('刷新会话')
      await page.locator('#guidance').filter({ hasText: '正在执行' }).waitFor()
      await page.locator('#contextButton').click()
      assert.ok(await page.getByRole('button', { name: '压缩上下文' }).isDisabled())
      await page.keyboard.press('Escape')
      await click('切换模型')
      await page.locator('#modelPicker').getByText(name, { exact: true }).waitFor()
      await shot(name.includes('Gemini') ? 'preselect-agy' : 'preselect-codex')
      await page.locator('#modelPicker').getByText(name, { exact: true }).click()
      assert.equal(selection, undefined)
      assert.ok(await page.locator('#sendReply').isDisabled())
      await page.locator('#plannedModel').filter({ hasText: name }).waitFor()
      working = false
      await click('刷新会话')
      await page.locator('#confirmModel:enabled').waitFor()
      assert.equal(selection, undefined)
      await page.locator('#confirmModel').click()
      if (name.startsWith('GPT-')) {
        await page.locator('#modelPicker p').filter({ hasText: name }).waitFor()
        await page.locator('#modelPicker [data-choice="Medium"]').click()
      }
      await page.locator('#feedback').filter({ hasText: name }).waitFor()
      await page.locator('#modelPicker').waitFor({ state: 'hidden' })
      assert.equal(selection, undefined)
    }
    await draft.fill('先保留这条草稿')
    await click('切换模型')
    const modelPicker = page.locator('#modelPicker')
    const modelChoice = modelPicker.getByText('GPT-6.3-Astra', { exact: true })
    await modelChoice.waitFor()
    await shot('codex-picker')
    await page.keyboard.press('ArrowDown')
    assert.equal(await modelPicker.locator(':focus').innerText(), 'GPT-6.3-Astra')
    await page.keyboard.press('Enter')
    await modelPicker.getByText('选择思考强度', { exact: true }).waitFor()
    assert.match(await modelPicker.locator('p').innerText(), /GPT-6.3-Astra.*仅当前会话/)
    assert.equal(await modelPicker.locator('.model-step').innerText(), '2 / 2')
    assert.ok(await page.locator('#screen').isHidden())
    assert.ok(await page.locator('#chat').isVisible())
    assert.ok(await modelPicker.evaluate((el) => el.getBoundingClientRect().top >= 0))
    await shot('codex-effort')
    await page.keyboard.press('Escape')
    await modelChoice.waitFor()
    assert.equal(await modelPicker.locator('.model-step').innerText(), '1 / 2')
    await modelChoice.click()
    await click('返回上一级')
    await modelChoice.click()
    await modelPicker.locator('[data-choice="High"]:enabled').waitFor()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    assert.equal(await modelPicker.locator(':focus').innerText(), '高')
    await page.keyboard.press('Enter')
    await modelPicker.waitFor({ state: 'hidden' })
    assert.equal(await page.locator('#modelButton').innerText(), 'GPT-6.3-Astra high')
    assert.equal(await draft.inputValue(), '先保留这条草稿')
    await draft.fill('')
    await preview('GPT-6.2-Sol')
    await click('切换模型')
    await modelChoice.waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#modelPicker').waitFor({ state: 'hidden' })
    assert.ok(await draft.isVisible())
    assert.equal(submissions.length, count)
    await click('终端')
    await page.locator('#screen').filter({ hasText: 'Ask Codex' }).waitFor()
    await click('查看历史')
    await page.locator('#screen').filter({ hasText: '更早的对话' }).waitFor()
    await click('返回实时')
    await page.locator('#chat .chat-user').nth(1).waitFor({ state: 'detached' })
    await click('对话')
    await draft.fill('/')
    await page.getByRole('option').first().waitFor()
    await page.waitForTimeout(220)
    await shot('hint')
    await draft.press('ArrowDown')
    await draft.press('Tab')
    assert.equal(await draft.inputValue(), '/diff')
    await draft.fill('/')
    await draft.press('Escape')
    assert.ok(await draft.isVisible())
    assert.equal(await page.locator('#hints').isVisible(), false)
    await draft.fill('/pla')
    await page.getByRole('option').first().click()
    assert.equal(await draft.inputValue(), '/plan ')
    assert.equal(submissions.length, count)
    await draft.fill('/sta')
    assert.equal(await page.getByRole('option').count(), 1)
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), '/status')
    assert.equal(submissions.length, count)
    await draft.press('Enter')
    await page.getByText(/第 2 轮更新/).waitFor()
    assert.equal(submissions.at(-1).text, '/status')
    assert.equal(await page.locator('#chat img,#chat a[href^="javascript"]').count(), 0)
    await draft.fill('第一行')
    await draft.press('Shift+Enter')
    await draft.pressSequentially('next')
    assert.equal(await draft.inputValue(), '第一行\nnext')
    await draft.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true })
    assert.equal(submissions.length, count + 1)
    version = 3
    await click('刷新会话')
    await page.getByText(/第 3 轮更新/).waitFor()
    assert.equal(await draft.inputValue(), '第一行\nnext')
    assert.ok(await page.getByRole('button', { name: '发送回复' }).isDisabled())
    await click('确认最新内容')
    await draft.press('Enter')
    await page.getByText(/第 4 轮更新/).waitFor()
    assert.equal(submissions.at(-1).text, '第一行\nnext')
    const paste = async (op) =>
      page.evaluate((op) => {
        const canvas = document.createElement('canvas')
        canvas.width = 10
        canvas.height = 14
        const context = canvas.getContext('2d')
        context.fillStyle = '#b5cef6'
        context.fillRect(0, 0, 10, 14)
        context.fillStyle = '#b4d6b0'
        context.fillRect(0, 8, 10, 6)
        context.fillStyle = '#f4d781'
        context.beginPath()
        context.arc(7, 4, 1.6, 0, Math.PI * 2)
        context.fill()
        const b = atob(canvas.toDataURL().split(',')[1])
        const file = new File([Uint8Array.from(b, (c) => c.charCodeAt(0))], 'pic.png', { type: 'image/png' })
        const dt = new DataTransfer()
        dt.items.add(file)
        const e =
          op === 'paste'
            ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
            : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })
        document.querySelector('textarea[name=reply]').dispatchEvent(e)
      }, op)
    await paste('paste')
    await page.locator('#attachments img').waitFor()
    await click('移除图片 1')
    await paste('drop')
    await page.locator('#attachments img').waitFor()
    await draft.fill('请看图片')
    await page.locator('#contextButton').click()
    await page.getByRole('button', { name: '压缩上下文' }).click()
    await page.locator('#feedback').filter({ hasText: '已提交压缩' }).waitFor()
    await page.locator('textarea:not([readonly])').waitFor()
    assert.equal(await draft.inputValue(), '请看图片')
    assert.equal(await page.locator('#attachments img').count(), 1)
    await click('加载更早的消息')
    await page.locator('#chat .chat-user').filter({ hasText: '更早的原始消息' }).waitFor()
    assert.ok(await mobileLink.isVisible())
    assert.equal(await page.locator('#screen').isVisible(), false)
    await scrollBackToLive()
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '请看图片')
    assert.equal(await page.locator('#attachments img').count(), 1)
    if (width > 900) {
      const left = page.locator('#sidebar .agentlink')
      const switchTo = async (name) => {
        await left.filter({ hasText: name }).click()
        await page.locator('.chat-title small').filter({ hasText: name }).waitFor()
      }
      await switchTo('Antigravity')
      await page.locator('#chat .markdown').first().waitFor()
      assert.equal(await draft.inputValue(), '')
      assert.equal(await page.locator('#attachments img').count(), 0)
      await draft.fill('仅留给本机会话')
      await switchTo('Codex')
      await page.locator('#chat h3').waitFor()
      assert.equal(await draft.inputValue(), '请看图片')
      assert.equal(await page.locator('#attachments img').count(), 1)
      await click('偏好设置')
      await click('关闭')
      assert.ok(await draft.isVisible())
      assert.equal(await draft.inputValue(), '请看图片')
      await page.goBack()
      await card.waitFor()
      await page.goForward()
      await page.locator('#chat h3').waitFor()
      assert.equal(await draft.inputValue(), '请看图片')
      assert.equal(await page.locator('#attachments img').count(), 1)
      assert.equal(submissions.length, count + 2)
    }
    if (width === 390) {
      await page.setViewportSize({ width, height: 420 })
      const box = await page.locator('#sendReply').boundingBox()
      assert.ok(box.y + box.height <= 420)
      await page.setViewportSize({ width, height: 844 })
    }
    if (width > 900) {
      // Switch away and back while the reply has left the browser but its
      // receipt has not yet arrived. It must never become a second draft.
      const sent = Promise.withResolvers()
      const receipt = Promise.withResolvers()
      await page.route('**/api/action', async (route) => {
        if (route.request().postDataJSON().op !== 'reply') return route.continue()
        const response = await route.fetch()
        sent.resolve()
        await receipt.promise
        await route.fulfill({ response })
      })
      await click('发送回复')
      await sent.promise
      await page.locator('#sidebar .agentlink').filter({ hasText: 'Antigravity' }).click()
      await page.locator('#sidebar .agentlink').filter({ hasText: 'Codex' }).click()
      assert.ok(await page.locator('#sendReply').isDisabled())
      assert.equal(await draft.inputValue(), '')
      receipt.resolve()
    } else await click('发送回复')
    await page.getByText(/第 5 轮更新/).waitFor()
    assert.equal(submissions.at(-1).images.length, 1)
    assert.equal(submissions.at(-1).text, '请看图片')
    assert.equal(submissions.length, count + 3)
    await draft.fill('手机发出的一条消息')
    await draft.evaluate((el) =>
      el.dispatchEvent(
        new InputEvent('beforeinput', { inputType: 'insertLineBreak', cancelable: true, bubbles: true }),
      ),
    )
    await page.getByText(/第 6 轮更新/).waitFor()
    assert.equal(submissions.at(-1).text, '手机发出的一条消息')
    assert.equal(submissions.length, count + 4)
    assert.ok(await page.evaluate(() => document.querySelector('#sessionPage').scrollWidth <= innerWidth))
    await click('返回列表')
    await card.waitFor()
    assert.equal(await page.locator('#screen').count(), 0)
    await page.locator('main .agentcard').filter({ hasText: 'Antigravity' }).click()
    const checkAgy = async () => {
      await page
        .locator('#chat .markdown p')
        .filter({ hasText: /^本机工作区$/ })
        .waitFor()
      assert.equal(await page.locator('#chat .markdown li').innerText(), '结果已保存')
      assert.equal(await page.locator('#chat .tool-activity').count(), 2)
      assert.equal(await page.locator('#chat details').count(), 1)
      assert.equal(await page.locator('#chat details[open]').count(), 0)
      assert.doesNotMatch(
        await page.locator('#chat').innerText(),
        /ctrl\+o|2 passed|\/compact|Conversation compacted|steps summarized|─/,
      )
      assert.equal(await page.locator('#chat .chat-user').innerText(), '验证本机工作区')
      const result = page.locator('#chat .chat-compacted')
      assert.match(await result.innerText(), /上下文已压缩 · 31 秒/)
      assert.match(await result.innerText(), /332.3k → 约 23.5k · 汇总 674 步 · 摘要 3.4k/)
      assert.ok(await result.evaluate((el) => el.scrollWidth <= el.clientWidth))
    }
    await checkAgy()
    await verifyIndependentScroll('agy')
    if (width > 900) {
      assert.equal(await draft.inputValue(), '仅留给本机会话')
      assert.ok(await page.locator('#sendReply').isDisabled())
      assert.ok(await page.locator('#accept').isVisible())
      await draft.fill('')
    }
    await shot('agy-compact')
    await draft.fill('保留这条消息')
    quotaOpen = true
    await click('刷新会话')
    await page.getByText('预计 19:58 恢复额度').waitFor()
    assert.equal(await page.locator('#agentState').innerText(), '额度受限')
    assert.equal((await page.locator('#agentState .dot').boundingBox()).width, 7)
    assert.doesNotMatch(await page.locator('#chat').innerText(), /Upgrade|Error ID|Usage|quota|Keyboard/)
    assert.ok(await page.locator('#interaction [data-nav=switch]').isEnabled())
    await shot('agy-quota')
    await click('终端')
    assert.match(await page.locator('#screen').innerText(), /Wait until quota resets/)
    await click('对话')
    await click('稍后再试')
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '保留这条消息')
    await draft.fill('')
    surveyOpen = true
    await click('刷新会话')
    const skip = page.getByRole('button', { name: '跳过评价' })
    await skip.waitFor()
    await draft.fill('给评论')
    await page.locator('#sendReply:enabled').waitFor()
    await page.locator('#guidance').filter({ hasText: '发送时会自动跳过评价' }).waitFor()
    assert.doesNotMatch(await page.locator('#chat').innerText(), /Good|Fine|Usage|CLI experience/)
    await shot('agy-survey')
    await click('终端')
    assert.match(await page.locator('#screen').innerText(), /CLI experience/)
    await click('对话')
    assert.equal(surveyOpen, true)
    await skip.click()
    await page.locator('#sendReply:enabled').waitFor()
    await checkAgy()
    assert.ok(await skip.isHidden())
    assert.equal(await draft.inputValue(), '给评论')
    assert.ok(await page.locator('#sendReply').isEnabled())
    await draft.fill('')
    const saved = decisions
    await draft.fill('不要把这条草稿一起送出')
    const prompt = page.locator('#interaction')
    block = agyForm()
    version++
    await page.locator('#reload').click()
    await prompt.getByText('Antigravity 提问 · 1 / 2').waitFor()
    await prompt.getByText('下一题').waitFor()
    assert.equal(await prompt.locator('[data-answer]').count(), 3)
    assert.ok(await prompt.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.doesNotMatch(await page.locator('#chat').innerText(), /Write-in|ctrl\+r Review/)
    await shot('agy-question')
    await click('暂停发版')
    await prompt.getByText('确认本题').waitFor()
    await click('返回选择')
    assert.equal(decisions, saved)
    block = foldedCommand()
    version++
    await page.locator('#reload').click()
    await prompt.getByText('命令已隐藏 2 行。', { exact: false }).waitFor()
    assert.ok(await draft.isHidden())
    assert.equal(await prompt.locator('[data-answer="0"]').count(), 0)
    assert.ok(await prompt.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await shot('agy-folded')
    await click('展开命令')
    await prompt.getByText('cat "$ROOT/report.txt"', { exact: false }).waitFor()
    assert.equal(decisions, saved)
    await click('仅允许本次')
    await prompt.getByText('确认允许').waitFor()
    await click('返回选择')
    block = toolPrompt()
    version++
    await page.locator('#reload').click()
    await prompt.getByText('issue_tracker/get_status', { exact: true }).waitFor()
    assert.ok(await draft.isHidden())
    assert.doesNotMatch(await page.locator('#chat').innerText(), /allow tool call|Persist to|settings\.json/)
    await shot('agy-blocked')
    await click('仅允许本次')
    await page.getByRole('button', { name: '确认允许' }).waitFor()
    await shot('agy-approve')
    block = toolPrompt(1, 'issue_tracker/get_details')
    version++
    await page.locator('#reload').click()
    await prompt.getByText('issue_tracker/get_details', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: '确认允许' }).count(), 0)
    assert.equal(decisions, saved)
    await click('拒绝本次')
    await click('返回选择')
    assert.equal(decisions, saved)
    await click('拒绝本次')
    await click('确认拒绝')
    await draft.waitFor()
    assert.equal(decisions, saved + 1)
    assert.equal(await draft.inputValue(), '不要把这条草稿一起送出')
    await draft.fill('')
    block = 'Unknown prompt: please authenticate'
    await page.locator('#reload').click()
    await page.locator('#screen').filter({ hasText: 'Unknown prompt' }).waitFor({ state: 'attached' })
    assert.ok(await page.locator('#chat').isVisible())
    assert.doesNotMatch(await page.locator('#chat').innerText(), /Unknown prompt/)
    assert.equal(await prompt.locator('button:visible').count(), 0)
    block = undefined
    await page.locator('#reload').click()
    await checkAgy()
    const agyRule = '─'.repeat(60)
    terminalSample = [
      agyRule,
      '> 这次 review 通过了吗？',
      '',
      '  是的，最新提交已经复审通过。',
      '',
      '  • 已修复 <script type="application/json"> 转义问题',
      '  和提交校验。',
      '  • CI 全绿 ✅。',
      '',
      '  需要补一条评论吗？',
      '',
      agyRule,
      '> 补一条评论吧',
      '',
      agyRule + ' Conversation compacted ' + agyRule,
      '',
      '○ Thought for 2s',
      '',
      '  评论已提交。',
    ].join('\n')
    await click('刷新会话')
    await page.locator('#chat .markdown').filter({ hasText: '评论已提交。' }).waitFor()
    assert.deepEqual(await page.locator('#chat .chat-user').allTextContents(), [
      '这次 review 通过了吗？',
      '补一条评论吧',
    ])
    const answer = page.locator('#chat .chat-user + article.markdown')
    assert.equal(await answer.locator('li').count(), 2)
    assert.match(await answer.innerText(), /复审通过[\s\S]+<script[\s\S]+补一条评论吗/)
    assert.equal(await answer.locator('script').count(), 0)
    assert.equal(await page.locator('#chat .chat-user + .chat-compacted').innerText(), '上下文已压缩')
    assert.ok(await page.locator('#chat').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.locator('#feed').evaluate((el) => (el.scrollTop = 0))
    await shot('agy-reply')
    // Simulate the same reply scrolling under a pinned agy prompt.
    const beforePin = await page.locator('#chat').innerHTML()
    terminalSample = '\n' + terminalSample.replace('吗？\n\n', '吗？\n')
    await click('刷新会话')
    await page.waitForFunction(
      (text) => document.querySelector('#screen').textContent === text,
      terminalSample,
    )
    assert.equal(await page.locator('#chat').innerHTML(), beforePin)
    await checkGrid('agy', agyScreen, '诊断结论')
    await click('刷新会话')
    await checkAgy()
    await more.click()
    await click('会话权限')
    await permissions.getByText('切换到下一模式', { exact: true }).click()
    await page.locator('#feedback').filter({ hasText: '计划' }).waitFor()
    await permissions.waitFor({ state: 'hidden' })
    await checkFollowups('agy')
    await preview('Gemini Carbon')
    await draft.fill('/')
    await shot('agy-commands')
    assert.equal(await page.getByRole('option').count(), 7)
    await page.getByRole('option').filter({ hasText: '/effort' }).click()
    await modelPicker.getByText('选择思考强度', { exact: true }).waitFor()
    assert.equal(await modelPicker.locator('[data-choice="back"], .model-step').count(), 0)
    assert.equal(await modelPicker.locator('[data-choice="medium"] svg').count(), 1)
    assert.match(await modelPicker.locator('p').innerText(), /默认/)
    assert.equal(await draft.inputValue(), '')
    await shot('agy-effort')
    await page.keyboard.press('Escape')
    await modelPicker.waitFor({ state: 'hidden' })
    await draft.fill('\\effort')
    await draft.press('Enter')
    await modelPicker.locator('[data-choice="xhigh"]:enabled').waitFor()
    await page.keyboard.press('ArrowUp')
    assert.equal(await modelPicker.locator(':focus').getAttribute('data-choice'), 'xhigh')
    await page.keyboard.press('Enter')
    await modelPicker.waitFor({ state: 'hidden' })
    await draft.fill('/')
    assert.equal(await page.locator('#hints').getByText('/status').count(), 0)
    await draft.fill('\\us')
    await draft.press('Tab')
    assert.equal(await draft.inputValue(), '/usage')
    await draft.fill('/mod')
    await draft.press('Enter')
    await page.locator('#modelPicker').getByText('Gemini Neon').waitFor()
    await click('取消选择模型')
    await page.locator('#modelPicker').waitFor({ state: 'hidden' })
    assert.equal(await draft.inputValue(), '')
    await page.getByRole('button', { name: '切换模型' }).waitFor()
    await paste('paste')
    await page.locator('#attachments img').waitFor()
    await draft.fill('帮我看一下这张截图。')
    await click('切换模型')
    await page.locator('#modelPicker').getByText('Gemini Carbon', { exact: true }).waitFor()
    assert.ok(await page.locator('#sendReply').isDisabled())
    await page.waitForTimeout(200)
    await shot('agy-picker')
    await click('取消选择模型')
    await page.locator('#modelPicker').waitFor({ state: 'hidden' })
    assert.equal(await draft.inputValue(), '帮我看一下这张截图。')
    await draft.fill('')
    await click('移除图片 1')
    await page.locator('#chat summary').click()
    assert.match(await page.locator('#chat details pre').innerText(), /2 passed/)
    assert.doesNotMatch(await page.locator('#chat details').innerText(), /本机工作区|结果已保存/)
    await page.locator('#chat summary').click()
    await click('查看历史')
    const marker = page.locator('#chat .chat-user').filter({ hasText: '第 13 轮检查' })
    await marker.waitFor()
    assert.ok(await page.locator('#screen').isHidden())
    assert.ok(await draft.isHidden())
    assert.equal(await page.locator('#chat .chat-user').count(), 13)
    await page.locator('#feed').evaluate((el) => (el.scrollTop = 0))
    await shot('history')
    const position = await marker.boundingBox()
    await page.route('**/api/transcript', (route) => route.abort(), { times: 1 })
    await click('加载更早的消息')
    await page.getByRole('button', { name: '重试', exact: true }).waitFor()
    assert.equal(await page.locator('#chat .chat-user').count(), 13)
    await click('重试')
    await page.getByText('已到可读取的最早记录', { exact: true }).waitFor()
    assert.ok(Math.abs((await marker.boundingBox()).y - position.y) < 5)
    assert.equal(await page.locator('#chat .chat-user').count(), 25)
    assert.equal(await page.locator('#chat .chat-user').first().innerText(), '第 1 轮检查')
    assert.equal(await page.locator('#chat .chat-user').last().innerText(), '验证本机工作区')
    await click('终端')
    await page.locator('#screen').filter({ hasText: 'ctrl+o to expand' }).waitFor()
    assert.match(
      await page.locator('#screen').textContent(),
      /> \/compact[\s\S]+Conversation compacted[\s\S]+674 steps summarized/,
    )
    await click('对话')
    assert.equal(await page.locator('#chat .chat-user').count(), 25)
    await scrollBackToLive()
    await page.locator('#chat .chat-user').nth(1).waitFor({ state: 'detached' })
    await checkAgy()
    assert.equal(await draft.inputValue(), '')
    await draft.fill('临时文字不持久化')
    await page.reload()
    await checkAgy()
    assert.equal(await draft.inputValue(), '')
    await page.keyboard.press('Escape')
    await card.waitFor()
    await page.locator('main .agentcard').filter({ hasText: 'Claude Code' }).click()
    const chat = page.locator('#chat')
    await chat.getByText('思考 3 秒', { exact: true }).waitFor()
    assert.deepEqual(await chat.locator('.chat-user').allTextContents(), ['hello', 'who are you?'])
    assert.deepEqual(await chat.locator('.chat-status').allTextContents(), [
      '耗时 3 秒 · 11:19',
      '思考 3 秒',
      '耗时 6 秒 · 17:37',
    ])
    assert.equal(await chat.locator('article.markdown').count(), 2)
    assert.equal(await chat.locator('pre, .code-head').count(), 0)
    assert.doesNotMatch(await chat.innerText(), /changelog|Update installed|Thought for|done |Billing|▀/)
    assert.ok(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await shot('claude')
    await verifyIndependentScroll('cc')
    await draft.fill('这是给下一轮的草稿')
    claudeAsk = ask
    await click('刷新会话')
    await questionBox.getByText('Claude Code 提问', { exact: true }).waitFor()
    assert.ok(await draft.isHidden())
    assert.doesNotMatch(await chat.innerText(), /Type something else|to navigate/)
    const confirmClaude = questionBox.getByRole('button', { name: '确认提交', exact: true })
    assert.ok(await confirmClaude.isDisabled())
    await questionBox.getByRole('radio', { name: /测试环境/ }).check()
    assert.ok(await confirmClaude.isEnabled())
    assert.ok((await questionInput.boundingBox()).width > 140)
    await questionInput.fill('只在本地验证')
    await click('刷新会话')
    assert.equal(await questionInput.inputValue(), '只在本地验证')
    assert.equal(claudeAsk, ask)
    await shot('claude-question')
    await confirmClaude.click()
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '这是给下一轮的草稿')
    claudeAsk = multiple
    await click('刷新会话')
    const units = questionBox.getByRole('checkbox', { name: /单元测试/ })
    await units.check()
    await questionBox.getByRole('checkbox', { name: /浏览器测试/ }).check()
    await click('终端')
    assert.match(await page.locator('#screen').innerText(), /space to toggle/)
    await click('对话')
    assert.ok(await units.isChecked())
    assert.equal(claudeAsk, multiple)
    assert.ok(await questionBox.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await shot('claude-multi')
    await click('确认本题')
    await questionBox.getByText(/单元测试, 浏览器测试/).waitFor()
    assert.equal(claudeAsk, review)
    await shot('claude-review')
    await click('确认提交全部')
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '这是给下一轮的草稿')
    await draft.fill('')
    await checkFollowups('cc')
    await click('终端')
    assert.equal(await page.locator('#screen').innerText(), claudeScreen)
    await click('对话')
    await click('查看历史')
    await page.locator('#historyBar').waitFor()
    assert.equal(await chat.locator('.chat-status').count(), 3)
    assert.equal(await chat.locator('pre').count(), 0)
    await scrollBackToLive()
    assert.deepEqual(errors, [])
    await page.close()
    console.log(width, 'px chat, markdown, raw, history, slash, IME, Enter, stale drafts, images passed')
  }
} finally {
  await browser.close()
  server.close()
  board.close()
}
