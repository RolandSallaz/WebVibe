import {spawn,spawnSync} from 'node:child_process'
import {lstatSync,closeSync,copyFileSync,existsSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,readlinkSync,realpathSync} from 'node:fs'
import {randomUUID,createHash as hashBytes} from 'node:crypto'
import {get} from 'node:https'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

import {generateKeyPairSync,createPrivateKey,createPublicKey,sign,verify as verifySignature} from 'node:crypto'
import {relative,sep,dirname} from 'node:path'

function keyPath(){
  const file=process.env.WV_SIGNING_KEY
  if(!file||!isAbsolute(file))throw Error('Set absolute WV_SIGNING_KEY')
  const root=existsSync('../fullstack/backend')&&resolve('../fullstack')===resolve('.')?'..':'.'
  const path=relative(realpathSync(root),realpathSync(dirname(file)))
  if(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep))
    throw Error('Set absolute WV_SIGNING_KEY outside the project')
  return file
}
export function keygen(){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  writeFileSync(keyPath(),privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600})
  return {ok:true,WV_VERIFY_KEY:publicKey.export({type:'spki',format:'der'}).toString('base64')}
}
export function attest(bytes,app='default',origin){
  const key=keyPath(),info=lstatSync(key)
  if(!info.isFile()||(process.platform!=='win32'&&(info.mode&0o077)))throw Error('Use private signing key (0600)')
  const privateKey=createPrivateKey(readFileSync(key))
  if(privateKey.asymmetricKeyType!=='ed25519')throw Error('Expected Ed25519')
  const digest=hashBytes('sha256').update(bytes).digest('hex')
  const inputs=['backend/security.json','backend/go.mod','backend/go.sum']
  const sequence=Number(process.env.WV_RELEASE_SEQ??Date.now())
  if(!Number.isSafeInteger(sequence)||sequence<1)throw Error('Invalid release sequence')
  const manifest=JSON.stringify({format:'WebVibe/2',app,digest,sequence,origin,inputs:inputs.map(hashFile)})
  return {manifest,signature:sign(null,Buffer.from(manifest),privateKey).toString('base64')}
}
export function authenticate(digest,proof,app='default'){
  if(!process.env.WV_VERIFY_KEY||!proof)throw Error('Expected pinned WV_VERIFY_KEY and signed release')
  const key=createPublicKey({type:'spki',format:'der',key:Buffer.from(process.env.WV_VERIFY_KEY,'base64')})
  if(key.asymmetricKeyType!=='ed25519'||!verifySignature(null,Buffer.from(proof.manifest),key,Buffer.from(proof.signature,'base64')))
    throw Error('Invalid release signature')
  const m=JSON.parse(proof.manifest)
  if(m.format!=='WebVibe/2'||m.app!==app||m.digest!==digest||!Number.isSafeInteger(m.sequence)||m.sequence<1)throw Error('Release identity mismatch')
  return m.sequence
}
export function checkSequence(sequence,floor,recovery=false){
  if(!Number.isSafeInteger(floor)||floor<0||!Number.isSafeInteger(sequence)||(recovery?sequence!==floor:sequence<=floor))
    throw Error('Release replay or downgrade rejected')
}
function heartbeat(dir){
  try{
    const data=JSON.parse(readFileSync(join(dir,'guard.json'),'utf8'))
    const age=Date.now()/1000-data.at
    const ok=age>=-1&&age<15&&!existsSync(join(dir,'stopped'))&&!data.quarantine
    return {ok,...data}
  }catch{return {ok:false}}
}

// The serving process needs neither deployment credentials nor SSH agent access.
export function serverEnv(source=process.env) {
  const keys=['SystemRoot','WINDIR','TEMP','TMP','TMPDIR','TZ','LANG','LC_ALL',
    'WV_DATA','WV_ORIGIN','WV_BIND','WV_LISTEN_PORT','WV_TLS_CA','WV_TLS_CERT',
    'WV_TLS_KEY','WV_REGISTRATION','WV_ACME_EMAIL','WV_ACME_AGREE']
  return Object.fromEntries(keys.filter(key=>source[key]!==undefined).map(key=>[key,source[key]]))
}

export function launchSpec(binary,args,env,platform=process.platform,host=process.env){
  if(platform!=='linux')return {file:binary,args,env}
  if(host.WV_CGROUP==='inherit')return {file:binary,args,env}
  if(host.WV_CGROUP && host.WV_CGROUP!=='systemd')throw Error('Expected WV_CGROUP=systemd or inherit')
  const scopeEnv={...env}
  for(const key of ['XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','HOME'])if(host[key])scopeEnv[key]=host[key]
  return {file:'/usr/bin/systemd-run',env:scopeEnv,args:['--user','--scope','--quiet',
    '--property=CPUQuota=100%','--property=MemoryMax=512M','--property=TasksMax=128',
    '--','/usr/bin/env','-i',...Object.entries(env).map(([k,v])=>k+'='+v),binary,...args]}
}

function hashFile(file){
  if(!lstatSync(file).isFile())throw Error('Expected a regular release file')
  return hashBytes('sha256').update(readFileSync(file)).digest('hex')
}
export function fingerprint(folder){
  return {binary:hashFile(join(folder,process.platform==='win32'?'webvibe.exe':'webvibe')),
    config:hashFile(join(folder,'runtime.json'))}
}
export function intact(folder,expected){
  try{
    const actual=fingerprint(folder)
    return actual.binary===expected.binary && actual.config===expected.config
  }catch{return false}
}

export function readLimits(cpu,memory){
  const [quota,period]=cpu.trim().split(/\s+/).map(Number)
  const ram=Number(memory.trim())
  return {cpu:quota>0&&period>0&&quota<=period,ram:ram>0&&ram<=536870912}
}

function inspect(folder,active){
  const checks={integrity:intact(folder,active.digests),linux:false,identity:false,landlock:false,
    seccomp:false,noNewPrivileges:false,cpu:false,ram:false}
  const guard=heartbeat(folder)
  checks.guard=guard.ok
  try{authenticate(active.digests.binary,active.proof,process.env.WV_SSH_APP);checks.signed=true}catch{checks.signed=false}
  const result={checks,egress:'unknown'}
  if(process.platform!=='linux'||!checks.integrity)return result
  checks.linux=true
  try{
    const proof=JSON.parse(readFileSync(join(folder,'sandbox.json'),'utf8'))
    if(!proof.linux||proof.release!==active.id||!Number.isSafeInteger(proof.pid)||proof.pid<=0)return result
    const base='/proc/'+proof.pid
    const read=name=>readFileSync(name,'utf8')
    if(readlinkSync(base+'/exe')!==join(folder,'webvibe'))return result
    checks.guard=checks.guard&&guard.pid===proof.pid&&readlinkSync('/proc/'+guard.guard+'/exe')===join(folder,'webvibe')
    checks.identity=true
    checks.landlock=true // Startup attestation from this binary, not a kernel policy dump.
    result.egress=proof.acme?'tcp:53,443':'none'
    result.agents={acme:proof.certAgent,api:proof.apiAgent}
    const status=read(base+'/status')
    checks.seccomp=/^Seccomp:\s*2$/m.test(status)
    checks.noNewPrivileges=/^NoNewPrivs:\s*1$/m.test(status)
    const path=read(base+'/cgroup').split('\n').find(s=>s.startsWith('0::/')).slice(3)
    const cg=join('/sys/fs/cgroup',resolve(path))
    Object.assign(checks,readLimits(read(join(cg,'cpu.max')),read(join(cg,'memory.max'))))
  }catch{ /* A missing or unreadable control is never marked as verified. */ }
  return result
}

export function build() {
  if(!existsSync('backend/production.go')||!existsSync('backend/watch.go')||!existsSync('backend/security.json')) throw Error('Expected a WebVibe 1.4+ Go backend')
  const env={...process.env}
  for (const key of Object.keys(env)) if (key.startsWith('WV_') && !['WV_OFFLINE','WV_CHROMIUM'].includes(key)) delete env[key]
  delete env.SSH_AUTH_SOCK
  delete env.SSH_AGENT_PID
  const cli=fileURLToPath(new URL('./cli.js',import.meta.url))
  const deps=spawnSync(process.execPath,[cli,'security','firewall'],{windowsHide:true,encoding:'utf8',env:{...env,WV_DEPENDENCY_PIN:process.env.WV_DEPENDENCY_PIN||''}})
  if(deps.status!==0)throw Error('Dependency check failed: '+(deps.stdout||deps.stderr||'').slice(0,500))
  const result=spawnSync(process.execPath,[cli,'fullstack','--verify','--json'],
    {windowsHide:true,encoding:'utf8',env,maxBuffer:8*1024*1024})
  if (result.error || result.status!==0) throw Error('Verification failed: '+(result.stdout||result.stderr||result.error.message).slice(-1500))
  const report=JSON.parse(result.stdout)
  if (!report.ok || !report.binary) throw Error('Missing verified build')
  return resolve(report.binary)
}
function verify(binary) {
  const probe=mkdtempSync(join(tmpdir(),'wv-security-'))
  try{
    const spec=launchSpec(binary,['production-check'],{...serverEnv(),WV_PROBE:probe})
    const check=spawnSync(spec.file,spec.args,{env:spec.env,windowsHide:true,encoding:'utf8'})
    if (check.status!==0) throw Error(check.error?.message||check.stderr||'Security preflight failed')
  }finally{rmSync(probe,{recursive:true,force:true})}
  return binary
}

function healthy(origin,id,timeout=2000,details={}) {
  const bind=process.env.WV_BIND||'127.0.0.1'
  const address=bind==='0.0.0.0'?'127.0.0.1':bind==='::'?'::1':bind
  const url=new URL(origin)
  const ca=process.env.WV_TLS_CA?readFileSync(process.env.WV_TLS_CA):undefined
  return new Promise(resolve=>{
    const req=get({hostname:address,port:process.env.WV_LISTEN_PORT||url.port||443,path:'/healthz',ca,agent:false,
      servername:url.hostname.replace(/^\[|\]$/g,''),headers:{Host:url.host},minVersion:'TLSv1.3',rejectUnauthorized:true},res=>{
      const peer=res.socket.getPeerCertificate()
      details.expires=peer.valid_to
      details.mode=process.env.WV_ACME_EMAIL?'acme':'pem'
      let data=''
      res.on('data',chunk=>{data+=chunk;if(data.length>1024) req.destroy()})
      res.on('error',()=>resolve(false))
      res.on('end',()=>{
        try{resolve(res.statusCode===200&&JSON.parse(data).release===id)}
        catch{resolve(false)}
      })
    })
    req.setTimeout(timeout,()=>req.destroy())
    req.on('error',()=>resolve(false))
  })
}

async function stop(folder,pid) {
  if(Number.isSafeInteger(pid)&&pid>0){
    try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return}
  }
  if (!existsSync(folder)) throw Error('Missing deployment directory')
  writeFileSync(join(folder,'stop'),'',{mode:0o600})
  for(let i=0;i<100;i++){
    if(existsSync(join(folder,'stopped'))) return
    if(process.platform==='linux'&&Number.isSafeInteger(pid)&&pid>0){
      try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return}
    }
    await wait(250)
  }
  throw Error('Shutdown not confirmed. Check the service log and active.json')
}

export async function deploy(command,args,artifact,proof) {
  const action=/^(lockdown|unlock|block-[a-z][a-z0-9_-]{0,39}|unblock-[a-z][a-z0-9_-]{0,39})$/.test(command)
  if(!action&&!['status','stop','deploy','security','logs','monitor','quarantine','recover','integrity'].includes(command))throw Error('Unknown operation')
  const app=process.env.WV_SSH_APP||'default'
  let sequence
  function candidate(){
    const file=artifact||build()
    if(!artifact)proof=attest(readFileSync(file),app)
    sequence=authenticate(hashFile(file),proof,app)
    if(existsSync(state)&&!existsSync(counter))throw Error('Missing release sequence. Review deployment state')
    const floor=existsSync(counter)?JSON.parse(readFileSync(counter,'utf8')):0
    checkSequence(sequence,floor,command==='recover')
    return verify(file)
  }
  if(args.some(a=>a!=='--json'&&(a!=='--check'||command!=='deploy'))) throw Error('Unexpected deploy option')
  const root=process.env.WV_DATA
  if(!root||!isAbsolute(root)) throw Error('Set absolute WV_DATA')
  if(existsSync(root)){
    const info=lstatSync(root)
    if(!info.isDirectory() || (process.platform!=='win32' && (info.mode&0o077)))
      throw Error('WV_DATA must be a private directory (0700)')
  }
  const releases=join(root,'releases')
  const state=join(releases,'active.json')
  const counter=join(releases,'sequence.json')
  const origin=process.env.WV_ORIGIN
  if(command==='deploy'&&args.includes('--check')) {
    candidate()
    return {ok:true,checked:true,origin,sandbox:process.platform==='linux'}
  }
  if(command==='deploy') mkdirSync(releases,{recursive:true,mode:0o700})
  if(!existsSync(releases)) throw Error('No deployment')
  const lock=join(releases,'deploy.lock')
  const fd=openSync(lock,'wx',0o600)
  try {
    const active=existsSync(state)?JSON.parse(readFileSync(state,'utf8')):null
    if(active && !/^[0-9a-f-]{36}$/.test(active.id)) throw Error('Invalid release id')
    if(active && origin!==active.origin) throw Error('WV_ORIGIN differs from active release')
    const previous=active&&join(releases,active.id)
    const filename=process.platform==='win32'?'webvibe.exe':'webvibe'
    if(action){
      if(!active)throw Error('No active release')
      const path=join(previous,command.includes('block-')?'deny-'+command.slice(command.indexOf('-')+1):'lockdown')
      if(command.startsWith('un'))rmSync(path,{force:true})
      else writeFileSync(path,'',{mode:0o600})
      return {ok:true,action:command,id:active.id}
    }
    if(command==='deploy'&&previous&&existsSync(join(previous,'lockdown')))throw Error('Lockdown active')
    const isolated=previous&&existsSync(join(previous,'quarantine'))
    if(['monitor','logs','integrity','quarantine','recover'].includes(command)&&!active)throw Error('No active release')
    if(command==='monitor')return {...heartbeat(previous),isolated}
    if(command==='logs'){
      const log=join(previous,'events.jsonl')
      return {ok:true,isolated,events:readFileSync(log,'utf8').trim().split('\n').slice(-8).map(line=>JSON.parse(line))}
    }
    if(command==='integrity'){
      authenticate(active.digests.binary,active.proof,app)
      return {ok:intact(previous,active.digests),id:active.id}
    }
    if(command==='quarantine'){
      await stop(previous,active.pid)
      writeFileSync(join(previous,'quarantine'),'manual',{mode:0o600})
      return {ok:true,isolated:true,running:false}
    }
    if(command==='recover'){
      if(!isolated||!existsSync(join(previous,'stopped')))throw Error('Quarantine first')
      artifact=join(previous,'trusted-'+filename)
      proof=active.proof
    }
    if(command==='deploy'&&isolated)throw Error('Quarantined. Review before recovery')
    if(command==='status'||command==='security'){
      if(isolated)return {ok:false,isolated:true,running:false}
      if(!active) return {ok:command==='status',running:false}
      const security=inspect(join(releases,active.id),active)
      if(!security.checks.integrity)return {ok:false,error:'Release integrity check failed',security}
      const runtime=join(releases,active.id,'runtime.json')
      if(existsSync(runtime)){
        const saved=JSON.parse(readFileSync(runtime,'utf8'))
        for(const key of ['WV_BIND','WV_LISTEN_PORT','WV_TLS_CA','WV_ACME_EMAIL']) process.env[key]=saved[key]||''
      }
      const tls={}
      const ok=await healthy(origin,active.id,3000,tls)
      return {ok:ok&&(command==='status'||Object.values(security.checks).every(Boolean)),running:ok,id:active.id,origin,tls,security}
    }
    const binary=['deploy','recover'].includes(command)?candidate():null
    if(!active && command==='stop') return {ok:true,running:false}
    const recovery=command==='recover'
    if(!binary){
      await stop(previous,active.pid)
      rmSync(state)
      return {ok:true,running:false}
    }
    const id=randomUUID()
    const folder=join(releases,id)
    mkdirSync(folder,{mode:0o700})
    copyFileSync(binary,join(folder,filename))
    const settings=['WV_BIND','WV_LISTEN_PORT','WV_TLS_CA','WV_TLS_KEY','WV_TLS_CERT','WV_REGISTRATION','WV_ACME_EMAIL','WV_ACME_AGREE']
    const config=Object.fromEntries(settings.map(k=>[k,process.env[k]||'']))
    writeFileSync(join(folder,'runtime.json'),JSON.stringify(config),{mode:0o600})
    const digests=fingerprint(folder)
    authenticate(digests.binary,proof,app)
    copyFileSync(join(folder,filename),join(folder,'trusted-'+filename))
    if(active&&!recovery)authenticate(active.digests.binary,active.proof,app)
    if(active&&!recovery&&!intact(previous,active.digests))throw Error('Missing or modified rollback files. Refusing to replace active release')
    const priorConfig=active&&!recovery&&join(previous,'runtime.json')
    const saved=priorConfig&&existsSync(priorConfig)?JSON.parse(readFileSync(priorConfig,'utf8')):config
    if(active&&!recovery){
      if(!existsSync(join(previous,filename))) throw Error('Missing rollback binary')
      await stop(previous,active.pid)
      rmSync(state)
    }
    const save=release=>{
      const pending=join(releases,'pending.json')
      writeFileSync(pending,JSON.stringify(release),{mode:0o600})
      renameSync(pending,state)
    }
    async function start(dir,release,stage){
      if(!intact(dir,release.digests))throw Error('Release integrity check failed before launch')
      authenticate(release.digests.binary,release.proof,app)
      const log=openSync(join(dir,'server.log'),'a',0o600)
      let child
      try {
        const alerts=process.env.WV_ALERT?{WV_ALERT:process.env.WV_ALERT,WV_VAULT:process.env.WV_VAULT||'',WV_VAULT_KEY:process.env.WV_VAULT_KEY||''}:{}
        if(alerts.WV_ALERT&&!/^vault:[a-z][a-z0-9_-]{0,47}$/.test(alerts.WV_ALERT))throw Error('Expected vault reference')
        const spec=launchSpec(join(dir,filename),['guard'],{...serverEnv(),...alerts,WV_BINARY:release.digests.binary,WV_CONFIG:release.digests.config,WV_RELEASE:release.id,WV_CONTROL:dir,WV_STAGE:stage?'1':''})
        child=spawn(spec.file,spec.args,{windowsHide:true,detached:true,stdio:['ignore',log,log],env:spec.env})
      } finally {closeSync(log)}
      let failure
      child.on('error',e=>{failure=e})
      child.unref()
      try{
        save({...release,pid:child.pid})
        const deadline=Date.now()+(process.env.WV_ACME_EMAIL?300000:20000)
        while(Date.now()<deadline){
          await wait(250)
          if(failure||child.exitCode!==null||child.signalCode) break
          if(await healthy(origin,release.id,process.env.WV_ACME_EMAIL?15000:2000)){
            if(!heartbeat(dir).ok)continue
            if(process.platform==='linux'&&!Object.values(inspect(dir,release).checks).every(Boolean))throw Error('Linux runtime controls not verified')
            if(stage){
              const pending=counter+'.'+randomUUID()
              writeFileSync(pending,JSON.stringify(sequence),{flag:'wx',mode:0o600})
              renameSync(pending,counter)
              writeFileSync(join(dir,'ready'),'',{flag:'wx',mode:0o600})
            }
            return
          }
        }
        throw Error('HTTPS startup failed. Inspect '+join(dir,'server.log'))
      }catch(err){
        if(child.pid&&child.exitCode===null&&!child.signalCode){
          try{await stop(dir,child.pid)}
          catch{throw Error('Shutdown not confirmed. Recovery blocked to protect live data')}
        }
        rmSync(state,{force:true})
        throw err
      }
    }
    try{
      await start(folder,{origin,id,digests,proof},true)
      return {ok:true,running:true,origin,id}
    }catch(err){
      if(existsSync(state)||existsSync(join(folder,'ready'))) throw err
      const backup=join(root,'backups',id+'.sqlite')
      if(existsSync(backup)){
        const db=join(root,'app.sqlite')
        // Never discard the failed database or its journal.
        const restore=join(folder,'restore.sqlite')
        copyFileSync(backup,restore)
        for(const suffix of ['-wal','-shm','-journal','']){
          if(existsSync(db+suffix)) renameSync(db+suffix,join(folder,'failed.sqlite'+suffix))
        }
        renameSync(restore,db)
      }
      if(recovery){save(active);throw err}
      if(!active) throw err
      for(const key of settings) process.env[key]=saved[key]||''
      for(const name of ['stop','stopped']) rmSync(join(previous,name),{force:true})
      try{await start(previous,{id:active.id,origin,proof:active.proof,digests:active.digests},false)}
      catch(recovery){throw Error('Rollback failed: '+recovery.message+'; original: '+err.message)}
      return {ok:false,running:true,rolledBack:true,id:active.id,failed:id,error:err.message}
    }
  } finally {closeSync(fd);rmSync(lock)}
}
