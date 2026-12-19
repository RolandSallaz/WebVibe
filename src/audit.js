import { chromium } from 'playwright-core'
import axe from 'axe-core'
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { exercise } from './scenarios.js'

export const widths = [360,768,1440]
const virtual = 'http://webvibe.invalid'

export function browserPath() {
  if (process.env.WV_CHROMIUM) {
    if (!existsSync(process.env.WV_CHROMIUM)) throw Error('Invalid WV_CHROMIUM path')
    return process.env.WV_CHROMIUM
  }
  const paths = [process.env.WV_CHROMIUM,chromium.executablePath(),
    '/usr/bin/chromium','/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
      .filter(Boolean).flatMap(p=>[join(p,'Google/Chrome/Application/chrome.exe'),
        join(p,'Microsoft/Edge/Application/msedge.exe')])]
  const installed = paths.find(p=>p && existsSync(p))
  if (installed) return installed
  const cache = dirname(dirname(dirname(chromium.executablePath())))
  if (existsSync(cache)) {
    const suffix = relative(cache,chromium.executablePath()).split(/[\\/]/).slice(1)
    for (const dir of readdirSync(cache).filter(s=>/^chromium-\d+$/.test(s)).sort().reverse()) {
      const file = join(cache,dir,...suffix)
      if (existsSync(file)) return file
    }
  }
}

function installChrome() {
  const cli = fileURLToPath(new URL('cli.js',import.meta.resolve('playwright-core/package.json')))
  const run = spawnSync(process.execPath,[cli,'install','chromium','--no-shell'],
    {stdio:['ignore',2,2],windowsHide:true,timeout:240000})
  if (run.status===0) return browserPath()
}

// Runs inside Chromium. Only return compact diagnostics, never page text.
async function inspectPage() {
  const issues = []
  const add = (code,el,detail) => issues.push({code,at:el?.closest?.('[data-wv-loc]')?.dataset.wvLoc || 'index.html',detail})
  const doc = document.documentElement
  if (doc.scrollWidth > doc.clientWidth+1) add('UI-001',doc,'overflow '+(doc.scrollWidth-doc.clientWidth)+'px')
  if (!document.querySelector('#app > *')) add('UI-002',doc,'empty app')
  const controls = []
  for (const el of document.querySelectorAll('#app *')) {
    const r = el.getBoundingClientRect()
    const css = getComputedStyle(el)
    if (css.visibility==='hidden' || !el.getClientRects().length) continue
    if (el.matches('img') && !el.naturalWidth) add('UI-004',el,'image failed')
    if (!r.width || !r.height) continue
    if (css.color===css.backgroundColor && css.backgroundImage==='none' &&
        [...el.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()))
      add('UI-008',el,'text matches background')
    if ((r.left < -1 || r.right > doc.clientWidth+1) && !el.parentElement.closest('[hidden]'))
      add('UI-003',el,'outside viewport')
    if (el.matches('a[href],button,input:not([type=hidden]),select,textarea,summary')) {
      if (r.width<24 || r.height<24) add('UI-005',el,'small control '+Math.round(r.width)+'x'+Math.round(r.height))
      for (const [other,b] of controls) {
        if (other.contains(el)) continue
        if (Math.min(r.right,b.right)-Math.max(r.left,b.left)>2 &&
            Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>2)
          add('UI-006',el,'overlaps '+(other.dataset.wvLoc||other.localName))
      }
      controls.push([el,r])
    }
  }
  const result = await window.axe.run(document,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']},
    resultTypes:['violations'],elementRef:true
  })
  for (const rule of result.violations)
    for (const node of rule.nodes)
      add('A11Y-'+rule.id,node.element,rule.help)
  return issues
}

export async function audit(files,routes,{screenshots=false,route,subset,tests=[],verify=false,origin=virtual}={}) {
  const paths = subset || (route ? [route] : [...new Set(['/',...Object.keys(routes).filter(k=>k!=='*')])])
  if (paths.some(p=>!p.startsWith('/') || /[\s#?]/.test(p))) throw Error('Expected a hash route such as /preview')
  const executablePath = browserPath() || (verify && !process.env.WV_OFFLINE && installChrome())
  if (!executablePath) throw Error('Install Chromium with npx playwright-core install chromium or set WV_CHROMIUM')
  const report = {pages:[],scenarios:[],issues:[]}
  if (screenshots) {
    mkdirSync('.wv-audit',{recursive:true})
    report.directory = mkdtempSync('.wv-audit/run-')
  }
  const browser = await chromium.launch({executablePath,headless:true,chromiumSandbox:true})
  try {
    async function open(path,width,scheme) {
      const page = await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce',
        colorScheme:scheme,serviceWorkers:'block'})
      page.setDefaultTimeout(10000)
      page.on('pageerror',()=>report.issues.push({path,width,scheme,code:'UI-007',at:'page',detail:'runtime error'}))
      await page.route('**/*',r=>{
        const url = new URL(r.request().url())
        const file = url.pathname==='/' ? 'index.html' : url.pathname.slice(1)
        if (origin!==virtual && url.origin===origin) return r.continue()
        if (url.origin!==origin || !files.has(file)) return r.abort()
        const type = file.endsWith('.js')?'javascript':file.split('.').pop()
        return r.fulfill({headers:{'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"},contentType:'text/'+type+'; charset=utf-8',body:files.get(file)})
      })
      return page
    }
    for (const path of paths) for (const width of widths) for (const scheme of verify?['light','dark']:['light']) {
      const page = await open(path,width,scheme)
      await page.addInitScript({content:axe.source})
      await page.goto(origin + '/#' + path)
      await page.evaluate(()=>document.fonts.ready.then(()=>true))
      const issues = await page.evaluate(inspectPage)
      report.issues.push(...issues.map(issue=>({path,width,scheme,...issue})))
      const entry = {path,width,scheme}
      if (screenshots) {
        entry.file = join(report.directory,'route-'+paths.indexOf(path)+'-'+width+'-'+scheme+'.png')
        await page.screenshot({path:entry.file,fullPage:true,animations:'disabled'})
      }
      if(process.env.WV_DESIGN==='1'){
        const notes=await page.evaluate(()=>{
          const visible=s=>Array.from(document.querySelectorAll(s)).filter(e=>e.getClientRects().length)
          const hints=[]
          const titles=visible('h1')
          if(titles.length!==1||parseFloat(getComputedStyle(titles[0]).fontSize)<=parseFloat(getComputedStyle(document.body).fontSize))hints.push('heading')
          const items=visible('button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],textarea:not(:disabled)')
          if(items.filter(e=>e.getBoundingClientRect().top<innerHeight).length>12)hints.push('crowding')
          if(items.some(e=>parseFloat(getComputedStyle(e.parentElement).gap)<4))hints.push('spacing')
          return {hints,focus:items.some(e=>e.tabIndex>=0)}
        })
        if(notes.focus){
          await page.keyboard.press('Tab')
          if(!await page.evaluate(()=>document.activeElement!==document.body&&document.activeElement.matches(':focus-visible')))notes.hints.push('keyboard')
        }
        entry.hints=notes.hints
      }
      report.pages.push(entry)
      await page.close()
    }
    for (const test of tests) for (const width of [360,1440]) {
      const page = await open(test.route,width,'light')
      const issue = await exercise(page,test,origin)
      if (issue) {
        if (screenshots) {
          issue.file = join(report.directory,'failure-'+report.scenarios.length+'.png')
          await page.screenshot({path:issue.file,fullPage:true})
        }
        report.issues.push({...issue,width})
      }
      report.scenarios.push({name:test.name,width,ok:!issue})
      await page.close()
    }
  } finally { await browser.close() }
  return report
}
