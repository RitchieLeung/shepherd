import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { once } from 'node:events'

export function sandbox(t) {
  const dir = mkdtempSync('/tmp/live-'),
    sid = 'lab' + randomBytes(5).toString('hex')
  for (const sub of ['state', 'config', 'run', 'data', 'cache']) mkdirSync(dir + '/' + sub, { mode: 0o700 })
  const env = {
    HOME: dir,
    USER: process.env.USER,
    PATH: process.env.PATH,
    LANG: 'en_US.UTF-8',
    SHELL: '/bin/sh',
    TERM: 'xterm-256color',
    XDG_STATE_HOME: dir + '/state',
    XDG_CONFIG_HOME: dir + '/config',
    XDG_RUNTIME_DIR: dir + '/run',
    XDG_DATA_HOME: dir + '/data',
    XDG_CACHE_HOME: dir + '/cache',
    HC_SESSION: sid,
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
  }
  const socket = dir + '/run/herdr-core/' + sid + '.sock'
  const hc = (...args) => execFileSync('hc', args, { cwd: dir, env, timeout: 18000, encoding: 'utf8' })
  hc('server', 'start', '--json')
  t.after(() => {
    hc('server', 'stop')
    rmSync(dir, { recursive: true, force: true })
  })
  if (!statSync(socket).isSocket()) throw Error('not isolated')
  const run = (...args) => hc('run', '--bg', '--no-notify', '--no-parent', '--', ...args)
  const lab = (app) =>
    run(
      '/bin/sh',
      '-c',
      `printf '\\033]7501;state=blocked:app=${app}:kind=question\\007\\033[?2004h\\033[36mPick anything 甲乙\\033[0m\\r\\n'; stty raw -echo; cat`,
    )
  return { hc, socket, run, lab, dir, env }
}

export async function web(t, socket) {
  const { apply } = await import('../src/host.js')
  const map = new Map(),
    clean = []
  apply(
    {
      effect(fn) {
        clean.push(fn())
      },
      connection: {
        fetch: {
          register(route) {
            map.set(route.path, route)
            return () => map.delete(route.path)
          },
        },
      },
    },
    { socket },
  )
  const server = createServer(async (req, res) => {
    const ctrl = new AbortController()
    res.on('close', () => ctrl.abort())
    const uri = 'http://' + req.headers.host + req.url
    const route = map.get(new URL(uri).pathname)
    if (!route?.methods.includes(req.method)) {
      res.writeHead(404)
      return res.end()
    }
    const body = req.method === 'POST' ? Readable.toWeb(req) : undefined
    const r = await route.fetch(
      new Request(uri, {
        method: req.method,
        headers: req.headers,
        body,
        duplex: 'half',
        signal: ctrl.signal,
      }),
    )
    res.writeHead(r.status, Object.fromEntries(r.headers))
    if (r.body) Readable.fromWeb(r.body).pipe(res)
    else res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    for (const close of clean.reverse()) close?.()
    server.closeAllConnections()
    server.close()
  })
  return 'http://127.0.0.1:' + server.address().port + '/api/shepherd-live/'
}
