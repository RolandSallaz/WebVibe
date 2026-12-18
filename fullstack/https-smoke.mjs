// Integration test, run from fullstack/. Never touches a real deployment.
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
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
const env={...process.env,WV_DATA:join(dir,'db'),WV_BIND:'127.0.0.1',WV_ORIGIN:'https://localhost:'+port,
  WV_TLS_CERT:join(dir,'test.pem'),WV_TLS_CA:join(dir,'test.pem'),WV_TLS_KEY:join(dir,'test.key'),WV_REGISTRATION:'closed'}
const user=JSON.stringify({name:'fixture',password:randomUUID()})
function cli(args,input,overrides={},success=true){
  const result=spawnSync(process.execPath,['../src/cli.js',...args],{env:{...env,...overrides},encoding:'utf8',input,windowsHide:true,timeout:120000})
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
  cli(['users','create'],user)
  cli(['deploy','--check'],undefined,{WV_ORIGIN:'https://wrong.example:'+port},false)
  assert.ok(cli(['deploy','--check']).checked)
  const first=cli(['deploy'])
  assert.ok(first.running)
  try{
    assert.equal((await post('register')).statusCode,403)
    const local=spawnSync(firstExe(first),[],{env:{...env,WV_TLS_CERT:'',WV_TLS_KEY:'',WV_ORIGIN:''},timeout:3000,windowsHide:true})
    assert.equal(local.status,1)
    assert.match(local.stderr.toString(),/requires HTTPS/)
    const login=await post('login')
    assert.equal(login.statusCode,200)
    assert.match(login.headers['set-cookie'][0],/^__Host-wv_session=.*Secure/)
    assert.ok(login.headers['strict-transport-security'])
    cli(['deploy'],undefined,{WV_TLS_KEY:join(dir,'missing')},false)
    assert.equal(cli(['status']).id,first.id)
    const second=cli(['deploy'])
    assert.notEqual(first.id,second.id)
    assert.equal((await post('login')).statusCode,200)
    assert.equal(readdirSync(join(env.WV_DATA,'backups')).length,2)
  } finally {cli(['stop'])}
  assert.equal(cli(['status']).running,false)
  console.log('HTTPS login, closed registration, failed preflight, redeploy, snapshots and stop OK')
  rmSync(dir,{recursive:true,force:true,maxRetries:3})
} catch(error){console.error('Test directory:',dir);throw error}
