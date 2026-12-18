import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import ssh2 from 'ssh2'
const {Server,utils}=ssh2
import {execute,remoteModule,sshOptions} from '../src/ssh.js'

test('SSH rejects ambiguous destinations, extra arguments and missing trust',()=>{
  for(const target of ['root@host','a@-host','guest@site;cmd','user@host 123','--flag'])
    assert.throws(()=>sshOptions(target,{}),/non-root/)
  assert.throws(()=>sshOptions('user@host',{}),/FINGERPRINT/)
})

test('SSH pins the host, verifies the user signature and executes the status module',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wv-ssh-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  const host=utils.generateKeyPairSync('ed25519')
  const user=utils.generateKeyPairSync('ed25519')
  const identity=utils.parseKey(user.public)
  const pin='SHA256:'+createHash('sha256').update(utils.parseKey(host.public).getPublicSSH()).digest('base64').replace(/=+$/,'')
  const key=join(dir,'user.key')
  writeFileSync(key,user.private,{mode:0o600})
  const config=join(dir,'.webvibe')
  mkdirSync(config)
  mkdirSync(join(dir,'data','releases'),{recursive:true,mode:0o700})
  writeFileSync(join(config,'default.json'),JSON.stringify({WV_DATA:join(dir,'data')}),{mode:0o600})
  // Exercise SSH channel flow control with a payload larger than its window.
  const source=remoteModule({command:'status',app:'default',flags:[]},Buffer.alloc(4*1024*1024))
  let commands=0
  const server=new Server({hostKeys:[host.private]},client=>{
    client.on('error',()=>{})
    client.on('authentication',ctx=>{
      if(ctx.method==='publickey' && ctx.username==='deploy' && ctx.key.data.equals(identity.getPublicSSH()) &&
        (!ctx.signature||identity.verify(ctx.blob,ctx.signature)===true)) ctx.accept()
      else ctx.reject()
    })
    client.on('ready',()=>client.on('session',accept=>accept().on('exec',(accept,reject,info)=>{
      if(info.command!=='node --input-type=module -') return reject()
      commands++
      const stream=accept()
      let buf=''
      stream.on('data',b=>{buf+=b})
      stream.on('end',()=>{
        assert.equal(buf.length,source.length)
        assert.ok(buf===source)
        const result=spawnSync(process.execPath,['--input-type=module','-'],{
          input:source,encoding:'utf8',windowsHide:true,cwd:dir,env:{...process.env,HOME:dir,USERPROFILE:dir}})
        assert.equal(result.status,0,result.stderr.slice(-500))
        stream.write(result.stdout)
        stream.exit(0)
        stream.end()
      })
    })))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const opts=sshOptions('deploy@127.0.0.1',{WV_SSH_KEY:key,WV_SSH_PORT:server.address().port,WV_SSH_FINGERPRINT:pin})
  const wrong=sshOptions('deploy@127.0.0.1',{WV_SSH_KEY:key,WV_SSH_PORT:server.address().port,WV_SSH_FINGERPRINT:'SHA256:'+'A'.repeat(43)})
  await assert.rejects(execute(wrong,source),/SSH/)
  assert.equal(commands,0)
  const result=await execute(opts,source)
  if(process.getuid?.()===0) assert.match(result.error,/unprivileged/)
  else assert.deepEqual(result,{ok:true,running:false})
  assert.equal(commands,1)
})
