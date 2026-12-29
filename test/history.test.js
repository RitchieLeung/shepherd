import assert from 'node:assert/strict'
import { history } from '../src/history.js'

import { execFileSync } from 'node:child_process'
import test from 'node:test'

test('provider history survives large non-message records, paging and ambiguous screens', () => {
  execFileSync('python3', ['-I', '-B', 'test/history_cases.py'], { timeout: 12000 })
})

const terminal = {
  address: 'remote/t8',
  pid: 10,
  turn: 9,
  labels: { 'herdr.seen': '9' },
  status: { state: 'done' },
  status_ms: 12345678,
  foreground: { name: 'codex', pid: 12, cwd: '/project', argv: ['codex', 'resume', 'example'] },
}
const response = (data) => ({ stdout: Buffer.from(JSON.stringify(data)).toString('base64') })
test('history uses native evidence before requesting any terminal text', async () => {
  for (const [app, name] of [
    ['Codex', 'codex'],
    ['Claude Code', 'claude'],
    ['Antigravity', 'agy'],
  ]) {
    const core = {
      async call(method, params) {
        assert.equal(method, 'machine.exec')
        assert.equal(params.on, 'remote')
        const input = JSON.parse(Buffer.from(params.input, 'base64'))
        assert.equal(input.screen, undefined)
        assert.equal(input.changed, terminal.status_ms)
        assert.equal(input.turn, terminal.turn)
        assert.equal(input.seen, true)
        return response({ items: [] })
      },
    }
    assert.deepEqual(
      await history(core, { ...terminal, foreground: { ...terminal.foreground, name } }, app),
      { items: [] },
    )
  }
})

test('only unresolved Codex bindings request the viewport, never stitched scrollback', async () => {
  const calls = []
  const core = {
    async call(method, p) {
      calls.push(method)
      if (method === 'terminal.read') {
        assert.deepEqual(p, { terminal: terminal.address, lines: 0 })
        return { text: 'visible' }
      }
      const input = JSON.parse(Buffer.from(p.input, 'base64'))
      return response(input.screen === 'visible' ? { items: [] } : { needsScreen: true })
    },
  }
  assert.deepEqual(await history(core, terminal, 'Codex'), { items: [] })
  assert.deepEqual(calls, ['machine.exec', 'terminal.read', 'machine.exec'])
})

test('Linux identifies live threads even when Core lacks the foreground and /proc/pid/fd is restricted', () => {
  execFileSync('python3', ['-I', '-B', 'test/lock_cases.py'], { timeout: 12000 })
})

test('macOS shared Codex daemon binds short replies to the connected window, rejects ambiguous roots', () => {
  execFileSync('python3', ['-I', '-B', 'test/daemon_cases.py'], { timeout: 12000 })
})
