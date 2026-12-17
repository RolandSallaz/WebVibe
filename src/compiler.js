import { Script } from 'node:vm'

const quote = JSON.stringify
const identifier = /^[a-zA-Z_]\w*$/

// Compile trusted, single-file components into DOM factories.
export function compile(source, name = 'App', info = {}) {
  if (!/^[A-Z]\w*$/.test(name)) throw Error('Invalid component name')
  let setup = [], updates = []
  const stack = ['$root'], imports = new Set(), blocks = []
  const routes = {}, stores = [], state = []
  let props = [], index = 0, line = 0
  const fail = msg => { throw Error(name + '.wv:' + line + ' ' + msg) }
  function expression(code) {
    try { new Script('(' + code + '\n)') }
    catch { fail('Invalid expression: ' + code) }
    return '(' + code + ')'
  }

  function close(depth) {
    while (blocks.length && blocks.at(-1).depth >= depth) {
      const b = blocks.pop()
      if (!setup.length) fail('Expected an indented block')
      const factory = [
        'const ' + b.id + '=$repeat(' + b.parent + ',($root,' + b.item + ')=>{',
        ...setup, 'function $row($value,$initial=false){',
        b.item + '=$value', ...updates, '}', '$row(' + b.item + ',true)',
        'return $row', '})'
      ].join(';\n')
      setup = b.setup
      updates = b.updates
      setup.push(factory)
      updates.push(b.id + '(' + b.list + ',' + b.key + ')')
      pending = b.condition ? b : null
    }
  }
  let pending
  for (const raw of source.split(/\r?\n/)) {
    line++
    if (!raw.trim()) continue
    const depth = raw.match(/^ */)[0].length / 2
    if (raw.includes('\t') || !Number.isInteger(depth) || depth >= stack.length)
      fail('Use two spaces per nesting level')
    close(depth)
    const row = raw.trim()
    const previous = pending
    pending = null
    if (/^(props|store|state) /.test(row) && (depth || index))
      fail('Declarations must precede markup')
    if (row.startsWith('store ')) {
      const key = row.slice(6).trim()
      if (!identifier.test(key)) fail('Invalid store')
      stores.push(key)
      setup.push('const ' + key + '=$ctx.stores.' + key)
      continue
    }
    if (row.startsWith('props ')) {
      if (setup.length || props.length) fail('Declare props once at the top')
      props = row.slice(6).split(',').map(s => s.trim())
      if (!props.every(p => identifier.test(p))) fail('Invalid prop')
      continue
    }
    if (row.startsWith('state ')) {
      const m = row.match(/^state ([a-zA-Z_]\w*)\s*=\s*(.+)$/)
      if (index || !m) fail('Expected state name = expression before markup')
      state.push(m[1])
      setup.push('let ' + m[1] + '=' + expression(m[2]))
      continue
    }
    const parent = stack[depth], id = '$n' + index++
    stack.length = depth + 1
    if (/^(if|else|for)( |$)/.test(row)) {
      const b = { depth, parent, id, setup, updates, item: '$item', key: '()=>0' }
      if (row.startsWith('if ')) {
        b.condition = id + 'show'
        setup.push('let ' + b.condition)
        b.list = '(' + b.condition + '=!!' + expression(row.slice(3)) + ')?[true]:[]'
      } else if (row === 'else') {
        if (!previous || previous.depth !== depth) fail('Unexpected else')
        b.list = previous.condition + '?[]:[true]'
      } else {
        const m = row.match(/^for ([a-zA-Z_]\w*) of (.+?)(?: key (.+))?$/)
        if (!m) fail('Expected for item of items [key expression]')
        b.item = m[1]
        b.list = expression(m[2])
        b.key = m[3] ? b.item + '=>' + expression(m[3]) : '(_,i)=>i'
      }
      blocks.push(b)
      stack.push('$root')
      setup = []
      updates = []
      continue
    }
    if (row.startsWith('route ')) {
      const m = row.match(/^route (\/[^\s#?]*|\*) ([A-Z]\w*)$/)
      if (!m || name !== 'App' || blocks.length) fail('Expected route /path Component in App')
      const [,path,target] = m
      if (Object.hasOwn(routes,path)) fail('Duplicate route ' + path)
      routes[path] = target
      imports.add(target)
      const test = path === '*' ? '!$paths.includes($ctx.path)' : '$ctx.path===' + quote(path)
      setup.push('const ' + id + '=$repeat(' + parent + ',$root=>' + target + '($root,{},$ctx))')
      updates.push(id + '(' + test + '?[null]:[],()=>0)')
      continue
    }
    const [head, ...tail] = row.split(' | ')
    const text = tail.join(' | ')
    const match = head.match(/^([a-zA-Z][\w-]*)((?:\.[\w-]+)*)(.*)$/)
    if (!match) fail('Expected tag or component')
    const [, tag, classes, attrs] = match
    const component = /^[A-Z]/.test(tag)
    if (component) {
      if (classes || text || !identifier.test(tag)) fail('Components accept props only')
      imports.add(tag)
    } else {
      setup.push('const ' + id + '=$root.ownerDocument.createElement(' + quote(tag) + ')',
        parent + '.append(' + id + ')')
      if (classes) setup.push(id + '.className=' + quote(classes.slice(1).replaceAll('.', ' ')))
      if (!text && !/^(img|input|br|hr|meta|link|source|wbr|area|base|col|embed|param|track)$/.test(tag))
        stack.push(id)
    }
    const args = []
    let rest = attrs
    while (rest) {
      const a = rest.match(/^\s+(?:\{(\w+)\}|(@?[\w-]+)=(?:"([^"]*)"|\{([^{}]+)\}))/)
      if (!a) fail('Invalid attribute: ' + rest)
      rest = rest.slice(a[0].length)
      const key = a[1] || a[2]
      const value = a[3] !== undefined ? quote(a[3]) : expression(a[1] || a[4])
      if (component) {
        if (!identifier.test(key)) fail('Expected named prop')
        args.push(key + ':' + value)
      } else if (key.startsWith('@')) {
        if (!a[4]) fail('Event requires an expression')
        setup.push(id + '.addEventListener(' + quote(key.slice(1)) +
          ',event=>{' + value + ';$ctx.refresh()})')
      } else {
        if (/^on/i.test(key)) fail('Use @event={expression}')
        const target = a[3] === undefined ? updates : setup
        target.push(id + '.setAttribute(' + quote(key) + ',' + value + ')')
      }
    }
    if (component) {
      setup.push('const ' + id + '=' + tag + '(' + parent + ',{' + args + '},$ctx)')
      updates.push('if(!$initial) ' + id + '({' + args + '})')
    } else if (text) {
      const parts = text.split(/(\{[^{}]+\})/).map((s,i) => {
        if (i % 2) return 'String(' + expression(s.slice(1,-1)) + ')'
        if (/[{}]/.test(s)) fail('Unbalanced interpolation')
        return quote(s)
      })
      const value = parts.join('+')
      if (parts.length === 1) setup.push(id + '.textContent=' + value)
      else updates.push('$text(' + id + ',' + value + ')')
    }
  }
  close(0)
  Object.assign(info,{ props, state, stores, routes, uses: [...imports] })
  if (!index) fail('Empty component')
  const body = [
    'function ' + name + '($root,$props={},$ctx){',
    'if(!$ctx) return $mount($root,$props,' + name + ',$stores)',
    'let {' + props + '}=$props',
    'const $paths=' + quote(Object.keys(routes).filter(p => p !== '*')),
    'function $text(node,value){if(node.textContent!==value) node.textContent=value}',
    ...setup,
    'function $update($next,$initial=false){',
    'if($next) ({' + props + '}=$next)',
    ...updates, '}', '$update(null,true)', 'return $update', '}'
  ].join(';\n')
  try { new Script(body) } catch (e) { fail(e.message) }
  const prelude = [...imports].map(n => 'import ' + n + ' from "./' + n + '.js"')
  prelude.push('import {mount as $mount, repeat as $repeat} from "./runtime.js"',
    'import $stores from "./stores.js"')
  return [...prelude, 'export default ' + body, ''].join('\n')
}
