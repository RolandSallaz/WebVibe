import test from 'node:test'
import assert from 'node:assert/strict'
import {readdirSync,mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {analyzeGo,analyzeJS} from '../src/ast.js'
import {brief} from '../src/intelligence.js'
import {tokens} from '../src/analysis.js'
import {containerArgs} from '../src/autonomy.js'
import {seal,unseal} from '../src/storage.js'
import {checkSequence} from '../src/deploy.js'

const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url))
function fixture(t,kind='--blank'){
  const root=mkdtempSync(join(tmpdir(),'wv-auto-'))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const cwd=join(root,'site')
  const env={...process.env,WV_STATE:join(root,'state'),WV_VAULT:join(root,'vault'),WV_VAULT_KEY:join(root,'keys','vault.key'),WV_DATA:join(root,'data')}
  const start=spawnSync(process.execPath,[cli,'create','site',kind,'--no-install'],{cwd:root,env})
  assert.equal(start.status,0)
  function run(args,input,ok=true){
    const r=spawnSync(process.execPath,[cli,...args],{cwd,env,encoding:'utf8',input,windowsHide:true,timeout:60000})
    assert.equal(r.status===0,ok,r.stdout+r.stderr)
    return JSON.parse(r.stdout)
  }
  return {cwd,env,run}
}

test('signed release floor rejects older and replayed candidates',()=>{
  for(const n of [1,2,3])assert.throws(()=>checkSequence(n,3))
  checkSequence(4,3)
  checkSequence(3,3,true)
  assert.throws(()=>checkSequence(2,3,true))
  assert.throws(()=>checkSequence(4,'0'))
})
test('syntax trees see multiline calls without reporting strings or comments',()=>{
  const js=analyzeJS('// eval(text)\nconst msg="node.innerHTML = input";\nnode["innerHTML"]\n= value;\nwindow["eval"]\n(input)')
  assert.deepEqual(js.Issues.map(x=>x.Rule),[2,1])
  const go=analyzeGo({x:'package main\nimport run "os/exec"\nfunc demo(){db.Query(\n "SELECT "+input,\n)}'})
  assert.deepEqual(go.x.Issues.map(x=>x.Rule),[3,5])
  assert.equal(go.x.Symbols[0].Name,'demo')
})
test('container rejects tags and never enables host networking or credentials',()=>{
  assert.throws(()=>containerArgs('/tmp/site','builder:latest'))
  const args=containerArgs('/tmp/site','builder@sha256:'+'a'.repeat(64))
  for(const key of ['--read-only','--network=none','--cap-drop=ALL','--pull=never','--user=10001:10001'])assert.ok(args.includes(key))
  assert.ok(!args.join(' ').includes('WV_SIGNING_KEY'))
})
test('authenticated records reject changes and cross-purpose substitution',()=>{
  const key=randomBytes(32),b=seal(Buffer.from('fixture'),key,'vault:x')
  assert.throws(()=>unseal(b,key,'vault:y'))
  b[12]^=1
  assert.throws(()=>unseal(b,key,'vault:x'))
})
test('vault never echoes secrets and backups restore into new directories only',async t=>{
  const {run,env,cwd}=fixture(t)
  run(['vault','init'])
  const msg='example-secret-fixture'
  assert.deepEqual(run(['vault','put','hook'],msg),{ok:true,ref:'vault:hook'})
  assert.deepEqual(run(['vault','list']).refs,['vault:hook'])
  assert.ok(!readFileSync(join(env.WV_VAULT,'hook.secret')).includes(msg))
  run(['vault','put','hook'],msg,false)
  run(['vault','rotate','missing'],msg,false)
  assert.equal(run(['vault','rotate','hook'],'new').ref,'vault:hook')
  mkdirSync(env.WV_DATA)
  const db=new DatabaseSync(join(env.WV_DATA,'app.sqlite'))
  db.exec("CREATE TABLE t(value TEXT);INSERT INTO t VALUES('x')")
  const {id}=run(['backup','create'])
  db.close()
  assert.ok(run(['backup','verify',id]).verified)
  assert.deepEqual(run(['backup','drill']),{ok:true,checked:1,failed:[]})
  run(['backup','restore',id,cwd],undefined,false)
  const dest=join(env.WV_DATA,'new')
  run(['backup','restore',id,dest])
  const copy=new DatabaseSync(join(dest,'app.sqlite'),{readOnly:true})
  assert.equal(copy.prepare('SELECT value FROM t').get().value,'x')
  copy.close()
  const f=join(env.WV_VAULT,id+'.wvdb'),b=readFileSync(f)
  b[14]^=1;writeFileSync(f,b)
  run(['backup','verify',id],undefined,false)
  assert.deepEqual(run(['backup','drill'],undefined,false).failed,[id])
})
test('token ceilings and unchanged delta',t=>{
  assert.ok(tokens(readFileSync('AGENTS.md','utf8'))<=300)
  assert.ok(tokens(brief({ok:true,issues:[],pages:Array(18),scenarios:Array(4)}))<=35)
  assert.ok(tokens(brief({ok:true,issues:[]}))<=10)
  const {run,cwd}=fixture(t)
  run(['context','--delta'])
  assert.ok(tokens(run(['context','--delta']))<=10)
  writeFileSync(join(cwd,'example/App.wv'),'h1 | Test')
  assert.deepEqual(run(['context','--delta']).changed,['example/App.wv'])
  assert.equal(run(['tokens','--budget','1'],'one two three',false).used,3)
  assert.ok(tokens(run(['context','--task','формы','--budget','80']))<=80)
})
test('policy cannot disable isolation or allow writes outside frontend',t=>{
  const {run,cwd}=fixture(t)
  run(['auto','edit','--apply'],'{"../file":"text"}',false)
  writeFileSync(join(cwd,'webvibe.json'),'{"agent":{"sandbox":false}}')
  run(['doctor'],undefined,false)
  assert.ok(!existsSync(join(cwd,'file')))
})
test('failed proposal stays staged, second passes, restore checks concurrent edits',t=>{
  const {run,cwd}=fixture(t)
  const file=join(cwd,'example/App.wv'),before=readFileSync(file,'utf8')
  const edits=[{'example/App.wv':'script | invalid'},{'example/App.wv':before.replace('Новый сайт','Пример')}]
  const {id,attempts}=run(['auto','rename','--apply'],JSON.stringify(edits))
  assert.equal(attempts,2)
  assert.deepEqual(run(['diff',id]).changed,['example/App.wv'])
  writeFileSync(file,'h1 | User')
  run(['restore',id],undefined,false)
  assert.equal(readFileSync(file,'utf8'),'h1 | User')
  writeFileSync(file,edits[1]['example/App.wv'])
  run(['restore',id])
  assert.equal(readFileSync(file,'utf8'),before)
  assert.ok(run(['trail']).count>=5)
})

test('interactive JSONL retries stop at policy limit and leave files intact',t=>{
  const {cwd,env}=fixture(t)
  const file=join(cwd,'example/App.wv'),old=readFileSync(file,'utf8')
  writeFileSync(join(cwd,'webvibe.json'),'{"agent":{"maxRetries":1}}')
  const input=JSON.stringify({'example/App.wv':'eval(1)'})+'\n'
  const r=spawnSync(process.execPath,[cli,'auto','Try','--session'],{cwd,env,input:input.repeat(3),windowsHide:true,encoding:'utf8'})
  assert.equal(r.status,1)
  const rows=r.stdout.trim().split('\n').map(x=>JSON.parse(x))
  assert.equal(rows[0].next,'edit')
  assert.equal(rows[1].next,'retry')
  assert.equal(rows[2].attempts,2)
  assert.equal(readFileSync(file,'utf8'),old)
})
test('dependency approval is external and invalidated by a changed lock',t=>{
  const {cwd,run,env}=fixture(t)
  const pkg={dependencies:{demo:'1.0.0'}}
  writeFileSync(join(cwd,'package.json'),JSON.stringify(pkg))
  const dep={version:'1.0.0',hasInstallScript:true,integrity:'sha512-'+Buffer.alloc(64).toString('base64'),resolved:'https://registry.npmjs.org/demo/-/demo-1.tgz'}
  const lock={lockfileVersion:3,packages:{'':pkg,'node_modules/demo':dep}}
  const save=()=>writeFileSync(join(cwd,'package-lock.json'),JSON.stringify(lock))
  save()
  const args=['security','firewall']
  env.WV_DEPENDENCY_PIN=''
  const report=run(args,undefined,false)
  assert.deepEqual(report.scripts,['node_modules/demo'])
  env.WV_DEPENDENCY_PIN=report.pin
  assert.ok(run(args).ok)
  dep.resolved='https://unknown.invalid/demo'
  save()
  assert.equal(run(args,undefined,false).issues.length,2)
})
test('a modified agent journal is rejected',t=>{
  const {run,env}=fixture(t)
  run(['checkpoint'])
  const {head}=run(['trail'])
  assert.equal(head.length,64)
  const log=join(env.WV_STATE,readdirSync(env.WV_STATE)[0],'trail.jsonl')
  writeFileSync(log,readFileSync(log,'utf8').replace('checkpoint','different'))
  assert.match(run(['trail'],undefined,false).error,/Broken audit/)
})

import {checkedArtifact} from '../src/ship.js'
import {hash} from '../src/agent-state.js'
import {replaceOnce,summarize} from '../src/core.js'
test('ship rejects different bytes and partial verification',()=>{
 const report={ok:true,pages:[{}],issues:[],artifact:Buffer.from('abc').toString('base64'),verifiedSHA256:hash('abc')}
 assert.equal(checkedArtifact(JSON.stringify(report)).toString(),'abc')
 for(const override of [{partial:true},{artifact:'AAAA'},{issues:[{}]},{ok:false}]){
   assert.throws(()=>checkedArtifact(JSON.stringify({...report,...override})))
 }
})
test('patch requires unique text, allowed path and current base',()=>{
 const file='example/App.wv', files={[file]:'aab'}, patch={file,base:hash('aab').slice(0,12),from:'b',to:'$&'}
 assert.equal(replaceOnce(files,patch)[file],'aa$&')
 for(const override of [{file:'../App.wv'},{base:'a'.repeat(12)},{from:'a'}])assert.throws(()=>replaceOnce(files,{...patch,...override}))
 assert.equal(summarize([{code:1},{code:1}])[0].count,2)
})
test('semantic edit, rollback and design tokens',t=>{
 const {run,cwd}=fixture(t)
 const f=join(cwd,'example/App.wv')
 writeFileSync(f,'main\n  button.reset | Reset\n')
 const {id}=run(['patch','App','text','reset','Clear'])
 assert.match(readFileSync(f,'utf8'),/Clear/)
 run(['rollback',id])
 assert.match(readFileSync(f,'utf8'),/Reset/)
 run(['design','fix','accent','#164e63'])
 assert.equal(JSON.parse(readFileSync(join(cwd,'example/theme.json'))).accent,'#164e63')
 run(['context','--delta','--semantic'])
 assert.deepEqual(run(['context','--delta','--semantic']),{})
 assert.ok(run(['tokens','--profile']).total>0)
})
test('autopilot checkpoints, waits for a patch and rejects concurrent changes',t=>{
 const {run,cwd}=fixture(t)
 assert.equal(run(['autopilot','Change heading','--budget','1']).phase,'budget')
 assert.equal(run(['resume','--budget','3000']).phase,'waiting')
 assert.equal(run(['tasks']).tasks.length,1)
 const p=run(['progress','--file','example/App.wv'])
 assert.equal(p.base,hash(p.source).slice(0,12))
 writeFileSync(join(cwd,p.file),p.source+'\n')
 run(['resume','--patch'],JSON.stringify({...p,from:'Новый сайт',to:'Title'}),false)
})
test('app DSL produces additive migrations and permissions, rejects unknown grants',t=>{
 const {run,cwd}=fixture(t,'--go')
 const f=join(cwd,'app.wv')
 writeFileSync(f,'model Product\n  price money\n  status enum(new,done)\nrole editor\n  manage Product\npage / Edit editor Product\nauth email passkey\n')
 assert.equal(run(['generate','app']).version,2)
 const read=()=>JSON.parse(readFileSync(join(cwd,'backend/access.json')))
 assert.equal(read().roles.editor.product,'manage')
 assert.equal(read().rules.product.price.min,0)
 assert.equal(read().passkeys,true)
 assert.deepEqual(run(['generate','app']).changed,[])
 assert.equal(run(['patch','Product','add','stock:int']).version,3)
 assert.match(run(['symbol','client.api','--contract']).contract,/function api/)
 writeFileSync(f,'role viewer\n  read Missing\n')
 run(['generate','app'],undefined,false)
})


test('autopilot verifies a queue before writing and resumes idempotently',t=>{
  const {run,cwd}=fixture(t)
  const path=join(cwd,'example/Accordion.wv')
  const q=run(['autopilot','Добавь Accordion;Update title'])
  assert.equal(q.phase,'waiting')
  assert.equal(q.step,1)
  assert.ok(!existsSync(path))
  const {file,base}=run(['progress','--file','example/App.wv'])
  const r=run(['resume','--patch'],JSON.stringify({file,base,from:'Новый сайт',to:'Справка'}))
  assert.equal(r.phase,'done')
  assert.ok(existsSync(path))
  assert.equal(run(['resume']).phase,'done')
  run(['rollback',q.id])
  assert.ok(!existsSync(path))
})
