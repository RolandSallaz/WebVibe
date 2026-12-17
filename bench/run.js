import { getEncoding } from 'js-tiktoken'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { compile as svelte } from 'svelte/compiler'
import { compile } from '../src/compiler.js'
import { context, inspectProject } from '../src/context.js'
import { samples } from './samples.js'

const parser = Parser.extend(jsx())
const encoding = getEncoding('o200k_base')
const count = code => encoding.encode(code.trim().replaceAll('\r\n','\n')).length
const rows = {}
for (const [name,[wv,react,sv]] of Object.entries(samples)) {
  compile(wv,name)
  parser.parse(react,{ecmaVersion:2024,sourceType:'module'})
  svelte(sv,{filename:name + '.svelte',runes:true})
  rows[name] = { WebVibe:count(wv), React:count(react), Svelte:count(sv) }
}
rows.Total = Object.fromEntries(['WebVibe','React','Svelte'].map(k =>
  [k,Object.values(rows).reduce((total,row)=>total+row[k],0)]))
console.table(rows)
const index = inspectProject()
const size = obj => count(JSON.stringify(obj))
console.log('Demo context tokens:',{
  fullIndex:size(index), contract:size(context('Preview')), withSource:size(context('Preview',true))
})
