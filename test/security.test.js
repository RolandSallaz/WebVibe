import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { compile } from '../src/compiler.js'
import { attribute, safeURL } from '../src/policy.js'

for (const source of [
  'script | blocked', 'iframe srcdoc="blocked"', 'div innerHTML="blocked"',
  'img onError="blocked"', 'a href="javascript:void(0)"', 'img src="data:,text"',
  'p | {window}', 'button @click={alert(1)}', 'p | {import("x")}',
  'props user\np | {user.constructor}', 'props x\np | {x["prototype"]}',
  'state x = 1\np | {x++}', 'state x = 0\nbutton @click={x.__proto__=1}',
  'props x\nbutton @click={x=1}', 'state x = 0\np | {x); x++; (x}'
]) test('reject unsafe template: ' + source.replaceAll('\n',' / '),
  () => assert.throws(() => compile(source), /App.wv:/))

test('dynamic links lose their previous href on rejected data', () => {
  const dom = new JSDOM()
  const a = dom.window.document.createElement('a')
  for (const value of ['#/help','/products','https://example.org','http://localhost:8080']) {
    attribute(a,'href',value)
    assert.equal(a.getAttribute('href'),value)
  }
  for (const value of ['//example.org','JaVaScRiPt:void(0)','java\nscript:bad',
    'https://user:pass@example.org','data:,test','file:///test','blob:test',null,{}]) {
    assert.equal(safeURL(value),false)
    attribute(a,'href','/safe')
    attribute(a,'href',value)
    assert.equal(a.hasAttribute('href'),false)
  }
  dom.window.close()
})

test('static page uses external script and restrictive policy', () => {
  const dom = new JSDOM(readFileSync('example/index.html','utf8'))
  const doc = dom.window.document
  const policy = doc.querySelector('meta[http-equiv]').content
  assert.match(policy,/default-src 'none'/)
  assert.doesNotMatch(policy,/unsafe-inline|unsafe-eval/)
  assert.equal(doc.querySelectorAll('script:not([src])').length,0)
  dom.window.close()
})
