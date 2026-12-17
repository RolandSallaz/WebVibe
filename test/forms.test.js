import test from 'node:test'
import assert from 'node:assert/strict'
import { createForm } from '../src/forms.js'
import { scope } from '../src/reactivity.js'
import { compile } from '../src/compiler.js'
import definitions from '../example/forms.json' with {type:'json'}

function ready(send) {
  const form = createForm(definitions.project,send)
  form.set('title','WebVibe')
  form.set('days','10')
  return form
}

test('invalid submissions stay local, field errors clear and reset restores defaults',async () => {
  const send = test.mock.fn(async ()=>({summary:'ok'}))
  const form = createForm(definitions.project,send)
  await form.submit()
  assert.equal(send.mock.callCount(),0)
  assert.deepEqual(Object.keys(form.state.errors),['title','days'])
  form.set('title','WebVibe')
  assert.equal(form.state.errors.title,undefined)
  form.set('days','10')
  assert.ok(form.state.valid && form.state.dirty)
  await form.submit()
  assert.equal(send.mock.calls[0].arguments[1].data.days,10)
  assert.equal(form.state.result.summary,'ok')
  form.reset()
  assert.equal(form.state.dirty,false)
  assert.equal(form.state.result,null)
  assert.equal(form.state.values.days,'')
})

test('edits cancel pending work, suppress duplicates and discard stale responses',async () => {
  const calls = []
  const form = ready((_,{signal})=>new Promise(resolve=>calls.push({signal,resolve})))
  const old = form.submit()
  assert.ok(form.state.pending)
  await form.submit()
  assert.equal(calls.length,1)
  form.set('days','12')
  assert.ok(calls[0].signal.aborted)
  const recent = form.submit()
  calls[1].resolve({summary:'new'})
  await recent
  calls[0].resolve({summary:'old'})
  await old
  assert.equal(form.state.result.summary,'new')
  assert.equal(form.state.pending,false)
})

test('reset and component disposal abort requests',async () => {
  for (const reset of [true,false]) {
    let signal
    const group = scope(()=>ready((_,options)=>{
      signal = options.signal
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve({summary:'late'})))
    }))
    const pending = group.value.submit()
    if (reset) group.value.reset()
    else group.dispose()
    await pending
    assert.ok(signal.aborted)
    assert.equal(group.value.state.result,null)
    assert.equal(group.value.state.pending,false)
    group.dispose()
  }
})

test('request errors are safe to display and allow retry',async () => {
  const form = ready(async ()=>{throw Error('private')})
  await form.submit()
  assert.equal(form.state.error,'REQUEST')
  assert.equal(form.state.pending,false)
})

test('compiler checks form directives and records bindings',()=>{
  const info = {}
  compile('useForm test\nform bind={test}\n  input bind={test.name}','Demo',info)
  assert.deepEqual(info.forms.test,['name'])
  for (const code of ['input bind={x.name}','useForm x\nform bind={x.name}',
    'useForm x\ninput bind={x.constructor}','useForm x\ndiv bind={x}'])
    assert.throws(()=>compile(code))
})
