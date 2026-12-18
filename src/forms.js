import { reactive, effect, cleanup, batch } from './reactivity.js'
import { on } from './runtime.js'
import { attribute } from './policy.js'
import { checkSchema, validate } from './validation.js'
import { checkPath, request } from './api.js'

export function checkForm(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some(k => !['path','input','output','restore'].includes(k)))
    throw Error('Unexpected form option')
  if (config.restore !== undefined && typeof config.restore !== 'boolean') throw Error('Expected boolean restore')
  const {path,input,output} = config
  checkPath(path)
  checkSchema(input)
  checkSchema(output)
}

export function createForm(config,send=request) {
  checkForm(config)
  const { path,input,output } = config
  const initial = () => Object.fromEntries(Object.entries(input).map(([k,r]) =>
    [k,r.type === 'boolean' ? false : '']))
  const state = reactive({ values:initial(),errors:{},pending:false,dirty:false,
    valid:false,result:null,error:null })
  let active
  function snapshot() {
    const fields = {...state.values}
    for (const [key,rule] of Object.entries(input))
      if (rule.type === 'number' && typeof fields[key] === 'string' && fields[key].trim())
        fields[key] = Number(fields[key])
    return fields
  }
  function cancel() {
    const previous = active
    active = null
    previous?.abort()
    state.pending = false
  }
  function reset() {
    batch(() => {
      cancel()
      Object.assign(state,{values:initial(),errors:{},valid:validate(input,initial()).ok,
        dirty:false,result:null,error:null})
    })
  }
  function set(key,value) {
    if (!Object.hasOwn(input,key)) throw Error('Unknown field')
    batch(() => {
      cancel()
      state.values[key] = value
      state.dirty = true
      state.error = state.result = null
      const check = validate(input,snapshot())
      state.valid = check.ok
      if (check.errors?.[key]) state.errors[key] = check.errors[key]
      else delete state.errors[key]
    })
  }
  async function submit() {
    if (active) return
    const check = validate(input,snapshot())
    state.errors = check.errors || {}
    if (!check.ok) return
    const controller = active = new AbortController()
    batch(() => { state.pending = true; state.result = state.error = null })
    try {
      const result = await send(path,{method:'POST',input,output,data:check.data,signal:controller.signal})
      if (active === controller) state.result = result
    } catch (err) {
      if (active === controller) state.error = err?.code === 'TIMEOUT' ? 'TIMEOUT' : 'REQUEST'
    } finally {
      if (active === controller) { active = null; state.pending = false }
    }
  }
  reset()
  if (config.restore) {
    const controller = active = new AbortController()
    state.pending = true
    send(path,{output:input,signal:controller.signal}).then(values => {
      if (active === controller) batch(() => {
        state.values = values
        state.valid = true
      })
    }).catch(() => {
      if (active === controller) state.error = 'LOAD'
    }).finally(() => {
      if (active === controller) { active = null; state.pending = false }
    })
  }
  cleanup(cancel)
  return {state,set,reset,submit,cancel}
}

export function bindForm(node,form,key) {
  if (!key) {
    node.noValidate = true
    on(node,'submit',e => { e.preventDefault(); void form.submit() })
    on(node,'reset',e => { e.preventDefault(); form.reset() })
    return
  }
  const checkbox = node.type === 'checkbox'
  const prop = checkbox ? 'checked' : 'value'
  on(node,checkbox ? 'change' : 'input',() => form.set(key,node[prop]))
  effect(() => {
    attribute(node,prop,form.state.values[key])
    attribute(node,'aria-invalid',!!form.state.errors[key])
  })
}
