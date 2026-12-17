import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { browserPath } from '../src/audit.js'
import { themeVariables } from '../src/design.js'
import { compile } from '../src/compiler.js'
import { templates } from '../src/generate.js'

const cli = fileURLToPath(new URL('../src/cli.js',import.meta.url))
const executablePath = browserPath()
const options = {skip:executablePath ? false : 'Install Chromium or set WV_CHROMIUM'}
function site(t) {
  const temp = mkdtempSync(join(tmpdir(),'wv-design-'))
  t.after(()=>rmSync(temp,{force:true,recursive:true}))
  const base = join(temp,'site')
  function run(...args) {
    return spawnSync(process.execPath,[cli,...args],{
      cwd:args[0]==='create'?temp:base,encoding:'utf8',windowsHide:true,timeout:60000})
  }
  assert.equal(run('create','site','--no-install').status,0)
  const save = (file,source)=>writeFileSync(join(base,'example',file),source)
  return {run,save,base}
}

test('theme tokens validate ranges and choose the foreground for the accent',()=>{
  assert.match(themeVariables({accent:'#ffffff',scheme:'light'}),/--wv-on-accent:#000/)
  assert.match(themeVariables({accent:'#000000',scheme:'dark'}),/--wv-on-accent:#fff/)
  assert.match(themeVariables(),/prefers-color-scheme:dark/)
  for (const value of [{radius:-1},{accent:'red;}'},{scheme:'custom'},{spacing:99},{color:'blue'}])
    assert.throws(()=>themeVariables(value))
})

test('motion options are static and diagnostics stay out of normal builds',()=>{
  const src = 'button animate="fade-up" delay="150" hover="lift" press="scale" | OK'
  assert.match(compile(src),/data-wv-animate/)
  assert.doesNotMatch(compile(src),/wvLoc/)
  assert.match(compile(src,'App',{},true),/App.wv:1/)
  for (const input of ['div animate="spin"','div delay="999"','div hover={true}','div press="jump"'])
    assert.throws(()=>compile(input),/WV-S004/)
})

test('all generators compile, reject traversal and preserve existing components',t=>{
  const {run,save,base} = site(t)
  for (const key of Object.keys(templates)) {
    const result = run('add',key.toLowerCase())
    assert.equal(result.status,0,result.stderr)
    assert.ok(existsSync(join(base,'example',key+'.wv')))
  }
  save('Tabs.wv','p | Keep')
  assert.equal(run('add','tabs').status,1)
  assert.equal(readFileSync(join(base,'example','Tabs.wv'),'utf8'),'p | Keep')
  assert.equal(run('add','card','../Escape').status,1)
  assert.equal(run('add','unknown').status,1)
  assert.equal(run('add','card','ProductCard').status,0)
  assert.equal(run('check').status,0)
  save('theme.json','{"radius":999}')
  assert.equal(run('check').status,1)
})

test('audit identifies layout and accessibility errors by source line',options,t=>{
  const {run,save} = site(t)
  save('App.wv','main\n  h1 | Example\n  button.bad\n  img src="/missing.png"\n  p.faint | Low contrast\n  p.same | Invisible')
  save('theme.css','.bad { width: 10px; height: 10px; padding:0 } .faint {width:2000px;color:#aaa;background:#fff} .same {color:white;background:white}')
  const result = run('audit','--json')
  assert.equal(result.status,1,result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.pages.length,3)
  assert.ok(report.issues.some(i=>i.code==='UI-001'))
  assert.ok(report.issues.some(i=>i.code==='UI-005' && i.at==='App.wv:3'))
  assert.ok(report.issues.some(i=>i.code==='UI-004' && i.at==='App.wv:4'))
  assert.ok(report.issues.some(i=>i.code==='A11Y-button-name' && i.at==='App.wv:3'))
  assert.ok(report.issues.some(i=>i.code==='A11Y-color-contrast'))
  assert.ok(report.issues.some(i=>i.code==='UI-008' && i.at==='App.wv:6'))
})

test('verify returns JSON on compilation failure without writing a production build',t=>{
  const {run,save,base}=site(t)
  save('App.wv','script | bad')
  const result=run('verify','--json')
  assert.equal(result.status,1)
  assert.match(JSON.parse(result.stdout).error,/WV-S001 App.wv:1/)
  assert.ok(!existsSync(join(base,'dist')))
})

test('generated tabs and modal support keyboard navigation and reduced motion',options,async t=>{
  const {run,save,base}=site(t)
  for (const [name,body] of Object.entries(templates)) save(name+'.wv',body)
  save('App.wv',['main.wv-stack','  h1 animate="slide" | Widgets',...Object.keys(templates).map(n=>'  '+n)].join('\n'))
  save('theme.css','')
  const build=run('build')
  assert.equal(build.status,0,build.stderr)
  const browser=await chromium.launch({executablePath,chromiumSandbox:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:360,height:800},reducedMotion:'no-preference'})
  page.setDefaultTimeout(3000)
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  await page.route('**/*',r=>{
    const file = new URL(r.request().url()).pathname.slice(1)
    if (!/^[A-Za-z]+\.(html|css|js)$/.test(file)) return r.abort()
    return r.fulfill({path:join(base,'dist',file)})
  })
  await page.goto('http://demo.invalid/index.html')
  const motion = ()=>page.locator('h1').evaluate(el=>getComputedStyle(el).animationName)
  assert.equal(await motion(),'wv-enter')
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await motion(),'none')
  const opener = page.getByText('Открыть окно')
  await opener.press('Enter')
  await page.locator('dialog').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({state:'hidden'})
  await page.waitForFunction(()=>document.activeElement.textContent==='Открыть окно')
  const tabs=page.getByRole('tab')
  await tabs.first().press('ArrowRight')
  assert.equal(await tabs.last().getAttribute('aria-selected'),'true')
  assert.equal(await page.getByRole('tabpanel').innerText(),'Условия участия')
  await page.keyboard.press('Home')
  assert.equal(await tabs.first().getAttribute('aria-selected'),'true')
  await page.getByRole('switch').press('Space')
  assert.equal(await page.getByRole('switch').getAttribute('aria-checked'),'true')
  assert.deepEqual(errors,[])
})

test('a blank site can generate a component and verify keyboard scenarios without a server',options,t=>{
  const {run,base}=site(t)
  const dir=join(base,'..','blank')
  const created=run('create','blank','--blank','--no-install')
  assert.equal(created.status,0,created.stderr)
  assert.equal(existsSync(join(dir,'example','History.wv')),false)
  const execute=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:'utf8',timeout:60000})
  assert.equal(execute('add','tabs','InfoTabs').status,0)
  const file=name=>join(dir,'example',name)
  writeFileSync(file('App.wv'),'main.wv-container\n  h1 | Test\n  InfoTabs')
  writeFileSync(file('scenarios.json'),JSON.stringify([{name:'keys',route:'/',steps:[
    ['press','button:first-child','ArrowRight'],['focused','button:last-child'],
    ['text','[role=tabpanel]:visible','Условия участия']
  ]}]))
  const result=execute('verify','--json')
  assert.equal(result.status,0,result.stderr+result.stdout)
  const report=JSON.parse(result.stdout)
  assert.equal(report.pages.length,6)
  assert.equal(report.scenarios.length,2)
  assert.ok(report.scenarios.every(r=>r.ok))
  assert.ok(existsSync(join(dir,report.pages[0].file)))
  assert.doesNotMatch(readFileSync(join(dir,'dist','App.js'),'utf8'),/wvLoc/)
})
