import { createRequire } from 'node:module'
import { suggest } from './skills.js'

const require = createRequire(import.meta.url)
let encoder
export function tokens(value) {
  encoder ??= require('js-tiktoken').getEncoding('o200k_base')
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return encoder.encode(text,[],[]).length
}

function walk(components,start,edge) {
  const found = new Set([start])
  for (const name of found)
    for (const next of components[name][edge]) found.add(next)
  return found
}

export function impact({components,routes,stores},name) {
  if (!Object.hasOwn(components,name)) throw Error('Unknown component')
  const parents = walk(components,name,'usedBy')
  const affectedRoutes = Object.keys(routes).filter(path=>name==='App'||parents.has(routes[path]))
  parents.delete(name)
  const shared = new Set(components[name].stores.flatMap(key=>stores[key].usedBy))
  shared.delete(name)
  return {name,uses:components[name].uses,usedBy:components[name].usedBy,
    ancestors:[...parents],routes:affectedRoutes,sharedStoresWith:[...shared]}
}

export function report({index,sources},name) {
  if (name!==undefined && !sources.has(name)) throw Error('Unknown component')
  const reachable = walk(index.components,'App','uses')
  const groups = new Map(), sizes = []
  let sourceTokens = 0
  for (const [component,source] of sources) {
    if (name!==undefined && name!==component) continue
    const count = tokens(source)
    sourceTokens += count
    sizes.push({name:component,tokens:count})
    if (!groups.has(source)) groups.set(source,[])
    groups.get(source).push(component)
  }
  const duplicates = [...groups.values()].filter(group=>group.length>1)
  return {encoding:'o200k_base',sourceTokens,indexTokens:tokens(name?index.components[name]:index),
    components:sizes.sort((a,b)=>b.tokens-a.tokens),
    unreachable:sizes.filter(row=>!reachable.has(row.name)).map(row=>row.name),duplicates}
}

const words = text => text.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  .match(/[\p{L}\d]+/gu) || []
const aliases = [
  ['корзин','cart','basket'],['товар','product'],['счёт','счет','counter','count'],
  ['истор','history'],['форм','form','useform'],['проект','project'],['предпросмотр','preview'],
  ['каталог','catalog'],['вход','логин','login'],['поиск','search'],['ошиб','error']
]
function keywords(task) {
  const keys = new Set(words(task).filter(w=>w.length>=3))
  for (const group of aliases)
    if ([...keys].some(w=>group.some(prefix=>w.startsWith(prefix))))
      for (const word of group) keys.add(word)
  return [...keys]
}

// Score local evidence first. Add immediate neighbors without exposing template text.
export function plan({index,sources},task,budget=500) {
  if (typeof task!=='string' || !task.trim() || task.length>1000) throw Error('Expected task (1..1000 characters)')
  if (!Number.isInteger(budget) || budget<64 || budget>8192) throw Error('Expected budget 64..8192')
  const {components,routes} = index
  const terms = keywords(task)
  const skills = suggest(task)
  const scores = new Map()
  const byComponent = new Map()
  for (const [path,name] of Object.entries(routes)) {
    if (!byComponent.has(name)) byComponent.set(name,[])
    byComponent.get(name).push(path)
  }
  const paths = name => byComponent.get(name) || []
  for (const [name,info] of Object.entries(components)) {
    const labels = words([name,...paths(name)].join(' '))
    const fields = words([info.props,info.state,info.computed,info.stores,
      Object.entries(info.forms||{})].join(' '))
    const body = new Set(words(sources.get(name)))
    let score = task.toLowerCase().includes(name.toLowerCase()) ? 25 : 0
    for (const term of terms) {
      if (labels.includes(term)) score += 10
      else if (fields.includes(term)) score += 5
      else if (body.has(term)) score += 2
    }
    if (info.forms && skills.includes('forms')) score += 12
    if (score) scores.set(name,score)
  }
  for (const name of [...scores.keys()]) {
    const info = components[name]
    for (const linked of [...info.uses,...info.usedBy])
      if (!scores.has(linked)) scores.set(linked,1)
  }
  const result = {skills,components:[],truncated:false}
  if (!scores.size) {
    result.fallback = true
    scores.set('App',0)
    if (!skills.length) skills.push('components')
  }
  if (tokens(result)>budget) { result.skills=[]; result.truncated=true }
  for (const [name] of [...scores].sort((a,b)=>b[1]-a[1])) {
    const c = components[name]
    const item = {name,routes:paths(name),stores:c.stores,props:c.props,uses:c.uses,forms:c.forms}
    for (const k of Object.keys(item)) if (!item[k] || !Object.keys(item[k]).length) delete item[k]
    result.components.push(item)
    if (tokens(result)>budget) {
      result.truncated = true
      result.components.pop()
      result.components.push({name})
      if (tokens(result)>budget) { result.components.pop(); break }
    }
  }
  return result
}
