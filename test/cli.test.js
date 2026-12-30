import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync, globSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { sandbox, web } from './fixture.js'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

import { createServer } from 'node:http'
import { once } from 'node:events'

function offlineCodex(t, port = 1, git = false) {
  const box = sandbox(t),
    dir = box.dir
  mkdirSync(dir + '/.codex')
  writeFileSync(
    dir + '/.codex/config.toml',
    `model="gpt-6.3-astra"
model_provider="local"
check_for_update_on_startup=false
[model_providers.local]
name="Offline"
base_url="http://127.0.0.1:${port}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
[analytics]
enabled=false
[projects."${realpathSync(dir)}"]
trust_level="trusted"
`,
  )
  if (git) {
    const run = (...args) => execFileSync('git', args, { cwd: dir, env: box.env })
    run('init', '-q')
    run(
      '-c',
      'user.name=lab',
      '-c',
      'user.email=lab@example.invalid',
      'commit',
      '-qm',
      'seed',
      '--allow-empty',
    )
  }
  const agent = JSON.parse(
    box.run(
      '/usr/bin/env',
      'HOME=' + dir,
      'CODEX_HOME=' + dir + '/.codex',
      'NO_PROXY=127.0.0.1',
      'codex',
      '--no-daemon',
      '--no-alt-screen',
      '-s',
      'read-only',
    ),
  )
  return { box, dir, agent }
}

test(
  'real offline Codex keeps raw paste manual and sends two images plus caption in chat',
  { timeout: 45000 },
  async (t) => {
    const { box, dir, agent } = offlineCodex(t)
    const base = await web(t, box.socket)
    const b = await chromium.launch()
    t.after(() => b.close())
    const p = await b.newPage({ viewport: { width: 390, height: 810 } })
    const button = (name) => p.getByRole('button', { name, exact: true })
    try {
      await p.goto(base + 'panel')
      await p.locator('.agent').first().click({ timeout: 9500 })
      await button('终端').click()
      await button('接管输入').click({ timeout: 5000 })
      await p.locator('#draft').fill('再来')
      const buffer = Buffer.from(
        await p.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]),
        'base64',
      )
      await p
        .locator('#file')
        .setInputFiles(['one.png', 'two.png'].map((name) => ({ name, buffer, mimeType: 'image/png' })))
      await p.waitForFunction(() => document.images.length === 2, null, { timeout: 5000 })
      await button('粘贴').click()
      await p.waitForFunction(
        () =>
          document.querySelector('.xterm-rows').textContent.includes('[Image #2]') &&
          document.querySelector('.xterm-rows').textContent.includes('再来'),
        null,
        { timeout: 4000 },
      )
      assert.ok(box.hc('read', agent.address).includes('再来'))
      await button('Ctrl+U').click()
      await p.waitForFunction(
        () => !document.querySelector('.xterm-rows').textContent.includes('再来'),
        null,
        { timeout: 4000 },
      )
      await button('对话').click()
      await p.locator('#draft').fill('附件单次提交验证')
      await p
        .locator('#file')
        .setInputFiles(['one.png', 'two.png'].map((name) => ({ name, buffer, mimeType: 'image/png' })))
      await p.waitForFunction(() => document.images.length === 2)
      await button('发送').click()
      await p.waitForFunction(() => document.images.length === 0, null, { timeout: 5000 })
      await p.waitForFunction(
        () =>
          document.querySelector('.xterm-rows').textContent.includes('附件单次提交验证') &&
          /Working|Reconnecting|failed|error|disconnected/i.test(
            document.querySelector('.xterm-rows').textContent,
          ),
        null,
        { timeout: 7000 },
      )
      const userItems = () =>
        globSync(dir + '/.codex/sessions/**/*.jsonl').flatMap((path) =>
          readFileSync(path, 'utf8')
            .trim()
            .split('\n')
            .flatMap((line) => {
              try {
                const data = JSON.parse(line)
                return data.type === 'event_msg' &&
                  data.payload?.type === 'item_completed' &&
                  data.payload.item?.type === 'UserMessage'
                  ? [data.payload.item.content]
                  : []
              } catch {
                return []
              }
            }),
        )
      for (let n = 0; n < 30 && !userItems().length; n++) await p.waitForTimeout(100)
      const messages = userItems()
      assert.equal(messages.length, 1)
      assert.equal(messages[0].filter((part) => part.type.toLowerCase().includes('image')).length, 2)
      assert.ok(messages[0].some((part) => part.text?.includes('附件单次提交验证')))
      assert.equal(await p.locator('#keys').isVisible(), false)
    } catch (e) {
      console.log(box.hc('read', agent.address).slice(-850))
      throw e
    }
  },
)

test(
  'real isolated Codex /model opens native choices without a second manual control step',
  { timeout: 25000 },
  async (t) => {
    const { box, dir, agent } = offlineCodex(t)
    const base = await web(t, box.socket)
    const b = await chromium.launch()
    t.after(() => b.close())
    const p = await b.newPage()
    p.setDefaultTimeout(5500)
    await p.goto(base + 'panel')
    await p.locator('.agent').click()
    await p.locator('#empty').waitFor({ state: 'hidden' })
    await p.locator('#draft').fill('另一个草稿')
    await p.locator('#model').click()
    await p.locator('#menu button').first().click()
    try {
      await p.waitForFunction(() =>
        /select.*model|choose.*model/i.test(document.querySelector('#promptScreen').innerText),
      )
    } catch (e) {
      console.log(box.hc('read', agent.address).slice(-650))
      throw e
    }
    assert.equal(await p.locator('#draft').inputValue(), '另一个草稿')
    await p.locator('#ask').getByRole('button', { name: 'Esc', exact: true }).click()
    await p.locator('#draft').waitFor()
  },
)

test(
  'real Codex accepts startup and consecutive sends after done exactly once, including images',
  { timeout: 32000 },
  async (t) => {
    const { server, count } = await localResponses(t)
    const { box, dir, agent } = offlineCodex(t, server.address().port)
    const base = await web(t, box.socket)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const p = await browser.newPage()
    p.setDefaultTimeout(9000)
    await p.goto(base + 'panel')
    await p.locator('.agent').click()
    await p.locator('#draft').waitFor()
    try {
      for (const [i, text] of ['开始', '这一句只发一次', '加一张图'].entries()) {
        await p.locator('#draft').fill(text)
        if (i === 2) {
          const buffer = Buffer.from(
            await p.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]),
            'base64',
          )
          await p.locator('#file').setInputFiles({ name: 'one.png', mimeType: 'image/png', buffer })
          await p.waitForFunction(() => document.images.length === 1)
        }
        await p.locator('#send').click()
        await p.waitForFunction(
          () => !document.querySelector('#draft').value || !document.querySelector('#notice').hidden,
        )
        assert.equal(await p.locator('#notice').innerText(), '')
        await p.waitForFunction(
          (count) => document.querySelector('.xterm-rows').textContent.split('完成 ').length > count,
          i + 1,
        )
        await p.locator('#state', { hasText: '未读' }).waitFor()
      }
      const turns = globSync(dir + '/.codex/sessions/**/*.jsonl').flatMap((path) =>
        readFileSync(path, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
          .filter(
            (e) =>
              e.type === 'event_msg' &&
              e.payload.type === 'item_completed' &&
              e.payload.item.type === 'UserMessage',
          )
          .map((e) => e.payload.item.content),
      )
      assert.equal(turns.length, 3)
      assert.equal(turns[1][0].text, '这一句只发一次')
      assert.equal(turns[2].filter((a) => a.type === 'local_image').length, 1)
      assert.equal(turns[2].filter((a) => a.type === 'text').length, 1)
    } catch (e) {
      console.log(
        count(),
        JSON.parse(box.hc('get', agent.address, '--json')).status?.state,
        box.hc('read', agent.address).slice(-500),
      )
      throw e
    }
  },
)

async function localResponses(t, firstItem) {
  let n = 0
  const server = createServer(async (req, res) => {
    for await (const chunk of req) void chunk
    if (!req.url.endsWith('/responses')) return res.writeHead(404).end()
    const id = ++n
    const response = { id: 'resp_' + id, object: 'response', status: 'in_progress', output: [] }
    const item = (id === 1 && firstItem) || {
      id: 'msg_' + id,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: '完成 ' + id, annotations: [] }],
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = (type, data) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
    emit('response.created', { response })
    await new Promise((resolve) => setTimeout(resolve, 650))
    emit('response.output_item.done', { output_index: 0, item })
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } })
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { server, count: () => n }
}

test(
  'real offline Codex permission highlights move and Esc dismisses without approval',
  { timeout: 22000 },
  async (t) => {
    const { server } = await localResponses(t, {
      id: 'fc_1',
      type: 'function_call',
      call_id: 'call_1',
      name: 'exec_command',
      arguments: JSON.stringify({
        cmd: 'printf isolated',
        sandbox_permissions: 'require_escalated',
        justification: 'Allow the offline preview to print a sample?',
      }),
      status: 'completed',
    })
    const { box } = offlineCodex(t, server.address().port)
    const base = await web(t, box.socket)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 390, height: 805 } })
    p.setDefaultTimeout(7000)
    await p.goto(base + 'panel')
    await p.locator('.agent').click()
    await p.locator('#draft').fill('show sample')
    await p.locator('#send').click()
    const panel = p.locator('#ask')
    await panel
      .getByText(/offline preview/)
      .first()
      .waitFor()
    const backgrounds = () =>
      panel
        .locator('#promptScreen>div')
        .evaluateAll((rows) =>
          rows
            .filter((r) => /^[^0-9]*[12]\. Yes/.test(r.textContent))
            .map(
              (r) =>
                getComputedStyle([...r.children].find((s) => s.textContent.includes('Yes'))).backgroundColor,
            ),
        )
    const before = await backgrounds()
    assert.equal(before.length, 2)
    assert.notEqual(before[0], before[1])
    await panel.getByRole('button', { name: '↓', exact: true }).click()
    await panel.getByText(/› 2\./).first().waitFor()
    assert.deepEqual(await backgrounds(), before.reverse())
    await panel.getByRole('button', { name: 'Esc', exact: true }).click()
    await p.locator('#draft').waitFor()
    assert.equal(await panel.isVisible(), false)
  },
)

test(
  'real Codex /new stays actionable when Core stays idle, including reopen, cancel and confirm',
  { timeout: 32000 },
  async (t) => {
    const { box, agent } = offlineCodex(t, 1, true)
    const base = await web(t, box.socket)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 375, height: 740 } })
    p.setDefaultTimeout(5500)
    const writes = []
    p.on('request', (r) => {
      if (r.url().endsWith('/input')) writes.push(r.postDataJSON())
    })
    await p.route('**/action', (r) =>
      r.request().postDataJSON().op === 'history'
        ? r.fulfill({ json: { key: 'old', items: [{ id: '1', role: 'assistant', text: '原来的对话' }] } })
        : r.continue(),
    )
    await p.goto(base + 'panel')
    const open = async () => {
      await p.locator('.agent').click()
      await p.locator('article').waitFor()
      await p.locator('#empty').waitFor({ state: 'hidden' })
    }
    await open()
    const reset = async () => {
      await p.locator('#add').click()
      await p.locator('#menu button', { hasText: '重置会话' }).click()
      await p.locator('dialog .danger').click()
    }
    const panel = p.locator('#ask')
    const menu = p.locator('#promptScreen', { hasText: 'Use current Git worktree' })
    const key = (name) => panel.getByRole('button', { name, exact: true }).click()
    await p.locator('#draft').fill('保留草稿')
    await reset()
    await p.waitForFunction(() =>
      document.querySelector('.xterm-rows').textContent.includes('Use current Git worktree'),
    )
    await p.waitForTimeout(1450)
    assert.equal(JSON.parse(box.hc('get', agent.address, '--json')).status.state, 'idle')
    await menu.waitFor()
    assert.equal(await p.locator('#draft').isVisible(), false)
    assert.equal(await p.locator('.echo').isVisible(), false)
    assert.equal(writes.length, 1)
    await key('↓')
    await p.locator('#promptScreen', { hasText: /› 2\. Create/ }).waitFor()
    await key('Esc')
    await p.locator('#draft').waitFor()
    assert.equal(await p.locator('#draft').inputValue(), '保留草稿')
    await p.locator('article').waitFor()
    await reset()
    await menu.waitFor()
    await p.locator('#back').click()
    await open()
    await menu.waitFor()
    await key('Enter')
    await p.locator('#draft').waitFor()
    await p.waitForFunction(
      () => !document.querySelector('.xterm-rows').textContent.includes('Use current Git worktree'),
    )
    assert.equal(await p.locator('#draft').inputValue(), '保留草稿')
    assert.equal(await p.locator('#keys').isVisible(), false)
    assert.deepEqual(
      writes.map((w) => w.caption ?? w.text),
      ['/new', '\x1b[B', '\x1b', '/new', '\r'],
    )
  },
)

test('real Codex /new outside Git clears the old reader without forcing a reconnect or a choice', async (t) => {
  const { box } = offlineCodex(t)
  const base = await web(t, box.socket)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(5500)
  let views = 0,
    sent = 0
  p.on('request', (r) => {
    if (r.url().endsWith('/stream') && r.postDataJSON().id && !r.postDataJSON().control) views++
    if (r.url().endsWith('/input')) sent++
  })
  await p.route('**/action', (r) =>
    r.request().postDataJSON().op === 'history'
      ? r.fulfill({
          json: sent ? null : { key: 'old', items: [{ id: '1', role: 'assistant', text: 'old chat' }] },
        })
      : r.continue(),
  )
  await p.goto(base + 'panel')
  await p.locator('.agent').click()
  await p.locator('#empty').waitFor({ state: 'hidden' })
  await p.locator('article').waitFor()
  await p.locator('#draft').fill('/new')
  await p.locator('#draft').press('Enter')
  await p.locator('article').waitFor({ state: 'detached' })
  await p.locator('#draft').waitFor()
  assert.equal(await p.locator('#draft').inputValue(), '')
  assert.equal(await p.locator('#keys').isVisible(), false)
  assert.deepEqual([sent, views], [1, 1])
})

test(
  'real Codex working mode sends Enter immediately like Herdr and uses Ctrl+Enter to queue',
  { timeout: 30000 },
  async (t) => {
    let release
    const hold = new Promise((resolve) => (release = resolve))
    const server = createServer(async (req, res) => {
      for await (const chunk of req) void chunk
      if (!req.url.endsWith('/responses')) return res.writeHead(404).end()
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const response = { id: 'resp_hold', object: 'response', status: 'in_progress', output: [] }
      res.write(
        'event: response.created\ndata: ' + JSON.stringify({ type: 'response.created', response }) + '\n\n',
      )
      await hold
      res.end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      release()
      server.closeAllConnections()
      server.close()
    })
    const { box } = offlineCodex(t, server.address().port)
    const base = await web(t, box.socket)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const p = await browser.newPage()
    p.setDefaultTimeout(7000)
    await p.goto(base + 'panel')
    await p.locator('.agent').click()
    await p.locator('#draft').waitFor()
    await p.locator('#draft').fill('先开始处理')
    await p.locator('#draft').press('Enter')
    await p.locator('#state', { hasText: '正在工作' }).waitFor()
    await p.locator('#hint', { hasText: 'Enter 直接发送' }).waitFor()

    // Default Enter while working steers immediately (not queued behind Queued follow-up inputs).
    await p.locator('#draft').fill('立刻补充这条')
    await p.locator('#draft').press('Enter')
    await p.waitForFunction(
      () =>
        !document.querySelector('#draft').value &&
        document.querySelector('.xterm-rows').textContent.includes('立刻补充这条') &&
        !document.querySelector('.xterm-rows').textContent.includes('Queued follow-up inputs'),
    )

    // Ctrl+Enter while working queues the message with Tab.
    await p.locator('#draft').fill('等这轮完了再看')
    await p.locator('#draft').press('Control+Enter')
    await p.waitForFunction(
      () =>
        !document.querySelector('#draft').value &&
        document.querySelector('.xterm-rows').textContent.includes('Queued follow-up inputs') &&
        document.querySelector('.xterm-rows').textContent.includes('等这轮完了再看'),
    )
  },
)

test(
  'real Codex bang-prefixed local shell command shows hint and renders command + output in chat',
  { timeout: 30000 },
  async (t) => {
    const { box } = offlineCodex(t)
    const base = await web(t, box.socket)
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const p = await browser.newPage()
    p.setDefaultTimeout(7000)
    await p.goto(base + 'panel')
    await p.locator('.agent').click()
    await p.locator('#draft').waitFor()
    await p.locator('#draft').fill('!echo bang-visible-42')
    await p.locator('#hint.warn', { hasText: '本地终端命令' }).waitFor()
    await p.locator('#draft').press('Enter')
    await p.locator('article.shell', { hasText: 'echo bang-visible-42' }).waitFor()
    await p.locator('article.shell pre.shellOut', { hasText: 'bang-visible-42' }).waitFor()
    await p.locator('#draft').fill('!nonexistent_cmd_shepherd_999')
    await p.locator('#draft').press('Enter')
    await p.locator('article.shell.failed', { hasText: '退出码 127' }).waitFor()
  },
)
