import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {migration,generate} from '../src/crud.js'
import {suggest} from '../src/skills.js'

function folder(t) {
  const root=mkdtempSync(join(tmpdir(),'wv-sqlite-'))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  return root
}
test('CRUD permits only declared typed columns and safe identifiers',()=>{
  for (const key of ['owner_id','id','rowid','__proto__','x y','a"','constructor','a;','auth'])
    assert.throws(()=>migration({items:{[key]:'text'}}))
  for (const type of ['TEXT','real','constructor',null,[]])
    assert.throws(()=>migration({items:{price:type}}))
})
test('additive migrations are deterministic and reject incompatible changes',t=>{
  const dir=folder(t)
  const write=data=>writeFileSync(join(dir,'schema.json'),JSON.stringify(data))
  write({lists:{title:'text'}})
  assert.equal(generate(dir).version,1)
  write({lists:{done:'boolean',title:'text'},notes:{body:'text'}})
  assert.equal(generate(dir).version,2)
  write({notes:{body:'text'},lists:{title:'text',done:'boolean'}})
  assert.equal(generate(dir).version,2)
  assert.match(readFileSync(join(dir,'migrations/0002.json'),'utf8'),/ALTER TABLE/)
  write({lists:{title:'integer'}})
  assert.throws(()=>generate(dir),/destructive/)
  writeFileSync(join(dir,'migrations/0002.json'),'{}')
  assert.throws(()=>generate(dir))
})
test('Go scaffold includes source, immutable initial migration, CLI scripts and agent guides',t=>{
  const cwd=folder(t)
  const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url))
  function run(dir,...args){
    const r=spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:'utf8'})
    assert.equal(r.status,0,r.stderr+r.stdout)
    return r.stdout
  }
  run(cwd,'create','demo','--go','--no-install')
  const site=join(cwd,'demo')
  for(const path of ['backend/production.go','backend/production_test.go','backend/commands.go','backend/go.sum','backend/migrations/0001.json','example/client.js'])
    assert.ok(existsSync(join(site,path)))
  const pkg=JSON.parse(readFileSync(join(site,'package.json')))
  assert.equal(pkg.scripts.deploy,'wv deploy')
  assert.equal(pkg.scripts.security,'wv security')
  assert.ok(existsSync(join(site,'backend/sandbox_linux.go')))
  assert.equal(pkg.scripts.verify,'wv fullstack --verify')
  assert.equal(JSON.parse(run(site,'schema')).projects.days,'integer')
  assert.ok(run(site,'skill','sandbox').includes('Landlock'))
  assert.ok(suggest('sandbox').includes('security'))
  assert.equal(JSON.parse(run(site,'crud')).version,1)
  for(const name of ['auth','database','fullstack','deploy','ssh']){
    assert.ok(suggest('Go SQLite авторизация деплой SSH').includes(name))
    assert.ok(run(site,'skill',name).length>100)
  }
})
