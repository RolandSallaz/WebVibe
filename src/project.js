import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { compile } from './compiler.js'

export function project() {
  const files = new Map()
  const components = Object.create(null)
  const defaults = existsSync('example/stores.json')
    ? JSON.parse(readFileSync('example/stores.json','utf8')) : {}
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults))
    throw Error('Expected an object in stores.json')
  const stores = Object.create(null)
  for (const [name, value] of Object.entries(defaults)) {
    if (!/^[a-zA-Z_]\w*$/.test(name) || !value || typeof value !== 'object')
      throw Error('Expected a named object or array for store ' + name)
    stores[name] = { fields: Array.isArray(value) ? [] : Object.keys(value), usedBy: [] }
  }
  for (const file of readdirSync('example').filter(f => f.endsWith('.wv')).sort()) {
    const name = file.slice(0,-3)
    const info = { file: 'example/' + file, usedBy: [] }
    files.set(name + '.js', compile(readFileSync(info.file,'utf8'), name, info))
    components[name] = info
    for (const key of info.stores) {
      if (!stores[key]) throw Error(file + ': unknown store ' + key)
      stores[key].usedBy.push(name)
    }
  }
  const active = new Set(), done = new Set()
  function visit(name) {
    if (active.has(name)) throw Error('Circular component: ' + name)
    if (done.has(name)) return
    if (!components[name]) throw Error('Missing ' + name + '.wv')
    active.add(name)
    for (const child of components[name].uses) {
      visit(child)
      components[child].usedBy.push(name)
    }
    active.delete(name)
    done.add(name)
  }
  visit('App')
  for (const name of Object.keys(components)) visit(name)
  const routes = components.App.routes
  for (const info of Object.values(components)) delete info.routes
  for (const file of ['runtime.js','reactivity.js','policy.js','main.js'])
    files.set(file,readFileSync(new URL('./' + file,import.meta.url),'utf8'))
  const names = [...files.keys(),'stores.js'].map(file => file.toLowerCase())
  if (new Set(names).size !== names.length) throw Error('Conflicting module filenames')
  files.set('stores.js','export default JSON.parse(' + JSON.stringify(JSON.stringify(defaults)) + ')')
  return { files, index: { routes, stores, components } }
}
