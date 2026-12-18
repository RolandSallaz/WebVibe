import {existsSync,readFileSync,lstatSync,readdirSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {analyzeJS,analyzeGo} from './ast.js'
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

const rules=[
  [/\b(?:eval|Function)\s*\(/,'Remove dynamic code'],
  [/\b(?:innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML\s*\(|document\.write\s*\(/,'Use textContent'],
  [/\b(?:exec\.Command(?:Context)?|syscall\.Exec|execSync|spawnSync|spawn)\s*\(|['"](?:node:)?child_process['"]/,'Remove process launch'],
  [/-----BEGIN (?:\w+ )?PRIVATE KEY-----|(?:secret|password|api[_-]?key|token)['"]?\s*[:=]\s*['"][^'"]{8,}/i,'Move secret out of source'],
  [/\b(?:Query(?:Row)?|Exec)(?:Context)?\s*\([^,\n;]*(?:\+|Sprintf)|(?:SELECT|UPDATE|DELETE|INSERT)\b[^\n]*\$\{/i,'Bind SQL values'],
  [/\bHandle(?:Func)?\s*\(\s*["'](?:[A-Z]+ )?\/api\/[^,\n]+,\s*(?!\s*(?:requireAuth|authenticated)\b)/,'Require authentication'],
  [/\b(?:fetch|WebSocket|EventSource)\s*\(\s*(?!\s*['"]\/(?!\/))|\b(?:http\.(?:Get|Post|NewRequest)|net\.Dial|[a-zA-Z]+\.Do)\s*\(/,'Use same-origin API or getJSON'],
  [/\batob\s*\(|(?:\\x[\da-f]{2}){12}|[A-Za-z0-9+/]{400}/i,'Review encoded code']
]
function source(path){return readFileSync(path,'utf8').replaceAll('\r\n','\n')}
export function scan(root='.'){
  const issues=[]
  const goFiles=Object.create(null)
  let total=0
  function findings(file,result){
    for(const {Line,Rule} of result.Issues||[])issue(file,Rule,Line,rules[Rule-1]?.[1]||'Fix syntax')
  }
  function issue(file,n,line,fix){
    if(++total<=12)issues.push({code:'WV-G'+n,file,line,fix})
  }
  function visit(dir){
    for(const entry of readdirSync(join(root,dir),{withFileTypes:true})){
      const f=dir+'/'+entry.name
      if(!entry.isFile()&&!entry.isDirectory()){issue(f,9,1,'Remove link');continue}
      if(entry.isDirectory()){visit(f);continue}
      if(!/\.(go|js|mjs|cjs|ts|wv|html|css|json)$/.test(f)||f==='backend/assets_gen.go'||f.endsWith('_test.go'))continue
      const text=source(join(root,f))
      if(f==='backend/security.json'){
        try{
          const p=JSON.parse(text)
          if(p.mode!=='strict'||p.network!=='deny'||Object.keys(p).some(k=>!['mode','network','allow'].includes(k))||
            ('allow' in p&&(!Array.isArray(p.allow)||p.allow.length>32||p.allow.some(h=>typeof h!=='string'||h.length>253||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h)||/^[\d.]+$/.test(h)))))throw Error()
        }catch{issue(f,10,1,'Use strict, deny and optional DNS allow list')}
      }
      if(baseline[f]===createHash('sha256').update(text).digest('hex'))continue
      const js=/\.[cm]?js$/.test(f),go=f.endsWith('.go')
      if(go)goFiles[f]=text
      if(js)findings(f,analyzeJS(text,f.endsWith('.cjs')))
      for(const [i,line] of text.split('\n').entries()){
        if(/^\s*\/\//.test(line))continue
        for(const [j,[pattern,fix]] of rules.entries())if((!js&&!go||j===3||j===7&&!line.includes('atob'))&&pattern.test(line))issue(f,j+1,i+1,fix)
      }
    }
  }
  for(const folder of ['example','backend']){
    const st=lstatSync(join(root,folder),{throwIfNoEntry:false})
    if(st?.isDirectory())visit(folder)
    else if(st)issue(folder,9,1,'Expected directory')
  }
  if(existsSync(join(root,'backend/go.mod'))&&!existsSync(join(root,'backend/security.json')))
    issue('backend/security.json',10,1,'Restore policy')
  for(const [file,result] of Object.entries(analyzeGo(goFiles)))findings(file,result)
  return {ok:!total,total,issues}
}

export function dependencies(root,full=false){
  const issues=[],components=[]
  const base=existsSync(join(root,'package.json'))?root:resolve(root)===resolve(fileURLToPath(new URL('../fullstack',import.meta.url)))?resolve(root,'..'):root
  try{
    const pkg=JSON.parse(source(join(base,'package.json')))
    const lock=JSON.parse(source(join(base,'package-lock.json')))
    if(lock.lockfileVersion<3||!lock.packages?.[''])throw Error()
    for(const group of ['dependencies','devDependencies']){
      if(JSON.stringify(Object.entries(pkg[group]||{}).sort())!==JSON.stringify(Object.entries(lock.packages[''][group]||{}).sort()))issues.push('Stale '+group)
      for(const k of Object.keys(pkg[group]||{}))if(!lock.packages['node_modules/'+k])issues.push('Missing '+k)
    }
    for(const [path,p] of Object.entries(lock.packages))if(path){
      const name=path.split('node_modules/').pop()
      if(!p.version||!/^sha(256|384|512)-[A-Za-z0-9+/]+=*$/.test(p.integrity||'')||!p.resolved?.startsWith('https://'))issues.push('Review '+path)
      components.push({type:'library',name,version:p.version,purl:'pkg:npm/'+name.replace('@','%40')+'@'+p.version})
    }
  }catch{issues.push('Check package-lock.json')}
  const cwd=join(root,'backend')
  if(existsSync(join(cwd,'go.mod'))){
    const env={...process.env,GOWORK:'off',GOTOOLCHAIN:'local',GOFLAGS:''}
    const run=args=>spawnSync('go',args,{cwd,windowsHide:true,encoding:'utf8',env,timeout:60000})
    const list=run(['list','-mod=readonly','-m','-f','{{if not .Main}}{{.Path}} {{.Version}} {{if .Replace}}replaced{{end}}{{end}}','all'])
    if(!existsSync(join(cwd,'go.sum'))||list.status||list.error||run(['mod','verify']).status!==0)issues.push('Check Go modules')
    else for(const row of list.stdout.trim().split('\n').filter(Boolean)){
      const [name,version,replace]=row.trim().split(' ')
      if(!version||replace)issues.push('Review '+name)
      components.push({type:'library',name,version,purl:'pkg:golang/'+name+'@'+version})
    }
  }
  const result={ok:!issues.length,count:components.length,issues:issues.slice(0,12)}
  if(full)result.sbom={bomFormat:'CycloneDX',specVersion:'1.5',version:1,components}
  return result
}

export function securityReport(op){
  const engine=resolve('.')===resolve(fileURLToPath(new URL('../',import.meta.url)))
  const root=engine?'fullstack':'.'
  if(op==='dependencies'||op==='sbom')return dependencies(root,op==='sbom')
  const findings=scan(root)
  if(op==='scan')return findings
  if(!existsSync(join(root,'example')))throw Error('Expected WebVibe project')
  if(op&&op!=='audit')throw Error('Unknown security operation')
  const audit=existsSync(join(root,'backend/go.mod'))?auditProject():{issues:[],checked:[]}
  const deps=dependencies(root)
  const issues=[...findings.issues,...audit.issues,...deps.issues]
  return {ok:!issues.length,issues,checked:audit.checked.length,dependencies:deps.count}
}
