import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import pkg from '../package.json' with {type:'json'}
import { snapshot } from './context.js'

const path = '.ai/cache.json'
function fingerprint() {
  const hash = createHash('sha256').update(pkg.version)
  for (const file of ['project','compiler','expressions','policy','design'])
    hash.update(readFileSync(new URL('./' + file + '.js',import.meta.url)))
  return hash.digest('hex')
}

export function indexed() {
  const version = fingerprint()
  mkdirSync('.ai',{recursive:true})
  if (!lstatSync('.ai').isDirectory()) throw Error('Expected local .ai directory')
  let cache = new Map()
  if (lstatSync(path,{throwIfNoEntry:false})?.isFile()) {
    try {
      const {key,entries,checksum} = JSON.parse(readFileSync(path,'utf8'))
      if (key === version && Array.isArray(entries) &&
          createHash('sha256').update(JSON.stringify(entries)).digest('hex') === checksum)
        cache = new Map(entries)
    } catch { /* Discard incomplete cache files. */ }
  }
  const result = snapshot(cache)
  if (result.stats.parsed || result.stats.removed) {
    const entries = [...cache]
    const checksum = createHash('sha256').update(JSON.stringify(entries)).digest('hex')
    const temp = '.ai/cache-' + randomUUID() + '.json'
    writeFileSync(temp,JSON.stringify({key:version,entries,checksum}),{flag:'wx'})
    renameSync(temp,path)
  }
  return result
}
