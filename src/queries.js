import { createInterface } from 'node:readline'
import { context, diagnostic, snapshot } from './context.js'
import { impact, plan, report, tokens } from './analysis.js'
import { indexed } from './index-cache.js'
import { skill, skills } from './skills.js'

function inspect({index,sources},name,includeSource) {
  if (!sources.has(name)) throw Error('Unknown component')
  const {file,props,state,computed,stores,forms} = index.components[name]
  const source = sources.get(name)
  const links = impact(index,name)
  const guides = ['components']
  if (forms) guides.push('forms','security')
  if (/^ *(?:button|input|textarea|select|a)(?:[ .]|$)/m.test(source)) guides.push('accessibility')
  const result = {file,props,state,computed,stores,forms,...links,sourceTokens:tokens(source),skills:guides}
  for (const key of Object.keys(result)) {
    if (result[key] === undefined || Array.isArray(result[key]) && !result[key].length) delete result[key]
  }
  if (includeSource) result.source = source
  return result
}

export const commands = ['map','context','impact','tokens','skill','inspect','batch']

// Arguments are data. Never dispatch a batch or stdin request to a shell.
export function query(args,load=indexed) {
  if (!Array.isArray(args) || !args.length || args.some(arg=>typeof arg!=='string'))
    throw Error('Expected an array of CLI arguments')
  let current
  const data = () => current ??= load()
  function one([command,name,...rest]) {
    if (command==='context' && name==='--task') {
      if (rest.length===1) return plan(data(),rest[0])
      if (rest.length===3 && rest[1]==='--budget') return plan(data(),rest[0],Number(rest[2]))
      throw Error('Expected --task "description" [--budget N]')
    }
    if (command==='context' || command==='inspect') {
      if (!name || name.startsWith('-') || rest.length>1 || rest.length && rest[0]!=='--source')
        throw Error('Expected component name [--source]')
      const source = rest[0]==='--source'
      return command==='context' ? context(name,source) : inspect(data(),name,source)
    }
    if (!rest.length) {
      if (command==='skill') return name===undefined ? skills : skill(name)
      if (command==='tokens') return report(data(),name)
      if (command==='impact' && name) return impact(data().index,name)
      if (command==='map' && name===undefined) {
        const {components,routes,stores} = data().index
        return {components:Object.keys(components),routes,stores:Object.keys(stores)}
      }
    }
    throw Error('Expected map, context, inspect, impact, tokens or skill with valid arguments')
  }
  if (args[0]!=='batch') return one(args)
  const groups = [[]]
  for (const arg of args.slice(1)) {
    if (arg==='--') groups.push([])
    else groups.at(-1).push(arg)
  }
  if (groups.length>32 || groups.some(group=>!group.length))
    throw Error('Expected 1..32 queries separated by --')
  return groups.map(one)
}

// Process-local session. A fresh snapshot per request, one metadata cache per process.
export async function session(input=process.stdin,output=process.stdout) {
  const cache = new Map()
  for await (const line of createInterface({input,crlfDelay:Infinity})) {
    let args, response
    try {
      args = JSON.parse(line)
      response = {result:query(args,()=>snapshot(cache))}
    } catch (err) {
      response = {error:args===undefined && err instanceof SyntaxError
        ? 'WV-E002 Invalid JSON request' : diagnostic(err)}
    }
    output.write(JSON.stringify(response)+'\n')
  }
}
