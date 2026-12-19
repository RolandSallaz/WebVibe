import {execFileSync,spawn} from 'node:child_process'
import {mkdirSync,mkdtempSync,rmSync,cpSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {browserPath} from '../src/audit.js'
import assert from 'node:assert/strict'

const tmp=mkdtempSync(join(tmpdir(),'keys-'))
const site=join(tmp,'site')
mkdirSync(site)
const listener=createServer().listen(0,'127.0.0.1')
await once(listener,'listening')
const {port}=listener.address()
await new Promise(done=>listener.close(done))
let browser,child
try{
  for(const dir of ['backend','example'])cpSync(dir,join(site,dir),{recursive:true})
  execFileSync('go',['run','testcert/main.go',tmp])
  const env={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('WV_'))),
    WV_DATA:join(tmp,'data'),WV_STATE:join(tmp,'state'),WV_REGISTRATION:'open',
    WV_ORIGIN:'https://localhost:'+port,WV_TLS_KEY:join(tmp,'test.key'),WV_TLS_CERT:join(tmp,'test.pem'),WV_TLS_CA:join(tmp,'test.pem')}
  for(const args of [['generate','auth','--passkeys'],['fullstack','--build']])
    execFileSync(process.execPath,[resolve('../src/cli.js'),...args],{cwd:site,env,windowsHide:true})
  child=spawn(join(site,'bin',process.platform==='win32'?'webvibe.exe':'webvibe'),['serve'],{env,stdio:'inherit',windowsHide:true})
  browser=await chromium.launch({executablePath:browserPath(),chromiumSandbox:true})
  const page=await browser.newPage({ignoreHTTPSErrors:true})
  page.setDefaultTimeout(8000)
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})
  const seen=[]
  page.on('response',r=>{if(r.url().includes('/api/auth/'))seen.push([new URL(r.url()).pathname.split('/').pop(),r.status()])})
  await page.goto(env.WV_ORIGIN)
  const secret=randomUUID()
  const enter=async action=>{
    await page.fill('#name','browser')
    await page.fill('#password',secret)
    await page.click('#'+action)
    await page.waitForSelector('#save')
  }
  try{
    await enter('register')
    await page.fill('#confirm-password',secret)
    await page.click('#enroll')
    await page.getByText('Второй фактор подключён.').waitFor()
    await page.click('#logout')
    await enter('login')
    assert.ok(seen.some(([k,n])=>k==='login'&&n===202))
    assert.ok(seen.some(([k,n])=>k==='confirm'&&n===200))
    console.log('HTTPS WebAuthn registration and second factor OK')
  }catch(e){console.error(seen,await page.textContent('#message'));throw e}
}finally{
  await browser?.close()
  if(child&&child.exitCode===null){child.kill();await once(child,'close')}
  rmSync(tmp,{recursive:true,force:true,maxRetries:5})
}
