import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('DSH discovers a web panel with a sidebar entry and a same-origin board', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.equal(pkg.dsh.client?.platform, 'web')
  let entry
  const window = {
    __ModuleLoader__: {
      load(value) {
        entry = value
      },
    },
  }
  runInNewContext(readFileSync(new URL('../' + pkg.exports['./client'], import.meta.url), 'utf8'), { window })
  assert.equal(entry.id, pkg.name)
  const slots = new Map()
  entry
    .factory(() => ({ createElement: (type, props) => ({ type, props }) }))
    .apply({
      slots: {
        inject: (_, fn) => fn(),
        register: (meta, render) => slots.set(meta.name, { meta, render }),
      },
    })
  const nav = slots.get('sidebar.panellist'),
    panel = slots.get('main')
  assert.equal(nav.meta.id, panel.meta.key)
  assert.match(nav.meta.label(), /牧羊人/)
  const frame = panel.render()
  assert.equal(frame.type, 'iframe')
  assert.equal(frame.props.src, '/shepherd/')
})
