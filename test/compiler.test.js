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
  assert.equal(document.querySelector('.record p').textContent,'Пока нет записей')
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

test('async store writes refresh only dependent bindings and detached elements stop reacting', async t => {
  const dom = new JSDOM()
  t.after(() => dom.window.close())
  const { document } = dom.window
  const { default: App } = await import('../dist/App.js')
  const app = App(document.body)
  const output = document.querySelector('output')
  const add = document.querySelector('.add')
  const counter = app.stores.counter
  await Promise.resolve()
  counter.value = 42
  assert.equal(output.textContent,'42')
  const observer = new dom.window.MutationObserver(() => {})
  observer.observe(output,{childList:true})
  app.batch(() => { counter.value = 1; counter.value = 2 })
  assert.equal(observer.takeRecords().length,1)
  counter.history.push([1,2])
  assert.equal(observer.takeRecords().length,0)
  app.destroy()
  add.click()
  assert.equal(counter.value,2)
  counter.value = 10
  assert.equal(output.textContent,'2')
})

test('markup in text props stays text',async t => {
  const dom = new JSDOM()
  t.after(() => dom.window.close())
  const { default: Readout } = await import('../dist/Readout.js')
  const root = dom.window.document.body
  const count = '<img src="x">'
  const app = Readout(root,{count})
  assert.equal(root.textContent,count)
  assert.equal(root.querySelector('img'),null)
  app.destroy()
})

test('local state, computed, input, child props and dynamic URLs update together', async t => {
  const { writeFileSync, unlinkSync } = await import('node:fs')
  const file = new URL('../dist/test-' + crypto.randomUUID() + '.js',import.meta.url)
  const source = [
    'props url',
    'state count = 0',
    'state query = ""',
    'computed doubled = count * 2',
    'button @click={count++} | Add',
    'input value={query} @input={query=event.target.value}',
    'p | {query}',
    'a href={url} | Link',
    'if count',
    '  Readout count={doubled}',
    'else',
    '  small | Empty'
  ].join('\n')
  writeFileSync(file,compile(source,'TestFixture'))
  t.after(() => unlinkSync(file))
  const { default: Fixture } = await import(file.href)
  const dom = new JSDOM()
  t.after(() => dom.window.close())
  const root = dom.window.document.body
  const app = Fixture(root,{url:'/help'})
  assert.equal(root.querySelector('a').getAttribute('href'),'/help')
  assert.ok(root.querySelector('small'))
  root.querySelector('button').click()
  root.querySelector('button').click()
  assert.equal(root.querySelector('output').textContent,'4')
  const input = root.querySelector('input')
  input.value = 'WebVibe'
  input.dispatchEvent(new dom.window.Event('input'))
  assert.equal(root.querySelector('p').textContent,'WebVibe')
  app({url:'javascript:void(0)'})
  assert.equal(root.querySelector('a').hasAttribute('href'),false)
  app.destroy()
})

test('compiled form validates and submits to the local preview API',async t => {
  const { createServer } = await import('node:http')
  const { preview } = await import('../src/preview.js')
  const { default: definitions } = await import('../example/forms.json',{with:{type:'json'}})
  const { default: Preview } = await import('../dist/Preview.js')
  const server = createServer((req,res)=>preview(req,res,definitions.project.input))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const nativeFetch = globalThis.fetch
  const fetch = t.mock.method(globalThis,'fetch',(path,options)=>
    nativeFetch('http://127.0.0.1:' + server.address().port + path,options))
  const dom = new JSDOM()
  const root = dom.window.document.body
  const app = Preview(root)
  t.after(()=>{ app.destroy(); dom.window.close() })
  const submit = root.querySelector('[type=submit]')
  submit.click()
  assert.equal(fetch.mock.callCount(),0)
  assert.equal(root.querySelector('#title').getAttribute('aria-invalid'),'true')
  for (const [id,value] of [['title','WebVibe'],['days','14']]) {
    const field = root.querySelector('#' + id)
    field.value = value
    field.dispatchEvent(new dom.window.Event('input'))
  }
  assert.equal(root.querySelector('#title').getAttribute('aria-invalid'),'false')
  submit.click()
  assert.ok(submit.disabled)
  await t.waitFor(()=>assert.equal(root.querySelector('.status').textContent,'WebVibe · 14 дн.'))
  assert.equal(fetch.mock.callCount(),1)
  assert.equal(fetch.mock.calls[0].arguments[0],'/api/preview')
  assert.equal(submit.disabled,false)
  root.querySelector('[type=reset]').click()
  assert.equal(root.querySelector('.status').textContent,'')
  assert.equal(root.querySelector('#days').value,'')
})
