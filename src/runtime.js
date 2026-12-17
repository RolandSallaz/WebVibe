// One context per mounted application. Children share the root refresh callback.
export function mount(root, props, factory, initialStores) {
  const win = root.ownerDocument.defaultView
  const ctx = {
    stores: structuredClone(initialStores),
    get path() { return win.location.hash.slice(1) || '/' },
    refresh() { update() }
  }
  const fragment = root.ownerDocument.createDocumentFragment()
  const update = factory(fragment, props, ctx)
  const start = root.ownerDocument.createComment('wv')
  const end = root.ownerDocument.createComment('/wv')
  root.append(start, fragment, end)
  win.addEventListener('hashchange', ctx.refresh)
  update.destroy = () => {
    win.removeEventListener('hashchange', ctx.refresh)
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
      if (!entries.has(key)) removeRange(row.start, row.end)
    }
    const next = new Map()
    let cursor = anchor
    for (const [key, item] of [...entries].reverse()) {
      let row = rows.get(key)
      if (!row) {
        const start = doc.createComment('row'), end = doc.createComment('/row')
        const fragment = doc.createDocumentFragment()
        fragment.append(start)
        const update = create(fragment, item)
        fragment.append(end)
        cursor.before(fragment)
        row = { start, end, update }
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
