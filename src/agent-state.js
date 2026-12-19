import {readFileSync,writeFileSync,mkdirSync,existsSync,lstatSync,readdirSync,renameSync,realpathSync,appendFileSync,unlinkSync} from 'node:fs'
import {join,dirname,relative,isAbsolute,sep} from 'node:path'
import {homedir} from 'node:os'
import {randomUUID,createHash} from 'node:crypto'

export const hash=x=>createHash('sha256').update(x).digest('hex')
export const json=file=>JSON.parse(readFileSync(file,'utf8'))
export function privateDir(path){
  mkdirSync(path,{recursive:true,mode:0o700})
  const st=lstatSync(path)
  const rel=relative(realpathSync('.'),realpathSync(path))
  if(!st.isDirectory()||(!isAbsolute(rel)&&!rel.startsWith('..'+sep)&&rel!=='..')||
    process.platform!=='win32'&&(st.mode&0o077))throw Error('Private storage required outside project')
  return path
}
export function state(){
  return privateDir(join(process.env.WV_STATE||join(homedir(),'.webvibe','state'),hash(realpathSync('.'))))
}
export function save(file,data){
  const tmp=file+'.'+randomUUID()
  writeFileSync(tmp,JSON.stringify(data)+'\n',{mode:0o600,flag:'wx'})
  renameSync(tmp,file)
}
export function record(action,files=[]){
  const log=join(state(),'trail.jsonl')
  let prev='0',count=0
  if(existsSync(log)){
    for(const raw of readFileSync(log,'utf8').trim().split('\n')){
      const {body,digest}=JSON.parse(raw)
      if(body.prev!==prev||hash(JSON.stringify(body))!==digest)throw Error('Broken audit chain')
      prev=digest;count++
    }
  }
  if(!action)return {ok:true,count,head:prev}
  const body={prev,at:Date.now(),action,files}
  appendFileSync(log,JSON.stringify({body,digest:hash(JSON.stringify(body))})+'\n',{mode:0o600})
}
export function inventory(){
  const out=Object.create(null)
  let bytes=0
  function visit(dir){
    if(!lstatSync(dir).isDirectory())throw Error('Unsafe source directory')
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const f=dir+'/'+entry.name
      if(entry.isDirectory()){visit(f);continue}
      if(!entry.isFile())throw Error('Unsafe source link')
      if(f==='backend/assets_gen.go'||!/\.(wv|css|html|m?js|json|go|mod|sum)$/.test(f))continue
      if(!/^[\w./-]+$/.test(f)||entry.name.startsWith('.')||(bytes+=lstatSync(f).size)>16*1024*1024)throw Error('Invalid or oversized source tree')
      out[f]=readFileSync(f,'utf8')
    }
  }
  visit('example')
  if(existsSync('backend'))visit('backend')
  return out
}
export const fingerprints=files=>Object.fromEntries(Object.entries(files).map(([f,text])=>[f,hash(text)]))
export const changes=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])].filter(f=>a[f]!==b[f])
export function checkpoint(files=inventory()){
  const id=randomUUID()
  save(join(state(),id+'.json'),{files})
  save(join(state(),'latest.json'),{id})
  record('checkpoint',[id])
  return {ok:true,id}
}
export function loadPoint(id){
  id??=json(join(state(),'latest.json')).id
  if(!/^[\da-f-]{36}$/.test(id))throw Error('Invalid checkpoint')
  return {id,...json(join(state(),id+'.json'))}
}
export function editable(f){
  return /^(?:example\/(?:[A-Z]\w*\.wv|theme\.css|client\.js)|backend\/feature_[a-z0-9_]+\.go)$/.test(f)
}
function generated(f){return /^backend\/(?:schema|access|migrations\/\d{4})\.json$/.test(f)||f==='example/theme.json'}
export function commit(id,before,after,allowGenerated=false){
  const files=changes(before,after)
  if(changes(before,inventory()).length)throw Error('Concurrent changes, retry')
  const expected=Object.fromEntries(files.map(f=>[f,hash(after[f])]))
  for(const f of files){
    if(!(editable(f)||allowGenerated&&generated(f))||!lstatSync(dirname(f)).isDirectory()||
      (!Object.hasOwn(before,f)&&lstatSync(f,{throwIfNoEntry:false})))throw Error('Write outside allowed files')
  }
  save(join(state(),id+'.json'),{files:before,expected})
  record('apply',Object.entries(expected))
  for(const f of files){
    const tmp=f+'.'+randomUUID()
    writeFileSync(tmp,after[f],{flag:'wx'})
    renameSync(tmp,f)
  }
  return files
}
export function restore(id){
  const point=loadPoint(id)
  if(!point.expected)throw Error('No agent edits associated with this checkpoint')
  const now=inventory(),selected=Object.keys(point.expected)
  for(const f of selected){
    if(!(editable(f)||generated(f))||!Object.hasOwn(now,f)||
       hash(now[f])!==point.expected[f])throw Error('Conflict. Refusing to overwrite edits')
  }
  record('restore',[point.id,...selected])
  for(const f of selected){
    if(Object.hasOwn(point.files,f)){
      const tmp=f+'.'+randomUUID()
      writeFileSync(tmp,point.files[f],{flag:'wx'})
      renameSync(tmp,f)
    }else unlinkSync(f)
  }
  return {ok:true,restored:selected}
}
