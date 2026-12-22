import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { chmod, link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { check, InputError } from './board.js'

// Pin the archive itself. No remote installer, mirror, PATH program or client-supplied URL.
// https://releases.herdr.dev/core/0.1.23/manifest.json
const version = '0.1.23'
const hashes = {
  'linux-aarch64': '7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d',
  'linux-x86_64': 'c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d',
  'macos-aarch64': '42627cb9328d181b80aaa82f64e4f404fd7df12f9f8c723269d7208d5ea76d09',
  'macos-x86_64': 'e0fb56a1ed6209bfff082ad78344e2b5847fbe3122db55df355d5bbb4c2a8e33',
}

export function coreRelease(platform = process.platform, arch = process.arch) {
  const os = { darwin: 'macos', linux: 'linux' }[platform]
  const target = os + '-' + { arm64: 'aarch64', x64: 'x86_64' }[arch]
  const sha256 = hashes[target]
  if (sha256)
    return {
      version,
      target,
      sha256,
      url: 'https://releases.herdr.dev/core/' + version + '/herdr-core-' + target + '.tar.gz',
    }
}

async function download(release, fetcher) {
  const response = await fetcher(release.url, { redirect: 'error', signal: AbortSignal.timeout(45000) })
  const limit = 32 * 1024 * 1024
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new InputError('无法下载 Herdr Core，请稍后重试。', 502)
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel()
    throw new InputError('安装包过大，已停止下载。', 502)
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    check(bytes <= limit, '安装包过大，已停止下载。', 502)
    chunks.push(chunk)
  }
  const archive = Buffer.concat(chunks)
  check(
    createHash('sha256').update(archive).digest('hex') === release.sha256,
    '安装包校验失败，已停止安装。',
    502,
  )
  return archive
}

const signature =
  '=identifier "dev.herdr.core" and anchor apple generic and certificate leaf[subject.OU] = "2W9652Q7QR"'
const stale = 'Herdr 状态已变化，请重新检测。'
const expired = '安装授权已失效，请重新确认。'

// Only the paired standalone server creates this object. Status and preparation
// never contact Herdr's release server or write files.
export function coreInstaller(
  herdr,
  {
    home = homedir(),
    release = coreRelease(),
    fetcher = fetch,
    run = promisify(execFile),
    now = Date.now,
  } = {},
) {
  const bin = join(home, '.local/bin')
  const dest = join(bin, 'herdr-core')
  const mac = release?.target.startsWith('macos-')
  const tickets = new Map()
  let phase
  function missing() {
    if (!release || herdr.status.connected || herdr.status.issue !== 'missing') return false
    // lstat also detects dangling links. Do not update another installation.
    try {
      return (
        !lstatSync(dest, { throwIfNoEntry: false }) &&
        (!mac || !lstatSync(join(home, '.local/share/herdr-core'), { throwIfNoEntry: false }))
      )
    } catch {
      return false
    }
  }
  function prepare(key) {
    check(!phase && missing(), stale, 409)
    for (const [id, plan] of tickets) if (plan.expires <= now()) tickets.delete(id)
    const ticket = randomUUID()
    tickets.set(key, { ticket, expires: now() + 120000 })
    return { ticket, version: release.version, target: release.target }
  }

  async function install(key, input, authorized) {
    const plan = tickets.get(key)
    check(
      Object.keys(input).length === 2 &&
        input.confirm === true &&
        plan &&
        plan.ticket === input.ticket &&
        plan.expires > now(),
      expired,
      409,
    )
    tickets.clear()
    check(!phase && missing(), stale, 409)
    const assertAccess = () => check(authorized(), '配对已失效，已停止安装。', 401)
    async function recheck() {
      await herdr.retry()
      assertAccess()
      check(missing(), stale, 409)
    }
    phase = 'downloading'
    let stage
    try {
      await recheck()
      const archive = await download(release, fetcher)
      await recheck()
      phase = 'installing'
      await mkdir(bin, { recursive: true, mode: 0o755 })
      stage = await mkdtemp(join(bin, '.shepherd-core-'))
      const env = { HOME: home, PATH: '/usr/bin:/bin' }
      const options = { cwd: stage, env, timeout: 15000, maxBuffer: 65536 }
      await writeFile(join(stage, 'core.tar.gz'), archive, { mode: 0o600 })
      await run('/usr/bin/tar', ['-xzf', 'core.tar.gz'], options)
      if (mac) {
        const bundle = join(stage, 'Herdr Core.app')
        try {
          await run('/usr/bin/codesign', ['--verify', '--strict', '-R', signature, bundle], options)
        } catch {
          throw new InputError('Herdr Core 签名校验失败，已停止安装。', 502)
        }
        const exe = join(bundle, 'Contents/MacOS/herdr-core')
        await recheck()
        await run(exe, ['--hc-install-bundle', exe, dest], options)
      } else {
        const exe = join(stage, 'herdr-core')
        check(lstatSync(exe).isFile(), '无效的 Herdr Core 安装包。', 502)
        await chmod(exe, 0o755)
        await run(exe, ['--version'], options)
        await recheck()
        await link(exe, dest)
      }
      phase = 'starting'
      assertAccess()
      // Preserve the selected Core session and XDG locations, without handing
      // credentials from the Shepherd process to the new service.
      const serviceEnv = { ...env }
      for (const name of [
        'USER',
        'LOGNAME',
        'LANG',
        'SHELL',
        'PATH',
        'TMPDIR',
        'SSH_AUTH_SOCK',
        'HC_SESSION',
        'XDG_RUNTIME_DIR',
        'XDG_CONFIG_HOME',
        'XDG_DATA_HOME',
        'XDG_STATE_HOME',
        'XDG_CACHE_HOME',
      ])
        if (process.env[name]) serviceEnv[name] = process.env[name]
      await run(dest, ['server', 'start'], { ...options, cwd: home, env: serviceEnv })
    } catch (error) {
      if (error instanceof InputError) throw error
      if (phase === 'starting')
        throw new InputError(
          'Herdr Core 已安装，启动失败。请在主机上运行 ~/.local/bin/herdr-core server start。',
          502,
        )
      if (phase === 'downloading') throw new InputError('下载失败，请检查主机网络后重试。', 502)
      throw new InputError('安装失败，请检查主机的目录权限和可用空间。', 502)
    } finally {
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {})
      phase = undefined
      await herdr.retry()
    }
    return { connected: herdr.status.connected }
  }
  return { prepare, install, state: () => phase || (missing() ? 'ready' : undefined) }
}
