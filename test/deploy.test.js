import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'

const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url))
function reject(t,args,data){
  const dir=mkdtempSync(join(tmpdir(),'wv-invalid-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const env={...process.env,WV_DATA:data??dir,WV_TLS_KEY:'hidden-fixture-path'}
  const result=spawnSync(process.execPath,[cli,...args],{cwd:dir,env,encoding:'utf8'})
  assert.equal(result.status,1)
  assert.equal(JSON.parse(result.stdout).ok,false)
  assert.ok(!result.stdout.includes(env.WV_TLS_KEY))
  assert.ok(!existsSync(join(dir,'releases')))
}
test('deployment requires an absolute data path',t=>reject(t,['deploy'],'relative'))
test('unknown deployment options cannot trigger a rollout',t=>reject(t,['deploy','--unchecked']))
test('check mode rejects missing Go backend without touching releases',t=>reject(t,['deploy','--check']))
test('status and stop reject deployment-only flags',t=>{
  for(const command of ['status','stop'])reject(t,[command,'--check'])
})
