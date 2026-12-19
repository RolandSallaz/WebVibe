// Integration test, run from fullstack/. Never touches a real deployment.
import {spawnSync} from 'node:child_process'
import {cpSync,writeFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {request} from 'node:https'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'

const dir=mkdtempSync(join(tmpdir(),'wv-https-'))
const portProbe=createServer().listen(0,'127.0.0.1')
await once(portProbe,'listening')
const {port}=portProbe.address()
await new Promise(resolve=>portProbe.close(resolve))
const env={...process.env,WV_DATA:join(dir,'db'),WV_ACME_EMAIL:'',WV_ACME_AGREE:'',WV_LISTEN_PORT:'',WV_BIND:'127.0.0.1',WV_ORIGIN:'https://localhost:'+port,
  WV_TLS_CERT:join(dir,'test.pem'),WV_TLS_CA:join(dir,'test.pem'),WV_TLS_KEY:join(dir,'test.key'),WV_REGISTRATION:'closed'}
const user=JSON.stringify({name:'fixture',password:randomUUID()})
function cli(args,input,overrides={},success=true,cwd=process.cwd()){
  const result=spawnSync(process.execPath,[resolve('../src/cli.js'),...args],{cwd,env:{...env,...overrides},encoding:'utf8',input,windowsHide:true,timeout:120000})
  if (result.error) throw result.error
  assert.equal(result.status===0,success,result.stdout+result.stderr+' '+dir)
  return JSON.parse(result.stdout)
}
function firstExe(release){
  return join(env.WV_DATA,'releases',release.id,process.platform==='win32'?'webvibe.exe':'webvibe')
}
function post(path){
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',servername:'localhost',port,method:'POST',path:'/api/auth/'+path,agent:false,
      ca:readFileSync(env.WV_TLS_CA),headers:{Host:'localhost:'+port,Origin:env.WV_ORIGIN,'Content-Type':'application/json','X-WebVibe':'1'}},res=>{
      assert.equal(res.socket.getProtocol(),'TLSv1.3')
      res.resume();resolve(res)
    })
    req.on('error',reject)
    req.end(user)
  })
}
try{
  const gen=spawnSync('go',['run','testcert/main.go',dir],{windowsHide:true})
  assert.equal(gen.status,0,gen.stderr.toString())
  env.WV_DEPENDENCY_PIN=cli(['security','firewall'],undefined,{WV_DEPENDENCY_PIN:''},false).pin
  assert.match(env.WV_DEPENDENCY_PIN,/^[a-f0-9]{64}$/)
  env.WV_SIGNING_KEY=join(dir,'test-sign.key')
  env.WV_VERIFY_KEY=cli(['security','keygen']).WV_VERIFY_KEY
  cli(['users','create'],user)
  cli(['deploy','--check'],undefined,{WV_ORIGIN:'https://wrong.example:'+port},false)
  assert.ok(cli(['deploy','--check']).checked)
  const first=cli(['deploy'],undefined,{WV_RELEASE_SEQ:'100'})
  assert.ok(first.running)
  try{
    cli(['security','lockdown'])
    assert.equal((await post('login')).statusCode,503)
    cli(['security','unlock'])
    cli(['security','block','auth'])
    assert.equal((await post('login')).statusCode,403)
    cli(['security','unblock','auth'])
    const replay=cli(['deploy'],undefined,{WV_RELEASE_SEQ:'100'},false)
    assert.match(replay.error,/replay/)
    assert.equal((await post('register')).statusCode,403)
    const local=spawnSync(firstExe(first),[],{env:{...env,WV_TLS_CERT:'',WV_TLS_KEY:'',WV_ORIGIN:''},timeout:3000,windowsHide:true})
    assert.equal(local.status,1)
    assert.match(local.stderr.toString(),/requires HTTPS/)
    const login=await post('login')
    assert.equal(login.statusCode,200)
    assert.match(login.headers['set-cookie'][0],/^__Host-wv_session=.*Secure/)
    assert.ok(login.headers['strict-transport-security'])
    cli(['deploy'],undefined,{WV_TLS_KEY:join(dir,'missing')},false)
    const current=cli(['status'])
    assert.equal(current.id,first.id)
    assert.equal(current.tls.mode,'pem')
    const audit=cli(['security','--live'],undefined,{},process.platform==='linux')
    assert.equal(audit.security.checks.integrity,true)
    assert.equal(audit.security.checks.linux,process.platform==='linux')
    assert.ok(cli(['security','monitor']).ok)
    assert.ok(cli(['security','integrity']).ok)
    assert.ok(cli(['security','logs']).events.length)
    const runtime=join(env.WV_DATA,'releases',first.id,'runtime.json')
    const baseline=readFileSync(runtime)
    writeFileSync(runtime,'{}')
    assert.equal(cli(['status'],undefined,{},false).security.checks.integrity,false)
    writeFileSync(runtime,baseline)
    assert.ok(Date.parse(current.tls.expires)>Date.now())
    const second=cli(['deploy'])
    assert.notEqual(first.id,second.id)
    assert.equal((await post('login')).statusCode,200)
    assert.equal(readdirSync(join(env.WV_DATA,'backups')).length,2)
    // Simulate a failure after the new schema has been committed.
    const site=join(dir,'fault')
    mkdirSync(site)
    for(const name of ['backend','example']) cpSync(name,join(site,name),{recursive:true})
    for(const name of ['package.json','package-lock.json'])cpSync('../'+name,join(site,name))
    const schema=join(site,'backend/schema.json')
    writeFileSync(schema,JSON.stringify({...JSON.parse(readFileSync(schema)),jobs:{name:'text'}}))
    const source=join(site,'backend/production.go')
    writeFileSync(source,readFileSync(source,'utf8').replace('a.secure = true',
      'if os.Getenv("WV_STAGE")=="1" {return errors.New("simulated startup failure")}; a.secure=true'))
    const rollback=cli(['deploy'],undefined,{},false,site)
    assert.ok(rollback.rolledBack,JSON.stringify(rollback))
    assert.equal(cli(['status']).id,second.id)
    assert.equal(cli(['db','status']).applied,1)
    assert.ok(cli(['security','quarantine']).isolated)
    assert.ok(cli(['status'],undefined,{},false).isolated)
    const trusted=firstExe(second).replace(/webvibe(\.exe)?$/,'trusted-webvibe$1')
    const bytes=readFileSync(trusted)
    writeFileSync(trusted,'corrupt')
    cli(['security','recover'],undefined,{},false)
    writeFileSync(trusted,bytes)
    const recovered=cli(['security','recover'])
    assert.ok(recovered.running)
    if(process.platform==='linux'){
      const file=firstExe(recovered)
      const runtime=join(env.WV_DATA,'releases',recovered.id,'runtime.json')
      writeFileSync(runtime,'{}')
      await new Promise(resolve=>setTimeout(resolve,4000))
      assert.ok(cli(['security','monitor']).signals.includes('config'))
      const {renameSync}=await import('node:fs')
      renameSync(file,file+'.changed')
      await new Promise(resolve=>setTimeout(resolve,5000))
      assert.ok(cli(['security','monitor'],undefined,{},false).isolated)
      assert.ok(cli(['security','recover']).running)
    }
    assert.equal((await post('login')).statusCode,200)
  } finally {cli(['stop'])}
  assert.equal(cli(['status']).running,false)
  console.log('HTTPS login, closed registration, failed preflight, redeploy, snapshots, migration rollback and stop OK')
  rmSync(dir,{recursive:true,force:true,maxRetries:3})
} catch(error){console.error('Test directory:',dir);throw error}
