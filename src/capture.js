import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { Board, check } from './board.js'
import { analyze, modelConfig } from './analysis.js'

const board = new Board(resolve(process.env.SHEPHERD_DIR || '.data', 'board.sqlite'))
try {
  const model = modelConfig()
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    const e = JSON.parse(line)
    check(e.seq == null || Number.isSafeInteger(e.seq), 'seq 应为递增整数')
    const accepted = board.ingest(e)
    if (accepted && (e.type === 'stop' || (e.type === 'answer' && e.human === true)))
      await analyze(board, e.session, model)
    process.stdout.write(JSON.stringify({ id: e.id, accepted }) + '\n')
  }
} finally {
  board.close()
}
