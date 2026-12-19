import {renameSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,lstatSync,readdirSync,rmSync,realpathSync} from 'node:fs'
import {randomBytes,createCipheriv,createDecipheriv,randomUUID} from 'node:crypto'
import {isAbsolute,dirname,join,relative,sep} from 'node:path'
import {privateDir} from './agent-state.js'

function vault(){
  const {WV_VAULT:dir,WV_VAULT_KEY:key}=process.env
  if(!dir||!key||!isAbsolute(dir)||!isAbsolute(key))throw Error('Set absolute WV_VAULT and WV_VAULT_KEY outside project')
  privateDir(dir)
  privateDir(dirname(key))
  const rel=relative(realpathSync(dir),realpathSync(dirname(key)))
  if(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep))throw Error('Store master key separately')
  return {dir,key}
}
function master(){
  const {key}=vault()
  const info=lstatSync(key)
  if(!info.isFile()||info.size!==32||process.platform!=='win32'&&(info.mode&0o077))throw Error('Expected private 32-byte vault key')
  return readFileSync(key)
}
export function seal(bytes,key,label){
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(Buffer.from(label))
  return Buffer.concat([nonce,cipher.update(bytes),cipher.final(),cipher.getAuthTag()])
}
export function unseal(data,key,label){
  if(data.length<28)throw Error('Invalid encrypted record')
  const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12))
  cipher.setAAD(Buffer.from(label))
  cipher.setAuthTag(data.subarray(-16))
  return Buffer.concat([cipher.update(data.subarray(12,-16)),cipher.final()])
}
function validate(path,DatabaseSync){
  const db=new DatabaseSync(path,{readOnly:true})
  try{
    if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())throw Error('SQLite integrity failed')
  }finally{db.close()}
}
export async function manage(cmd,args){
  const [op,name,to]=args
  const {dir,key}=vault()
  if(cmd==='vault'){
    if(op==='init'){
      writeFileSync(key,randomBytes(32),{flag:'wx',mode:0o600})
      return {ok:true}
    }
    if(op==='list')return {ok:true,refs:readdirSync(dir).filter(f=>f.endsWith('.secret')).map(f=>'vault:'+f.slice(0,-7))}
    if(!['put','rotate'].includes(op)||!/^([a-z][a-z0-9_-]{0,47})$/.test(name||''))throw Error('Expected vault put NAME and stdin')
    const bytes=readFileSync(0)
    if(!bytes.length||bytes.length>65536)throw Error('Invalid secret size')
    const file=join(dir,name+'.secret'),keyBytes=master()
    if(op==='rotate'){
      if(!lstatSync(file).isFile())throw Error('Expected existing secret')
      unseal(readFileSync(file),keyBytes,'vault:'+name)
    }
    const dest=op==='rotate'?file+'.'+randomUUID():file
    writeFileSync(dest,seal(bytes,keyBytes,'vault:'+name),{flag:'wx',mode:0o600})
    if(dest!==file)renameSync(dest,file)
    return {ok:true,ref:'vault:'+name}
  }
  if(op==='drill'){
    const ids=readdirSync(dir).filter(f=>/^[a-f0-9-]{36}\.wvdb$/.test(f)).map(f=>f.slice(0,-5))
    const failed=[]
    for(const id of ids)try{await manage('backup',['verify',id])}catch{failed.push(id)}
    return {ok:ids.length>0&&!failed.length,checked:ids.length,failed}
  }
  const {backup,DatabaseSync}=await import('node:sqlite')
  const id=op==='create'?randomUUID():name
  if(!/^[a-f0-9-]{36}$/.test(id||'')||!['create','restore','verify'].includes(op))throw Error('Expected backup create, verify ID or restore ID NEW_DIR')
  const file=join(dir,id+'.wvdb'),label='backup:'+id
  const tmp=mkdtempSync(join(dir,'.check-'))
  try{
    const dest=join(tmp,'app.sqlite')
    if(op==='create'){
      const root=process.env.WV_DATA
      if(!root||!isAbsolute(root)||!lstatSync(join(root,'app.sqlite')).isFile())throw Error('Expected absolute WV_DATA with SQLite')
      const db=new DatabaseSync(join(root,'app.sqlite'),{readOnly:true})
      try{await backup(db,dest)}finally{db.close()}
      validate(dest,DatabaseSync)
      writeFileSync(file,seal(readFileSync(dest),master(),label),{flag:'wx',mode:0o600})
      rmSync(dest)
    }
    const bytes=unseal(readFileSync(file),master(),label)
    writeFileSync(dest,bytes,{mode:0o600,flag:'wx'})
    validate(dest,DatabaseSync)
    if(op==='restore'){
      if(!to||!isAbsolute(to))throw Error('Expected new absolute recovery directory')
      mkdirSync(to,{mode:0o700})
      writeFileSync(join(to,'.production'),'',{flag:'wx',mode:0o600})
      writeFileSync(join(to,'app.sqlite'),bytes,{flag:'wx',mode:0o600})
    }
    return {ok:true,id,verified:true}
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
