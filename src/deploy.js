import {spawn,spawnSync} from 'node:child_process'
import {lstatSync,closeSync,copyFileSync,existsSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {get} from 'node:https'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

function verify() {
  if(!existsSync('backend/production.go')) throw Error('Expected a WebVibe 1.0+ Go backend')
  const env={...process.env}
  for (const key of Object.keys(env)) if (key.startsWith('WV_') && !['WV_OFFLINE','WV_CHROMIUM'].includes(key)) delete env[key]
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./cli.js',import.meta.url)),'fullstack','--verify','--json'],
    {windowsHide:true,encoding:'utf8',env,maxBuffer:8*1024*1024})
  if (result.error || result.status!==0) throw Error('Verification failed: '+(result.stdout||result.stderr||result.error.message).slice(-1500))
  const report=JSON.parse(result.stdout)
  if (!report.ok || !report.binary) throw Error('Missing verified build')
  const binary=resolve(report.binary)
  const check=spawnSync(binary,['production-check'],{windowsHide:true,encoding:'utf8'})
  if (check.status!==0) throw Error(check.stderr||'HTTPS preflight failed')
  return binary
}

function healthy(origin,id) {
  const bind=process.env.WV_BIND||'127.0.0.1'
  const address=bind==='0.0.0.0'?'127.0.0.1':bind==='::'?'::1':bind
  const url=new URL(origin)
  const ca=process.env.WV_TLS_CA?readFileSync(process.env.WV_TLS_CA):undefined
  return new Promise(resolve=>{
    const req=get({hostname:address,port:url.port||443,path:'/healthz',ca,agent:false,
      servername:url.hostname.replace(/^\[|\]$/g,''),headers:{Host:url.host},minVersion:'TLSv1.3',rejectUnauthorized:true},res=>{
      let data=''
      res.on('data',chunk=>{data+=chunk;if(data.length>1024) req.destroy()})
      res.on('error',()=>resolve(false))
      res.on('end',()=>{
        try{resolve(res.statusCode===200&&JSON.parse(data).release===id)}
        catch{resolve(false)}
      })
    })
    req.setTimeout(1500,()=>req.destroy())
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

export async function deploy(command,args) {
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
    verify()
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
      const ok=await healthy(origin,active.id)
      return {ok,running:ok,...active}
    }
    const binary=command==='deploy'?verify():null
    if(!active && command==='stop') return {ok:true,running:false}
    const id=randomUUID()
    const folder=join(releases,id)
    const exe=join(folder,process.platform==='win32'?'webvibe.exe':'webvibe')
    if(binary){
      mkdirSync(folder,{mode:0o700})
      copyFileSync(binary,exe)
    }
    if(active){
      await stop(join(releases,active.id),active.pid)
      rmSync(state)
    }
    if(!binary) return {ok:true,running:false}
    const log=openSync(join(folder,'server.log'),'a',0o600)
    const release={origin,id}
    const pending=join(folder,'pending.json')
    writeFileSync(pending,JSON.stringify(release),{mode:0o600})
    renameSync(pending,state)
    let child
    try {
      child=spawn(exe,['serve'],{windowsHide:true,detached:true,stdio:['ignore',log,log],
        env:{...process.env,WV_RELEASE:id,WV_CONTROL:folder}})
    } finally {closeSync(log)}
    let failure
    child.on('error',e=>{failure=e})
    child.unref()
    if(child.pid){
      writeFileSync(pending,JSON.stringify({...release,pid:child.pid}),{mode:0o600})
      renameSync(pending,state)
    }
    for(let i=0;i<100;i++){
      await wait(150)
      if(failure||child.exitCode!==null||child.signalCode){
        rmSync(state)
        throw Error('Startup failed. Inspect '+join(folder,'server.log'))
      }
      if(await healthy(origin,id)) return {ok:true,running:true,...release}
    }
    await stop(folder)
    rmSync(state)
    throw Error('HTTPS readiness failed. Inspect '+join(folder,'server.log'))
  } finally {closeSync(fd);rmSync(lock)}
}
