#!/usr/bin/env node
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { project } from './project.js'
import { preview } from './preview.js'
import { create } from './create.js'
import { context, diagnostic } from './context.js'
import { serve } from './mcp.js'
import pkg from '../package.json' with {type:'json'}

function main(command, name) {
  if (command === '--version') return console.log(pkg.version)
  if (command === 'create') return create(name,!process.argv.includes('--no-install'),process.argv.includes('--github'))
  if (command === 'mcp') return serve()
  if (command === 'context') return console.log(JSON.stringify(context(name,process.argv.includes('--source'))))
  if (command === 'dev') command = 'preview'
  const usage = 'wv create <name> [--no-install] [--github] | dev | preview | check | build | index [Component] | context <Component> [--source] | mcp'
  if (!command || command === '--help') return console.log(usage)
  if (!['preview', 'check', 'build', 'index'].includes(command))
    throw Error(usage)
  const { files, definitions, index } = project()
  if (command !== 'check') {
    mkdirSync('.ai',{recursive:true})
    writeFileSync('.ai/project.json', JSON.stringify(index,null,2) + '\n')
  }
  if (command === 'index') {
    const result = name ? index.components[name] : index
    if (!result) throw Error('Unknown component: ' + name)
    return console.log(JSON.stringify(result))
  }
  for (const file of ['index.html','theme.css'])
    files.set(file, readFileSync('example/' + file,'utf8'))
  if (command === 'check') return console.log('WebVibe: OK')
  mkdirSync('dist',{recursive:true})
  for (const [name, data] of files) writeFileSync('dist/' + name, data)
  console.log('Built dist/')
  if (command !== 'preview') return
  createServer((req,res) => {
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Frame-Options','DENY')
    const path = req.url.split('?')[0]
    if (path === '/api/preview' && definitions.project)
      return preview(req,res,definitions.project.input)
    if (path === '/favicon.ico') return res.writeHead(204).end()
    const file = path === '/' ? 'index.html' : path.slice(1)
    if (!files.has(file)) return res.writeHead(404).end()
    const type = file.endsWith('.js') ? 'javascript' : file.split('.').pop()
    res.setHeader('Content-Type', 'text/' + type + '; charset=utf-8')
    res.end(files.get(file))
  }).listen(4173,'127.0.0.1',() => console.log('http://127.0.0.1:4173'))
}

try { main(process.argv[2], process.argv[3]) }
catch (e) { console.error(diagnostic(e)); process.exitCode = 1 }
