import ssh2 from 'ssh2'
import {createHash} from 'node:crypto'
import {readFileSync,rmSync,mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {build,attest} from './deploy.js'

export function sshOptions(target,env=process.env) {
  const match=/^([a-z_][a-z0-9_-]{0,31})@([a-zA-Z0-9][a-zA-Z0-9.-]{0,252})$/.exec(target)
  const pin=env.WV_SSH_FINGERPRINT
  const port=Number(env.WV_SSH_PORT||22)
  if(!match||match[1]==='root'||!Number.isInteger(port)||port<1||port>65535)
    throw Error('Expected non-root user@hostname and valid WV_SSH_PORT')
  if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(pin||'')) throw Error('Set verified WV_SSH_FINGERPRINT (SHA256:...)')
  const auth=env.WV_SSH_KEY?{privateKey:readFileSync(env.WV_SSH_KEY)}:{agent:env.SSH_AUTH_SOCK}
  if(!auth.privateKey&&!auth.agent) throw Error('Set WV_SSH_KEY or use an SSH agent')
  return {username:match[1],host:match[2],port,...auth,readyTimeout:15000,keepaliveInterval:15000,
    hostVerifier:key=>'SHA256:'+createHash('sha256').update(key).digest('base64').replace(/=+$/,'')===pin}
}

// A fixed remote command reads the module on stdin. No project paths, host values,
// secrets or command options are interpolated into shell syntax.
export function execute(options,source) {
  return new Promise((resolve,reject)=>{
    const client=new ssh2.Client()
    let finished=false
    const timer=setTimeout(()=>finish(Error('SSH timed out. Check remote status.')),600000)
    function finish(error,result){
      if(finished) return
      finished=true
      clearTimeout(timer)
      client.end()
      if(error) reject(error)
      else resolve(result)
    }
    client.on('error',e=>finish(Error('SSH: '+e.message)))
    client.on('close',()=>finish(Error('SSH disconnected. Check remote status.')))
    client.once('ready',()=>client.exec('node --input-type=module -',(err,channel)=>{
      if(err) return finish(err)
      let out=''
      channel.stderr.resume()
      channel.on('data',chunk=>{
        out+=chunk
        if(out.length>32768) finish(Error('Unexpected SSH response size'))
      })
      channel.on('error',finish)
      channel.on('close',code=>{
        try{
          const result=JSON.parse(out)
          if(code!==0||typeof result.ok!=='boolean') throw Error()
          finish(null,result)
        }catch{finish(Error('Invalid remote response. Check Node.js and remote status.'))}
      })
      channel.end(source)
    }))
    try{client.connect(options)}catch(err){finish(err)}
  })
}

function linuxBuild(arch){
  build()
  const temp=mkdtempSync(join(tmpdir(),'wv-cross-'))
  try{
    const file=join(temp,'webvibe')
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('WV_')&&k!=='SSH_AUTH_SOCK'))
    const result=spawnSync('go',['build','-mod=readonly','-trimpath','-o',file,'.'],{
      cwd:'backend',windowsHide:true,env:{...env,GOOS:'linux',GOARCH:arch,CGO_ENABLED:'0',GOWORK:'off'},encoding:'utf8'})
    if(result.status!==0) throw Error(result.stderr||'Linux build failed')
    return readFileSync(file)
  }finally{rmSync(temp,{recursive:true,force:true})}
}

export function remoteModule(options,bytes){
  const engine=readFileSync(new URL('./deploy.js',import.meta.url),'utf8')
  const runner=readFileSync(new URL('./remote.mjs',import.meta.url),'utf8')
  const params={...options,digest:createHash('sha256').update(bytes).digest('hex')}
  return engine+'\n'+runner+'\nawait remote('+JSON.stringify(params)+',"'+bytes.toString('base64')+'")\n'
}

export async function sshDeploy(command,args,verified) {
  const at=args.indexOf('--ssh')
  const target=args[at+1]
  const flags=args.filter((_,i)=>i!==at&&i!==at+1)
  if(!target||flags.some(a=>a!=='--json'&&(a!=='--check'||command!=='deploy'))) throw Error('Invalid SSH options')
  const app=process.env.WV_SSH_APP||'default'
  const arch=process.env.WV_SSH_ARCH||'amd64'
  if(!/^[a-z][a-z0-9_-]{0,47}$/.test(app)||!['amd64','arm64'].includes(arch)) throw Error('Invalid SSH app or architecture')
  const options=sshOptions(target)
  const bytes=verified?.bytes??(command==='deploy'?linuxBuild(arch):Buffer.alloc(0))
  return execute(options,remoteModule({app,arch,command,flags,proof:verified?.proof??(command==='deploy'?attest(bytes,app):undefined)},bytes))
}
