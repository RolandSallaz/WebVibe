import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { JSDOM } from 'jsdom'
import { compile } from '../src/compiler.js'

test('counter updates child props and preserves DOM nodes', async () => {
  execFileSync(process.execPath,['src/cli.js','build'])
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
