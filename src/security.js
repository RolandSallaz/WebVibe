import {existsSync,readFileSync,lstatSync,readdirSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import pkg from '../package.json' with {type:'json'}
import baseline from './security-baseline.json' with {type:'json'}

// A change needs review. Never overwrite application code to make a check pass.
export function auditProject(){
  const engine=fileURLToPath(new URL('../',import.meta.url))
  const root=resolve('.')===resolve(engine)?'fullstack':'.'
  const issues=[]
  const report={scope:'project',issues,version:pkg.version,checked:[]}
  if(!existsSync(join(root,'backend/go.mod'))) issues.push('Expected a Go project')
  else{
    for(const [name,hash] of Object.entries(baseline)){
      const path=join(name.startsWith('src/')?engine:root,name)
      const file=lstatSync(path,{throwIfNoEntry:false})
      if(!file?.isFile()||createHash('sha256').update(readFileSync(path,'utf8').replaceAll('\r\n','\n')).digest('hex')!==hash)
        issues.push('Review '+name)
      else report.checked.push(name)
    }
    for(const file of readdirSync(join(root,'backend'))){
      const name='backend/'+file
      if(file.endsWith('.go') && file!=='assets_gen.go' && !Object.hasOwn(baseline,name))issues.push('Review '+name)
    }
    const result=spawnSync('go',['mod','verify'],{cwd:join(root,'backend'),windowsHide:true,encoding:'utf8',
      env:{...process.env,GOWORK:'off',GOTOOLCHAIN:'local'},timeout:60000})
    if(result.status!==0)issues.push('go mod verify failed')
    else report.checked.push('go mod verify')
  }
  report.ok=!issues.length
  return report
}
