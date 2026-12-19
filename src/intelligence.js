import {existsSync} from 'node:fs'
import {join,basename} from 'node:path'
import {analyzeJS,analyzeGo} from './ast.js'
import {inventory,fingerprints,changes,state,save,json} from './agent-state.js'
import {indexed} from './index-cache.js'
import {tokens,plan} from './analysis.js'

const defaults={agent:{mode:'autonomous',sandbox:true,maxRetries:3,checkpoint:true,contextBudget:300,output:'brief'},
  quality:{tests:true,visual:true,accessibility:true,security:true},
  permissions:{dependencies:'reviewed',network:'deny',secrets:'references',deploy:'approved-targets'}}
export function policy(){
  const conf=existsSync('webvibe.json')?json('webvibe.json'):{}
  const out=structuredClone(defaults)
  for(const [key,values] of Object.entries(conf)){
    if(!Object.hasOwn(out,key)||!values||typeof values!=='object'||Array.isArray(values))throw Error('Unknown policy section')
    for(const [k,v] of Object.entries(values)){
      if(key==='agent'&&k==='contextBudget'&&Number.isInteger(v)&&v>=64&&v<=8192||
         key==='agent'&&k==='maxRetries'&&Number.isInteger(v)&&v>=0&&v<=3||
         key==='agent'&&k==='output'&&['brief','json'].includes(v)){out[key][k]=v;continue}
      if(out[key][k]!==v)throw Error('Unsupported policy '+k)
    }
  }
  return out
}
function symbols(files){
  const list=[]
  const go=analyzeGo(Object.fromEntries(Object.entries(files).filter(([f])=>f.endsWith('.go')&&!f.endsWith('_test.go'))))
  for(const [file,text] of Object.entries(files)){
    const info=file.endsWith('.js')?analyzeJS(text):go[file]
    for(const s of info?.Symbols||[]){
      list.push({name:basename(file).split('.')[0]+'.'+s.Name,file,line:s.Line,end:s.End,start:s.Start,stop:s.Stop,body:s.Body})
    }
  }
  return list
}
function index(files){
  const dir=state(),stamps=fingerprints(files)
  const key=join(dir,'symbols-v2.json')
  if(existsSync(key)){
    const old=json(key)
    if(!changes(old.stamps,stamps).length)return old.list
  }
  const list=symbols(files)
  save(key,{stamps,list})
  return list
}
function slice(files,{file,start,stop,body},contract=false){
  const end=contract?body:stop
  return file.endsWith('.go')?Buffer.from(files[file]).subarray(start,end).toString():files[file].slice(start,end)
}
export function profile(){
  const files=Object.entries(inventory()).map(([name,text])=>[name,tokens(text)]).sort((a,b)=>b[1]-a[1])
  return {total:files.reduce((n,[,v])=>n+v,0),top:files.slice(0,8)}
}
export function symbol(name,contract=false){
  const files=inventory(),list=index(files)
  if(!name)return list.map(s=>s.name)
  const hits=list.filter(s=>s.name===name)
  if(hits.length!==1)throw Error('Unknown or ambiguous symbol. Run wv symbol')
  const {file,line}=hits[0]
  if(contract)return {file,line,contract:slice(files,hits[0],true).trim()}
  return {file,line,source:slice(files,hits[0])}
}
export function delta(semantic=false){
  const files=inventory()
  if(semantic){
    for(const s of index(files)){
      const key=s.file+'#'+s.name
      files[key]=(files[key]||'')+slice(files,s)
    }
    for(const [name,model] of Object.entries(JSON.parse(files['backend/schema.json']||'{}')))files['model:'+name]=JSON.stringify(model)
  }
  const now=fingerprints(files),file=join(state(),semantic?'semantic.json':'memory.json')
  const old=existsSync(file)?json(file):{}
  const changed=changes(old,now)
  save(file,now)
  return changed.length?{changed}:{}
}
export function smart(task,budget=policy().agent.contextBudget){
  const data=indexed()
  const result=plan(data,task,budget)
  const words=task.toLowerCase().match(/[\p{L}\d]+/gu)||[]
  if(/логин|вход|авториз/.test(task.toLowerCase()))words.push('auth')
  const files=inventory()
  const matches=index(files).map(s=>s.name).filter(n=>words.some(w=>w.length>=3&&n.toLowerCase().includes(w)))
  if(matches.length)result.symbols=[...new Set(matches)].slice(0,5)
  if(files['backend/schema.json']){
    const models=JSON.parse(files['backend/schema.json'])
    const contracts=Object.fromEntries(Object.entries(models).map(([k,v])=>[k,Object.keys(v)]))
    save(join(state(),'contracts.json'),contracts)
    if(/api|crud|данн|схем/i.test(task))result.models=contracts
  }
  for(const k of ['models','symbols'])if(tokens(result)>budget){delete result[k];result.truncated=true}
  if(tokens(result)>budget)throw Error('Insufficient token budget')
  return result
}
const errors={
 'E001':'Check CLI arguments and project root','E002':'Fix invalid JSON','E100':'Check template syntax and indentation',
 'E404':'Restore missing input','E409':'Choose an unused destination','S001':'Use an allowed element or attribute',
 'S002':'Use a safe URL','S003':'Remove unsafe expression','S004':'Check motion option',
 'G1':'Remove dynamic code','G2':'Use textContent','G3':'Remove process launch','G4':'Move secret to vault',
 'G5':'Bind SQL values','G6':'Require authentication','G7':'Use same-origin API or getJSON','G8':'Review encoded source',
 'G9':'Remove link','G10':'Restore strict policy','G11':'Fix JS or Go syntax'
}
export function explain(code){
  const key=code?.replace(/^WV-/,'')
  if(!Object.hasOwn(errors,key))throw Error('Unknown diagnostic')
  return {code:'WV-'+key,fix:errors[key]}
}
export function brief(r){
  if(Array.isArray(r.pages)&&r.ok&&!r.partial)return {ok:true,views:r.pages.length,tests:r.scenarios.length}
  if(Array.isArray(r.pages))return {ok:r.ok,...(r.partial?{partial:true}:{}),views:r.pages.length,scenarios:r.scenarios.length,issues:r.issues.length,...(!r.ok?{first:r.issues[0],dir:r.directory}:{})}
  if(r.ok&&Array.isArray(r.issues)&&!r.issues.length&&!r.sbom)return {ok:true}
  if(r.issues?.length)return {ok:false,total:r.total??r.issues.length,first:r.issues[0]}
  if(r.sourceTokens&&r.file)return {props:r.props,forms:r.forms,routes:r.routes,sourceTokens:r.sourceTokens}
  if(r.security&&r.ok)return {ok:true,id:r.id,expires:r.tls?.expires}
  return r
}
