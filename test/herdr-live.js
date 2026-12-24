// Isolated, repeatable macOS/Linux check. No inherited HC session, user profile,
// key or remote model. Test either the real DSH plugin or the standalone pairing flow.
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { readFileSync, mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chromium } from 'playwright'
import { testAgy } from './agy-live.js'
import * as plugin from '../src/plugin.js'
import { startControl } from '../src/server.js'
import { issueCode } from '../src/control.js'
import { identify, coreRows } from '../src/herdr.js'
import { exchange } from '../src/herdr-socket.js'
import { withViewer } from '../src/herdr-media.js'

const call = promisify(execFile)
const dir = mkdtempSync('/tmp/shepherd-')
for (const folder of ['config', 'state', 'data', 'cache', 'run', '.codex', 'work'])
  mkdirSync(join(dir, folder), { mode: 0o700 })
const cwd = join(dir, 'work')
const sid = 'shepherd' + randomBytes(4).toString('hex')
const socket = join(dir, 'run/herdr-core', sid + '.sock')
const env = {
  HOME: dir,
  USER: process.env.USER,
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/sh',
  TERM: 'xterm-256color',
  PATH: process.env.PATH,
  XDG_CONFIG_HOME: dir + '/config',
  XDG_STATE_HOME: dir + '/state',
  XDG_DATA_HOME: dir + '/data',
  XDG_CACHE_HOME: dir + '/cache',
  XDG_RUNTIME_DIR: dir + '/run',
  HC_SESSION: sid,
  CODEX_HOME: dir + '/.codex',
  HTTP_PROXY: 'http://127.0.0.1:1',
  HTTPS_PROXY: 'http://127.0.0.1:1',
  NO_PROXY: '127.0.0.1,localhost',
}
const hc = async (...args) => (await call('herdr-core', args, { env, cwd, timeout: 35000 })).stdout
const remote = process.argv.includes('--remote')
const secondary = sid + 'remote'
const peer = async (...args) =>
  (await call('herdr-core', args, { env: { ...env, HC_SESSION: secondary }, cwd, timeout: 35000 })).stdout
const token = 'shephtest-' + randomBytes(8).toString('hex')
const longFollowup =
  token +
  '-followup\n' +
  JSON.stringify(
    Array.from({ length: 25 }, (_, i) => '核对分段 ' + i + 'x'.repeat(36)),
    null,
    2,
  )
const standalone = process.argv.includes('--standalone')
let host
let requests = 0,
  receivedImage = false,
  receivedModel,
  followups = 0
const deliveries = []
const fixture = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (!req.url.endsWith('/responses') || !body.includes(token)) return res.writeHead(404).end()
  const payload = JSON.parse(body)
  // Codex may also request an automatic title containing the token.
  const content = payload.input.at(-1)?.content ?? []
  const step = ['busy', 'queue', 'steer'].find((key) => content.some((c) => c.text === token + '-' + key))
  if (step) deliveries.push(step)
  const isPrompt = content.some((c) => c.text === '[Image #1] ' + token)
  const prefix = '[Image #1] [Image #2] ' + longFollowup + '\n附件「需求.md」：'
  const file = content.find((c) => c.text?.startsWith(prefix))?.text.slice(prefix.length)
  const followup = file && file.startsWith(dir + '/') && readFileSync(file, 'utf8') === '# 远端文档'

  if (followup && content.filter((c) => c.type === 'input_image').length === 2) followups++
  if (isPrompt)
    receivedImage = content.some((c) => c.type === 'input_image' && c.image_url?.startsWith('data:image/'))
  if (isPrompt) {
    receivedModel = payload.model
    requests++
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const emit = (type, data) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  const response = {
    id: 'resp_1',
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    model: 'gpt-5',
    status: 'in_progress',
    output: [],
  }
  const item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'in_progress', content: [] }
  emit('response.created', { response })
  emit('response.output_item.added', { output_index: 0, item })
  // Leave enough time for an actual working notification before the turn ends.
  await delay(step === 'busy' ? 9000 : 2000)
  const text = isPrompt ? 'ACK-' + token : followup ? 'FOLLOWUP-' + token : 'Shepherd integration check'
  emit('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text })
  item.content = [{ type: 'output_text', text, annotations: [] }]
  item.status = 'completed'
  emit('response.output_item.done', { output_index: 0, item })
  emit('response.completed', { response: { ...response, status: 'completed', output: [item] } })
  res.end()
})
const listen = async (server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
async function controlHost() {
  const start = async (port) => {
    const server = startControl(dir, port, { SHEPHERD_HERDR_CORE_SOCKET: socket })
    await once(server, 'listening')
    return server
  }
  let server = await start(0)
  const port = server.address().port
  const origin = 'http://127.0.0.1:' + port
  const close = async () => {
    server.close()
    await once(server, 'close')
  }
  const login = async (page) => {
    await page.goto(origin + '/shepherd/')
    await page.getByLabel('一次性配对码').fill(issueCode(dir))
    await page.getByRole('button', { name: '进入工作台' }).click()
    await page.locator(':is(#header, #content) h1:visible').waitFor()
  }
  return {
    origin,
    login,
    close,
    async reload(page) {
      await close()
      server = await start(port)
      assert.equal((await page.request.get(origin + '/shepherd/api/state')).status(), 401)
      await login(page)
    },
  }
}

async function dshHost() {
  const requireDSH = createRequire(
    join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), '@deepseek-ai/dsh/package.json'),
  )
  const load = (name) => import(requireDSH.resolve('@deepseek-ai/' + name))
  const { Context } = await load('cordis')
  const { WebServer } = await load('dsh-host-webserver')
  const connection = await load('dsh-client-connection')
  const ctx = new Context()
  ctx.provide('credentials', { modifyRecord: (_key, fn) => fn(undefined) })
  ctx.provide('agents', { list: () => [], get: () => undefined })
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(connection)
  const origin = ctx.webServer.getOrigin()
  ctx.webServer.register({
    kind: 'exact',
    path: '/',
    handler: (req, res) => {
      if (ctx.connection.authorizeIndex(req, res)) res.end()
    },
  })
  const config = {
    database: join(dir, 'board.sqlite'),
    herdrOnly: true,
    herdrCoreSocket: socket,
    herdrSessions: true,
  }
  const mounted = await ctx.plugin(plugin, config)
  return {
    origin,
    async login(page) {
      const login = await page.request.get(ctx.connection.authenticatedUrl(origin), { maxRedirects: 0 })
      assert.equal(login.status(), 303)
    },
    async reload() {
      await mounted.dispose()
      await ctx.plugin(plugin, config)
    },
    close: () => ctx.fiber.dispose(),
  }
}
let browser,
  peerStarted = false,
  started = false
async function eventually(check) {
  const end = Date.now() + 8000
  do {
    if (await check()) return
    await delay(25)
  } while (Date.now() < end)
  assert.fail('Shepherd did not receive the expected state change')
}
try {
  const url = await listen(fixture)
  writeFileSync(
    join(dir, '.codex/config.toml'),
    `model="gpt-5"
model_provider="fixture"
check_for_update_on_startup=false
sandbox_mode="read-only"
[model_providers.fixture]
name="Shepherd Local"
base_url="${url}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
[analytics]
enabled=false
[projects."${realpathSync(cwd)}"]
trust_level="trusted"
`,
  )
  const version = JSON.parse(await hc('server', 'start', '--json')).version
  assert.ok(statSync(socket).isSocket())
  started = true
  const rpc = (method, params = {}) => exchange(socket, method, params, { core: true, timeout: 25000 })
  assert.equal((await rpc('terminal.list')).terminals.length, 0)
  if (remote) {
    // Two scratch cores on the same loopback host, joined through the real
    // machine protocol. Nothing is added to the user's machine registry.
    await peer('server', 'start', '--json')
    peerStarted = true
    assert.ok(statSync(join(dir, 'run/herdr-core', secondary + '.sock')).isSocket())
    const via = join(dir, 'relay')
    writeFileSync(
      via,
      `#!/bin/sh
export HOME=${dir} XDG_CONFIG_HOME=${dir}/config XDG_STATE_HOME=${dir}/state XDG_RUNTIME_DIR=${dir}/run XDG_DATA_HOME=${dir}/data XDG_CACHE_HOME=${dir}/cache HC_SESSION=${secondary}
exec /bin/sh -c "$1"
`,
      { mode: 0o700 },
    )
    await hc('machine', 'add', '--name', 'pasture', '--session', secondary, '--via', via, '--temp', '--json')
  }
  const args = ['HOME', 'CODEX_HOME', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'].map((k) => k + '=' + env[k])
  const agent = JSON.parse(
    await hc(
      'run',
      '--bg',
      ...(remote ? ['--on', 'pasture'] : []),
      '--no-parent',
      '--no-notify',
      '--name',
      sid,
      '--cwd',
      cwd,
      '--',
      '/usr/bin/env',
      ...args,
      'codex',
      '--no-daemon',
      '--no-alt-screen',
      '-s',
      'read-only',
    ),
  )
  const terminal = agent.address
  assert.match(terminal, remote ? /^pasture\/t[a-z0-9]+$/ : /^t[a-z0-9]+$/)
  const ready = JSON.parse(await hc('wait', terminal, '--timeout', '28'))
  assert.equal(ready.status, 'idle')
  async function target() {
    const result = await rpc('terminal.list')
    assert.equal(result.terminals.length, 1)
    const record = result.terminals[0]
    assert.equal(record.address, terminal)
    assert.equal(record.name, sid)
    assert.equal(record.status.app, 'codex')
    assert.equal(record.status.state, 'idle')
    assert.equal(realpathSync(record.cwd), realpathSync(cwd))
    return identify(socket, coreRows([record])[0])
  }
  let id = await target()
  host = await (standalone ? controlHost() : dshHost())
  const { origin } = host
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' })
  page.setDefaultTimeout(12000)
  const base = origin + '/shepherd/'
  const post = (body, url = 'action') =>
    page.request.post(base + 'api/' + url, {
      headers: { origin, 'X-Shepherd': '1' },
      data: { session: id, ...body },
    })
  assert.equal((await post({}, 'screen')).status(), 401)
  await host.login(page)
  const get = async () => (await page.request.get(base + 'api/state')).json()
  await eventually(async () => {
    const online = (await get()).agents.filter((a) => a.status !== 'offline')
    if (online.length !== 1 || online[0].name !== 'Codex' || online[0].status !== 'idle') return false
    id = online[0].id
    return true
  })
  assert.equal((await get()).herdrSessions, true)
  assert.equal((await post({ op: 'reply', text: token })).status(), 409)
  // OSC idle can precede the first terminal paint and the native child
  // process by a few frames.
  let initial
  await eventually(async () => {
    initial = await (await post({}, 'screen')).json()
    return initial.ready && initial.canAttach && initial.text.length > 0
  })
  assert.equal(initial.ready, true)
  console.log(
    standalone ? 'Paired device' : 'Signed DSH owner',
    'opened isolated Herdr session, terminal ready',
  )
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  await page.goto(base + '?view=agents')
  await page.locator('main .agentcard').first().click()
  const picture =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const draft = page.locator('[name=reply]')
  const responseFor = (op) =>
    page
      .waitForResponse((r) => r.url() === base + 'api/action' && r.request().postDataJSON().op === op, {
        timeout: 25000,
      })
      .then((r) => r.json())
  await page
    .locator('#syncText')
    .filter({ hasText: /同步中|原始消息/ })
    .waitFor({ state: 'attached' })
  assert.equal(await page.locator('#slash').count(), 0)
  // Rename only the scratch terminal while the same conversation is open.
  await draft.fill('名称同步不应丢失草稿')
  await hc('label', terminal, 'herdr.space=sp-test', 'herdr.tab=t-test', 'where=测试&网关 / 2')
  await eventually(async () => (await get()).agents.some((a) => a.id === id && a.project === '测试&网关'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.locator('.chat-title b').filter({ hasText: '测试&网关' }).waitFor()
  assert.match(await page.locator('.chat-title small').textContent(), /标签页 2/)
  assert.equal(await page.locator('main .agentcard b').textContent(), '测试&网关')
  assert.equal(await draft.inputValue(), '名称同步不应丢失草稿')
  await draft.fill('')
  console.log('Live space and tab rename kept session identity and draft')
  const chooseModel = async (locator) => {
    const response = responseFor('model')
    await locator.click()
    const result = await response
    assert.ok(result.ok, result.error)
    await page.waitForFunction(() => !document.querySelector('#modelButton').disabled)
    return result
  }
  const models = page.locator('#modelButton')
  const permissionPanel = page.locator('#plusMenu')
  const openPermissions = async () => {
    await click('更多会话操作')
    const response = responseFor('permissions')
    await click('会话权限')
    const result = await response
    assert.ok(result.ok, result.error)
    await permissionPanel.locator('[data-permission]').first().waitFor()
  }
  await draft.fill('权限切换时保留草稿')
  await openPermissions()
  const locked = await (await post({}, 'screen')).json()
  assert.ok(locked.overlay && !locked.canDismiss && !locked.modelMenu)
  assert.equal(
    (
      await post({ op: 'permissions', revision: locked.revision, choice: 'Full Access', confirmed: true })
    ).status(),
    409,
  )
  for (const [name, title] of [
    ['Ask for approval', '按需确认'],
    ['Full Access', '完全访问'],
    ['Read Only', '只读'],
  ]) {
    await permissionPanel.getByText(title, { exact: true }).click()
    const response = responseFor('permissions')
    await click(name === 'Full Access' ? '确认开启完全访问' : '确认切换')
    const result = await response
    assert.ok(result.ok, result.error)
    await permissionPanel.waitFor({ state: 'hidden' })
    await openPermissions()
    assert.equal(await permissionPanel.locator('[aria-pressed=true]').getAttribute('data-permission'), name)
  }
  await page.keyboard.press('Escape')
  await permissionPanel.waitFor({ state: 'hidden' })
  assert.equal(await draft.inputValue(), '权限切换时保留草稿')
  await draft.fill('')
  console.log('Codex permission change, ownership, reopen and read-only restoration passed')
  // Open just the warning in the isolated CLI, then lose browser state.
  // Reload/adoption must not press Enter. Explicit cancellation retains read-only.
  await openPermissions()
  const testRow = coreRows([await rpc('terminal.get', { terminal })])[0]
  await withViewer(
    socket,
    new AbortController().signal,
    testRow,
    (t) => assert.equal(t.address, terminal),
    async (write) => {
      const view = async () => (await rpc('terminal.read', { terminal, lines: 0 })).text
      assert.match(await view(), /› 4\. Read Only \(current\)/)
      write('\x1b[A')
      await eventually(async () => /› 3\. Full Access/.test(await view()))
      write('\r')
      await eventually(async () => (await view()).includes('Enable full access?'))
    },
  )
  await page.reload()
  await page.locator('#interaction').getByText('Codex 正在等待权限确认').waitFor()
  assert.equal(await page.locator('#agentState').innerText(), '需要确认')
  assert.ok(!(await page.locator('#chat').innerText()).includes('Enable full access?'))
  await click('接管菜单')
  await click('确认从其他页面接管')
  await permissionPanel.getByText('确认开启完全访问').waitFor()
  assert.equal((await (await post({}, 'screen')).json()).fullAccessPending, true)
  await click('取消，保留原权限')
  await permissionPanel.waitFor({ state: 'hidden' })
  await openPermissions()
  assert.equal(
    await permissionPanel.locator('[aria-pressed=true]').getAttribute('data-permission'),
    'Read Only',
  )
  await page.keyboard.press('Escape')
  await permissionPanel.waitFor({ state: 'hidden' })
  console.log('Centered full access dialog recovery, takeover and cancellation kept read-only')
  await draft.fill('/permissions')
  const openSlash = responseFor('permissions')
  await draft.press('Enter')
  assert.ok((await openSlash).ok)
  await permissionPanel.locator('[data-permission]').first().waitFor()
  await page.reload()
  await click('接管菜单')
  await click('确认从其他页面接管')
  await permissionPanel.locator('[data-permission]').first().waitFor()
  await page.keyboard.press('Escape')
  await permissionPanel.waitFor({ state: 'hidden' })
  await page.locator('textarea:not([readonly])').waitFor()
  console.log('Permission slash command and explicit menu recovery after reload passed')
  // Simulate a prior failed model request that pasted /model but never
  // pressed Return. Recovery must use the highlighted command only once.
  const original = await rpc('terminal.get', { terminal })
  const row = coreRows([original])[0]
  assert.equal(original.name, sid)
  await withViewer(
    socket,
    new AbortController().signal,
    row,
    (t) => assert.equal(t.address, terminal),
    async (write) => {
      write('\x1b[200~/model\x1b[201~')
      await delay(360)
    },
  )
  await page.locator('#reload').click()
  await page.locator('#guidance').filter({ hasText: '点模型名继续选择' }).waitFor()
  const resumed = await chooseModel(models)
  assert.ok(resumed.menuToken)
  await chooseModel(page.locator('#modelPicker [data-choice="cancel"]'))
  assert.equal((await (await post({}, 'screen')).json()).ready, true)
  console.log('recovered the existing /model without a second paste')
  await draft.fill('暂存的说明')
  const opened = await chooseModel(models)
  const observer = await (await post({}, 'screen')).json()
  assert.ok(observer.overlay && !observer.canDismiss && !observer.modelMenu)
  assert.equal((await post({ op: 'model', revision: observer.revision, choice: 'cancel' })).status(), 409)
  assert.ok(opened.menuToken)
  assert.ok(!JSON.stringify(await get()).includes(opened.menuToken))
  const choice = (name) => page.locator('#modelPicker [data-choice="' + name + '"]')
  await choice('GPT-6.3-Astra').waitFor()
  if (process.env.SCREENSHOTS) await page.screenshot({ path: process.env.SCREENSHOTS + '/models-codex.png' })
  await chooseModel(choice('next'))
  await choice('previous').waitFor()
  await chooseModel(choice('previous'))
  await chooseModel(choice('GPT-6.2-Sol'))
  await choice('Medium').waitFor()
  await chooseModel(choice('back'))
  await chooseModel(choice('GPT-6.3-Astra'))
  await chooseModel(choice('More reasoning…'))
  await choice('Max').waitFor()
  await chooseModel(choice('back'))
  await choice('More reasoning…').waitFor()
  await chooseModel(choice('back'))
  await choice('GPT-6.3-Astra').waitFor()
  await chooseModel(choice('GPT-6.3-Astra'))
  await chooseModel(choice('More reasoning…'))
  await chooseModel(choice('cancel'))
  await page.locator('#modelPicker').waitFor({ state: 'hidden' })
  assert.equal(await draft.inputValue(), '暂存的说明')
  await draft.fill('/model')
  await draft.press('Enter')
  await choice('GPT-6.3-Astra').waitFor()
  await chooseModel(choice('GPT-6.3-Astra'))
  await chooseModel(choice('More reasoning…'))
  await chooseModel(choice('back'))
  const selected = await chooseModel(choice('Medium'))
  assert.match(selected.model, /gpt-6.3-astra medium/i)
  assert.equal(await draft.inputValue(), '')
  assert.match(await models.innerText(), /gpt-6.3-astra medium/i)
  console.log(
    'Native model selector opened, paged, cancelled, switched model and reasoning level for this session',
  )
  await draft.fill('/sta')
  await page.getByRole('option').first().waitFor()
  await draft.press('Enter')
  assert.equal(await draft.inputValue(), '/status')
  const sentCommand = responseFor('reply')
  await draft.press('Enter')
  const command = await sentCommand
  assert.equal(command.command, '/status', command.error)
  await page.locator('#screen').filter({ hasText: 'Session status' }).waitFor()
  const menuKey = async (choice) => {
    const button = page.locator('[data-menu="' + choice + '"]')
    await button.waitFor()
    const response = responseFor('menu')
    await button.click()
    const result = await response
    assert.ok(result.ok, result.error)
  }
  await menuKey('right')
  const dismissed = responseFor('dismiss')
  await click('关闭菜单')
  assert.equal((await dismissed).ok, true)
  await draft.waitFor()
  const openCommand = async (command) => {
    await draft.fill(command)
    const posted = responseFor('reply')
    await draft.press('Enter')
    const receipt = await posted
    assert.equal(receipt.command, command, receipt.error)
    await page.locator('#dismissMenu').waitFor()
  }
  await openCommand('/diff')
  await menuKey('pageDown')
  await click('关闭菜单')
  await draft.waitFor()
  await openCommand('/review')
  await menuKey('up')
  await menuKey('select')
  await page.getByLabel('自定义审查要求').waitFor()
  await click('关闭菜单')
  await page.locator('[data-menu=select]').waitFor()
  await click('关闭菜单')
  await draft.waitFor()
  await openCommand('/rename')
  await page.getByLabel('新会话名称').fill('测试会话')
  await menuKey('submit')
  await draft.waitFor()
  await openCommand('/skills')
  await menuKey('select')
  await page.locator('[data-menu=insert]').waitFor()
  await click('关闭菜单')
  await draft.waitFor()
  await page.locator('#modelButton:enabled').waitFor()
  await openCommand('/skills')
  await menuKey('select')
  await menuKey('insert')
  await draft.waitFor()
  assert.match(await draft.inputValue(), /^\$[\w.:-]+ $/)
  await draft.fill('')
  console.log('Status tabs, diff pager, nested review and rename verified')
  await target()
  await page.locator('#picker').setInputFiles({
    name: 'test.png',
    mimeType: 'image/png',
    buffer: Buffer.from(picture.split(',')[1], 'base64'),
  })
  await page.locator('#attachments img').waitFor()
  await draft.fill(token)
  const sent = responseFor('reply')
  await draft.press('Enter')
  const result = await sent
  assert.ok(result.ok, result.error)
  await hc('wait', terminal, '--timeout', '15')
  await eventually(() => requests === 1)
  assert.ok(receivedImage)
  assert.match(receivedModel, /^gpt-6\.3-astra$/i)
  assert.ok((await hc('read', terminal, '--lines', '0')).includes('ACK-' + token))
  await page
    .locator('#chat .markdown')
    .filter({ hasText: 'ACK-' + token })
    .first()
    .waitFor()
  console.log('Native status command, dismiss and caption + input_image verified')
  await eventually(async () => (await get()).tasks.length === 1)
  const snapshot = await get()
  assert.equal(snapshot.agents.find((a) => a.id === id).control, 'auto')
  assert.equal(snapshot.tasks[0].kind, 'review')
  assert.equal(snapshot.tasks[0].count, 1)
  assert.equal(snapshot.events.filter((e) => e.type === 'start').length, 1)
  assert.ok(!JSON.stringify(snapshot).includes(token))
  const past = await (await post({ history: true }, 'screen')).json()
  assert.ok(past.text.includes('ACK-' + token))
  const next = await (await post({}, 'screen')).json()
  console.log('Next turn', next.status, 'can continue', next.ready, 'accepts files', next.canAttach)
  assert.ok(next.ready)
  await page.locator('#picker').setInputFiles(
    ['a', 'b'].map((name) => ({
      name: name + '.png',
      mimeType: 'image/png',
      buffer: Buffer.from(picture.split(',')[1], 'base64'),
    })),
  )
  await page.locator('#attachments img').nth(1).waitFor()
  await page
    .locator('#picker')
    .setInputFiles({ name: '需求.md', mimeType: 'text/markdown', buffer: Buffer.from('# 远端文档') })
  await page.locator('.file-chip').getByText('需求.md').waitFor()
  await draft.fill(longFollowup)
  const following = responseFor('reply')
  await draft.press('Enter')
  const follow = await following
  assert.ok(follow.ok, follow.error)
  await hc('wait', terminal, '--timeout', '15')
  await page
    .locator('#chat .markdown')
    .filter({ hasText: 'FOLLOWUP-' + token })
    .first()
    .waitFor()
  assert.equal(followups, 1)
  console.log('Two images and verified file bytes at the target path in the Codex model request')
  await eventually(async () =>
    (await get()).tasks.some((t) => t.session === id && t.id !== snapshot.tasks[0].id && t.status === 'open'),
  )
  const afterFollowup = await get()
  assert.equal(afterFollowup.tasks.find((t) => t.id === snapshot.tasks[0].id).reason, '已回复本轮结果')
  assert.equal(afterFollowup.tasks.filter((t) => t.session === id && t.status === 'open').length, 1)
  const unread = afterFollowup.tasks.find((t) => t.session === id && t.status === 'open')
  assert.equal(unread.count, 1)
  await draft.fill('/status')
  const nextCommand = responseFor('reply')
  await draft.press('Enter')
  const statusAgain = await nextCommand
  assert.equal(statusAgain.command, '/status', statusAgain.error)
  await page.locator('#screen').filter({ hasText: 'Session status' }).waitFor()
  await click('关闭菜单')
  await draft.waitFor()
  await draft.fill('压缩后继续')
  await page.locator('#contextButton').click()
  const compactRequest = responseFor('reply')
  await click('压缩上下文')
  const receipt = await compactRequest
  assert.equal(receipt.command, '/compact', receipt.error)
  assert.equal(await draft.inputValue(), '压缩后继续')
  await eventually(async () =>
    /context compacted|compacting (conversation|context)|compacted conversation/i.test(
      await hc('read', terminal, '--lines', '0'),
    ),
  )
  await hc('wait', terminal, '--timeout', '15')
  assert.equal((await get()).tasks.find((t) => t.id === unread.id).status, 'open')
  console.log('Native Codex compact command, draft and unread verified')
  await page.goto('about:blank')
  await host.reload(page)
  await eventually(async () => (await get()).herdr.connected)
  assert.equal((await get()).tasks.find((t) => t.id === unread.id).status, 'open')
  assert.equal(requests, 1)
  // Verify actual request order, including automatic delivery of the
  // queued input after Codex finishes handling a higher-priority message.
  await page.goto(base + '?view=agents')
  await page.locator('main .agentcard').filter({ hasText: 'Codex' }).first().click()
  await page.locator('#syncText').filter({ hasText: '原始消息' }).waitFor({ state: 'attached' })
  const sendStep = async (key) => {
    await draft.fill(token + '-' + key)
    await page
      .locator('#sendReply:enabled')
      .waitFor()
      .catch(async (err) => {
        console.log(
          'send stage',
          key,
          await page.locator('#guidance').textContent(),
          await page.locator('#feedback').textContent(),
        )
        throw err
      })
    const sent = responseFor('reply')
    await draft.press('Enter')
    const answer = await sent
    assert.ok(answer.ok, answer.error)
    if (key !== 'busy') assert.equal(answer.delivery, 'queue')
  }
  await sendStep('busy')
  await page.locator('#guidance').filter({ hasText: '正在执行' }).waitFor()
  assert.ok(await page.locator('#steer').isHidden())
  await sendStep('queue')
  await page
    .locator('#controlReceipt.chat-queued')
    .filter({ hasText: token + '-queue' })
    .waitFor()
  assert.deepEqual(deliveries, ['busy'])
  await sendStep('steer')
  await page.locator('#guidance').filter({ hasText: '最后一条' }).waitFor()
  await draft.fill('这条留在网页')
  const priority = responseFor('reply')
  await page.locator('#steer').click()
  const promoted = await priority
  assert.equal(promoted.delivery, 'promote', promoted.error)
  assert.equal(await draft.inputValue(), '这条留在网页')
  await eventually(() => deliveries.includes('queue'))
  assert.deepEqual(deliveries, ['busy', 'steer', 'queue'])
  await hc('wait', terminal, '--timeout', '15')
  console.log('Native queue, priority delivery and automatic dequeue verified')
  // The preserved draft still belongs to the queued turn. Start a fresh
  // input only after the UI has observed the end of that turn.
  await click('刷新会话')
  await page
    .locator('main #agentState')
    .filter({ hasText: /空闲|未读/ })
    .waitFor()
  await draft.fill('')
  await sendStep('busy')
  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  await stop.waitFor()
  await draft.fill('这条留在网页')
  const interrupted = responseFor('interrupt')
  await stop.click()
  const stoppedTurn = await interrupted
  assert.ok(stoppedTurn.ok, stoppedTurn.error)
  await stop.waitFor({ state: 'hidden' })
  await eventually(async () => (await (await post({}, 'screen')).json()).status === 'idle')
  assert.equal(await draft.inputValue(), '这条留在网页')
  console.log('Native interrupt returned the same Codex window to idle with the web draft intact')
  await click('刷新会话')
  await click('更多会话操作')
  await click('新对话')
  const cleared = responseFor('reply')
  await click('确认开始新对话')
  const reset = await cleared
  assert.equal(reset.command, '/clear', reset.error)
  assert.equal(await draft.inputValue(), '这条留在网页')
  await eventually(async () => {
    const current = await (await post({}, 'screen')).json()
    return (
      current.canReset &&
      !current.text.includes(token) &&
      !current.text.includes('Shepherd integration check')
    )
  })
  assert.equal((await get()).agents.find((a) => a.id === id).project, '测试&网关')
  console.log('Native in-place /clear removed prior Codex turns, kept terminal, label and browser draft')
  await click('返回列表')
  await page.locator('main .agentcard').first().waitFor()
  await testAgy({ dir, cwd, hc, remote, page, base, token })
  console.log(
    (remote ? 'Two-core remote route · ' : 'Local · ') +
      (standalone ? 'Standalone' : 'DSH') +
      ' + mobile browser + Herdr Core ' +
      version +
      ' + Codex CLI + local fixture passed: take, send, working, ACK, history, multi-image follow-up, follow-up read receipt, new unread result, auto-release, reconnect',
  )
} finally {
  await browser?.close()
  await host?.close()
  fixture.close()
  if (started) await hc('server', 'stop')
  if (peerStarted) await peer('server', 'stop')
  rmSync(dir, { recursive: true, force: true })
}
