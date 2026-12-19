#!/usr/bin/env node
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { project } from './project.js'
import { preview,previewAllowed } from './preview.js'
import { create } from './create.js'
import { diagnostic } from './context.js'
import { indexed } from './index-cache.js'
import { commands, query, session } from './queries.js'
import { styles } from './design.js'
import { scenarios } from './scenarios.js'
import pkg from '../package.json' with {type:'json'}

import {brief,profile,delta,smart,symbol,explain} from './intelligence.js'
import {hash} from './agent-state.js'
import {tokens} from './analysis.js'

const compact=process.argv.includes('--brief')
if(compact)process.argv.splice(process.argv.indexOf('--brief'),1)
function print(result){
  if(result?.ok===false)process.exitCode=1
  console.log(JSON.stringify(compact?brief(result):result))
}
async function main(command, name) {
  const rest=process.argv.slice(3)
  if(command==='native'&&name==='build')return print((await import('./ast.js')).buildAnalyzer())
  if(command==='ship')return print(await (await import('./ship.js')).ship(rest))
  if(command==='security'&&['lockdown','unlock','block','unblock'].includes(name)){
    const args=rest.slice(1)
    const op=name.endsWith('block')?name+'-'+args.shift():name
    if(op.endsWith('-undefined'))throw Error('Expected API model')
    return print(args.includes('--ssh')?await (await import('./ssh.js')).sshDeploy(op,args):await (await import('./deploy.js')).deploy(op,args))
  }
  if(['patch','autopilot','tasks','progress','resume','generate','rollback','diagnose','heal','refactor','design'].includes(command))
    return print(await (await import('./core.js')).core(command,rest))
  if(['plan','auto','doctor','fix','test','checkpoint','restore','diff','review','ready','trail','memory','sandbox'].includes(command))
    return print(await (await import('./autonomy.js')).run(command,rest))
  if(['vault','backup'].includes(command))return print(await (await import('./storage.js')).manage(command,rest))
  if(command==='security'&&name==='firewall')return print((await import('./firewall.js')).firewall(rest.slice(1)))
  if(command==='symbol')return print(symbol(name,rest.includes('--contract')))
  if(command==='explain')return print(explain(name))
  if(command==='context'&&name==='--delta')return print(delta(rest.includes('--semantic')))
  if(command==='tokens'&&name==='--profile')return print(profile())
  if(command==='context'&&name==='--task'&&[2,4].includes(rest.length)&&(rest.length===2||rest[2]==='--budget'))
    return print(smart(rest[1],rest[3]===undefined?undefined:Number(rest[3])))
  if(command==='tokens'&&name==='--budget'){
    const budget=Number(rest[1])
    if(!Number.isInteger(budget)||budget<1)throw Error('Expected positive budget')
    const used=tokens(readFileSync(0,'utf8').trim())
    return print({ok:used<=budget,used,budget})
  }
  if(command==='security'){
    const operation=name&&!name.startsWith('-')?name:''
    if(operation)process.argv.splice(3,1)
    if(['monitor','logs','integrity','quarantine','recover'].includes(operation))command=operation
    else if(!process.argv.includes('--live')&&!process.argv.includes('--ssh')){
      if(process.argv.slice(3).some(a=>a!=='--json'))throw Error('Invalid security arguments')
      const report=operation==='keygen'?(await import('./deploy.js')).keygen():
        (await import('./security.js')).securityReport(operation)
      if(!report.ok)process.exitCode=1
      return print(report)
    }else if(operation&&operation!=='audit')throw Error('Invalid security operation')
  }
  if (['security','deploy','status','stop','monitor','logs','integrity','quarantine','recover'].includes(command)){
    const args=process.argv.slice(3).filter(a=>command!=='security'||a!=='--live')
    const result=args.includes('--ssh')
      ? await (await import('./ssh.js')).sshDeploy(command,args)
      : await (await import('./deploy.js')).deploy(command,args)
    if(!result.ok) process.exitCode=1
    return print(result)
  }
  if (command === '--version') return console.log(pkg.version)
  if (['db','users','api'].includes(command)) return (await import('./fullstack.js')).manage(process.argv.slice(2))
  if (command === 'schema' || command === 'crud') {
    if (process.argv.slice(3).some(arg=>arg!=='--json')) throw Error('Unexpected option')
    const {generate,migration}=await import('./crud.js')
    const result=command==='schema'?migration(JSON.parse(readFileSync('backend/schema.json','utf8'))).models:generate()
    return console.log(JSON.stringify(result))
  }
  if (command === 'add') return console.log((await import('./generate.js')).add(name,process.argv[4]))
  if (command === 'create') return create(name,!process.argv.includes('--no-install'),process.argv.includes('--blank'),process.argv.includes('--go'))
  if (command === 'mcp') return (await import('./mcp.js')).serve()
  if (command === 'daemon') return session()
  if (commands.includes(command)) {
    const result = query(process.argv.slice(2))
    if (command === 'skill') return console.log(name ? result : result.join(' '))
    return print(result)
  }
  if (command === 'dev') command = 'preview'
  const usage = [
    'wv ship [--check] [--ssh user@host] | security lockdown|unlock|block MODEL|unblock MODEL | vault rotate NAME',
    'wv autopilot TASK [--budget N] | tasks | progress [--file FILE] | resume [--patch|--budget N] | rollback ID',
    'wv patch [--base FILE | Component text class label | Model add field:type] | refactor Component oldClass newClass',
    'wv generate resource Model field:type... | generate app | generate profile | generate auth --passkeys | generate admin Model...',
    'wv design audit|diff [--trusted] | design fix key value | diagnose | heal | users role login role',
    'wv plan TASK | auto TASK [--apply|--session] | doctor | fix | review | ready | test --changed | sandbox',
    'wv checkpoint | diff [id] | restore [id] | trail | memory | context --delta [--semantic] | symbol [file.function] [--contract]',
    'wv native build | tokens --profile | tokens --budget N < input | explain CODE | security firewall [--online] | vault init|put|rotate|list | backup create|verify|restore|drill',
    'wv verify [--json|--brief] (check, browser audit, scenarios, production build)',
    'wv add --list | add <template> [Name] | audit [--route /path] [--screenshots] [--json]',
    'wv create <name> [--blank | --go] [--no-install] | dev | preview | check [--compact] | build',
    'wv db status | db migrate | users list | users create | users revoke <login>',
    'wv api GET|POST|PUT|DELETE <model>[/id] (JSON credentials and data on stdin)',
    'wv schema | wv crud (generate API and SQLite migration from backend/schema.json)',
    'wv security [scan|audit|dependencies|sbom|keygen] | security monitor|logs|integrity|quarantine|recover',
    'wv security [--live] [--ssh user@host] [--json]',
    'wv deploy [--check] | status | stop (each supports --ssh user@host, JSON with TLS status)',
    'wv fullstack [--build | --verify] [--json] (trusted Go projects only)',
    'wv map | inspect <Component> [--source] | context <Component> [--source]',
    'wv context --task "..." [--budget N] | impact <Component> | skill [name]',
    'wv index [Component] [--stats] | tokens [Component]',
    'wv batch <query> -- <query> ... | daemon (JSON lines over stdin)',
    'Optional adapter: wv mcp'
  ].join('\n')
  if (!command || command === '--help') return console.log(usage)
  if (!['fullstack', 'preview', 'check', 'build', 'index','audit','verify'].includes(command))
    throw Error(usage)
  const stack = command==='fullstack'
  const verify = command==='verify' || (stack && process.argv.includes('--verify'))
  const testing = verify || command==='audit'
  if(stack||verify||command==='build'){
    const result=(await import('./security.js')).scan('.')
    if(!result.ok){
      process.exitCode=1
      return console.log(JSON.stringify(result))
    }
  }
  const { files, definitions, index, stats } = command === 'index' ? indexed() : project(undefined,{audit:testing})
  if (command !== 'check' && !testing) {
    mkdirSync('.ai',{recursive:true})
    writeFileSync('.ai/project.json', JSON.stringify(index,null,2) + '\n')
  }
  if (command === 'index') {
    const result = name && name !== '--stats' ? index.components[name] : index
    if (!result) throw Error('Unknown component: ' + name)
    return console.log(JSON.stringify(process.argv.includes('--stats') ? {stats,index:result} : result))
  }
  files.set('index.html',readFileSync('example/index.html','utf8'))
  files.set('theme.css',styles())
  let binary
  if (stack) {
    const {compileGo,serveGo} = await import('./fullstack.js')
    const clean = verify ? project().files : files
    for (const key of ['index.html','theme.css']) clean.set(key,files.get(key))
    binary = compileGo(clean)
    if (!verify) return process.argv.includes('--build') ? console.log('Built bin/webvibe') : serveGo()
  }
  if (testing) {
    const at = process.argv.indexOf('--route')
    if (verify && at>=0) throw Error('Use audit --route for partial checks')
    if (at>=0 && !process.argv[at+1]) throw Error('Missing route')
    const {audit} = await import('./audit.js')
    const subset=command==='verify'&&process.argv.includes('--subset')?JSON.parse(process.argv[process.argv.indexOf('--subset')+1]):null
    if(subset&&(!Array.isArray(subset)||!subset.length||subset.some(p=>!Object.hasOwn(index.routes,p))))throw Error('Invalid route subset')
    const run = origin => audit(files,index.routes,{origin,verify,subset,tests:verify?scenarios().filter(s=>!subset||subset.includes(s.route)):[],
      screenshots:verify || process.argv.includes('--screenshots'),
      route:at<0 ? undefined : process.argv[at+1]})
    const digest=stack?hash(readFileSync(binary)):null
    const report = stack ? await (await import('./fullstack.js')).verifyGo(run) : await run()
    report.ok = !report.issues.length
    if(subset)report.partial=true
    if (verify && report.ok && !subset) {
      if (stack) {
        const bytes=readFileSync(binary)
        if(hash(bytes)!==digest)throw Error('Artifact changed during verification')
        report.binary=binary
        report.verifiedSHA256=digest
        if(process.argv.includes('--artifact'))report.artifact=bytes.toString('base64')
      }
      else {
        await main('build')
        report.build = 'dist/'
      }
    }
    if (compact||process.argv.includes('--json')) print(report)
    else {
      for (const i of report.issues) console.log(i.code,i.at,i.path+'@'+i.width,i.scheme||'',i.detail)
      console.log('WebVibe:',report.pages.length,'views,',report.scenarios.length,'scenarios,',report.issues.length,'issues',report.directory || '')
    }
    if (report.issues.length) process.exitCode = 1
    return
  }
  if (command === 'check') {
    scenarios()
    return console.log(name === '--compact' ? 'OK' : 'WebVibe: OK')
  }
  mkdirSync('dist',{recursive:true})
  for (const [name, data] of files) writeFileSync('dist/' + name, data)
  if (!['verify','fullstack'].includes(process.argv[2])) console.log('Built dist/')
  if (command !== 'preview') return
  createServer((req,res) => {
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Cache-Control','no-store')
    if (!previewAllowed(req)) return res.writeHead(403).end()
    const path = req.url.split('?')[0]
    if (path === '/api/preview' && definitions.project)
      return preview(req,res,definitions.project.input)
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405,{Allow:'GET, HEAD'}).end()
    if (path === '/favicon.ico') return res.writeHead(204).end()
    const file = path === '/' ? 'index.html' : path.slice(1)
    if (!files.has(file)) return res.writeHead(404).end()
    const type = file.endsWith('.js') ? 'javascript' : file.split('.').pop()
    res.setHeader('Content-Type', 'text/' + type + '; charset=utf-8')
    res.end(files.get(file))
  }).listen(4173,'127.0.0.1',() => console.log('http://127.0.0.1:4173'))
}

try { await main(process.argv[2], process.argv[3]) }
catch (e) {
  if (compact||['ship','patch','autopilot','tasks','progress','resume','generate','rollback','diagnose','heal','refactor','design','plan','auto','doctor','fix','test','checkpoint','restore','diff','review','ready','trail','memory','sandbox','vault','backup','db','users','api','crud','schema','security','deploy','status','stop'].includes(process.argv[2]) || (['verify','audit','fullstack'].includes(process.argv[2]) && process.argv.includes('--json')))
    console.log(JSON.stringify({ok:false,error:diagnostic(e)}))
  else console.error(diagnostic(e))
  process.exitCode = 1
}
