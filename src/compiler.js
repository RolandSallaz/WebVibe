import { Script } from 'node:vm'

const quote = JSON.stringify
const identifier = /^[a-zA-Z_]\w*$/

// Compile trusted, single-file components into DOM factories.
export function compile(source, name = 'App') {
  if (!/^[A-Z]\w*$/.test(name)) throw Error('Invalid component name')
  const setup = [], updates = [], stack = ['$root'], imports = new Set()
  let props = [], index = 0, line = 0
  const fail = msg => { throw Error(name + '.wv:' + line + ' ' + msg) }
  function expression(code) {
    try { new Script('(' + code + '\n)') }
    catch { fail('Invalid expression: ' + code) }
    return '(' + code + ')'
  }

  for (const raw of source.split(/\r?\n/)) {
    line++
    if (!raw.trim()) continue
    const depth = raw.match(/^ */)[0].length / 2
    if (raw.includes('\t') || !Number.isInteger(depth) || depth >= stack.length)
      fail('Use two spaces per nesting level')
    const row = raw.trim()
    if (row.startsWith('props ')) {
      if (setup.length || props.length) fail('Declare props once at the top')
      props = row.slice(6).split(',').map(s => s.trim())
      if (!props.every(p => identifier.test(p))) fail('Invalid prop')
      continue
    }
    if (row.startsWith('state ')) {
      const m = row.match(/^state ([a-zA-Z_]\w*)\s*=\s*(.+)$/)
      if (index || !m) fail('Expected state name = expression before markup')
      setup.push('let ' + m[1] + '=' + expression(m[2]))
      continue
    }
    const [head, ...tail] = row.split(' | ')
    const text = tail.join(' | ')
    const match = head.match(/^([a-zA-Z][\w-]*)((?:\.[\w-]+)*)(.*)$/)
    if (!match) fail('Expected tag or component')
    const [, tag, classes, attrs] = match
    const parent = stack[depth], id = '$n' + index++
    stack.length = depth + 1
    const component = /^[A-Z]/.test(tag)
    if (component) {
      if (classes || text || !identifier.test(tag)) fail('Components accept props only')
      imports.add(tag)
    } else {
      setup.push('const ' + id + '=document.createElement(' + quote(tag) + ')',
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
          ',event=>{' + value + ';$update()})')
      } else {
        if (/^on/i.test(key)) fail('Use @event={expression}')
        const target = a[3] === undefined ? updates : setup
        target.push(id + '.setAttribute(' + quote(key) + ',' + value + ')')
      }
    }
    if (component) {
      setup.push('const ' + id + '=' + tag + '(' + parent + ',{' + args + '})')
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
  if (!index) fail('Empty component')
  const body = [
    'function ' + name + '($root,{' + props + '}={}){',
    'function $text(node,value){if(node.textContent!==value) node.textContent=value}',
    ...setup,
    'function $update($next,$initial=false){',
    'if($next) ({' + props + '}=$next)',
    ...updates, '}', '$update(null,true)', 'return $update', '}'
  ].join(';\n')
  try { new Script(body) } catch (e) { fail(e.message) }
  const prelude = [...imports].map(n => 'import ' + n + ' from "./' + n + '.js"')
  return [...prelude, 'export default ' + body, ''].join('\n')
}
