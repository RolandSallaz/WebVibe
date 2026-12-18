import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {scan,dependencies} from '../src/security.js'
import {keygen,attest,authenticate,serverEnv} from '../src/deploy.js'
import {tokens} from '../src/analysis.js'

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'wv-sentinel-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const name of ['backend','example'])mkdirSync(join(dir,name))
  return dir
}

test('short diagnostics block unsafe builds without exposing literals',t=>{
  const dir=fixture(t)
  writeFileSync(join(dir,'example/client.js'),[
    'eval(input)','node.innerHTML = text','spawn(path)','const secret="sensitive-value"',
    'fetch("https://example.org")','atob(input)'
  ].join('\n'))
  writeFileSync(join(dir,'backend/x.go'),'package main\nfunc x(){ db.Query("SELECT id FROM t WHERE id="+raw); http.HandleFunc("/api/admin", handler) }')
  writeFileSync(join(dir,'backend/security.json'),'{"mode":"strict","network":"open"}')
  const report=scan(dir)
  assert.equal(report.ok,false)
  assert.deepEqual(report.issues.map(i=>i.code).sort(),[1,2,3,4,5,6,7,8,10].map(n=>'WV-G'+n).sort())
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('../src/cli.js',import.meta.url)),'build'],{cwd:dir,encoding:'utf8'})
  assert.equal(result.status,1)
  assert.deepEqual(JSON.parse(result.stdout),report)
  assert.ok(!result.stdout.includes('sensitive-value'))
})

test('signed manifest binds profile, artifact, policy and module locks',t=>{
  const old=process.cwd(),env=process.env
  t.after(()=>{process.chdir(old);process.env=env})
  const dir=fixture(t)
  process.env={...env,WV_SIGNING_KEY:join(dir,'sign.key')}
  process.chdir(join(dir,'example'))
  mkdirSync('backend')
  for(const name of ['security.json','go.mod','go.sum'])writeFileSync('backend/'+name,'fixture')
  process.env.WV_VERIFY_KEY=keygen().WV_VERIFY_KEY
  assert.throws(keygen)
  const proof=attest(Buffer.from('release'),'site')
  const {digest}=JSON.parse(proof.manifest)
  authenticate(digest,proof,'site')
  assert.throws(()=>authenticate(digest,proof,'other'))
  assert.throws(()=>authenticate('changed',proof,'site'))
  assert.throws(()=>authenticate(digest,{...proof,manifest:proof.manifest+' '},'site'))
  assert.equal(serverEnv().WV_SIGNING_KEY,undefined)
  delete process.env.WV_VERIFY_KEY
  assert.throws(()=>authenticate(digest,proof,'site'))
})

test('missing lock fails and compact output stays bounded',t=>{
  assert.equal(dependencies(fixture(t)).ok,false)
  assert.ok(tokens(scan('fullstack'))<=20)
  assert.ok(tokens(readFileSync('AGENTS.md','utf8'))<600)
})
