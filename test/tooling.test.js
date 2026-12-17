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
import { skill,skills } from '../src/skills.js'
import { tokens,plan,report,impact } from '../src/analysis.js'
import { snapshot } from '../src/context.js'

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
  for (const name of skills) assert.ok(existsSync(join(site,'.ai','skills',name+'.md')))
  const json = JSON.parse(readFileSync(join(site,'package.json'),'utf8'))
  assert.ok(json.devDependencies.webvibe.endsWith('/v'+pkg.version))
  assert.equal(json.scripts.verify,'wv verify')
  assert.equal(run(site,['build']).status,0)
  assert.ok(existsSync(join(site,'dist','App.js')))
  writeFileSync(join(site,'example','App.wv'),'div | Keep')
  writeFileSync(join(site,'AGENTS.md'),'Local instructions')
  assert.match(run(cwd,args).stderr,/WV-E409/)
  assert.equal(readFileSync(join(site,'AGENTS.md'),'utf8'),'Local instructions')
  assert.equal(readFileSync(join(site,'example','App.wv'),'utf8'),'div | Keep')
  assert.notEqual(run(cwd,['create','../invalid','--no-install']).status,0)
})

test('modular guides compile, and names cannot be used as paths',()=>{
  const guide = skills.map(n=>skill(n)).join('\n')
  assert.match(skill('design'),/1440/)
  assert.throws(()=>skill('../AGENTS'))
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
  assert.ok(!existsSync(join(site,'.ai','project.json')))
  assert.ok(!existsSync(join(site,'.ai','cache.json')))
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
  assert.deepEqual(list.result.tools.map(t=>t.name),['wv_map','wv_context','wv_check','wv_skill','wv_task','wv_impact','wv_tokens'])
  assert.ok(read(map).components.includes('Counter'))
  assert.equal(read(selected).source,undefined)
  assert.ok(unsafe.result.isError && invalid.result.isError)
  assert.ok(read(check).ok)
  assert.match(read(source).source,/store counter/)
  assert.equal(unknown.error.code,-32602)
})

test('incremental index handles edits, reverse edges, deleted files and corruption',t=>{
  const cwd = temp(t)
  run(cwd,['create','site','--no-install'])
  const site = join(cwd,'site')
  const file = name=>join(site,'example',name)
  const index = () => {
    const p = run(site,['index','--stats'])
    assert.equal(p.status,0,p.stderr)
    return JSON.parse(p.stdout)
  }
  const first = index()
  const total = Object.keys(first.index.components).length
  assert.equal(first.stats.parsed,total)
  assert.deepEqual(index().stats,{parsed:0,reused:total,removed:0})
  const source = readFileSync(file('Counter.wv'),'utf8')
  writeFileSync(file('Counter.wv'),source.replace('Readout count={counter.value}','p | {counter.value}'))
  const edit = index()
  assert.deepEqual(edit.stats,{parsed:1,reused:total-1,removed:0})
  assert.deepEqual(edit.index.components.Readout.usedBy,[])
  writeFileSync(file('Extra.wv'),'p | PrivateText')
  assert.equal(index().stats.parsed,1)
  const cache = join(site,'.ai','cache.json')
  const good = readFileSync(cache,'utf8')
  assert.ok(!good.includes('PrivateText'))
  writeFileSync(file('Extra.wv'),'NoSuchComponent')
  assert.equal(run(site,['index']).status,1)
  assert.equal(readFileSync(cache,'utf8'),good)
  rmSync(file('Extra.wv'))
  assert.equal(index().stats.removed,1)
  writeFileSync(cache,'{')
  assert.equal(index().stats.parsed,total)
  writeFileSync(file('forms.json'),'{}')
  assert.match(run(site,['index']).stderr,/unknown form project/)
})

test('task selection respects budget, ranks a form and returns no template body',()=>{
  const data = snapshot()
  for (const budget of [64,100,500]) {
    const result = plan(data,'Исправить форму проекта',budget)
    assert.equal(result.components[0].name,'Preview')
    assert.ok(result.skills.includes('forms'))
    assert.ok(tokens(result)<=budget)
    assert.ok(!JSON.stringify(result).includes('План проекта'))
  }
  assert.equal(plan(data,'Readout').components[0].name,'Readout')
  const unmatched = plan(data,'Добавить корзину',64)
  assert.equal(unmatched.fallback,true)
  assert.equal(unmatched.components[0].name,'App')
  assert.ok(tokens(unmatched)<=64)
  assert.throws(()=>plan(data,'test',12))
  assert.throws(()=>plan(data,' '))
  assert.deepEqual(impact(data.index,'Readout').ancestors,['Counter','App'])
  assert.deepEqual(impact(data.index,'Readout').routes,['/'])
  assert.throws(()=>impact(data.index,'NotFound'))
})

test('token counts cover literal special tokens and duplicate unreachable templates',()=>{
  const data = snapshot()
  assert.equal(tokens('hello'),1)
  assert.ok(tokens('<|endoftext|>')>1)
  data.sources.set('Unused',data.sources.get('Counter'))
  const result = report(data)
  assert.equal(result.sourceTokens,result.components.reduce((n,c)=>n+c.tokens,0))
  assert.deepEqual(result.unreachable,['Unused'])
  assert.deepEqual(result.duplicates,[['Counter','Unused']])
  assert.equal(report(data,'Preview').sourceTokens,tokens(data.sources.get('Preview')))
  assert.throws(()=>report(data,'MissingName'))
})

test('MCP uses its own cache, reads one local skill and rejects extra arguments',t=>{
  const dir = temp(t)
  run(dir,['create','site','--no-install'])
  const site = join(dir,'site')
  writeFileSync(join(site,'.ai','skills','design.md'),'Local guide')
  const calls = [['wv_check'],['wv_check'],['wv_skill',{name:'design'}],['wv_skill',{name:'../x'}],
    ['wv_task',{task:'Fix Preview form',budget:100}],['wv_impact',{name:'Readout'}],
    ['wv_tokens',{name:'App'}],['wv_task',{task:'Counter',source:true}],['wv_skill']]
  const init = {jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2025-11-25'}}
  const messages = [init,...calls.map(([name,args],i)=>({jsonrpc:'2.0',id:i+1,
    method:'tools/call',params:{name,arguments:args||{}}}))]
  const result = run(site,['mcp'],messages.map(m=>JSON.stringify(m)).join('\n')+'\n')
  assert.equal(result.status,0,result.stderr)
  const replies = result.stdout.trim().split('\n').map(line=>JSON.parse(line).result)
  const read = i=>JSON.parse(replies[i].content[0].text)
  assert.ok(read(1).stats.parsed>0)
  assert.equal(read(2).stats.reused,read(1).stats.parsed)
  assert.equal(read(3).body,'Local guide')
  assert.ok(replies[4].isError && replies[8].isError)
  assert.equal(read(5).components[0].name,'Preview')
  assert.deepEqual(read(6).routes,['/'])
  assert.ok(read(7).sourceTokens>0)
  assert.deepEqual(read(9),skills)
  assert.ok(!existsSync(join(site,'.ai','cache.json')))
  assert.ok(!existsSync(join(site,'.ai','project.json')))
})

test('inspect covers the three benchmark operations without returning source',t=>{
  const dir = temp(t)
  run(dir,['create','site','--no-install'])
  const site = join(dir,'site')
  const {scripts} = JSON.parse(readFileSync(join(site,'package.json'),'utf8'))
  assert.equal(scripts.inspect,'wv inspect')
  assert.equal(scripts.batch,'wv batch')
  assert.ok(!scripts.mcp)
  const info = JSON.parse(run(site,['inspect','Preview']).stdout)
  assert.deepEqual(info.forms.project,['title','days'])
  assert.deepEqual(info.routes,['/preview'])
  assert.deepEqual(info.usedBy,['App'])
  assert.ok(info.skills.includes('forms'))
  assert.equal(info.source,undefined)
  const source = context('Preview',true).source
  assert.equal(info.sourceTokens,tokens(source))
  assert.equal(JSON.parse(run(site,['inspect','Preview','--source']).stdout).source,source)
  assert.notEqual(run(site,['inspect','../Preview']).status,0)
  assert.equal(run(site,['check','--compact']).stdout.trim(),'OK')
})

test('batch reuses a single snapshot and preserves response order', async ()=>{
  const {query} = await import('../src/queries.js')
  let loads = 0
  const results = query(['batch','map','--','inspect','Readout','--','tokens','Readout',
    '--','context','--task','Fix Preview form','--budget','100','--','impact','Readout'],
    ()=>{ loads++; return snapshot() })
  assert.equal(loads,1)
  const [map,info,counts,task,links] = results
  assert.equal(map.routes['/preview'],'Preview')
  assert.equal(info.sourceTokens,counts.sourceTokens)
  assert.equal(task.components[0].name,'Preview')
  assert.deepEqual(links.routes,['/'])
  assert.deepEqual(info.ancestors,['Counter','App'])
})

test('batch rejects non-query commands and malformed groups', async ()=>{
  const {query} = await import('../src/queries.js')
  for (const args of [[],['create','site'],['build'],['mcp'],['batch','map'],
    ['skill','design','--'],['context','Preview','--unsafe'],['skill','../x']])
    assert.throws(()=>query(['batch',...args]))
  const p = run(process.cwd(),['batch','skill','--','dev'])
  assert.equal(p.status,1)
  assert.equal(p.stdout,'')
})

test('daemon recovers from bad requests and does not mutate the project',t=>{
  const dir=temp(t)
  run(dir,['create','site','--no-install'])
  const site=join(dir,'site')
  const input=['[','["map"]','["create","oops"]','["inspect","Preview"]',
    '["batch","context","Readout","--","impact","Readout"]','["check"]'].join('\n')+'\n'
  const result=run(site,['daemon'],input)
  assert.equal(result.status,0,result.stderr)
  const lines=result.stdout.trim().split('\n').map(s=>JSON.parse(s))
  assert.equal(lines.length,6)
  assert.match(lines[0].error,/Invalid JSON request/)
  assert.ok(lines[1].result.components.includes('Preview'))
  assert.ok(lines[2].error && lines[5].error)
  assert.equal(lines[3].result.name,'Preview')
  assert.deepEqual(lines[4].result[1].routes,['/'])
  assert.ok(!existsSync(join(site,'oops')))
  assert.ok(!existsSync(join(site,'.ai','cache.json')))
})
