// Run from the engine checkout, after npm ci. Optional argv[2] is a v1.3 checkout.
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tokens} from '../src/analysis.js'

for(const cwd of [process.argv[2],'.'].filter(Boolean)){
  const measure=args=>tokens(execFileSync(process.execPath,['src/cli.js',...args.split(' ')],{cwd,encoding:'utf8'}).trim())
  const version=JSON.parse(readFileSync(join(cwd,'package.json'))).version
  const flag=version==='1.3.0'?'--json':'--brief'
  console.log({version,agents:tokens(readFileSync(join(cwd,'AGENTS.md'),'utf8').replaceAll('\r\n','\n')),
    inspect:measure('inspect Preview'+(flag==='--brief'?' --brief':'')),
    preview:measure(flag==='--brief'?'inspect Preview --brief':'batch context Preview -- impact Preview -- tokens Preview'),
    security:measure('security '+flag),verify:measure('verify '+flag)})
}
