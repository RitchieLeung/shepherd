import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Board } from '../src/board.js'
import { controlAccess, issueCode } from '../src/control.js'
import { handler } from '../src/http.js'
import { coreInstaller, coreRelease } from '../src/herdr-install.js'

function fixture(t, platform = 'linux') {
  const home = mkdtempSync('/tmp/shepherd-install-')
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const bin = join(home, '.local/bin')
  const dest = join(bin, 'herdr-core')
  const pack = join(home, 'package')
  const path = platform === 'linux' ? pack : join(pack, 'Herdr Core.app/Contents/MacOS')
  mkdirSync(path, { recursive: true })
  writeFileSync(
    join(path, 'herdr-core'),
    `#!/bin/sh
case "$1" in
  --version) echo "hc 0.1.23";;
  server) test "$2" = start && echo "started" > "$HOME/result";;
  *) exit 1;;
esac
`,
    { mode: 0o755 },
  )
  const archive = execFileSync('/usr/bin/tar', ['-czf', '-', '-C', pack, ...readdirSync(pack)])
  const calls = []
  const herdr = {
    status: { connected: false, issue: 'missing' },
    async retry() {
      if (existsSync(join(home, 'result'))) this.status = { connected: true, count: 0 }
      else if (existsSync(dest)) this.status.issue = 'coreStopped'
    },
  }
  let now = 0
  const installer = (opts = {}) =>
    coreInstaller(herdr, {
      home,
      now: () => now,
      release: {
        ...coreRelease(platform, 'arm64'),
        sha256: createHash('sha256').update(archive).digest('hex'),
      },
      fetcher: async (url, init) => {
        calls.push(url)
        assert.equal(init.redirect, 'error')
        return new Response(archive)
      },
      ...opts,
    })
  return { home, bin, dest, archive, installer, calls, herdr, advance: () => (now += 5 * 60_000) }
}

const approve = (plan) => ({ ticket: plan.ticket, confirm: true })
const active = () => true

test('only macOS and Linux on supported architectures have a fixed Core download and pinned digest', () => {
  assert.equal(coreRelease('win32', 'x64'), undefined)
  assert.equal(coreRelease('linux', 'arm'), undefined)
  for (const os of ['darwin', 'linux'])
    for (const arch of ['x64', 'arm64']) {
      const r = coreRelease(os, arch)
      assert.equal(
        r.url,
        'https://releases.herdr.dev/core/0.1.23/herdr-core-' +
          (os === 'darwin' ? 'macos' : 'linux') +
          '-' +
          (arch === 'arm64' ? 'aarch64' : 'x86_64') +
          '.tar.gz',
      )
      assert.match(r.sha256, /^[a-f0-9]{64}$/)
    }
})

test('opening or dismissing the offer makes no downloads. Approval is explicit, expiring, single-use and per device', async (t) => {
  const { installer, advance, calls, bin, home, herdr, dest } = fixture(t)
  const setup = installer()
  assert.equal(setup.state(), 'ready')
  const first = setup.prepare('A')
  assert.equal(first.version, '0.1.23')
  assert.ok(!JSON.stringify(first).includes(home))
  await assert.rejects(setup.install('B', approve(first), active))
  await assert.rejects(setup.install('A', { ticket: first.ticket }, active))
  await assert.rejects(setup.install('A', { ...approve(first), url: 'https://elsewhere.invalid' }, active))
  advance()
  await assert.rejects(setup.install('A', approve(first), active))
  const next = approve(setup.prepare('A'))
  assert.deepEqual(calls, [])
  assert.equal(existsSync(bin), false)
  const installing = setup.install('A', next, active)
  await assert.rejects(setup.install('A', next, active))
  await installing
  assert.equal(calls.length, 1)
  assert.equal(calls[0], coreRelease('linux', 'arm64').url)
  assert.equal(readFileSync(join(home, 'result'), 'utf8').trim(), 'started')
  assert.ok(existsSync(dest))
  assert.equal(herdr.status.connected, true)
  assert.equal(setup.state(), undefined)
  assert.throws(() => setup.prepare('A'))
  assert.deepEqual(readdirSync(bin), ['herdr-core'])
})

test('only missing Core is eligible. Existing files, broken symlinks and a newly started service are preserved', async (t) => {
  const { installer, calls, herdr, bin, dest } = fixture(t)
  const setup = installer()
  const plan = setup.prepare('A')
  for (const issue of [
    'stopped',
    'coreStopped',
    'socket',
    'permission',
    'connection',
    'legacy',
    'checking',
  ]) {
    herdr.status.issue = issue
    assert.equal(setup.state(), undefined)
    assert.throws(() => setup.prepare('A'))
  }
  herdr.status.connected = true
  await assert.rejects(setup.install('A', approve(plan), active))
  herdr.status = { connected: false, issue: 'missing' }
  mkdirSync(bin, { recursive: true })
  symlinkSync('not-found', dest)
  assert.equal(setup.state(), undefined)
  assert.deepEqual(calls, [])
})

test('checksum errors, failed requests and revoked approval leave no Core behind. Retries need fresh consent', async (t) => {
  const { installer, home, archive, dest, bin } = fixture(t)
  for (const [result, expected, revoke] of [
    [new Response('wrong'), /校验失败/],
    [new Response('failed', { status: 503 }), /无法下载/],
    [new Response('too big', { headers: { 'Content-Length': String(40 * 1024 * 1024) } }), /过大/],
    [new Response(archive), /配对已失效/, true],
  ]) {
    let downloaded = false
    const setup = installer({
      fetcher: async () => {
        downloaded = true
        return result
      },
    })
    const plan = approve(setup.prepare('A'))
    await assert.rejects(
      setup.install('A', plan, () => !(downloaded && revoke)),
      expected,
    )
    assert.equal(downloaded, true)
    assert.equal(setup.state(), 'ready')
    await assert.rejects(setup.install('A', plan, active))
    assert.equal(existsSync(dest), false)
    assert.equal(existsSync(join(home, 'result')), false)
    if (existsSync(bin)) assert.deepEqual(readdirSync(bin), [])
  }
})

test('failure to start leaves an installed Core and offers manual recovery without another download', async (t) => {
  const { installer, herdr, dest, calls } = fixture(t)
  const setup = installer({
    run: async (exe, args, opts) => {
      if (exe === dest) throw Error('startup failed')
      return execFileSync(exe, args, opts)
    },
  })
  await assert.rejects(setup.install('A', approve(setup.prepare('A')), active), /已安装.*server start/)
  assert.equal(existsSync(dest), true)
  assert.equal(herdr.status.issue, 'coreStopped')
  assert.equal(setup.state(), undefined)
  assert.throws(() => setup.prepare('A'))
  assert.equal(calls.length, 1)
})

test('a competing install during download is never replaced or started', async (t) => {
  const { installer, archive, home, bin, dest } = fixture(t)
  const setup = installer({
    fetcher: async () => {
      mkdirSync(bin, { recursive: true })
      writeFileSync(dest, 'existing')
      return new Response(archive)
    },
  })
  await assert.rejects(setup.install('owner', approve(setup.prepare('owner')), active))
  assert.equal(readFileSync(dest, 'utf8'), 'existing')
  assert.deepEqual(readdirSync(bin), ['herdr-core'])
  assert.equal(existsSync(join(home, 'result')), false)
})

test('macOS checks the signed bundle before executing or installing it', async (t) => {
  const { installer, bin, dest } = fixture(t, 'darwin')
  let verified = false
  const setup = installer({
    run: async (exe, args, opts) => {
      if (exe === '/usr/bin/tar') return execFileSync(exe, args, opts)
      assert.equal(exe, '/usr/bin/codesign')
      assert.match(args.join(' '), /--verify --strict .*dev\.herdr\.core.*2W9652Q7QR.*Herdr Core\.app/)
      verified = true
      throw Error('signature mismatch')
    },
  })
  await assert.rejects(setup.install('owner', approve(setup.prepare('owner')), active), /签名/)
  assert.equal(verified, true)
  assert.equal(existsSync(dest), false)
  assert.deepEqual(readdirSync(bin), [])
})

test('the install route requires a paired control session and rejects cross-origin, stale and forged requests', async (t) => {
  const { installer, home, herdr, calls } = fixture(t)
  const board = new Board(join(home, 'board.sqlite'))
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const origin = 'http://127.0.0.1:' + port
  const control = controlAccess(board, undefined, port, Date.now)
  server.on('request', handler({ board, control, herdr, installer: installer() }))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    control.close()
    board.close()
  })
  const post = (endpoint, body, headers = {}) =>
    fetch(origin + '/shepherd/api/' + endpoint, {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json', 'x-shepherd': '1', ...headers },
      body: JSON.stringify(body),
    })
  const pair = async () => ({
    cookie: (await post('pair', { code: issueCode(home) })).headers.get('set-cookie').split(';')[0],
  })
  const prepare = 'herdr/install/prepare'
  const install = 'herdr/install'
  assert.equal((await post(prepare, {})).status, 401)
  const a = await pair(),
    b = await pair()
  assert.equal((await post(prepare, { command: 'other' }, a)).status, 400)
  const ticket = approve(await (await post(prepare, {}, a)).json())
  assert.equal((await post(install, ticket, { ...a, origin: 'http://other.invalid' })).status, 403)
  assert.equal((await post(install, ticket, b)).ok, false)
  assert.equal((await post(install, { confirm: true }, a)).ok, false)
  assert.deepEqual(calls, [])
  const accepted = approve(await (await post(prepare, {}, a)).json())
  assert.equal((await post(install, accepted, a)).status, 200)
  assert.equal((await post(install, accepted, a)).ok, false)
  assert.equal(calls.length, 1)
})
