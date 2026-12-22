import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

function userRuntime() {
  if (!process.getuid) return ''
  const dir = '/run/user/' + process.getuid()
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : ''
}

// Follow the Core endpoint rules. Never fall through to a different session
// when the selected service is temporarily down.
export function coreSocket(home = homedir(), env = process.env, runtime = userRuntime()) {
  const session = env.HC_SESSION || 'default'
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(session))
    throw Error('请检查 HC_SESSION 或指定 SHEPHERD_HERDR_CORE_SOCKET')
  const run = env.XDG_RUNTIME_DIR || runtime
  const state = env.XDG_STATE_HOME || join(home, '.local/state')
  return run
    ? join(run, 'herdr-core', session + '.sock')
    : join(state, 'herdr-core', session, session + '.sock')
}

function canRun(path) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

// Consult installation hints only when the default Core endpoint is absent.
// Do not run programs from PATH or expose local paths and raw socket errors.
export function connectionIssue(
  code,
  path,
  core,
  { home = homedir(), paths = process.env.PATH ?? '', executable = canRun } = {},
) {
  if (code === 'EACCES' || code === 'EPERM') return 'permission'
  if (code !== 'ENOENT' && code !== 'ECONNREFUSED' && code !== 'ENOTDIR') return 'connection'
  if (!core) return 'legacy'
  try {
    if (path !== coreSocket(home)) return 'socket'
  } catch {
    return 'socket'
  }
  const bins = [join(home, '.local/bin'), ...paths.split(delimiter).filter(isAbsolute)]
  const has = (name) => bins.some((dir) => executable(join(dir, name)))
  const app = 'Applications/Herdr.app/Contents/MacOS/Herdr'
  if (executable('/' + app) || executable(join(home, app)) || has('herdr-app')) return 'stopped'
  if (has('herdr-core')) return 'coreStopped'
  return code === 'ENOENT' ? 'missing' : 'stopped'
}
