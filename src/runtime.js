import { batch, reactive, scope, cleanup } from './reactivity.js'

export function read(obj,key) {
  if (obj == null) return undefined
  const boxed = Object(obj)
  if (!(key in boxed) || !Object.hasOwn(boxed,key)) return undefined
  return boxed[key]
}

export function target(obj) {
  if (!obj || typeof obj !== 'object') throw Error('Expected a data object')
  return obj
}

export function mutate(array,method,args) {
  if (!Array.isArray(array)) throw Error('Expected an array')
  return Array.prototype[method].apply(array,args)
}

export function mount(root, props, factory, initialStores) {
  const win = root.ownerDocument.defaultView
  const ctx = reactive({ stores: structuredClone(initialStores), path: win.location.hash.slice(1) || '/' })
  function markPage() {
    for (const link of root.querySelectorAll('nav a[href^="#/"]')) {
      if (link.getAttribute('href') === '#' + ctx.path) link.setAttribute('aria-current','page')
      else link.removeAttribute('aria-current')
    }
  }
  const navigate = () => {
    ctx.path = win.location.hash.slice(1) || '/'
    markPage()
    const title = root.querySelector('main h1')
    if (title) {
      if (!title.hasAttribute('tabindex')) title.tabIndex = -1
      title.focus()
    }
  }
  const fragment = root.ownerDocument.createDocumentFragment()
  const { value: update, dispose } = scope(() => factory(fragment, props, ctx))
  const start = root.ownerDocument.createComment('wv')
  const end = root.ownerDocument.createComment('/wv')
  root.append(start, fragment, end)
  markPage()
  win.addEventListener('hashchange', navigate)
  update.stores = ctx.stores
  update.batch = batch
  update.destroy = () => {
    win.removeEventListener('hashchange', navigate)
    dispose()
    if (start.parentNode) removeRange(start, end)
  }
  return update
}

function removeRange(start, end) {
  const range = start.ownerDocument.createRange()
  range.setStartBefore(start)
  range.setEndAfter(end)
  range.deleteContents()
}

// Each key owns a range, including any nested components or empty branches.
export function repeat(parent, create) {
  const doc = parent.ownerDocument
  const anchor = doc.createComment('end')
  parent.append(anchor)
  let rows = new Map()
  return (items, keyOf) => {
    const entries = new Map()
    for (const item of items) {
      const key = keyOf(item, entries.size)
      if (entries.has(key)) throw Error('Duplicate WebVibe key: ' + String(key))
      entries.set(key, item)
    }
    for (const [key, row] of rows) {
      if (!entries.has(key)) { row.dispose(); removeRange(row.start, row.end) }
    }
    const next = new Map()
    let cursor = anchor
    for (const [key, item] of [...entries].reverse()) {
      let row = rows.get(key)
      if (!row) {
        const start = doc.createComment('row'), end = doc.createComment('/row')
        const fragment = doc.createDocumentFragment()
        fragment.append(start)
        const { value: update, dispose } = scope(() => create(fragment, item))
        fragment.append(end)
        cursor.before(fragment)
        row = { start, end, update, dispose }
      } else {
        row.update(item)
        if (row.end.nextSibling !== cursor) {
          const range = doc.createRange()
          range.setStartBefore(row.start)
          range.setEndAfter(row.end)
          cursor.before(range.extractContents())
        }
      }
      cursor = row.start
      next.set(key, row)
    }
    rows = next
  }
}

export function on(node,event,fn) {
  const listener = e => batch(() => fn(e))
  node.addEventListener(event,listener)
  cleanup(() => node.removeEventListener(event,listener))
}

let widgetId = 0
export function widget(root,kind) {
  if (kind==='modal') {
    const opener = root.querySelector(':scope > button')
    const dialog = root.querySelector(':scope > dialog')
    const closer = dialog?.querySelector('button')
    if (!opener || !closer) throw Error('Modal requires an opener and a close button')
    on(opener,'click',()=>dialog.showModal())
    on(closer,'click',()=>dialog.close())
    on(dialog,'close',()=>opener.focus())
    cleanup(()=>{ if (dialog.open) dialog.close() })
    return
  }
  const tabs = [...root.querySelectorAll(':scope > [role=tablist] > [role=tab]')]
  const panels = [...root.querySelectorAll(':scope > [role=tabpanel]')]
  if (!tabs.length || panels.length!==tabs.length) throw Error('Expected one panel per tab')
  const prefix = 'wv-tabs-' + ++widgetId + '-'
  function select(index) {
    tabs.forEach((tab,i)=>{
      tab.tabIndex = i===index ? 0 : -1
      tab.setAttribute('aria-selected',String(i===index))
      panels[i].hidden = i!==index
    })
  }
  tabs.forEach((tab,i)=>{
    tab.id = prefix + 'tab' + i
    panels[i].id = prefix + 'panel' + i
    tab.setAttribute('aria-controls',panels[i].id)
    panels[i].setAttribute('aria-labelledby',tab.id)
    on(tab,'click',()=>select(i))
    on(tab,'keydown',e=>{
      const moves = {ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1}
      if (!Object.hasOwn(moves,e.key)) return
      e.preventDefault()
      select(moves[e.key])
      tabs[moves[e.key]].focus()
    })
  })
  select(0)
}
