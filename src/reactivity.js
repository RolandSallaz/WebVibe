const proxies = new WeakMap(), raw = new WeakMap(), pending = new Set()
const keys = Symbol('keys')
let current, owner, depth = 0, flushing = false, serial = 0

function flush() {
  if (depth || flushing) return
  flushing = true
  const runs = new Map()
  try {
    while (pending.size) {
      const jobs = [...pending].sort((a,b) => a.order - b.order)
      for (const job of jobs) {
        if (!pending.delete(job)) continue
        runs.set(job, (runs.get(job) || 0) + 1)
        if (runs.get(job) > 100) throw Error('Reactive cycle')
        job.run()
      }
    }
  } finally {
    pending.clear()
    flushing = false
  }
}

export function batch(fn) {
  depth++
  try { return fn() }
  finally { depth--; flush() }
}

export function cleanup(fn) { owner?.add(fn) }

// Block ownership is independent of dependency tracking.
export function scope(fn) {
  const parent = owner, prev = current, disposers = new Set()
  function dispose() {
    parent?.delete(dispose)
    for (const stop of disposers) stop()
    disposers.clear()
  }
  cleanup(dispose)
  owner = disposers
  current = null
  try { return { value: fn(), dispose } }
  catch (err) { dispose(); throw err }
  finally { owner = parent; current = prev }
}

export function effect(fn) {
  const group = owner
  const job = { order: serial++, deps: new Set(), run }
  function clear() {
    for (const dep of job.deps) dep.delete(job)
    job.deps.clear()
    pending.delete(job)
  }
  function run() {
    clear()
    const prev = current, parent = owner
    current = job
    owner = group
    try { batch(fn) }
    finally { current = prev; owner = parent }
  }
  const stop = () => { clear(); group?.delete(stop) }
  cleanup(stop)
  try { run() } catch (err) { stop(); throw err }
  return stop
}

const mutators = new Set(['push','pop','shift','unshift','splice','reverse','sort','fill','copyWithin'])
export function reactive(value) {
  if (!value || typeof value !== 'object' || raw.has(value)) return value
  if (proxies.has(value)) return proxies.get(value)
  const array = Array.isArray(value)
  if (!array && ![Object.prototype,null].includes(Object.getPrototypeOf(value))) return value
  const deps = new Map()
  function track(key) {
    if (!current) return
    if (!deps.has(key)) deps.set(key,new Set())
    const dep = deps.get(key)
    dep.add(current)
    current.deps.add(dep)
  }
  function notify(key) {
    for (const job of deps.get(key) || []) pending.add(job)
  }
  const proxy = new Proxy(value,{
    get(target,key,receiver) {
      track(key)
      if (array && mutators.has(key))
        return (...args) => batch(() => Array.prototype[key].apply(receiver,args))
      return reactive(Reflect.get(target,key,receiver))
    },
    ownKeys(target) { track(keys); return Reflect.ownKeys(target) },
    has(target,key) { track(key); return Reflect.has(target,key) },
    set(target,key,next) {
      if (key === '__proto__') throw Error('Unsafe property')
      const existed = Object.hasOwn(target,key), length = array && target.length
      const before = target[key]
      next = raw.get(next) ?? next
      if (existed && Object.is(before,next)) return true
      if (!Reflect.set(target,key,next)) return false
      notify(key)
      if (!existed) notify(keys)
      if (array && length !== target.length) {
        notify('length')
        if (length > target.length) {
          notify(keys)
          for (const k of deps.keys())
            if (typeof k === 'string' && Number(k) >= target.length) notify(k)
        }
      }
      flush()
      return true
    },
    deleteProperty(target,key) {
      if (!Object.hasOwn(target,key)) return true
      if (!Reflect.deleteProperty(target,key)) return false
      notify(key)
      notify(keys)
      flush()
      return true
    }
  })
  proxies.set(value,proxy)
  raw.set(proxy,value)
  return proxy
}

export function computed(fn) {
  const box = reactive({})
  const stop = effect(() => { box.value = fn() })
  return { get value() { return box.value }, stop }
}
