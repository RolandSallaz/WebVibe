import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { request } from '../src/api.js'
import { validate, checkSchema } from '../src/validation.js'
import { preview } from '../src/preview.js'
import definitions from '../example/forms.json' with { type:'json' }

const { path,input,output } = definitions.project
const data = {title:'  WebVibe  ',days:14}
const summary = 'WebVibe · 14 дн.'
const post = { method:'POST',input,output,data }

test('exact schemas normalize strings and reject malformed records', () => {
  assert.deepEqual(validate(input,data),{ok:true,data:{title:'WebVibe',days:14}})
  for (const bad of [null,[],{},'text',{...data,title:' '},{...data,days:'14'},
    {...data,days:Infinity},{...data,days:0},{...data,days:366},{...data,other:true},
    JSON.parse('{"title":"OK","days":2,"__proto__":{}}')])
    assert.equal(validate(input,bad).ok,false)
  assert.equal(validate({flag:{type:'boolean'}},{flag:false}).ok,true)
  for (const invalid of [{constructor:{type:'string'}},{x:{type:'string',min:3,max:2}},
    {x:{type:'object'}},{x:{type:'string',unknown:true}}])
    assert.throws(()=>checkSchema(invalid))
})

test('client rejects unsafe paths, methods and invalid input before network access',async t => {
  const fetch = t.mock.method(globalThis,'fetch',()=>{ throw Error('unexpected') })
  for (const url of ['//example.com','https://example.com/api/x','/api/../private','/api/%2F','/api/x?token=y','/other'])
    await assert.rejects(request(url,{output}),{code:'PATH'})
  await assert.rejects(request(path,{...post,method:'TRACE'}),{code:'METHOD'})
  await assert.rejects(request(path,{...post,data:{}}),{code:'INPUT'})
  await assert.rejects(request(path,{...post,method:'GET'}),{code:'INPUT'})
  await assert.rejects(request(path,{...post,input:{title:{type:'string'}},data:{title:'я'.repeat(33000)}}),{code:'SIZE'})
  assert.equal(fetch.mock.callCount(),0)
})

test('client sends normalized JSON without cookies or redirects',async t => {
  const fetch = t.mock.method(globalThis,'fetch',async () => Response.json({summary}))
  assert.deepEqual(await request(path,post),{summary})
  const [url,init] = fetch.mock.calls[0].arguments
  assert.equal(url,path)
  assert.equal(init.credentials,'omit')
  assert.equal(init.mode,'same-origin')
  assert.equal(init.redirect,'error')
  assert.equal(init.cache,'no-store')
  assert.equal(init.headers['Content-Type'],'application/json')
  assert.deepEqual(JSON.parse(init.body),{title:'WebVibe',days:14})
})

test('response checks cover status, media type, encoding, size and schema',async t => {
  const json = {headers:{'Content-Type':'application/json'}}
  let next
  t.mock.method(globalThis,'fetch',async () => next)
  for (const [response,code] of [
    [new Response('internal details',{status:500}),'HTTP'],
    [new Response('html'),'TYPE'],[new Response('{',json),'JSON'],
    [new Response(new Uint8Array([255]),json),'JSON'],
    [new Response('x'.repeat(65537),json),'SIZE'],
    [Response.json({summary,extra:true}),'OUTPUT']
  ]) {
    next = response
    await assert.rejects(request(path,{output}),{code,message:code})
  }
})

test('client distinguishes cancellation, timeout and network failure',async t => {
  const fetch = t.mock.method(globalThis,'fetch',async (_,options) => new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(Error('too slow')),500)
    options.signal.addEventListener('abort',()=>{ clearTimeout(timer); reject(options.signal.reason) })
  }))
  await assert.rejects(request(path,{output,signal:AbortSignal.abort()}),{code:'ABORT'})
  await assert.rejects(request(path,{output,timeout:5}),{code:'TIMEOUT'})
  fetch.mock.mockImplementation(async ()=>{throw Error('private details')})
  await assert.rejects(request(path,{output}),{code:'NETWORK',message:'NETWORK'})
})

test('local preview validates POST independently of the client',async t => {
  const server = createServer((req,res)=>preview(req,res,input))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const url = 'http://127.0.0.1:' + server.address().port + path
  const send = (body,headers={}) => fetch(url,{method:'POST',body,
    headers:{'Content-Type':'application/json',...headers}})
  assert.equal((await fetch(url)).status,405)
  assert.equal((await send('{}',{Origin:'https://example.org'})).status,403)
  assert.equal((await send('{}',{'Content-Type':'text/plain'})).status,415)
  assert.equal((await send('{')).status,400)
  assert.equal((await send('x'.repeat(65537))).status,413)
  assert.equal((await send('{}')).status,422)
  assert.deepEqual(await (await send(JSON.stringify(data))).json(),{summary})
})
