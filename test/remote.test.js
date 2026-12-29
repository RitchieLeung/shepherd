import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { sandbox } from './fixture.js'
import { createBridge } from '../src/bridge.js'
test(
  'two isolated cores relay interactive input and status over a machine route',
  { timeout: 30000 },
  async (t) => {
    const peer = sandbox(t),
      host = sandbox(t)
    const via = host.dir + '/via'
    const vars = [
      'HC_SESSION',
      'HOME',
      'XDG_RUNTIME_DIR',
      'XDG_CONFIG_HOME',
      'XDG_STATE_HOME',
      'XDG_CACHE_HOME',
      'XDG_DATA_HOME',
    ]
    writeFileSync(
      via,
      '#!/bin/sh\nexport ' + vars.map((k) => k + '=' + peer.env[k]).join(' ') + '\nexec /bin/sh -c "$1"\n',
      { mode: 0o700 },
    )
    host.hc(
      'machine',
      'add',
      '--name',
      'lab',
      '--session',
      peer.env.HC_SESSION,
      '--via',
      via,
      '--temp',
      '--json',
    )
    peer.lab('antigravity')
    const bridge = createBridge(host.socket)
    t.after(() => bridge.close())
    let row
    await bridge.open(
      {},
      (p) => (row = p.rows[0]),
      () => {},
    )
    for (let n = 0; !row && n < 50; n++) await delay(100)
    assert.ok(row?.remote)
    let bytes = ''
    const v = await bridge.open(
      { id: row.id, control: true },
      (p) => {
        if (p.data) bytes += Buffer.from(p.data, 'base64').toString()
      },
      () => {},
    )
    await bridge.input({ ticket: v.ticket, seq: 1, text: '\x1b[Babc' })
    for (let n = 0; !bytes.includes('abc') && n < 50; n++) await delay(100)
    assert.ok(bytes.includes('\x1b[Babc'))
  },
)
