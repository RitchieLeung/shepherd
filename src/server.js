import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Board } from './board.js'
import { handler } from './http.js'
import { herdrConfig, connectHerdr } from './herdr.js'
import { seed } from './demo.js'
import { modelConfig } from './analysis.js'

export function start(dir, port, herdrSocket) {
  const board = new Board(join(dir, 'board.sqlite'))
  const demo = new Board(join(dir, 'demo.sqlite'))
  seed(demo)
  const server = createServer()
  let herdr
  server.once('listening', () => {
    herdr = connectHerdr(board, herdrSocket)
    server.on('request', handler({ board, demo, model: modelConfig(), herdr }))
  })
  const timer = setInterval(() => {
    board.tick()
    demo.tick()
  }, 30000)
  timer.unref()
  server.once('close', () => {
    clearInterval(timer)
    herdr?.close()
    board.close()
    demo.close()
  })
  return server.listen(port, '127.0.0.1')
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = start(
    resolve(process.env.SHEPHERD_DIR || '.data'),
    Number(process.env.PORT || 4317),
    herdrConfig(),
  )
  server.on('listening', () => {
    const url = 'http://127.0.0.1:' + server.address().port + '/shepherd/'
    console.log('本地空间  ' + url + '\n演示空间  ' + url + 'demo/')
  })
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.close())
}
