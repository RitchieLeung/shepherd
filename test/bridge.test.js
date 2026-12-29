import test from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './fixture.js'
import { setTimeout as delay } from 'node:timers/promises'

test(
  'real Core sends original VT, separates observers and never repeats an input sequence',
  { timeout: 30000 },
  async (t) => {
    const { lab, run, socket, hc } = sandbox(t)
    for (const app of ['codex', 'antigravity', 'claude-code']) lab(app)
    run('/bin/sh', '-c', 'sleep 60')
    await delay(300)
    assert.equal(JSON.parse(hc('ls', '--json')).terminals.length, 4)
    const { createBridge } = await import('../src/bridge.js')
    const bridge = createBridge(socket)
    t.after(() => bridge.close())
    const packets = []
    const wait = async (fn) => {
      for (let i = 0; i < 150; i++) {
        if (fn()) return
        await delay(30)
      }
      assert.fail('missing frame')
    }
    const watch = await bridge.open(
      {},
      (p) => packets.push(p),
      () => {},
    )
    const rows = packets[0].rows
    assert.deepEqual(rows.map((t) => t.app).sort(), ['Antigravity', 'Claude Code', 'Codex'])
    await assert.rejects(
      bridge.open(
        { id: 't4', control: true },
        () => {},
        () => {},
      ),
    )
    for (const row of rows) {
      const bytes = []
      const onFrame = (p) => {
        if (p.data) bytes.push(Buffer.from(p.data, 'base64'))
      }
      const view = await bridge.open({ id: row.id }, onFrame, () => {})
      await wait(() => Buffer.concat(bytes).toString().includes('甲乙'))
      await assert.rejects(bridge.input({ ticket: view.ticket, seq: 1, text: 'oops' }))
      view.close()
      bytes.length = 0
      const edit = await bridge.open({ id: row.id, control: true }, onFrame, () => {})
      await wait(() => bytes.length)
      await assert.rejects(bridge.open({ id: row.id, control: true }, onFrame, () => {}))
      const item = { ticket: edit.ticket, seq: 1, text: '\x1b[B\r再来' }
      await bridge.input(item)
      await assert.rejects(bridge.input(item))
      await wait(() => Buffer.concat(bytes).toString().includes(item.text))
      edit.close()
      await assert.rejects(bridge.input({ ...item, seq: 2 }))
    }
    watch.close()
  },
)

test('two images are uploaded before a single paste, with no implicit confirmation', async (t) => {
  const box = sandbox(t)
  box.lab('codex')
  await delay(200)
  const { createBridge } = await import('../src/bridge.js')
  const bridge = createBridge(box.socket)
  t.after(() => bridge.close())
  let id
  await bridge.open(
    {},
    (p) => {
      id = p.rows[0].id
    },
    () => {},
  )
  const out = []
  const { ticket } = await bridge.open(
    { id, control: true },
    (p) => {
      if (p.data) out.push(Buffer.from(p.data, 'base64'))
    },
    () => {},
  )
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSVsAAAAASUVORK5CYII='
  await bridge.input({ ticket, seq: 1, files: [png, png], caption: '再来' })
  await delay(200)
  const bytes = Buffer.concat(out).toString()
  const pasted = bytes.slice(bytes.indexOf('\x1b[200~'))
  assert.equal(pasted.split('.png').length, 3)
  assert.ok(pasted.endsWith('再来\x1b[201~'))
  assert.ok(!pasted.includes('\r'))
  await assert.rejects(bridge.input({ ticket, seq: 2, files: [png], caption: '\x1b[201~\r' }))
})

for (const provider of ['codex', 'antigravity', 'claude-code']) {
  test(provider + ' receipt follows a completed turn without losing the session', async (t) => {
    const box = sandbox(t)
    box.run(
      '/bin/sh',
      '-c',
      "printf '\\033]7501;state=working:app=" +
        provider +
        "\\007'; sleep .5; printf '\\033]7501;state=done:app=" +
        provider +
        "\\007'; cat",
    )
    const { createBridge } = await import('../src/bridge.js')
    const bridge = createBridge(box.socket)
    t.after(() => bridge.close())
    let row
    await bridge.open(
      {},
      (p) => (row = p.rows[0]),
      () => {},
    )
    for (let i = 0; i < 60 && !row?.turn; i++) await delay(50)
    assert.ok(row.turn > 0)
    assert.equal(row.seen, null)
    await assert.rejects(bridge.action({ op: 'read', id: row.id, turn: row.turn - 1 }))
    await bridge.action({ op: 'read', id: row.id, turn: row.turn })
    for (let i = 0; i < 60 && row.seen !== row.turn; i++) await delay(50)
    assert.equal(row.seen, row.turn)
  })
}
