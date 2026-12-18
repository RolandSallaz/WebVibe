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

async function main(command, name) {
  if(command==='security'){
    const operation=name&&!name.startsWith('-')?name:''
    if(operation)process.argv.splice(3,1)
    if(['monitor','logs','integrity','quarantine','recover'].includes(operation))command=operation
    else if(!process.argv.includes('--live')&&!process.argv.includes('--ssh')){
      if(process.argv.slice(3).some(a=>a!=='--json'))throw Error('Invalid security arguments')
      const report=operation==='keygen'?(await import('./deploy.js')).keygen():
        (await import('./security.js')).securityReport(operation)
      if(!report.ok)process.exitCode=1
      return console.log(JSON.stringify(report))
    }else if(operation&&operation!=='audit')throw Error('Invalid security operation')
  }
  if (['security','deploy','status','stop','monitor','logs','integrity','quarantine','recover'].includes(command)){
    const args=process.argv.slice(3).filter(a=>command!=='security'||a!=='--live')
    const result=args.includes('--ssh')
      ? await (await import('./ssh.js')).sshDeploy(command,args)
      : await (await import('./deploy.js')).deploy(command,args)
    if(!result.ok) process.exitCode=1
    return console.log(JSON.stringify(result))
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
    return console.log(JSON.stringify(result))
  }
  if (command === 'dev') command = 'preview'
  const usage = [
    'wv verify [--json] (check, browser audit, scenarios, production build)',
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
    const run = origin => audit(files,index.routes,{origin,verify,tests:verify?scenarios():[],
      screenshots:verify || process.argv.includes('--screenshots'),
      route:at<0 ? undefined : process.argv[at+1]})
    const report = stack ? await (await import('./fullstack.js')).verifyGo(run) : await run()
    report.ok = !report.issues.length
    if (verify && report.ok) {
      if (stack) report.binary = binary
      else {
        await main('build')
        report.build = 'dist/'
      }
    }
    if (process.argv.includes('--json')) console.log(JSON.stringify(report))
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
  if (['db','users','api','crud','schema','security','deploy','status','stop'].includes(process.argv[2]) || (['verify','audit','fullstack'].includes(process.argv[2]) && process.argv.includes('--json')))
    console.log(JSON.stringify({ok:false,error:diagnostic(e)}))
  else console.error(diagnostic(e))
  process.exitCode = 1
}
