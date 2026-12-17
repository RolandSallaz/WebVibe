const own = Object.hasOwn
const record = value => value !== null && typeof value === 'object' &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value))

export function checkSchema(schema) {
  if (!record(schema)) throw Error('Expected a field map')
  for (const [key,rule] of Object.entries(schema)) {
    if (!/^[A-Za-z_]\w*$/.test(key) || key in Object.prototype || key === 'prototype' ||
        !record(rule) || !['string','number','boolean'].includes(rule.type) ||
        Object.keys(rule).some(k => !['type','min','max','message'].includes(k)) ||
        (own(rule,'message') && (typeof rule.message !== 'string' || !rule.message.trim())) ||
        ['min','max'].some(k => own(rule,k) && (rule.type === 'boolean' ||
          !Number.isFinite(rule[k]) || rule.type === 'string' && (!Number.isInteger(rule[k]) || rule[k] < 0))) ||
        rule.min > rule.max)
      throw Error('Invalid field rule: ' + key)
  }
  return schema
}

// Exact flat records. Never pass through unknown fields or coerce API values.
export function validate(schema,input) {
  checkSchema(schema)
  const data = {}, errors = {}
  if (!record(input) || Object.keys(input).some(k => !own(schema,k)))
    return { ok:false, errors:{ $form:'Unexpected data' } }
  for (const [key,rule] of Object.entries(schema)) {
    const value = own(input,key) ? input[key] : undefined
    const size = typeof value === 'string' ? value.trim().length : value
    if (typeof value !== rule.type || rule.type === 'number' && !Number.isFinite(value) ||
        size < rule.min || size > rule.max) {
      errors[key] = rule.message || 'Invalid ' + key
    } else data[key] = typeof value === 'string' ? value.trim() : value
  }
  return Object.keys(errors).length ? { ok:false, errors } : { ok:true, data }
}
