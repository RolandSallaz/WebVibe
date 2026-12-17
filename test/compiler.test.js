import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { JSDOM } from 'jsdom'
import { compile } from '../src/compiler.js'

execFileSync(process.execPath,['src/cli.js','build'])

test('counter updates child props and preserves DOM nodes', async () => {

  const { default: App } = await import('../dist/App.js')
  const dom = new JSDOM()
  globalThis.document = dom.window.document
  try {
    App(document.body)
    const output = document.querySelector('output')
    const [minus, reset, plus] = document.querySelectorAll('button')
    assert.equal(output.textContent,'0')
    plus.click()
    assert.equal(output.textContent,'1')
    reset.click()
    assert.equal(output.textContent,'0')
    minus.click()
    assert.equal(output.textContent,'-1')
    assert.equal(document.querySelector('output'),output)
  } finally {
    delete globalThis.document
    dom.window.close()
  }
})
for (const [input,pattern] of [
  ['div\n    span',/App.wv:2/],
  ['button @click={x+}',/Invalid expression/],
  ['p | {open',/interpolation/],
  ['div onclick="oops"',/Use @event/],
  ['state x = 1',/Empty component/]
]) test('rejects ' + JSON.stringify(input), () => assert.throws(() => compile(input),pattern))

test('routes share the store, keyed lists move nodes, and clearing switches to else', async t => {
  const dom = new JSDOM('',{url:'https://example.org/#/'})
  t.after(() => dom.window.close())
  const { document } = dom.window
  const { default: App } = await import('../dist/App.js')
  const app = App(document.body)
  async function go(path) {
    const changed = new Promise(resolve =>
      dom.window.addEventListener('hashchange',resolve,{once:true}))
    dom.window.location.hash = path
    await changed
  }
  document.querySelector('.add').click()
  document.querySelector('.add').click()
  assert.match(document.querySelector('nav').textContent,/История \(2\)/)
  await go('/history')
  const first = document.querySelector('li')
  assert.equal(document.querySelectorAll('li').length,2)
  document.querySelector('button').click()
  assert.equal(document.querySelectorAll('li')[1],first)
  assert.equal(document.querySelector('li strong').textContent,'2')
  document.querySelectorAll('button')[1].click()
  assert.equal(document.querySelector('ul'),null)
  assert.equal(document.querySelector('p').textContent,'Пока нет записей')
  await go('/bad')
  assert.match(document.querySelector('h1').textContent,/не найдена/)
  await go('/')
  assert.equal(document.querySelector('output').textContent,'2')
  const second = document.createElement('div')
  const other = App(second)
  assert.equal(second.querySelector('output').textContent,'0')
  other.destroy()
  app.destroy()
  await go('/history')
  assert.equal(document.body.childNodes.length,0)
})

test('index includes reverse dependencies, store fields and routes', () => {
  const index = name => JSON.parse(execFileSync(process.execPath,
    ['src/cli.js','index',name].filter(Boolean)))
  const full = index()
  assert.equal(full.routes['/history'],'History')
  assert.deepEqual(full.stores.counter.usedBy,['App','Counter','History'])
  assert.deepEqual(full.stores.counter.fields,['value','history','serial'])
  assert.deepEqual(index('Readout'),full.components.Readout)
  assert.deepEqual(full.components.Readout.usedBy,['Counter'])
  assert.deepEqual(full.components.Readout.props,['count'])
})

for (const [source, pattern] of [
  ['else\n  p',/Unexpected else/],
  ['if true',/indented block/],
  ['for x in items\n  p',/Expected for/],
  ['route / Home\nroute / Other',/Duplicate route/]
]) test('invalid control syntax ' + source.split('\n')[0],
  () => assert.throws(() => compile(source),pattern))
