import { isHerdr } from './herdr.js'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { check, InputError, required } from './board.js'

const files = new Map(
  Object.entries({
    '': 'text/html',
    'app.js': 'text/javascript',
    'context.js': 'text/javascript',
    'dashboard.js': 'text/javascript',
    'conversation.js': 'text/javascript',
    'session.js': 'text/javascript',
    'chat.js': 'text/javascript',
    'chat-status.js': 'text/javascript',
    'chat-tables.js': 'text/javascript',
    'composer-tools.js': 'text/javascript',
    'attachments.js': 'text/javascript',
    'commands.js': 'text/javascript',
    'markdown-it.js': 'text/javascript',
    'style.css': 'text/css',
    'mountains.svg': 'image/svg+xml',
    'logo.svg': 'image/svg+xml',
    'notices.js': 'text/javascript',
    'icons.js': 'text/javascript',
  }),
)
async function json(req, limit = 32768) {
  check(req.headers['x-shepherd'] === '1', '缺少请求标记', 403)
  check(req.headers['content-type']?.split(';')[0] === 'application/json', '仅支持 JSON', 415)
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    check(size <= limit, '内容过长', 413)
    chunks.push(chunk)
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString())
    if (input && typeof input === 'object' && !Array.isArray(input)) return input
  } catch {}
  throw new InputError('无效的 JSON')
}
const pairingFiles = new Map([
  ['pair.js', 'text/javascript'],
  ['pair.css', 'text/css'],
  ['mountains.svg', 'image/svg+xml'],
  ['logo.svg', 'image/svg+xml'],
])

function asset(res, name, type) {
  const file = readFileSync(new URL('../public/' + name, import.meta.url))
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
  res.end(file)
}

export function handler({
  board,
  demo,
  admit,
  control,
  installer,
  send,
  model,
  herdr,
  writable = (id) => !isHerdr(id),
}) {
  const hosted = !!admit
  const sessions = (hosted || !!control) && herdr?.sessions
  return async (req, res) => {
    const respond = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors '${control ? 'none' : 'self'}'; form-action 'self'`,
    )
    try {
      if (hosted) {
        const reject = admit(req)
        if (reject !== undefined) return respond(reject, { error: '请先登录 DSH' })
      } else if (control) {
        control.validate(req)
      } else {
        const port = req.socket.localPort
        check(['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host), '仅限本机访问', 403)
        check(!req.headers.origin || req.headers.origin === 'http://' + req.headers.host, '拒绝跨站请求', 403)
      }
      check(
        !['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) ||
          (req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate'),
        '拒绝跨站请求',
        403,
      )
      const path = req.url.split('?')[0]
      if (['/', '/shepherd', '/shepherd/demo'].includes(path) && (!control || req.method === 'GET')) {
        res.writeHead(302, { location: path === '/shepherd/demo' ? '/shepherd/demo/' : '/shepherd/' })
        return res.end()
      }
      let key
      if (control) {
        res.setHeader('X-Frame-Options', 'DENY')
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
        if (req.method === 'POST' && path === '/shepherd/api/pair') {
          control.pair(req, res, await json(req, 256))
          return respond(200, { ok: true })
        }
        if (req.method === 'GET' && path.startsWith('/shepherd/')) {
          const name = path.slice(10)
          if (pairingFiles.has(name)) return asset(res, name, pairingFiles.get(name))
        }
        key = control.session(req)
        if (!key) {
          if (req.method === 'GET' && path === '/shepherd/') return asset(res, 'pair.html', 'text/html')
          return respond(401, { error: '请先配对此设备', pair: true })
        }
      }
      const inputJson = async (limit) => {
        const data = await json(req, limit)
        // A large upload can finish after the owner has revoked this device.
        if (control) check(key === control.session(req), '配对已失效', 401)
        return data
      }
      if (control && path === '/shepherd/api/logout' && req.method === 'POST') {
        control.logout(key, res, (await inputJson(128)).all === true)
        return respond(200, { ok: true })
      }
      const example = path.startsWith('/shepherd/demo/')
      const db = example ? demo : board
      check(path.startsWith('/shepherd/') && db, '未找到页面', 404)
      const url = path.slice(example ? 15 : 10)
      if (req.method === 'GET' && files.has(url)) return asset(res, url || 'index.html', files.get(url))
      const params = new URLSearchParams(req.url.split('?')[1])
      if (req.method === 'POST' && (url === 'api/herdr/install/prepare' || url === 'api/herdr/install')) {
        check(!example && !hosted && control && installer, '当前环境不支持安装 Herdr Core', 403)
        const input = await inputJson(256)
        if (url.endsWith('/prepare')) {
          check(!Object.keys(input).length, '无效的请求')
          return respond(200, installer.prepare(key))
        }
        return respond(200, await installer.install(key, input, () => key === control.session(req)))
      }
      if (url === 'api/herdr/retry' && req.method === 'POST') {
        check(!example && herdr?.retry, '未接入 Herdr', 403)
        check(!Object.keys(await inputJson(128)).length, '无效的请求')
        await herdr.retry()
        return respond(200, herdr.status)
      }
      if ((url === 'api/workspaces' || url === 'api/launch') && req.method === 'POST') {
        check(!example && sessions && herdr.launcher, '未启用新建会话', 403)
        const input = await inputJson(2048)
        return respond(
          200,
          url === 'api/workspaces' ? await herdr.launcher.spaces() : await herdr.launcher.launch(input),
        )
      }
      if ((url === 'api/session/prepare' || url === 'api/session/apply') && req.method === 'POST') {
        check(!example && sessions && herdr.manager, '未启用会话管理', 403)
        const input = await inputJson(2048)
        return respond(
          200,
          await (url.endsWith('/prepare') ? herdr.manager.prepare(input) : herdr.manager.apply(input)),
        )
      }
      if (url === 'api/context' && req.method === 'POST') {
        check(!example && sessions && herdr.context, '未启用上下文概览', 403)
        check(!Object.keys(await inputJson(128)).length, '无效的请求')
        return respond(200, { usage: await herdr.context() })
      }
      if (req.method === 'GET' && /^api\/preview\/[a-f0-9]{48}$/.test(url)) {
        check(!example && sessions?.preview, '未启用会话预览', 403)
        const result = await sessions.preview(url.slice('api/preview/'.length))
        check(result, '图片不可用或链接已过期，请回到对话刷新。', 404)
        res.writeHead(200, {
          'Content-Type': result.type,
          'Content-Length': result.data.length,
          'Content-Disposition': 'inline',
          'Cross-Origin-Resource-Policy': 'same-origin',
        })
        return res.end(result.data)
      }
      if (url === 'api/transcript' && req.method === 'POST') {
        check(!example && sessions?.transcript, '未启用会话记录', 403)
        return respond(200, await sessions.transcript(await inputJson(2048)))
      }
      if (url === 'api/screen' && req.method === 'POST') {
        check(!example && sessions, '未启用 Herdr 会话', 403)
        return respond(200, await sessions.read(await inputJson()))
      }
      if (url === 'api/conversation' && req.method === 'GET')
        return respond(200, db.conversation(params.get('session')))
      if (url === 'api/history' && req.method === 'GET') return respond(200, db.history(params.get('task')))
      if (url === 'api/state' && req.method === 'GET') {
        if (!example) await herdr?.watchQuestions?.()
        const snapshot = db.state({
          archive: Number(params.get('archive')),
          events: Number(params.get('events')),
        })
        if (!example) herdr?.present?.(snapshot)
        for (const a of snapshot.agents) if (isHerdr(a.id)) delete a.lease
        return respond(200, {
          ...snapshot,
          herdrSessions: !example && !!sessions,
          canContext: !example && !!sessions && !!herdr.context,
          canManage: !example && !!sessions && !!herdr.manager,
          canLaunch: !example && !!sessions && !!herdr.launcher,
          herdr: !example && herdr ? herdr.status : undefined,
          coreInstall: !example && control ? installer?.state() : undefined,
          mode: example ? 'demo' : hosted ? 'dsh' : control ? 'control' : 'local',
          access: control?.info(key),
          canReply: example || !!send,
          model: !example && !!model,
        })
      }
      if (url === 'api/action' && req.method === 'POST') {
        const input = await inputJson(sessions && !example ? 9 * 1024 * 1024 : 32768)
        if (
          [
            'reply',
            'take',
            'retake',
            'release',
            'dismiss',
            'menu',
            'model',
            'permissions',
            'interact',
            'interrupt',
          ].includes(input.op)
        ) {
          check(required(input.session) === input.session, '无效的会话')
          if (!example && isHerdr(input.session)) {
            check(sessions, '未启用 Herdr 会话', 403)
            return respond(200, await sessions.action(input))
          }
        }
        if (input.op === 'reply') {
          check(example || (send && writable(input.session)), '未启用回复通道', 403)
          const text = required(input.text, 4000)
          db.target(input.session, input.lease)
          if (example) {
            db.ingest({ session: input.session, id: randomUUID(), type: 'answer', text, human: true })
            db.ingest({ session: input.session, id: randomUUID(), type: 'start' })
          } else await send({ ...input, text })
        } else {
          if (input.op === 'take')
            check(example || (send && writable(input.session)), '只读接入未启用接管', 403)
          db.action(input)
          if (!example && input.op === 'read') herdr?.markQuestionsRead?.()
        }
        return respond(200, { ok: true })
      }
      respond(404, { error: '未找到接口' })
    } catch (e) {
      respond(e.status || 500, { error: e instanceof InputError ? e.message : '服务暂时无法处理请求' })
    }
  }
}
