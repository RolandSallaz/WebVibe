// Run after wv fullstack --build from the fullstack directory.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright-core'
import {browserPath} from '../src/audit.js'
import assert from 'node:assert/strict'

const binary=resolve('bin/webvibe'+(process.platform==='win32'?'.exe':''))
const browser=await chromium.launch({executablePath:browserPath(),chromiumSandbox:true})
const data=mkdtempSync(join(tmpdir(),'wv-restart-'))
async function session(check) {
  const child=spawn(binary,[],{cwd:data,windowsHide:true,
    env:{...process.env,WV_PORT:'0',WV_DATA:data}})
  const closed=once(child,'close')
  try {
    const [buf]=await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)})
    const origin=buf.toString().trim()
    assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
    const page=await browser.newPage()
    page.setDefaultTimeout(5000)
    await page.goto(origin)
    await page.waitForSelector('#register:enabled')
    await check(page)
    await page.close()
  } finally {
    child.kill()
    await closed
  }
}
try {
  async function login(page,button) {
    await page.fill('#name','restart_test')
    await page.fill('#password','fixture-only-passphrase')
    await page.click(button)
    await page.waitForSelector('#field-title')
  }
  await session(async page=>{
    await login(page,'#register')
    await page.fill('#field-title','Календарь')
    await page.fill('#field-days','35')
    await page.click('#save')
    await page.waitForSelector('#records li')
  })
  await session(async page=>{
    await login(page,'#login')
    await page.click('#records button:first-of-type')
    await page.waitForFunction(()=>document.querySelector('#field-title').value==='Календарь')
    assert.equal(await page.inputValue('#field-days'),'35')
  })
  console.log('Chromium → Go → disk → fresh process and browser context OK')
} finally {
  await browser.close()
  rmSync(data,{recursive:true,force:true,maxRetries:3})
}
