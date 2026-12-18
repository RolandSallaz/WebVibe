import {spawn,spawnSync} from 'node:child_process'
import {lstatSync,closeSync,copyFileSync,existsSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {get} from 'node:https'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

export function build() {
  if(!existsSync('backend/production.go')||!readFileSync('backend/production.go','utf8').includes('WV_STAGE')) throw Error('Expected a WebVibe 1.1+ Go backend')
  const env={...process.env}
  for (const key of Object.keys(env)) if (key.startsWith('WV_') && !['WV_OFFLINE','WV_CHROMIUM'].includes(key)) delete env[key]
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./cli.js',import.meta.url)),'fullstack','--verify','--json'],
    {windowsHide:true,encoding:'utf8',env,maxBuffer:8*1024*1024})
  if (result.error || result.status!==0) throw Error('Verification failed: '+(result.stdout||result.stderr||result.error.message).slice(-1500))
  const report=JSON.parse(result.stdout)
  if (!report.ok || !report.binary) throw Error('Missing verified build')
  return resolve(report.binary)
}
function verify(binary) {
  const check=spawnSync(binary,['production-check'],{windowsHide:true,encoding:'utf8'})
  if (check.status!==0) throw Error(check.stderr||'HTTPS preflight failed')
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
    await wait(250)
  }
  throw Error('Shutdown not confirmed. Check the service log and active.json')
}

export async function deploy(command,args,artifact) {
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
  const origin=process.env.WV_ORIGIN
  if(command==='deploy'&&args.includes('--check')) {
    verify(artifact||build())
    return {ok:true,checked:true,origin}
  }
  if(command==='deploy') mkdirSync(releases,{recursive:true,mode:0o700})
  if(!existsSync(releases)) throw Error('No deployment')
  const lock=join(releases,'deploy.lock')
  const fd=openSync(lock,'wx',0o600)
  try {
    const active=existsSync(state)?JSON.parse(readFileSync(state,'utf8')):null
    if(active && !/^[0-9a-f-]{36}$/.test(active.id)) throw Error('Invalid release id')
    if(active && origin!==active.origin) throw Error('WV_ORIGIN differs from active release')
    if(command==='status'){
      if(!active) return {ok:true,running:false}
      const runtime=join(releases,active.id,'runtime.json')
      if(existsSync(runtime)){
        const saved=JSON.parse(readFileSync(runtime,'utf8'))
        for(const key of ['WV_BIND','WV_LISTEN_PORT','WV_TLS_CA','WV_ACME_EMAIL']) process.env[key]=saved[key]||''
      }
      const tls={}
      const ok=await healthy(origin,active.id,3000,tls)
      return {ok,running:ok,...active,tls}
    }
    const binary=command==='deploy'?verify(artifact||build()):null
    if(!active && command==='stop') return {ok:true,running:false}
    const filename=process.platform==='win32'?'webvibe.exe':'webvibe'
    const previous=active&&join(releases,active.id)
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
    const priorConfig=active&&join(previous,'runtime.json')
    const saved=active&&existsSync(priorConfig)?JSON.parse(readFileSync(priorConfig,'utf8')):config
    if(active){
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
      const log=openSync(join(dir,'server.log'),'a',0o600)
      let child
      try {
        child=spawn(join(dir,filename),['serve'],{windowsHide:true,detached:true,stdio:['ignore',log,log],
          env:{...process.env,WV_RELEASE:release.id,WV_CONTROL:dir,WV_STAGE:stage?'1':''}})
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
            if(stage) writeFileSync(join(dir,'ready'),'',{flag:'wx',mode:0o600})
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
      await start(folder,{origin,id},true)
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
      if(!active) throw err
      for(const key of settings) process.env[key]=saved[key]||''
      for(const name of ['stop','stopped']) rmSync(join(previous,name),{force:true})
      try{await start(previous,{id:active.id,origin},false)}
      catch(recovery){throw Error('Rollback failed: '+recovery.message+'; original: '+err.message)}
      return {ok:false,running:true,rolledBack:true,id:active.id,failed:id,error:err.message}
    }
  } finally {closeSync(fd);rmSync(lock)}
}
