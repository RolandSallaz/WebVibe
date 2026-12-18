import { mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with {type:'json'}

export function create(name,install=true,blank=false,go=false) {
  if (blank && go) throw Error('Choose --blank or --go')
  if (!name || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d|webvibe|node_modules)$/i.test(name))
    throw Error('Use a new lowercase project name, e.g. my-site')
  // Atomic creation: an existing directory (even empty) is never updated.
  mkdirSync(name)
  cpSync(new URL('../webvibe.json',import.meta.url),name+'/webvibe.json')
  cpSync(new URL('../AGENTS.md',import.meta.url),name + '/AGENTS.md',{force:false,errorOnExist:true})
  cpSync(new URL('../.ai/skills/',import.meta.url),name + '/.ai/skills',{recursive:true})
  cpSync(fileURLToPath(new URL(go?'../fullstack/example/':'../example/',import.meta.url)),name + '/example',
    {recursive:true,force:false,errorOnExist:true,
      filter:path=>!blank || /(?:^|[\\/])(example|index\.html|theme\.json)[\\/]?$/.test(path)})
  if (blank) {
    writeFileSync(name + '/example/App.wv','main.wv-container.wv-stack\n  h1.wv-title | Новый сайт\n')
    writeFileSync(name + '/example/theme.css','/* Site styles */\n')
    writeFileSync(name + '/example/scenarios.json','[]\n')
  }
  const project = {
    name,private:true,type:'module',version:'0.1.0',
    scripts:{verify:'wv verify',audit:'wv audit',add:'wv add',dev:'wv dev',start:'wv preview',check:'wv check',build:'wv build',
      index:'wv index',context:'wv context',inspect:'wv inspect',batch:'wv batch',
      map:'wv map',impact:'wv impact',tokens:'wv tokens',skill:'wv skill'},
    devDependencies:{webvibe:'https://codeload.github.com/RolandSallaz/WebVibe/tar.gz/refs/tags/v' + pkg.version}
  }
  if (go) {
    mkdirSync(name + '/backend')
    for (const file of pkg.files.filter(f=>f.startsWith('fullstack/backend/')))
      cpSync(new URL('../'+file,import.meta.url),name+'/'+file.slice('fullstack/'.length))
    Object.assign(project.scripts,{security:'wv security',deploy:'wv deploy',status:'wv status',stop:'wv stop',schema:'wv schema',db:'wv db',users:'wv users',api:'wv api',crud:'wv crud',dev:'wv fullstack',start:'wv fullstack',build:'wv fullstack --build',
      verify:'wv fullstack --verify',test:'wv fullstack --verify'})
  }
  writeFileSync(name + '/package.json',JSON.stringify(project,null,2) + '\n')
  writeFileSync(name + '/.gitignore','node_modules/\ndist/\n.wv-audit/\n.env*\n*.log\n.ai/cache*.json\n.wv-data/\n*.pem\n*.key\n*.sqlite*\nbackend/assets_gen.go\nbin/\n')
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
