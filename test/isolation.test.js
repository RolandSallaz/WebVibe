import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {readFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fingerprint,intact,launchSpec,readLimits} from '../src/deploy.js'

test('release integrity covers code and launch parameters',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wv-hash-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const bin=join(dir,process.platform==='win32'?'webvibe.exe':'webvibe')
  const cfg=join(dir,'runtime.json')
  writeFileSync(bin,'original')
  writeFileSync(cfg,'{}')
  const expected=fingerprint(dir)
  assert.ok(intact(dir,expected))
  assert.equal(intact(dir,undefined),false)
  writeFileSync(bin,'changed')
  assert.equal(intact(dir,expected),false)
  writeFileSync(bin,'original')
  writeFileSync(cfg,'{"changed":true}')
  assert.equal(intact(dir,expected),false)
})

test('limits require finite, positive cgroup quotas',()=>{
  assert.deepEqual(readLimits('100000 100000','536870912'),{cpu:true,ram:true})
  for(const [cpu,ram] of [['max 100000','max'],['200000 100000','536870913'],['0 0','-1'],['','']])
    assert.deepEqual(readLimits(cpu,ram),{cpu:false,ram:false})
})

test('Linux defaults to a bounded user scope without SSH credentials',()=>{
  const opts=launchSpec('/tmp/app',['serve'],{WV_DATA:'/tmp/db'},'linux',{SSH_AUTH_SOCK:'secret'})
  assert.equal(opts.file,'/usr/bin/systemd-run')
  for(const arg of ['--scope','--user','--property=CPUQuota=100%','--property=MemoryMax=512M','--property=TasksMax=128','-i'])
    assert.ok(opts.args.includes(arg))
  assert.ok(!JSON.stringify(opts).includes('secret'))
  assert.throws(()=>launchSpec('x',[],{},'linux',{WV_CGROUP:'off'}))
  assert.equal(launchSpec('x',[],{},'linux',{WV_CGROUP:'inherit'}).file,'x')
})

test('project security audit detects changed backend without overwriting it',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wv-check-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url))
  function run(cwd,...args){return spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8'})}
  assert.equal(run(dir,'create','demo','--go','--no-install').status,0)
  const site=join(dir,'demo')
  const file=join(site,'backend/sandbox_linux.go')
  writeFileSync(file,'// local edit')
  const result=run(site,'security','--json')
  assert.equal(result.status,1)
  assert.ok(JSON.parse(result.stdout).issues.includes('Review backend/sandbox_linux.go'))
  assert.equal(readFileSync(file,'utf8'),'// local edit')
})
