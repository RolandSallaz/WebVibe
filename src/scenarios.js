import { readFileSync, existsSync } from 'node:fs'

const actions = {reload:2,click:2,focus:2,visible:2,hidden:2,focused:2,fill:3,text:3,value:3,press:3}
export function scenarios() {
  if (!existsSync('example/scenarios.json')) return []
  const tests = JSON.parse(readFileSync('example/scenarios.json','utf8'))
  if (!Array.isArray(tests)) throw Error('Expected an array in scenarios.json')
  for (const test of tests) {
    if (!test || typeof test.name!=='string' || !test.name ||
        typeof test.route!=='string' || !/^\/[^#?\s]*$/.test(test.route) ||
        !Array.isArray(test.steps) || !test.steps.length) throw Error('Invalid scenario')
    for (const step of test.steps) {
      if (!Array.isArray(step) || step.some(a=>typeof a!=='string') ||
          !Object.hasOwn(actions,step[0]) || step.length!==actions[step[0]] || !step[1])
        throw Error('Invalid step in scenario ' + test.name)
    }
  }
  return tests
}

export async function exercise(page,test,origin='http://webvibe.invalid') {
  page.setDefaultTimeout(2500)
  await page.goto(origin + '/#' + test.route)
  for (const [i,[action,selector,arg]] of test.steps.entries()) {
    const el = page.locator(selector)
    try {
      if (action==='reload') await page.reload()
      else if (action==='visible' || action==='hidden') await el.waitFor({state:action})
      else if (action==='text' || action==='value' || action==='focused') {
        await el.waitFor({state:'visible'})
        const deadline = Date.now()+2000
        while (true) {
          const ok = action==='text' ? (await el.innerText()).trim()===arg :
            action==='value' ? await el.inputValue()===arg :
            await el.evaluate(node=>node===document.activeElement)
          if (ok) break
          if (Date.now()>deadline) throw Error('Unmet assertion')
          await new Promise(resolve=>setTimeout(resolve,40))
        }
      } else if (action==='click' || action==='focus') await el[action]()
      else await el[action](action==='fill'?arg.replaceAll('{width}',String(page.viewportSize()?.width)):arg)
    } catch {
      return {path:test.route,code:'FLOW-001',at:'scenarios.json',
        detail:test.name + ' step ' + (i+1) + ' ' + action + ' ' + selector}
    }
  }
}
