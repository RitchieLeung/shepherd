import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { createBridge } from './bridge.js'
import { LiveError } from './errors.js'

export const inject = ['connection']
const base = '/api/shepherd-live/'
const local = (name) => new URL('../public/' + name, import.meta.url)
const lib = (name) => dirname(createRequire(import.meta.url).resolve('@xterm/' + name))
const icons = join(dirname(createRequire(import.meta.url).resolve('lucide-static/package.json')), 'icons')
const names =
  'panel-left chevron-right settings search refresh-cw plus bot activity inbox circle-check chevron-left chevron-down ellipsis history check arrow-up arrow-down keyboard x square pencil trash-2 paperclip shield-check rotate-ccw zap hand terminal copy check-check minimize-2 sliders-horizontal clock'.split(
    ' ',
  )
const sprite = names
  .map((n) => {
    const raw = readFileSync(join(icons, n + '.svg'), 'utf8')
    return (
      '<symbol id="i-' +
      n +
      '" viewBox="0 0 24 24">' +
      raw.slice(raw.indexOf('>', raw.indexOf('<svg')) + 1, raw.indexOf('</svg>')) +
      '</symbol>'
    )
  })
  .join('')
const assets = {
  panel: local('index.html'),
  'providers.js': local('providers.js'),
  'transport.js': local('transport.js'),
  'composer.js': local('composer.js'),
  'model.js': local('model.js'),
  'board.js': local('board.js'),
  'chat.js': local('chat.js'),
  'links.js': local('links.js'),
  'prompt.js': local('prompt.js'),
  'markdown.js': join(
    dirname(createRequire(import.meta.url).resolve('markdown-it')),
    'browser/markdown-it.esm.min.mjs',
  ),
  'ui.css': local('ui.css'),
  'live.js': local('live.js'),
  'terminal.js': join(lib('xterm'), 'xterm.mjs'),
  'terminal.css': join(lib('xterm'), '../css/xterm.css'),
  'unicode.js': join(lib('addon-unicode11'), 'addon-unicode11.mjs'),
}
const headers = {
  'cache-control': 'private, no-store, no-transform',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src blob: data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
}

const QUIET_CODES = new Set([
  'stale_turn',
  'stale_prompt',
  'writer_busy',
  'writer_missing',
  'seq_mismatch',
  'invalid_input',
  'invalid_name',
  'invalid_size',
  'invalid_attachment',
  'invalid_todo',
  'confirm_mismatch',
  'layout_changed',
  'session_not_found',
  'session_changed',
  'core_closed',
])

function logFailure(op, subOp, error) {
  const code = error instanceof LiveError ? error.code : 'internal_error'
  if (process.env.SHEPHERD_DEBUG === '1' || !QUIET_CODES.has(code)) {
    // Log only structured diagnostic metadata; never log user text, attachments, or tickets.
    console.warn('[shepherd-live]', op, subOp || '-', code, error?.message || '')
  }
}

function stream(request, bridge, body) {
  let channel,
    heartbeat,
    lifetime,
    done = false,
    controller
  function close() {
    if (done) return
    done = true
    clearInterval(heartbeat)
    clearTimeout(lifetime)
    request.signal.removeEventListener('abort', close)
    channel?.close()
    try {
      controller.close()
    } catch {}
  }
  const encoder = new TextEncoder()
  function emit(item) {
    if (done) return
    if (controller.desiredSize < 0) return close()
    controller.enqueue(encoder.encode('data: ' + JSON.stringify(item) + '\n\n'))
  }
  const readable = new ReadableStream(
    {
      start(c) {
        controller = c
        if (request.signal.aborted) return close()
        request.signal.addEventListener('abort', close, { once: true })
        heartbeat = setInterval(() => emit({ ping: true }), 12000)
        lifetime = setTimeout(close, 30 * 60 * 1000)
        bridge
          .open(body, emit, () => {
            if (channel) close()
          })
          .then((s) => {
            channel = s
            if (done) s.close()
          })
          .catch((err) => {
            logFailure('stream', body?.control ? 'control' : body?.id ? 'observe' : 'watch', err)
            emit({ error: err instanceof LiveError ? err.code : true })
            close()
          })
      },
      cancel: close,
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 4 * 1024 * 1024 }),
  )
  return new Response(readable, {
    headers: { ...headers, 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' },
  })
}

export function apply(ctx, config = {}) {
  const socket =
    config.socket ||
    process.env.HC_SOCKET ||
    join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'herdr-core/default/default.sock')
  const bridge = createBridge(
    socket,
    config.socket ? undefined : join(homedir(), '.dsh/bot/shepherd-live/data'),
  )
  ctx.effect(() => () => bridge.close(), 'live streams')
  function route(name, method, fetch) {
    ctx.effect(
      () =>
        ctx.connection.fetch.register({
          path: base + name,
          methods: [method],
          requestBody: method === 'POST' ? 'streaming' : 'buffered',
          fetch,
        }),
      name,
    )
  }
  for (const [name, path] of Object.entries(assets)) {
    const bytes =
      name === 'panel'
        ? readFileSync(path, 'utf8')
            .replace(
              '<body>',
              '<body><svg style="position:absolute;height:0;width:0" aria-hidden="true">' + sprite + '</svg>',
            )
            .replaceAll(
              '<span class="logo"></span>',
              readFileSync(local('logo.svg'), 'utf8').replace('<svg ', '<svg class="logo" '),
            )
        : readFileSync(path)
    const mime = name === 'panel' ? 'text/html' : name.endsWith('.js') ? 'text/javascript' : 'text/css'
    route(
      name,
      'GET',
      async () => new Response(bytes, { headers: { ...headers, 'content-type': mime + '; charset=utf-8' } }),
    )
  }
  // A dropped HTTP response must not cause the browser to paste twice.
  // Keep only the outcome, never the input, files or writer ticket.
  const receipts = new Map()
  for (const op of ['stream', 'input', 'action', 'preview']) {
    route(op, 'POST', async (request) => {
      const h = request.headers
      try {
        const origin = new URL(h.get('origin'))
        if (
          h.get('x-live') !== '1' ||
          origin.host !== h.get('host') ||
          !['http:', 'https:'].includes(origin.protocol) ||
          h.get('sec-fetch-site') === 'cross-site'
        )
          throw Error()
      } catch {
        return new Response(null, { status: 403 })
      }
      let receipt
      let subOp
      try {
        const chunks = []
        let n = 0
        for await (const b of request.body) {
          n += b.byteLength
          if (n > (op === 'stream' || op === 'preview' ? 1024 : op === 'action' ? 120000 : 12 * 1024 * 1024))
            return new Response(null, { status: 413 })
          chunks.push(b)
        }
        const body = JSON.parse(Buffer.concat(chunks))
        subOp = body?.op
        if (op === 'preview') {
          const image = await bridge.preview(body.id)
          return image
            ? new Response(image.data, { headers: { ...headers, 'content-type': image.type } })
            : new Response(null, { status: 404, headers })
        }
        if (op === 'action' && body.op === 'receipt') {
          const record = receipts.get(body.requestId)
          return Response.json(record && record.expires > Date.now() ? record : null, { headers })
        }
        if (
          body.requestId &&
          ((op === 'action' && body.op === 'message') || (op === 'input' && body.delivery))
        ) {
          if (
            typeof body.requestId !== 'string' ||
            !/^[0-9a-f]{32}$/.test(body.requestId) ||
            receipts.has(body.requestId)
          )
            return Response.json({ error: 'duplicate_request' }, { status: 409, headers })
          receipt = { state: 'pending', expires: Date.now() + 180000 }
          for (const [id, old] of receipts)
            if (old.expires <= Date.now() || receipts.size >= 512) receipts.delete(id)
          receipts.set(body.requestId, receipt)
        }
        if (op === 'action') {
          const result = await bridge.action(body)
          if (receipt) Object.assign(receipt, { state: 'submitted', started: result.started })
          return Response.json(result, { headers })
        }
        if (op === 'stream') return stream(request, bridge, body)
        await bridge.input(body)
        if (receipt) receipt.state = 'submitted'
        return new Response(null, { status: 204 })
      } catch (error) {
        const code = error instanceof LiveError ? error.code : 'internal_error'
        const status = error instanceof LiveError && error.status ? error.status : 409
        if (receipt) {
          receipt.state = error.pasted ? 'pasted' : error.stage || (op === 'input' ? 'refused' : 'unknown')
          receipt.code = code
        }
        logFailure(op, subOp, error)
        return Response.json({ error: code }, { status, headers })
      }
    })
  }
}
