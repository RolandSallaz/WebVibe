import { parse } from 'acorn'

const forbidden = new Set(['__proto__','constructor','prototype','caller','callee','arguments'])
export const validName = key => /^[a-zA-Z_]\w*$/.test(key) && !forbidden.has(key)
const methods = new Set(['push','pop','shift','unshift','reverse','splice'])
const q = JSON.stringify

// Emit only recognized nodes. Never splice expression source into generated code.
export function emit(code,bindings,fail,action=false) {
  let tree
  try { tree = parse('(' + code + '\n)', {ecmaVersion:2024,sourceType:'module'}) }
  catch { fail('Invalid expression: ' + code) }
  const deny = () => fail('WV-S003 Unsupported or unsafe expression')
  if (tree.body.length !== 1 || tree.body[0].type !== 'ExpressionStatement') deny()
  function field(n) {
    if (!n.computed && validName(n.property.name)) return n.property.name
    if (n.computed && n.property.type === 'Literal' && Number.isSafeInteger(n.property.value)
        && n.property.value >= 0) return n.property.value
    deny()
  }
  function writable(n) {
    let root = n
    while (root.type === 'MemberExpression') root = root.object
    const binding = bindings.get(root.name)
    if (!binding || !(binding.kind === 'state' || (binding.kind === 'store' && n !== root))) deny()
    if (n.type === 'Identifier') return binding.js
    if (n.type !== 'MemberExpression') deny()
    return '$target(' + visit(n.object) + ')[' + q(field(n)) + ']'
  }
  function visit(n) {
    switch(n.type) {
      case 'Identifier':
        if (bindings.has(n.name)) return bindings.get(n.name).js
        if (n.name === 'undefined') return 'void 0'
        return deny()
      case 'Literal':
        if (n.regex || n.bigint || typeof n.value === 'number' && !Number.isFinite(n.value)) deny()
        return q(n.value)
      case 'ArrayExpression':
        if (n.elements.includes(null)) deny()
        return '[' + n.elements.map(visit).join(',') + ']'
      case 'MemberExpression':
        if (action && n.object.name === 'event' && n.property.name === 'target' && !n.computed)
          return '({value:event.target.value,checked:event.target.checked})'
        return '$read(' + visit(n.object) + ',' + q(field(n)) + ')'
      case 'UnaryExpression':
        if (!['!','+','-','typeof'].includes(n.operator)) deny()
        return '(' + n.operator + ' ' + visit(n.argument) + ')'
      case 'BinaryExpression':
      case 'LogicalExpression':
        if (!['+','-','*','/','%','**','===','!==','==','!=','>','<','>=','<=','&&','||','??'].includes(n.operator)) deny()
        return '(' + visit(n.left) + ' ' + n.operator + ' ' + visit(n.right) + ')'
      case 'ConditionalExpression':
        return '(' + visit(n.test) + '?' + visit(n.consequent) + ':' + visit(n.alternate) + ')'
    }
    if (!action) deny()
    switch(n.type) {
      case 'SequenceExpression': return '(' + n.expressions.map(visit).join(',') + ')'
      case 'AssignmentExpression': return '(' + writable(n.left) + n.operator + visit(n.right) + ')'
      case 'UpdateExpression': {
        const dest = writable(n.argument)
        return '(' + (n.prefix ? n.operator + dest : dest + n.operator) + ')'
      }
      case 'CallExpression': {
        const m = n.callee
        if (m.type !== 'MemberExpression' || !methods.has(field(m))) deny()
        writable(m.object)
        return '$mutate(' + visit(m.object) + ',' + q(field(m)) + ',[' + n.arguments.map(visit).join(',') + '])'
      }
      default: deny()
    }
  }
  return '(' + visit(tree.body[0].expression) + ')'
}
