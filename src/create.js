import { mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with {type:'json'}

export function create(name,install=true,github=false) {
  if (!name || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d|webvibe|node_modules)$/i.test(name))
    throw Error('Use a new lowercase project name, e.g. my-site')
  // Atomic creation: an existing directory (even empty) is never updated.
  mkdirSync(name)
  cpSync(new URL('../AGENTS.md',import.meta.url),name + '/AGENTS.md',{force:false,errorOnExist:true})
  cpSync(new URL('../.ai/skills/',import.meta.url),name + '/.ai/skills',{recursive:true})
  cpSync(fileURLToPath(new URL('../example/',import.meta.url)),name + '/example',
    {recursive:true,force:false,errorOnExist:true})
  const project = {
    name,private:true,type:'module',version:'0.1.0',
    scripts:{dev:'wv dev',start:'wv preview',check:'wv check',build:'wv build',
      index:'wv index',context:'wv context',inspect:'wv inspect',batch:'wv batch',
      map:'wv map',impact:'wv impact',tokens:'wv tokens',skill:'wv skill'},
    devDependencies:{webvibe:github
      ? 'https://codeload.github.com/RolandSallaz/WebVibe/tar.gz/refs/tags/v' + pkg.version
      : pkg.version}
  }
  writeFileSync(name + '/package.json',JSON.stringify(project,null,2) + '\n')
  writeFileSync(name + '/.gitignore','node_modules/\ndist/\n.env*\n*.log\n.ai/cache*.json\n')
  if (install) {
    const args = ['install','--ignore-scripts','--no-fund','--no-audit']
    const options = {cwd:name,stdio:'inherit',windowsHide:true}
    const result = process.platform === 'win32'
      ? spawnSync('cmd.exe',['/d','/c','npm.cmd',...args],options)
      : spawnSync('npm',args,options)
    if (result.status !== 0) throw Error('Created ' + name + '. Install failed. Run npm install inside the project.')
  }
  console.log('cd ' + name + (install ? '' : '\nnpm install') + '\nnpm run dev')
}
