import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {tokens} from '../src/analysis.js'
const counts={agents:tokens(readFileSync('AGENTS.md','utf8').replaceAll('\r\n','\n'))}
for(const [key,args] of Object.entries({
  ui:['context','--task','изменить дизайн формы','--budget','500'],
  guard:['context','--task','защита от майнера','--budget','500'],
  component:['context','App'],audit:['security','--json']
})){
  const r=spawnSync(process.execPath,['src/cli.js',...args],{encoding:'utf8'})
  if(r.status)throw Error(r.stdout+r.stderr)
  counts[key]=tokens(r.stdout.trim())
}
console.log(JSON.stringify(counts))
