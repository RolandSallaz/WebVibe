import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'

const types = {text:'TEXT',integer:'INTEGER',boolean:'INTEGER'}
function entries(obj) {
  if (!obj || typeof obj!=='object' || Array.isArray(obj) || !Object.keys(obj).length || Object.keys(obj).length>64)
    throw Error('Expected 1–64 named models or fields')
  return Object.entries(obj).sort(([a],[b])=>a<b?-1:a>b?1:0)
}
function name(key) {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(key) || key in Object.prototype ||
      ['id','owner_id','auth','rowid','oid'].includes(key)) throw Error('Reserved or invalid name: '+key)
}
export function migration(schema,previous={}) {
  const models={},sql=[]
  for (const [table,fields] of entries(schema)) {
    name(table)
    const old=previous[table]
    const cols=[]
    models[table]={}
    for (const [key,type] of entries(fields)) {
      name(key)
      if (typeof type!=='string' || !Object.hasOwn(types,type)) throw Error('Invalid type: '+key)
      models[table][key]=type
      const column='"'+key+'" '+types[type]+' NOT NULL'
      if (!old) cols.push(column)
      else if (!Object.hasOwn(old,key))
        sql.push('ALTER TABLE "wv_'+table+'" ADD COLUMN '+column+' DEFAULT '+(type==='text'?"''":"0"))
    }
    if (!old) {
      sql.push('CREATE TABLE "wv_'+table+'" (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, '+cols.join(', ')+') STRICT')
      sql.push('CREATE INDEX "idx_'+table+'" ON "wv_'+table+'" (owner_id,id)')
    }
  }
  for (const [table,fields] of Object.entries(previous))
    for (const [key,type] of Object.entries(fields))
      if (models[table]?.[key]!==type) throw Error('Refusing destructive change: '+table+'.'+key)
  return {models,sql}
}

export function generate(dir='backend') {
  const folder=dir+'/migrations'
  mkdirSync(folder,{recursive:true})
  const files=readdirSync(folder).filter(n=>n.endsWith('.json')).sort()
  let previous={}
  const filename=i=>String(i+1).padStart(4,'0')+'.json'
  for (const [i,file] of files.entries()) {
    const snapshot=JSON.parse(readFileSync(folder+'/'+file,'utf8'))
    if (file!==filename(i) || JSON.stringify(snapshot)!==JSON.stringify(migration(snapshot.models,previous)))
      throw Error('Broken migration history: '+file)
    previous=snapshot.models
  }
  const next=migration(JSON.parse(readFileSync(dir+'/schema.json','utf8')),previous)
  if (next.sql.length) writeFileSync(folder+'/'+filename(files.length),JSON.stringify(next,null,2)+'\n',{flag:'wx'})
  return {version:files.length+Number(!!next.sql.length),routes:Object.keys(next.models).map(n=>'/api/'+n)}
}
