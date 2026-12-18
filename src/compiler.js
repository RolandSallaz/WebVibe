import { parse } from 'acorn'
import { emit, validName } from './expressions.js'
import { effects } from './design.js'
import { safeURL } from './policy.js'
const tags = new Set('main header footer section article aside nav div span p h1 h2 h3 h4 h5 h6 ul ol li strong small button output img a label input textarea select option br hr em i b pre code table thead tbody tr th td details summary dialog figure figcaption time progress form fieldset legend'.split(' '))
const attrsAllowed = new Set('id class title alt role type autocomplete minlength maxlength placeholder value disabled checked hidden readonly required multiple selected width height loading tabindex min max step for lang dir'.split(' '))

const quote = JSON.stringify
const identifier = /^[a-zA-Z_]\w*$/

// Compile trusted, single-file components into DOM factories.
export function compile(source, name = 'App', info = {}, audit = false) {
  if (!/^[A-Z]\w*$/.test(name)) throw Error('Invalid component name')
  let setup = [], widgets = [], bindings = new Map()
  const watch = js => setup.push('$effect(()=>{' + js + '})')
  const stack = ['$root'], imports = new Set(), blocks = []
  const routes = {}, stores = [], state = [], computed = []
  const forms = Object.create(null)
  let props = [], index = 0, line = 0
  const fail = msg => { throw Error(name + '.wv:' + line + ' ' + msg) }
  const expression = (code, action) => emit(code,bindings,fail,action)
  function bind(key,kind,js) {
    if (!validName(key) || bindings.has(key) || key === 'event') fail('Invalid or duplicate name: ' + key)
    bindings.set(key,{kind,js})
  }

  function close(depth) {
    while (blocks.length && blocks.at(-1).depth >= depth) {
      const b = blocks.pop()
      if (!setup.length) fail('Expected an indented block')
      const factory = [
        'const ' + b.id + '=$repeat(' + b.parent + ',($root,$item)=>{',
        'const ' + b.id + 'item=$reactive({value:$item})',
        ...setup, ...widgets, 'return $value=>{' + b.id + 'item.value=$value}', '})'
      ].join(';\n')
      setup = b.setup
      widgets = b.widgets
      bindings = b.bindings
      setup.push(factory)
      watch(b.id + '(' + b.list + ',' + b.key + ')')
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
    if (/^(props|store|state|computed|useForm) /.test(row) && (depth || index))
      fail('Declarations must precede markup')
    if (row.startsWith('useForm ')) {
      const key = row.slice(8).trim()
      bind(key,'form','$form_' + key + '.state')
      forms[key] = []
      setup.push('const $form_' + key + '=$createForm($definitions.' + key + ')')
      continue
    }
    if (row.startsWith('store ')) {
      const key = row.slice(6).trim()
      if (!identifier.test(key)) fail('Invalid store')
      stores.push(key)
      bind(key,'store','$ctx.stores.' + key)
      continue
    }
    if (row.startsWith('props ')) {
      if (bindings.size) fail('Declare props once at the top')
      props = row.slice(6).split(',').map(s => s.trim())
      for (const key of props) bind(key,'prop','$props.' + key)
      continue
    }
    if (row.startsWith('computed ')) {
      const m = row.match(/^computed ([a-zA-Z_]\w*)\s*=\s*(.+)$/)
      if (!m) fail('Expected computed name = expression')
      const id = '$derived' + computed.length
      setup.push('const ' + id + '=$computed(()=>' + expression(m[2]) + ')')
      computed.push(m[1])
      bind(m[1],'computed',id + '.value')
      continue
    }
    if (row.startsWith('state ')) {
      const m = row.match(/^state ([a-zA-Z_]\w*)\s*=\s*(.+)$/)
      if (index || !m) fail('Expected state name = expression before markup')
      state.push(m[1])
      setup.push('$state.' + m[1] + '=' + expression(m[2]))
      bind(m[1],'state','$state.' + m[1])
      continue
    }
    const parent = stack[depth], id = '$n' + index++
    stack.length = depth + 1
    if (/^(if|else|for)( |$)/.test(row)) {
      const b = { depth, parent, id, setup, widgets, bindings, key: '()=>0' }
      widgets = []
      bindings = new Map(bindings)
      if (row.startsWith('if ')) {
        b.condition = expression(row.slice(3))
        b.list = b.condition + '?[true]:[]'
      } else if (row === 'else') {
        if (!previous || previous.depth !== depth) fail('Unexpected else')
        b.list = previous.condition + '?[]:[true]'
      } else {
        const m = row.match(/^for ([a-zA-Z_]\w*) of (.+?)(?: key (.+))?$/)
        if (!m) fail('Expected for item of items [key expression]')
        b.list = expression(m[2])
        bind(m[1],'item','$item')
        b.key = m[3] ? '$item=>' + expression(m[3]) : '(_,i)=>i'
        bindings.get(m[1]).js = id + 'item.value'
      }
      blocks.push(b)
      stack.push('$root')
      setup = []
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
      watch(id + '(' + test + '?[null]:[],()=>0)')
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
      if (!tags.has(tag)) fail('WV-S001 Unsupported HTML element: ' + tag)
      setup.push('const ' + id + '=$root.ownerDocument.createElement(' + quote(tag) + ')',
        parent + '.append(' + id + ')')
      if (audit) setup.push(id + '.dataset.wvLoc=' + quote(name + '.wv:' + line))
      if (classes) setup.push(id + '.className=' + quote(classes.slice(1).replaceAll('.', ' ')))
      if (!text && !/^(img|input|br|hr|meta|link|source|wbr|area|base|col|embed|param|track)$/.test(tag))
        stack.push(id)
    }
    const args = []
    let binding
    let rest = attrs
    while (rest) {
      const a = rest.match(/^\s+(?:\{(\w+)\}|(@?[\w-]+)=(?:"([^"]*)"|\{([^{}]+)\}))/)
      if (!a) fail('Invalid attribute: ' + rest)
      rest = rest.slice(a[0].length)
      const key = a[1] || a[2]
      if (!component && key==='widget') {
        if (!['modal','tabs'].includes(a[3])) fail('Unsupported widget')
        widgets.push('$widget(' + id + ',' + quote(a[3]) + ')')
        continue
      }
      if (!component && Object.hasOwn(effects,key)) {
        if (!effects[key].includes(a[3])) fail('WV-S004 Invalid motion option: ' + key)
        setup.push(id + '.setAttribute(' + quote('data-wv-' + key) + ',' + quote(a[3]) + ')')
        continue
      }
      if (!component && key === 'bind') {
        const target = a[4]?.match(/^(\w+)(?:\.(\w+))?$/)
        if (!target || !Object.hasOwn(forms,target[1]) || binding ||
            (tag === 'form' ? target[2] : !['input','textarea'].includes(tag) || !validName(target[2] || '')))
          fail('Expected form bind={name} or input bind={name.field}')
        const [,form,field] = target
        if (field && !forms[form].includes(field)) forms[form].push(field)
        binding = '$bindForm(' + id + ',$form_' + form + ',' + quote(field || '') + ')'
        continue
      }
      const value = a[3] !== undefined ? quote(a[3]) : expression(a[1] || a[4],key.startsWith('@'))
      if (component) {
        if (!validName(key)) fail('Expected named prop')
        args.push(key + ':' + value)
      } else if (key.startsWith('@')) {
        if (!a[4]) fail('Event requires an expression')
        setup.push('$on(' + id + ',' + quote(key.slice(1)) + ',event=>' + value + ')')
      } else {
        if (/^on/i.test(key)) fail('Use @event={expression}')
        const url = key === 'href' && tag === 'a' || key === 'src' && tag === 'img'
        if (!url && !attrsAllowed.has(key) && !/^(aria|data)-[a-z0-9-]+$/.test(key))
          fail('WV-S001 Unsupported attribute: ' + key)
        if (url && a[3] !== undefined && !safeURL(a[3])) fail('WV-S002 Unsafe URL')
        const set = '$attr(' + id + ',' + quote(key) + ',' + value + ')'
        if (a[3] === undefined) watch(set)
        else setup.push(set)
      }
    }
    if (binding) setup.push(binding)
    if (component) {
      setup.push('const ' + id + '=' + tag + '(' + parent + ',{' + args + '},$ctx)')
      if (args.length) watch(id + '({' + args + '})')
    } else if (text) {
      const parts = text.split(/(\{[^{}]+\})/).map((s,i) => {
        if (i % 2) return 'String(' + expression(s.slice(1,-1)) + ')'
        if (/[{}]/.test(s)) fail('Unbalanced interpolation')
        return quote(s)
      })
      const value = parts.join('+')
      if (parts.length === 1) setup.push(id + '.textContent=' + value)
      else watch('$text(' + id + ',' + value + ')')
    }
  }
  close(0)
  Object.assign(info,{ props, state, computed, stores, routes, uses: [...imports] })
  if (Object.keys(forms).length) info.forms = forms
  if (!index) fail('Empty component')
  const body = [
    'function ' + name + '($root,$input={},$ctx){',
    'if(!$ctx) return $mount($root,$input,' + name + ',$stores)',
    'const $props=$reactive({...$input}),$state=$reactive({})',
    'const $paths=' + quote(Object.keys(routes).filter(p => p !== '*')),
    'function $text(node,value){if(node.textContent!==value) node.textContent=value}',
    ...setup,...widgets,
    'return $next=>$batch(()=>{' + props.map(p => '$props.' + p + '=$next.' + p).join(';') + '})', '}'
  ].join(';\n')
  const prelude = [...imports].map(n => 'import ' + n + ' from "./' + n + '.js"')
  if (info.forms) prelude.push('import {createForm as $createForm,bindForm as $bindForm} from "./forms.js"',
    'import $definitions from "./definitions.js"')
  prelude.push('import {mount as $mount,repeat as $repeat,read as $read,target as $target,mutate as $mutate,on as $on,widget as $widget} from "./runtime.js"',
    'import {computed as $computed,reactive as $reactive,effect as $effect,batch as $batch} from "./reactivity.js"',
    'import {attribute as $attr} from "./policy.js"',
    'import $stores from "./stores.js"')
  const output = [...prelude, 'export default ' + body, ''].join('\n')
  try { parse(output,{ecmaVersion:2024,sourceType:'module'}) } catch (e) { fail(e.message) }
  return output
}
