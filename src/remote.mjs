// Appended to the deployment module for execution on the target.
import {homedir} from 'node:os'
import {createHash} from 'node:crypto'
async function remote({app,arch,command,flags,digest,proof},encoded) {
  let candidate
  try {
    if(Number(process.versions.node.split('.')[0])<22) throw Error('Node.js 22+ required')
    if(process.getuid?.()===0) throw Error('Use an unprivileged account')
    const configFile=join(homedir(),'.webvibe',app+'.json')
    const info=lstatSync(configFile)
    if(!info.isFile()||(process.platform!=='win32'&&(info.mode&0o077))) throw Error('Expected private VPS config (0600)')
    const config=JSON.parse(readFileSync(configFile,'utf8'))
    for(const k of Object.keys(process.env)) if(k.startsWith('WV_')) delete process.env[k]
    for(const [k,v] of Object.entries(config)){
      if(!/^WV_(ALERT|VAULT|VAULT_KEY|VERIFY_KEY|DATA|CGROUP|BIND|LISTEN_PORT|ORIGIN|REGISTRATION|TLS_CERT|TLS_KEY|TLS_CA|ACME_EMAIL|ACME_AGREE)$/.test(k)||typeof v!=='string')
        throw Error('Unknown VPS config option')
      process.env[k]=v
    }
    process.env.WV_SSH_APP=app
    if(command==='deploy'){
      if(process.platform!=='linux'||process.arch!==(arch==='amd64'?'x64':'arm64')) throw Error('Expected matching Linux VPS architecture')
      const binary=Buffer.from(encoded,'base64')
      if(!binary.length||createHash('sha256').update(binary).digest('hex')!==digest) throw Error('Artifact checksum mismatch')
      const file=join(homedir(),'.webvibe','candidate-'+randomUUID())
      writeFileSync(file,binary,{flag:'wx',mode:0o700})
      candidate=file
    }
    console.log(JSON.stringify(await deploy(command,flags,candidate,proof)))
  }catch(e){console.log(JSON.stringify({ok:false,error:e.message}))}
  finally{if(candidate)rmSync(candidate,{force:true})}
}
