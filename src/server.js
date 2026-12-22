import { createServer } from 'node:http'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Board } from './board.js'
import { handler } from './http.js'
import { herdrConfig, connectHerdr } from './herdr.js'
import { seed } from './demo.js'
import { modelConfig } from './analysis.js'
import { controlAccess, controlOrigin, issueCode } from './control.js'
import { coreSocket } from './herdr-health.js'
import { coreInstaller } from './herdr-install.js'

export function start(dir, port, herdrSocket) {
  return listen(dir, port, herdrSocket?.core ? { core: herdrSocket.core } : herdrSocket)
}

function desktopSocket(env) {
  const core = env.SHEPHERD_HERDR_CORE_SOCKET || env.HC_SOCKET || coreSocket(env.HOME, env)
  if (!isAbsolute(core)) throw Error('SHEPHERD_HERDR_CORE_SOCKET 需要绝对路径')
  return core
}

export function startControl(dir, port, env = process.env, clock = Date.now) {
  const origin = controlOrigin(env.SHEPHERD_ORIGIN)
  if (env.SHEPHERD_HERDR_SOCKET && !env.SHEPHERD_HERDR_CORE_SOCKET)
    throw Error('会话控制需要 Herdr Desktop，请配置 SHEPHERD_HERDR_CORE_SOCKET')
  const core = desktopSocket(env)
  return listen(
    dir,
    port,
    {
      core,
      sessions: true,
      context: env.SHEPHERD_HERDR_CONTEXT === '1',
      launch: env.SHEPHERD_HERDR_LAUNCH === '1',
      manage: env.SHEPHERD_HERDR_MANAGE === '1',
    },
    { origin, clock, setup: !env.SHEPHERD_HERDR_CORE_SOCKET && !env.HC_SOCKET && process.getuid?.() > 0 },
  )
}

function listen(dir, port, herdrSocket, options) {
  const board = new Board(join(dir, 'board.sqlite'))
  const demo = options ? undefined : new Board(join(dir, 'demo.sqlite'))
  if (demo) seed(demo)
  const server = createServer()
  let herdr, control
  server.herdrStatus = async () => {
    await herdr?.initial
    return herdr?.status
  }
  server.once('listening', () => {
    if (options) control = controlAccess(board, options.origin, server.address().port, options.clock)
    herdr = connectHerdr(board, herdrSocket)
    const installer = options?.setup ? coreInstaller(herdr, { now: options.clock }) : undefined
    server.on('request', handler({ board, demo, model: modelConfig(), herdr, control, installer }))
  })
  const timer = setInterval(() => {
    board.tick()
    demo?.tick()
  }, 30000)
  timer.unref()
  server.once('close', () => {
    clearInterval(timer)
    herdr?.close()
    control?.close()
    board.close()
    demo?.close()
  })
  return server.listen(port, '127.0.0.1')
}

function main() {
  const dir = resolve(process.env.SHEPHERD_DIR || '.data')
  const port = Number(process.env.PORT || 4317)
  const command = process.argv[2]
  if (command === '--pair') {
    try {
      console.log('一次性配对码  ' + issueCode(dir) + '  ·  10 分钟内有效')
    } catch {
      console.error('生成配对码失败，请先运行 npm run start:control，并检查 SHEPHERD_DIR。')
      process.exitCode = 1
    }
    return
  }
  const control = command === '--control'
  if (
    (command && !control && command !== '--herdr') ||
    (!control && process.env.SHEPHERD_ORIGIN !== undefined)
  )
    throw Error('独立会话控制请使用 npm run start:control')
  const server = control
    ? startControl(dir, port)
    : start(dir, port, command === '--herdr' ? { core: desktopSocket(process.env) } : herdrConfig())
  server.on('listening', () => {
    const url =
      (controlOrigin(process.env.SHEPHERD_ORIGIN)?.origin ?? 'http://127.0.0.1:' + server.address().port) +
      '/shepherd/'
    if (control) {
      console.log('独立控制台  ' + url)
      if (process.stdout.isTTY) console.log('一次性配对码  ' + issueCode(dir) + '  ·  10 分钟内有效')
      console.log(
        '在同一目录另开终端运行 npm run pair 可生成新码。仅在自己的设备上配对，配对后可查看和操作真实会话。',
      )
    } else console.log('本地空间  ' + url + '\n演示空间  ' + url + 'demo/')
  })
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.close())
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
