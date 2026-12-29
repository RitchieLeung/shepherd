import { actions } from '../src/actions.js'
import test from 'node:test'
import assert from 'node:assert/strict'

test('desktop management only targets the chosen live pane in a freshly verified layout', async () => {
  let changed = false
  const calls = []
  const mock = async (op, cmd, raw) => {
    if (op === 'ls')
      return {
        spaces: [
          { id: 's1', name: 'work', tabs: [{ id: 'tab', terminals: [{ terminal: 't2', pane: 'p' }] }] },
        ],
      }
    calls.push([cmd, JSON.parse(raw)])
    return { ok: true, space: 's1', terminal: 't4' }
  }
  const a = actions((t) => t, '/unused', mock)
  const core = {
    call: async () => ({
      value: {
        spaces: [
          {
            id: 's1',
            name: 'work',
            tabs: [
              { id: 'tab', root: { type: 'block', content: { terminal: 't2' }, id: changed ? 'p2' : 'p' } },
            ],
          },
        ],
      },
    }),
  }
  const ts = [
    {
      id: 'abc',
      address: 't2',
      cwd: '/work',
      state: 'live',
      labels: { 'herdr.space': 's1', 'herdr.tab': 'tab' },
    },
  ]
  const run = (b) => a.action(core, b, ts)
  const { ticket, choices } = await run({ op: 'new' })
  const b = { op: 'new', ticket, id: choices[0].key, name: '审查', app: 'Codex' }
  await run(b)
  await assert.rejects(run(b))
  assert.deepEqual(calls[0], [
    'tab.new',
    { space: 's1', folder: '/work', name: '审查', argv: ['codex'], focus: false },
  ])
  const rename = { op: 'rename', id: 'abc' }
  await run({ ...rename, ticket: (await run(rename)).ticket, name: '新窗口' })
  assert.deepEqual(calls[1], ['pane.rename', { pane: 'p', name: '新窗口' }])
  const remove = { op: 'delete', id: 'abc' }
  const check = await run(remove)
  changed = true
  await assert.rejects(run({ ...remove, ticket: check.ticket, confirm: 'space' }))
  assert.equal(calls.length, 2)
})
