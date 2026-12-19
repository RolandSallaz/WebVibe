import {spawnSync} from 'node:child_process'
import {readFileSync,existsSync,mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {checkpoint,inventory,hash,state,save,json,changes,commit,restore,editable,fingerprints,loadPoint} from './agent-state.js'
import {themeVariables} from './design.js'
import {scan} from './security.js'
import {verify,generated,run} from './autonomy.js'
import {policy,smart,brief} from './intelligence.js'
import {tokens} from './analysis.js'
import {modules} from './modules.js'

export function replaceOnce(files,{file,base,from,to}){
  if(typeof file!=='string'||typeof base!=='string'||!editable(file)||!file.endsWith('.wv')&&!file.endsWith('.css')||!Object.hasOwn(files,file)||
     !/^[\da-f]{12,64}$/.test(base)||!hash(files[file]).startsWith(base))throw Error('Bad path or stale base')
  const text=files[file]
  if(typeof from!=='string'||!from||typeof to!=='string'||to.length>256000||text.indexOf(from)<0||text.indexOf(from)!==text.lastIndexOf(from))
    throw Error('Expected exactly one match')
  return {...files,[file]:text.replace(from,()=>to)}
}
export function semantic(files,[component,op,key,value,...rest]){
  if(!/^[A-Z]\w*$/.test(component)||op!=='text'||!/^[\w-]+$/.test(key)||!value||rest.length||/[{}\r\n]/.test(value))throw Error('Expected Component text class label')
  const f='example/'+component+'.wv'
  const matches=files[f]?.split('\n').filter(l=>l.trim().split(/\s/)[0].split('.').slice(1).includes(key)&&l.includes(' | '))
  if(matches?.length!==1)throw Error('Ambiguous or missing label')
  const from=matches[0]
  return replaceOnce(files,{file:f,base:hash(files[f]),from,to:from.slice(0,from.indexOf(' | ')+3)+value+(from.endsWith('\r')?'\r':'')})
}
function theme(files,[k,v]){
  const file='example/theme.json'
  const cfg=JSON.parse(files[file]||'{}')
  if(!['accent','scheme','spacing','radius'].includes(k))throw Error('Expected theme token')
  cfg[k]=['radius','spacing'].includes(k)?Number(v):v
  themeVariables(cfg)
  return {...files,[file]:JSON.stringify(cfg,null,2)+'\n'}
}
function staged(files){
  const tmp=mkdtempSync(join(tmpdir(),'wv-check-'))
  try{
    for(const [f,src] of Object.entries(files))if(f.startsWith('example/')){
      mkdirSync(dirname(join(tmp,f)),{recursive:true})
      writeFileSync(join(tmp,f),src,{flag:'wx'})
    }
    const report=scan(tmp)
    if(!report.ok)return brief(report)
    const r=spawnSync(process.execPath,[fileURLToPath(new URL('./cli.js',import.meta.url)),'check','--compact'],{cwd:tmp,windowsHide:true,timeout:30000,encoding:'utf8'})
    return r.status===0?{ok:true}:{ok:false,error:r.stderr?.slice(0,160)||'Template check failed'}
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
function apply(files,next){
  const report=staged(next)
  if(!report.ok)return report
  const {id}=checkpoint(files)
  return {ok:true,id,changed:commit(id,files,next,true)}
}
function design(args,files){
  if(args[0]==='fix')return apply(files,theme(files,args.slice(1)))
  if(!['audit','diff'].includes(args[0]))throw Error('Expected audit, diff or fix')
  const full=!!files['backend/go.mod']
  if(full&&!args.includes('--trusted'))throw Error('Go design audit runs local code. Use --trusted only for reviewed sources')
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./cli.js',import.meta.url)),...(full?['fullstack','--verify']:['verify']),'--json'],
    {env:{...process.env,WV_OFFLINE:'1',WV_DESIGN:'1'},encoding:'utf8',timeout:120000,windowsHide:true,maxBuffer:8000000})
  const report=JSON.parse(result.stdout)
  if(!report.pages)return report
  const file=join(state(),'visual.json')
  const now=Object.fromEntries(report.pages.map(p=>[[p.path,p.width,p.scheme].join('@'),hash(readFileSync(p.file))]))
  const prior=existsSync(file)?json(file):null
  if(args[0]==='audit'&&report.ok)save(file,{now,dir:report.directory})
  if(args[0]==='diff'&&!prior)throw Error('Run design audit first')
  const hints=[...new Set(report.pages.flatMap(p=>p.hints||[]))]
  return {...brief(report),hints,dir:report.directory,previous:prior?.dir,changed:prior?changes(prior.now,now):[]}
}
export function summarize(issues){
  const groups=new Map()
  for(const x of issues){
    const key=JSON.stringify([x.code,x.file||x.at,x.line])
    if(!groups.has(key))groups.set(key,{...x,count:0})
    groups.get(key).count++
  }
  return [...groups.values()].sort((a,b)=>b.count-a.count)
}
const queue=()=>join(state(),'pilot.json')
const stamp=files=>hash(JSON.stringify(Object.entries(fingerprints(files)).sort()))
function status(p){
  return {phase:p.phase,step:p.step,total:p.tasks.length,spent:p.spent,budget:p.budget,id:p.id}
}
function persist(p){save(queue(),p);return status(p)}
function advance(p,input){
  const files=inventory()
  if(p.phase==='done')return status(p)
  if(p.phase==='commit'&&stamp(files)===p.result){p.phase='done';return persist(p)}
  if(stamp(files)!==p.base)throw Error('Project changed since checkpoint')
  const original=loadPoint(p.id).files
  const next={...original,...p.edits}
  while(p.step<p.tasks.length){
    const task=p.tasks[p.step]
    const builtin=generated(task,next)
    if(builtin&&input)throw Error('No pending patch for this step')
    let candidate
    if(builtin)candidate={...next,...builtin}
    else if(input){
      candidate=replaceOnce(next,input)
      input=null
    }else{
      const context=smart(task)
      const cost=tokens(context)
      if(p.spent+cost>p.budget){p.phase='budget';return persist(p)}
      p.phase='waiting';p.spent+=cost
      return {...persist(p),task,context,next:'resume --patch'}
    }
    const cost=tokens(Object.fromEntries(changes(next,candidate).map(k=>[k,candidate[k]])))
    if(p.spent+cost>p.budget){p.phase='budget';return persist(p)}
    p.spent+=cost
    const check=staged(candidate)
    if(!check.ok){p.phase='waiting';return {...persist(p),ok:false,error:check}}
    Object.assign(next,candidate)
    p.edits={}
    for(const f of changes(original,next))p.edits[f]=next[f]
    p.step++;p.phase='running';persist(p)
  }
  p.phase='verify';persist(p)
  const report=verify(next)
  if(!report.ok){
    p.phase='failed'
    if(p.step>0){p.step--;p.tasks[p.step]='Repair '+p.tasks[p.step].replace(/^Repair /,'')}
    return {...persist(p),ok:false,report}
  }
  p.result=stamp(next);p.phase='commit';persist(p)
  const changed=commit(p.id,original,next)
  p.phase='done'
  return {...persist(p),ok:true,changed,report}
}
export async function core(command,args){
  if(command==='generate')return modules(args)
  if(command==='rollback')return restore(args[0])
  if(command==='heal')return run('fix',[])
  if(command==='patch'&&args[1]==='add')return modules(['field',args[0],args[2]])
  if(['tasks','progress','resume'].includes(command)){
    const p=json(queue())
    if(command==='tasks')return {...status(p),tasks:p.tasks}
    if(command==='progress'&&args[0]==='--file'){
      const file=args[1], files={...loadPoint(p.id).files,...p.edits}
      if(!Object.hasOwn(files,file)||!editable(file))throw Error('Unknown file')
      return {file,base:hash(files[file]).slice(0,12),source:files[file]}
    }
    if(command==='progress')return status(p)
    if(args[0]==='--budget'){
      const n=Number(args[1])
      if(!Number.isInteger(n)||n<=p.budget||n>100000)throw Error('Expected higher budget up to 100000')
      p.budget=n
    }
    if(args[0]==='--patch'&&!['waiting','failed','budget'].includes(p.phase))throw Error('No pending patch')
    return advance(p,args[0]==='--patch'?JSON.parse(readFileSync(0,'utf8')):null)
  }
  const files=inventory()
  if(command==='design')return design(args,files)
  if(command==='diagnose'){
    const report=scan()
    if(!report.ok)return {...report,issues:summarize(report.issues)}
    return staged(files)
  }
  if(command==='patch'){
    if(args[0]==='--base'){
      const f=args[1]
      if(!Object.hasOwn(files,f))throw Error('Unknown file')
      return {base:hash(files[f]).slice(0,12)}
    }
    return apply(files,args.length?semantic(files,args):replaceOnce(files,JSON.parse(readFileSync(0,'utf8'))))
  }
  if(command==='refactor'){
    const [name,from,to]=args
    if(![from,to].every(x=>typeof x==='string'&&/^[a-z][\w-]*$/.test(x)))throw Error('Expected component and two class names')
    const f='example/'+name+'.wv'
    if(!editable(f)||!files[f])throw Error('Unknown component')
    const text=files[f].replace(/^ *[\w.-]+/gm,s=>s.split('.').map((x,i)=>i&&x===from?to:x).join('.'))
    if(text===files[f])throw Error('Class not found')
    return apply(files,{...files,[f]:text})
  }
  if(command==='autopilot'){
    policy()
    if(existsSync(queue())&&json(queue()).phase!=='done'&&!args.includes('--replace'))throw Error('Use resume or explicit --replace')
    const tasks=args[0]?.split(';').map(x=>x.trim()).filter(Boolean)
    const budget=args.includes('--budget')?Number(args[args.indexOf('--budget')+1]):3000
    if(!tasks?.length||tasks.length>32||tasks.some(t=>t.length>500)||!Number.isInteger(budget)||budget<1||budget>100000)throw Error('Invalid tasks or budget')
    const p={tasks,step:0,id:checkpoint(files).id,base:stamp(files),budget,spent:0,edits:{},phase:'running'}
    persist(p)
    return advance(p)
  }
  throw Error('Unknown operation')
}
