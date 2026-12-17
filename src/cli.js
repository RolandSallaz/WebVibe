#!/usr/bin/env node
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { compile } from './compiler.js'

function main(command) {
  if (!['preview', 'check', 'build'].includes(command))
    throw Error('Usage: wv check | build | preview')
  const files = new Map()
  for (const file of readdirSync('example').filter(f => f.endsWith('.wv'))) {
    const name = file.slice(0,-3)
    files.set(name + '.js', compile(readFileSync('example/' + file,'utf8'), name))
  }
  const active = new Set(), done = new Set()
  function visit(name) {
    if (active.has(name)) throw Error('Circular component: ' + name)
    if (done.has(name)) return
    if (!files.has(name)) throw Error('Missing ' + name.replace(/\.js$/,'.wv'))
    active.add(name)
    for (const [,child] of files.get(name).matchAll(/^import (\w+) from/gm))
      visit(child + '.js')
    active.delete(name)
    done.add(name)
  }
  visit('App.js')
  for (const file of files.keys()) visit(file)
  for (const file of ['index.html','theme.css'])
    files.set(file, readFileSync('example/' + file,'utf8'))
  if (command === 'check') return console.log('WebVibe: OK')
  mkdirSync('dist',{recursive:true})
  for (const [name, data] of files) writeFileSync('dist/' + name, data)
  console.log('Built dist/')
  if (command !== 'preview') return
  createServer((req,res) => {
    const path = req.url.split('?')[0]
    const file = path === '/' ? 'index.html' : path.slice(1)
    if (!files.has(file)) return res.writeHead(404).end()
    const type = file.endsWith('.js') ? 'javascript' : file.split('.').pop()
    res.setHeader('Content-Type', 'text/' + type + '; charset=utf-8')
    res.end(files.get(file))
  }).listen(4173,'127.0.0.1',() => console.log('http://127.0.0.1:4173'))
}

try { main(process.argv[2]) }
catch (e) { console.error(e.message); process.exitCode = 1 }
