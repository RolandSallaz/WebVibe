import {parse} from 'acorn'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'

export function analyzeGo(files){
  if(!Object.keys(files).length)return {}
  const {status,stdout}=spawnSync('go',['run',fileURLToPath(new URL('./analyze.go',import.meta.url))],{
    cwd:tmpdir(),input:JSON.stringify(files),encoding:'utf8',timeout:90000,windowsHide:true,
    env:{...process.env,GOFLAGS:'',GOENV:'off',GOWORK:'off',GOTOOLCHAIN:'local',GO111MODULE:'off',CGO_ENABLED:'0',GOPROXY:'off'}
  })
  if(status!==0)throw Error('Go parser unavailable. Check Go in PATH')
  return JSON.parse(stdout)
}

export function analyzeJS(text,common=false){
  const Issues=[],Symbols=[]
  let tree
  try{tree=parse(text,{sourceType:common?'commonjs':'module',ecmaVersion:'latest',locations:true})}
  catch(e){return {Issues:[{Line:e.loc?.line||1,Rule:11}],Symbols}}
  const name=n=>n?.type==='MemberExpression'?(n.computed?n.property.value:n.property.name):n?.name
  function visit(n){
    if(!n||typeof n!=='object')return
    if(Array.isArray(n)){for(const child of n)visit(child);return}
    if(!n.type)return
    const Line=n.loc.start.line
    const warn=Rule=>Issues.push({Line,Rule})
    if(n.type==='FunctionDeclaration'||n.type==='VariableDeclarator'&&['ArrowFunctionExpression','FunctionExpression'].includes(n.init?.type)){
      if(n.id?.name)Symbols.push({Name:n.id.name,Line,End:n.loc.end.line,Start:n.start,Stop:n.end})
    }
    if(n.type==='AssignmentExpression'&&['innerHTML','outerHTML'].includes(name(n.left)))warn(2)
    if(['CallExpression','NewExpression'].includes(n.type)){
      const fn=name(n.callee)
      if(['eval','Function'].includes(fn))warn(1)
      if(fn==='insertAdjacentHTML'||fn==='write'&&name(n.callee.object)==='document')warn(2)
      if(['spawn','spawnSync','execSync'].includes(fn))warn(3)
      if(['fetch','WebSocket','EventSource'].includes(fn)){
        let url=n.arguments[0]
        while(url?.type==='BinaryExpression'&&url.operator==='+')url=url.left
        if(!/^\/(?![\\/])/.test(url?.value||''))warn(7)
      }
      if(fn==='atob')warn(8)
    }
    if(['ImportDeclaration','ImportExpression'].includes(n.type)&&/^(node:)?child_process$/.test(n.source?.value))warn(3)
    for(const item of Object.values(n))visit(item)
  }
  visit(tree)
  return {Issues,Symbols}
}
