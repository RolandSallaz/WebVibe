import {existsSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {browserPath} from './audit.js'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {editable,changes,checkpoint,inventory,record,loadPoint,commit,restore,state,json,save} from './agent-state.js'
import {policy,brief,smart} from './intelligence.js'
import {indexed} from './index-cache.js'
import {templates} from './generate.js'
import {impact} from './analysis.js'
import {scan} from './security.js'
import {firewall} from './firewall.js'

const cli=fileURLToPath(new URL('./cli.js',import.meta.url))
function cleanEnv(){
  const keys=['PATH','SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG','ProgramFiles','ProgramFiles(x86)','LOCALAPPDATA','HOME','USERPROFILE','WV_CHROMIUM','PLAYWRIGHT_BROWSERS_PATH']
  return {...Object.fromEntries(keys.filter(k=>process.env[k]).map(k=>[k,process.env[k]])),WV_OFFLINE:'1'}
}
export function containerArgs(dir,image){
  if(!/^(?:[a-z0-9./:_-]+@)?sha256:[\da-f]{64}$/.test(image||'')||image.startsWith('-')||dir.includes(','))throw Error('Set trusted WV_SANDBOX_IMAGE pinned by sha256')
  return ['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
    '--user=10001:10001','--memory=1536m','--cpus=2','--pids-limit=256','--tmpfs=/tmp:rw,exec,nosuid,nodev,size=1g,mode=1777',
    '--mount','type=bind,source='+dir+',target=/input,readonly','--env=WV_OFFLINE=1','--env=GOPROXY=off',
    '--entrypoint=/usr/bin/timeout',image,'--kill-after=5','160','/bin/sh','-ec','mkdir /tmp/site; cp -R /input/. /tmp/site; cd /tmp/site; exec node /opt/webvibe/src/cli.js fullstack --verify --json']
}
export function verify(files,routes=[],detailed=false){
  const full=Object.hasOwn(files,'backend/go.mod')
  if(full&&!process.env.WV_SANDBOX_IMAGE)return {ok:false,error:'WV_SANDBOX_IMAGE required for isolated Go verification'}
  const temp=mkdtempSync(join(tmpdir(),'wv-stage-'))
  const dir=join(temp,'source')
  try{
    for(const [file,text] of Object.entries(files)){
      const target=join(dir,file)
      mkdirSync(dirname(target),{recursive:true})
      writeFileSync(target,text,{flag:'wx'})
    }
    const issues=scan(dir)
    if(!issues.ok)return issues
    const args=full?containerArgs(dir,process.env.WV_SANDBOX_IMAGE):[cli,'verify','--json',...(routes.length?['--subset',JSON.stringify(routes)]:[])]
    const result=spawnSync(full?'docker':process.execPath,args,{cwd:dir,windowsHide:true,encoding:'utf8',timeout:180000,
      maxBuffer:8*1024*1024,env:cleanEnv()})
    try{
      const report=JSON.parse(result.stdout)
      if(result.status===0&&report.ok&&report.pages?.length)return detailed?{...brief(report),routes:[...new Set(report.pages.map(p=>p.path))]}:brief(report)
      return {ok:false,error:report.error||'Verification failed',issue:report.issues?.[0]}
    }catch{return {ok:false,error:'Sandbox unavailable or verification timed out'}}
  }finally{rmSync(temp,{recursive:true,force:true,maxRetries:3})}
}

function affected(diff){
  if(diff.some(f=>!f.endsWith('.wv')||f==='example/App.wv'))return []
  const data=indexed(),paths=new Set()
  for(const f of diff){
    const name=f.slice(8,-3)
    if(!data.sources.has(name))return []
    const info=impact(data.index,name)
    if(info.sharedStoresWith.length||!info.routes.length||info.routes.includes('*'))return []
    for(const path of info.routes)paths.add(path)
  }
  return [...paths]
}
export function generated(task,files){
  const m=/^(?:add|добавь)\s+([a-z]+)(?:\s+([A-Z]\w*))?$/i.exec(task.trim())
  const kind=m&&Object.keys(templates).find(k=>k.toLowerCase()===m[1].toLowerCase())
  if(!kind)return null
  const name=m[2]||kind
  const file='example/'+name+'.wv'
  if(files[file]!==undefined)throw Error('Component exists')
  return {[file]:templates[kind]+'\n','example/App.wv':files['example/App.wv'].trimEnd()+'\n  '+name+'\n'}
}
function normalize(files){
  return Object.fromEntries(Object.entries(files).filter(([f])=>/^example\/\w+\.wv$/.test(f))
    .map(([f,t])=>[f,t.replace(/^\uFEFF/,'').replace(/^\t+/gm,m=>'  '.repeat(m.length)).replace(/[ \t]+$/gm,'').trimEnd()+'\n']))
}
function proposal(files,edit){
  if(!edit||typeof edit!=='object'||Array.isArray(edit))throw Error('Expected file map')
  const next={...files}
  for(const [file,text] of Object.entries(edit)){
    if(!editable(file)||!file.endsWith('.wv')&&!file.endsWith('.css')&&!files['backend/go.mod']||typeof text!=='string'||text.length>256000)throw Error('Unsupported edit')
    next[file]=text
  }
  return next
}
export async function run(command,args){
  const config=policy(),[arg]=args
  if(command==='plan')return {context:smart(arg),steps:['checkpoint','edit','scan','verify','commit'],retries:config.agent.maxRetries}
  if(command==='trail')return record()
  if(command==='memory'){
    const dir=state(),out={}
    for(const k of ['memory','symbols','contracts','decisions']){
      const file=join(dir,k+'.json')
      if(existsSync(file))out[k]=k==='decisions'?json(file):Object.keys(json(file).list||json(file)).length
    }
    return out
  }
  if(command==='restore')return restore(arg)
  const files=inventory()
  if(command==='checkpoint')return checkpoint(files)
  if(command==='doctor'){
    const go=!!files['backend/go.mod']
    const available=bin=>spawnSync(bin,['version'],{windowsHide:true,timeout:5000}).status===0
    const checks={node:Number(process.versions.node.split('.')[0])>=22,app:!!files['example/App.wv'],policy:true,
      ...go?{go:available('go'),container:!!process.env.WV_SANDBOX_IMAGE&&available('docker')}:{browser:!!browserPath()}}
    return {ok:Object.values(checks).every(Boolean),checks}
  }
  if(command==='diff'||command==='test'&&arg==='--changed'){
    const diff=changes(loadPoint(command==='diff'?arg:args[1]).files,files)
    if(command==='diff')return {changed:diff}
    if(!diff.length)return {ok:true,changed:0}
    const routes=affected(diff)
    return {...verify(files,routes),routes:routes.length?routes:'all'}
  }
  if(['test','sandbox'].includes(command))return verify(files,[],config.agent.output==='json')
  if(command==='review'||command==='ready'){
    const report=scan()
    if(!report.ok)return report
    const deps=firewall([])
    if(!deps.ok||command==='review')return deps
    return verify(files)
  }
  if(!['fix','auto'].includes(command))throw Error('Unknown action')
  let edits
  if(command==='fix')edits=[normalize(files)]
  else{
    if(!arg||arg.startsWith('-'))throw Error('Expected task')
    if(args[1]==='--session'){
      console.log(JSON.stringify({context:smart(arg),next:'edit',limit:config.agent.maxRetries+1}))
      edits=createInterface({input:process.stdin,crlfDelay:Infinity})
    }else if(args[1]==='--apply'){
      const data=JSON.parse(readFileSync(0,'utf8'))
      edits=Array.isArray(data)?data:[data]
    }else{
      const builtin=generated(arg,files)
      if(!builtin)return {ok:false,next:'Supply JSON via auto TASK --apply',context:smart(arg)}
      edits=[builtin]
    }
  }
  if(Array.isArray(edits)&&(!edits.length||edits.length>config.agent.maxRetries+1))throw Error('Invalid attempt count')
  const {id}=checkpoint(files)
  let last,i=0
  for await(const edit of edits){
    const next=proposal(files,Array.isArray(edits)?edit:JSON.parse(edit))
    if(!changes(files,next).length)return {ok:command==='fix',changed:[],id}
    last=verify(next)
    record(last.ok?'verified':'rejected',[id,i+1])
    if(!last.ok){
      i++
      if(i>config.agent.maxRetries)break
      if(!Array.isArray(edits))console.log(JSON.stringify({next:'retry',attempts:i,issue:brief(last)}))
      continue
    }
    const changed=commit(id,files,next)
    save(join(state(),'decisions.json'),{id,action:command,changed,attempts:i+1})
    return {...last,id,changed,attempts:i+1}
  }
  return {...last,ok:false,id,attempts:i}
}
