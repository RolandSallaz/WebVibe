import test from 'node:test'
import assert from 'node:assert/strict'
import { reactive, effect, computed, batch, scope } from '../src/reactivity.js'

test('tracks only dependencies in the current branch, including replacement and deletion', () => {
  const data = reactive({left:true,a:{x:1},b:2})
  const seen = []
  const stop = effect(() => seen.push(data.left ? data.a.x : data.b))
  data.b++
  data.a.x++
  data.a = {x:7}
  delete data.a.x
  data.left = false
  data.a.x = 10
  data.b = 3
  stop()
  data.b++
  assert.deepEqual(seen,[1,2,7,undefined,3])
})

test('computed values, nested batches and scope disposal', () => {
  const state = reactive({price:1,count:2})
  const seen = []
  const group = scope(() => {
    const total = computed(() => state.price * state.count)
    effect(() => seen.push(total.value))
  })
  batch(() => { state.price = 5; batch(() => { state.count = 3 }) })
  group.dispose()
  state.count++
  assert.deepEqual(seen,[2,15])
})

test('array mutations are atomic and truncation invalidates removed indices', () => {
  const items = reactive([1,2])
  const values = []
  effect(() => values.push(items.join(',')))
  const last = []
  effect(() => last.push(items[1]))
  items.reverse()
  items.splice(1,1,4,5)
  items.length = 1
  assert.deepEqual(values,['1,2','2,1','2,4,5','2'])
  assert.deepEqual(last,[2,1,4,undefined])
})

test('effects handle new keys, ownKeys, and deletion', () => {
  const obj = reactive({})
  const changes = []
  effect(() => changes.push(Object.keys(obj).join(',')))
  obj.x = 2
  obj.x = 3
  delete obj.x
  assert.deepEqual(changes,['','x',''])
})
