import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {containerArgs} from './autonomy.js'
import {firewall} from './firewall.js'
import {attest,deploy} from './deploy.js'
import {hash,inventory,fingerprints,record} from './agent-state.js'
import {auditProject,scan} from './security.js'

export function checkedArtifact(raw){
  const report=JSON.parse(raw)
  const bytes=Buffer.from(report.artifact||'','base64')
  if(!report.ok||report.partial||!report.pages?.length||report.issues?.length!==0||
      !bytes.length||bytes.length>128*1024*1024||hash(bytes)!==report.verifiedSHA256)
    throw Error('Missing or changed verified artifact')
  return bytes
}

export async function ship(args){
  const image=process.env.WV_SANDBOX_IMAGE
  const arch=process.env.WV_SSH_ARCH||'amd64'
  const ssh=args.includes('--ssh')
  const at=args.indexOf('--ssh')
  if(args.some((a,i)=>!(ssh&&(i===at||i===at+1))&&a!=='--check'&&a!=='--json'))throw Error('Invalid ship options')
  const target=ssh?args[args.indexOf('--ssh')+1]:'local'
  if(!['amd64','arm64'].includes(arch)||!target||target!==process.env.WV_SHIP_TARGET)throw Error('Set approved WV_SHIP_TARGET and Linux architecture')
  if(!ssh&&process.platform!=='linux')throw Error('Local ship requires Linux')
  const temp=mkdtempSync(join(tmpdir(),'wv-ship-'))
  try{
    const dir=join(temp,'input')
    const docker=containerArgs(dir,image)
    docker.splice(1,0,'--platform=linux/'+arch)
    docker[docker.length-1]+=' --artifact'
    const files=inventory()
    const source=hash(JSON.stringify(fingerprints(files)))
    if(!files['backend/watch.go']||!scan().ok||!auditProject().ok||!firewall().ok)throw Error('Check source and dependency pin')
    for(const [name,data] of Object.entries(files)){
      const f=join(dir,name)
      mkdirSync(dirname(f),{recursive:true,mode:0o755})
      writeFileSync(f,data,{flag:'wx',mode:0o644})
    }
    const env=Object.fromEntries(['PATH','SystemRoot','HOME','USERPROFILE','TEMP','TMP','WINDIR','LOCALAPPDATA'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]))
    const result=spawnSync('docker',docker,{encoding:'utf8',env,timeout:180000,windowsHide:true,maxBuffer:192*1024*1024})
    if(result.status!==0)throw Error('Isolated build failed. Check Docker, pinned image and tests')
    const bytes=checkedArtifact(result.stdout)
    if(hash(JSON.stringify(fingerprints(inventory())))!==source||!auditProject().ok||!firewall().ok)throw Error('Inputs changed during verification')
    const origin={image,source,arch,dependencies:process.env.WV_DEPENDENCY_PIN}
    const proof=attest(bytes,process.env.WV_SSH_APP||'default',origin)
    record('verified-build',[source,hash(bytes)])
    if(ssh)return (await import('./ssh.js')).sshDeploy('deploy',args,{bytes,proof})
    const bin=join(temp,'app')
    writeFileSync(bin,bytes,{flag:'wx',mode:0o700})
    return await deploy('deploy',args,bin,proof)
  }finally{rmSync(temp,{recursive:true,force:true})}
}
