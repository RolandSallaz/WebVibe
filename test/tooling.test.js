import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { context } from '../src/context.js'
import { compile } from '../src/compiler.js'
import pkg from '../package.json' with {type:'json'}

const cli = fileURLToPath(new URL('../src/cli.js',import.meta.url))
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),'wv-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
function run(cwd,args,input='') {
  return spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',input})
}

test('create generates a buildable project with matching dependency and protects existing files',t=>{
  const cwd = temp(t)
  const args = ['create','my-site','--no-install']
  assert.equal(run(cwd,args).status,0)
  const site = join(cwd,'my-site')
  const guide = readFileSync(join(site,'AGENTS.md'),'utf8')
  assert.equal(guide,readFileSync(new URL('../AGENTS.md',import.meta.url),'utf8'))
  const json = JSON.parse(readFileSync(join(site,'package.json'),'utf8'))
  assert.equal(json.devDependencies.webvibe,pkg.version)
  assert.equal(run(site,['build']).status,0)
  assert.ok(existsSync(join(site,'dist','App.js')))
  writeFileSync(join(site,'example','App.wv'),'div | Keep')
  writeFileSync(join(site,'AGENTS.md'),'Local instructions')
  assert.match(run(cwd,args).stderr,/WV-E409/)
  assert.equal(readFileSync(join(site,'AGENTS.md'),'utf8'),'Local instructions')
  assert.equal(readFileSync(join(site,'example','App.wv'),'utf8'),'div | Keep')
  assert.notEqual(run(cwd,['create','../invalid','--no-install']).status,0)
})

test('WebVibe snippets in AGENTS.md compile',()=>{
  const guide = readFileSync(new URL('../AGENTS.md',import.meta.url),'utf8')
  const samples = [...guide.matchAll(/```wv\r?\n([\s\S]*?)```/g)]
  assert.ok(samples.length >= 2)
  for (const [,source] of samples) compile(source,'GuideExample')
})

test('compact errors and selective context work with an unrelated broken component',t=>{
  const cwd = temp(t)
  run(cwd,['create','site','--no-install'])
  const site = join(cwd,'site')
  writeFileSync(join(site,'example','Counter.wv'),'div\n  script | blocked')
  const check = run(site,['check'])
  assert.equal(check.status,1)
  assert.equal(check.stderr.trim(),'WV-S001 Counter.wv:2 Unsupported HTML element: script')
  const selected = run(site,['context','Readout'])
  assert.equal(selected.status,0)
  assert.deepEqual(JSON.parse(selected.stdout),{file:'example/Readout.wv',props:['count']})
  assert.ok(!existsSync(join(site,'.ai')))
})

test('source requires opt-in and file paths are rejected',()=>{
  assert.equal(context('Counter').source,undefined)
  assert.match(context('Counter',true).source,/store counter/)
  for (const name of ['../README','App.wv','C:\\test','A/b',''])
    assert.throws(()=>context(name))
})

test('MCP stdio negotiates, lists tools and recovers from invalid requests',()=>{
  const rpc = (id,method,params) => JSON.stringify({jsonrpc:'2.0',id,method,params})
  const call = (id,name,args={}) => rpc(id,'tools/call',{name,arguments:args})
  const input = ['{',rpc(0,'initialize',{protocolVersion:'2025-06-18'}),
    rpc(undefined,'notifications/initialized'),rpc(1,'tools/list'),call(2,'wv_map'),
    call(3,'wv_context',{name:'Counter'}),call(4,'wv_context',{name:'../secret'}),
    call(5,'wv_context',{name:'Counter',source:'yes'}),call(6,'wv_check'),
    call(7,'wv_context',{name:'Counter',source:true}),call(8,'write')].join('\n')+'\n'
  const result = run(process.cwd(),['mcp'],input)
  assert.equal(result.status,0)
  const [bad,init,list,map,selected,unsafe,invalid,check,source,unknown] =
    result.stdout.trim().split('\n').map(s=>JSON.parse(s))
  const read = msg=>JSON.parse(msg.result.content[0].text)
  assert.equal(bad.error.code,-32700)
  assert.equal(init.result.protocolVersion,'2025-06-18')
  assert.deepEqual(list.result.tools.map(t=>t.name),['wv_map','wv_context','wv_check'])
  assert.ok(read(map).components.includes('Counter'))
  assert.equal(read(selected).source,undefined)
  assert.ok(unsafe.result.isError && invalid.result.isError)
  assert.ok(read(check).ok)
  assert.match(read(source).source,/store counter/)
  assert.equal(unknown.error.code,-32602)
})
