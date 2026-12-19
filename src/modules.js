import {readFileSync,lstatSync,writeFileSync,mkdtempSync,mkdirSync,rmSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {generate,migration} from './crud.js'
import {inventory,checkpoint,commit} from './agent-state.js'

function key(value){
  if(!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(value||'')||value.toLowerCase() in Object.prototype)throw Error('Invalid identifier')
  return value.toLowerCase()
}
function field(kind,options=[]){
  const rule={}
  if(kind==='money'){rule.kind=kind;rule.min=0;kind='integer'}
  if(kind==='email'){rule.kind=kind;kind='text'}
  if(kind==='int')kind='integer'
  if(/^enum\([\w-]+(,[\w-]+)*\)$/.test(kind)){rule.enum=kind.slice(5,-1).split(',');kind='text'}
  if(/^[A-Z]/.test(kind)){rule.ref=key(kind);kind='integer';rule.min=1}
  for(const option of options){
    if(option==='required'&&kind==='text')rule.required=true
    else if(/^min=-?\d{1,15}$/.test(option)&&kind==='integer'&&+option.slice(4)>=(rule.min??-Infinity))rule.min=+option.slice(4)
    else throw Error('Invalid field constraint')
  }
  return {kind,rule}
}
export function modulePlan(schema,policy,source){
  let block='',name=''
  for(const raw of source.split(/\r?\n/)){
    if(!raw.trim()||raw.trim().startsWith('#'))continue
    const [cmd,arg,...options]=raw.trim().split(/\s+/)
    if(/^\s/.test(raw)){
      if(block==='model'){
        const k=key(cmd),{kind,rule}=field(arg,options)
        if(schema[name][k]&&schema[name][k]!==kind)throw Error('Incompatible field')
        schema[name][k]=kind
        if(Object.keys(rule).length){
          const rules=policy.rules[name]??={}
          rules[k]={...rules[k],...rule}
        }
      }else if(block==='role'&&['read','own','manage'].includes(cmd)){
        for(const m of [arg,...options])policy.roles[name][key(m)]=cmd
      }else throw Error('Invalid nested declaration')
      continue
    }
    block=cmd
    if(cmd==='model'||cmd==='role'){
      name=key(arg)
      if(options.length)throw Error('Unexpected options')
      if(cmd==='model')schema[name]??={}
      else policy.roles[name]??={}
    }else if(cmd==='app')policy.name=key(arg)
    else if(cmd==='auth'){
      const methods=[arg,...options]
      if(methods.some(m=>!['password','email','passkey'].includes(m)))throw Error('Unsupported authentication method')
      if(methods.includes('passkey'))policy.passkeys=true
      if(methods.includes('email'))policy.email=true
    }else if(cmd==='page'){
      if(!/^\/[a-z0-9/_-]*$/.test(arg)||!options.length||options.length>3)throw Error('Invalid page')
      const [title,role,model]=options
      key(title)
      policy.pages[arg]={title,role:role?key(role):'auth',model:model?key(model):undefined}
    }else throw Error('Unknown declaration '+cmd)
  }
  migration(schema)
  for(const grants of Object.values(policy.roles))for(const model in grants)if(!schema[model])throw Error('Unknown grant model')
  for(const fields of Object.values(policy.rules))for(const rule of Object.values(fields))if(rule.ref&&!schema[rule.ref])throw Error('Unknown reference')
  for(const p of Object.values(policy.pages)){
    if(p.role!=='auth'&&!policy.roles[p.role])throw Error('Unknown page role')
    p.model??=schema[key(p.title)]?key(p.title):Object.keys(schema).find(m=>Object.values(policy.roles).some(g=>g[m]))||Object.keys(schema)[0]
    if(!schema[p.model])throw Error('Unknown page model')
  }
  return {schema,policy}
}
export function modules([kind,name,...fields]){
  const files=inventory()
  const schema=JSON.parse(files['backend/schema.json']),policy=JSON.parse(files['backend/access.json'])
  let source=''
  if(kind==='resource'||kind==='field'){
    if(!fields.length||kind==='field'&&!schema[key(name)])throw Error('Expected fields')
    if(kind==='resource'&&schema[key(name)])throw Error('Model exists. Use patch Model add field:type')
    source='model '+key(name)+'\n'+fields.map(item=>{
      const [k,t,...tail]=item.split(':')
      if(!t||tail.length||!/^[\w(),-]+$/.test(t))throw Error('Expected field:type')
      return '  '+key(k)+' '+t
    }).join('\n')
  }else if(kind==='auth'&&name==='--passkeys')policy.passkeys=true
  else if(kind==='profile')policy.profile=true
  else if(kind==='admin'){
    const models=[name,...fields].map(key)
    for(const m of models){
      if(!schema[m])throw Error('Unknown admin model')
      policy.pages['/admin/'+m]={title:m,role:'admin',model:m}
    }
    source='role admin\n  manage '+models.join(' ')
  }else if(kind==='app'&&!name){
    if(!lstatSync('app.wv').isFile())throw Error('Expected regular app.wv')
    source=readFileSync('app.wv','utf8')
  }else throw Error('Expected resource, app, auth --passkeys, admin or profile')
  modulePlan(schema,policy,source)
  const next={...files}
  for(const [name,data] of Object.entries({schema,access:policy})){
    const f='backend/'+name+'.json'
    if(JSON.stringify(JSON.parse(files[f]))!==JSON.stringify(data))next[f]=JSON.stringify(data,null,2)+'\n'
  }
  const dir=mkdtempSync(join(tmpdir(),'wv-model-'))
  try{
    mkdirSync(join(dir,'migrations'))
    for(const [file,text] of Object.entries(next))if(/^backend\/(schema|migrations\/\d{4})\.json$/.test(file))
      writeFileSync(join(dir,file.slice(8)),text)
    const result=generate(dir)
    for(const entry of readdirSync(join(dir,'migrations')))next['backend/migrations/'+entry]=readFileSync(join(dir,'migrations',entry),'utf8')
    const {id}=checkpoint(files)
    const changed=commit(id,files,next,true)
    return {ok:true,id,changed,version:result.version}
  }finally{rmSync(dir,{recursive:true,force:true})}
}
