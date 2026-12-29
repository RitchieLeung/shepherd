import { sandbox } from './fixture.js'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync as read, writeFileSync as write, existsSync, mkdirSync, realpathSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
// Opt-in macOS lab only. Run from repository root with Node 24.
// Uses synthetic prompts, an offline stub, a disposable Core and a fresh home.
// The only hooks trusted in this throwaway profile belong to the experiment.
assert.equal(process.platform, 'darwin')
const cleanup = []
const t = { after: (f) => cleanup.unshift(f) }
const box = sandbox(t)
const dir = realpathSync(box.dir),
  home = dir + '/.codex'
assert.match(dir, /^\/private\/tmp\/live-[a-zA-Z0-9]+$/)
mkdirSync(home)
const env = { ...box.env, HOME: dir, CODEX_HOME: home, NO_PROXY: '127.0.0.1' }
const codex = (...args) => execFileSync('codex', args, { env, cwd: dir, encoding: 'utf8', timeout: 10000 })
const run = (...args) =>
  JSON.parse(
    box.run(
      '/usr/bin/env',
      'HOME=' + dir,
      'CODEX_HOME=' + home,
      'NO_PROXY=127.0.0.1',
      'codex',
      ...(process.env.SOLO ? ['--no-daemon'] : []),
      '--no-alt-screen',
      '-s',
      'read-only',
      ...args,
    ),
  ).address
const status = (a) => JSON.parse(box.hc('get', a, '--json')).status
try {
  const { server } = await localResponses(t)
  write(
    home + '/config.toml',
    `model="gpt-6.3-astra"
model_provider="local"
check_for_update_on_startup=false
[model_providers.local]
name="Offline"
base_url="http://127.0.0.1:${server.address().port}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
[analytics]
enabled=false
[projects."${dir}"]
trust_level="trusted"
`,
  )
  write(dir + '/capture.py', read(new URL('./binding-lab/hook.py', import.meta.url)))
  write(
    home + '/hooks.json',
    JSON.stringify({
      hooks: Object.fromEntries(
        ['SessionStart', 'UserPromptSubmit', 'SessionEnd'].map((k) => [
          k,
          [{ hooks: [{ type: 'command', command: 'python3 -I ' + dir + '/capture.py' }] }],
        ]),
      ),
    }),
  )
  const boot = JSON.parse(
    box.run(
      '/usr/bin/env',
      'HOME=' + dir,
      'CODEX_HOME=' + home,
      'NO_PROXY=127.0.0.1',
      'codex',
      '--no-daemon',
      '--no-alt-screen',
      '-s',
      'read-only',
    ),
  ).address
  const { connect } = await import('../src/core.js')
  async function submit(x, txt) {
    const c = connect(box.socket, () => {})
    await c.ready
    try {
      const a = await c.call('terminal.attach', {
        terminal: x,
        cols: 180,
        rows: 48,
        observe: false,
        resumed: true,
        history: 0,
      })
      c.listen(a.channel, () => {})
      await delay(200)
      c.input(Buffer.from('\x1b[200~' + txt + '\x1b[201~'))
      await delay(350)
      c.input(Buffer.from('\r'))
      await delay(1600)
    } finally {
      c.close()
    }
  }
  const a = boot
  await delay(1800)
  box.hc('send', a, '/hooks')
  await delay(700)
  box.hc('keys', a, 't')
  await delay(450)
  if (!read(home + '/config.toml', 'utf8').includes('trusted_hash')) throw Error('lab hooks not active')
  box.hc('kill', boot)
  const readerCode = read(new URL('./binding-lab/reader.py', import.meta.url), 'utf8')
  let reader, lines
  function restart() {
    reader?.stdin.end()
    reader = spawn('python3', ['-I', '-B', '-c', readerCode, dir], {
      env,
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    lines = createInterface({ input: reader.stdout })[Symbol.asyncIterator]()
  }
  restart()
  t.after(() => reader?.stdin.end())
  const result = async (x) => {
    const term = JSON.parse(box.hc('get', x, '--json'))
    reader.stdin.write(
      JSON.stringify({
        app: 'Codex',
        root: term.pid,
        pid: term.foreground.pid,
        cwd: term.foreground.cwd,
        resume: term.foreground.argv.includes('resume') ? term.foreground.argv.at(-1) : null,
        terminal: x,
      }) + '\n',
    )
    const r = JSON.parse((await lines.next()).value)
    console.log(x, r.users ?? r.reason)
    return r
  }
  const b = run()
  for (let i = 0; i < 100 && !status(b); i++) await delay(350)
  const d = run()
  for (let i = 0; i < 40 && !status(d); i++) await delay(350)
  await delay(900)
  await submit(b, 'apple')
  await submit(d, 'banana')
  const first = await result(b)
  const second = await result(d)
  if (process.env.SOLO) {
    assert.deepEqual(first.users, ['apple'])
    assert.deepEqual(second.users, ['banana'])
    await submit(b, '/new')
    console.log('after reset before first message')
    assert.equal((await result(b)).reason, 'unregistered lock')
    restart()
    assert.equal((await result(b)).reason, 'unregistered lock')
    await submit(b, 'lime')
    assert.deepEqual((await result(b)).users, ['lime'])
    restart()
    assert.deepEqual((await result(d)).users, ['banana'])
    assert.deepEqual((await result(b)).users, ['lime'])
    box.hc('kill', b)
    await delay(1000)
    const r = run('resume', first.sid)
    await delay(2900)
    console.log('resumed')
    assert.deepEqual((await result(r)).users, ['apple'])
    await submit(r, 'plum')
    assert.deepEqual((await result(r)).users, ['apple', 'plum'])
    assert.deepEqual((await result(d)).users, ['banana'])
  } else {
    const pairs = second.events.filter((e) => e[2] === 'UserPromptSubmit')
    assert.equal(new Set(pairs.map((e) => e[1])).size, 2)
    console.log(
      'actual window IDs',
      b,
      d,
      'hook window IDs',
      pairs.map((e) => e[0]),
    )
    assert.equal(first.reason, 'no foreground lock')
    assert.equal(second.reason, 'no foreground lock')
    console.log('shared daemon: refusing unverifiable rows')
  }
  console.log('lab assertions passed')
} finally {
  if (existsSync(home + '/app-server-daemon') && !process.env.SOLO)
    try {
      console.log(codex('app-server', 'daemon', 'stop').slice(0, 100))
    } catch {}
  for (const line of execFileSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' }).split('\n')) {
    const [pid, path] = line.trim().split(/\s+/)
    if (path?.startsWith(home + '/packages/app-server-daemon/'))
      try {
        process.kill(Number(pid), 'SIGTERM')
      } catch {}
  }
  for (const f of cleanup) f()
}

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
