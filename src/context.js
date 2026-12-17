import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { compile } from './compiler.js'
import { project } from './project.js'

function checkRoot() {
  if (!lstatSync('example').isDirectory()) throw Error('Expected a local example directory')
}

function regular(file) {
  if (!lstatSync('example/' + file).isFile()) throw Error('Expected regular project files')
}

export function context(name,source=false) {
  if (typeof name !== 'string' || !/^[A-Z]\w*$/.test(name)) throw Error('Invalid component name')
  checkRoot()
  const file = name + '.wv'
  regular(file)
  const code = readFileSync('example/' + file,'utf8').replaceAll('\r\n','\n')
  const info = {file:'example/' + file}
  compile(code,name,info)
  const result = Object.fromEntries(Object.entries(info).filter(([k,v])=>k==='file'||Object.keys(v).length))
  if (source) result.source = code
  return result
}

export function snapshot(cache=new Map()) {
  checkRoot()
  for (const file of readdirSync('example'))
    if (file.endsWith('.wv') || ['forms.json','stores.json'].includes(file)) regular(file)
  return project(cache)
}

export const inspectProject = () => snapshot().index

export function diagnostic(error) {
  if (error.code === 'ENOENT') return 'WV-E404 Missing project file'
  if (error.code === 'EEXIST') return 'WV-E409 Destination already exists'
  if (error instanceof SyntaxError) return 'WV-E002 Invalid project JSON'
  const message = String(error.message).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,180)
  const match = message.match(/^(\w+\.wv):(\d+) (.*)$/)
  if (!match) return 'WV-E001 ' + message
  const [,file,line,detail] = match
  const code = detail.match(/^WV-S\d+/)?.[0] || 'WV-E100'
  return code + ' ' + file + ':' + line + ' ' + detail.replace(/^WV-S\d+ /,'')
    .replace(/^(Invalid expression|Invalid attribute):.*/,'$1')
}
