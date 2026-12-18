import {existsSync,readFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {hash,json} from './agent-state.js'
import {dependencies} from './security.js'

export function firewall(args=[]){
  if(args.some(k=>k!=='--online'))throw Error('Expected --online')
  const result=dependencies('.')
  if(!result.ok)return result
  const base=resolve('.')===resolve(fileURLToPath(new URL('../fullstack',import.meta.url)))?'..':'.'
  const path=f=>f.startsWith('backend/')?f:join(base,f)
  const lock=json(path('package-lock.json'))
  const inputs=['package.json','package-lock.json','backend/go.mod','backend/go.sum'].filter(f=>existsSync(path(f)))
  const pin=hash(JSON.stringify(inputs.map(f=>[f,hash(readFileSync(path(f),'utf8').replaceAll('\r\n','\n'))])))
  const scripts=[],issues=[]
  for(const [path,meta] of Object.entries(lock.packages)){
    if(!path)continue
    if(meta.hasInstallScript)scripts.push(path)
    const url=new URL(meta.resolved)
    if(url.origin!=='https://registry.npmjs.org'&&!(url.origin==='https://codeload.github.com'&&url.pathname.startsWith('/RolandSallaz/WebVibe/tar.gz/refs/tags/v')))issues.push('Untrusted source '+path)
  }
  if(process.env.WV_DEPENDENCY_PIN!==pin)issues.push('Review dependency pin')
  const checks={}
  if(args.includes('--online')){
    function check(bin,params,cwd){
      return spawnSync(bin,params,{cwd,timeout:120000,windowsHide:true,stdio:'ignore',env:{...process.env,GOFLAGS:'',GOWORK:'off',GOTOOLCHAIN:'local'}}).status===0
    }
    checks.npm=process.platform==='win32'?check('cmd.exe',['/d','/c','npm.cmd audit --ignore-scripts'],base):check('npm',['audit','--ignore-scripts'],base)
    if(existsSync('backend/go.mod'))checks.go=check('govulncheck',['./...'],'backend')
    if(!Object.values(checks).every(Boolean))issues.push('Check advisories or tool availability')
  }
  return {ok:!issues.length,pin,scripts,checks,issues}
}
