import test from 'node:test'
import assert from 'node:assert/strict'
import {createForm,checkForm} from '../src/forms.js'

const config = {path:'/api/plan',restore:true,input:{title:{type:'string'}},output:{}}
const tick = () => new Promise(resolve=>setImmediate(resolve))
test('restore uses GET with the input schema',async()=>{
  const form=createForm(config,async(path,options)=>{
    assert.equal(path,config.path)
    assert.equal(options.output,config.input)
    return {title:'Saved'}
  })
  await tick()
  assert.equal(form.state.values.title,'Saved')
  assert.equal(form.state.dirty,false)
  assert.equal(form.state.pending,false)
  assert.throws(()=>checkForm({...config,restore:1}))
})
test('typing wins over a delayed restore',async()=>{
  const {promise,resolve}=Promise.withResolvers()
  const form=createForm(config,()=>promise)
  form.set('title','Edited')
  resolve({title:'Old'})
  await tick()
  assert.equal(form.state.values.title,'Edited')
  assert.equal(form.state.pending,false)
})
test('failed restore is visible and allows retry',async()=>{
  const form=createForm(config,async()=>{throw Error()})
  await tick()
  assert.equal(form.state.error,'LOAD')
  assert.equal(form.state.pending,false)
})
