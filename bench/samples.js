// Complete individual component sources. Same labels, behavior and DOM per row.
// Columns: WebVibe, React (automatic JSX runtime), Svelte 5 (runes).
export const samples = {
  Card: [
`props title, price
article
  h2 | {title}
  p | {price} ₽`,
`export default function Card({title, price}) {
  return <article>
    <h2>{title}</h2>
    <p>{price} ₽</p>
  </article>
}`,
`<script>
  let {title, price} = $props()
</script>
<article>
  <h2>{title}</h2>
  <p>{price} ₽</p>
</article>`],
  Counter: [
`state count = 0
button @click={count++} | Count {count}`,
`import {useState} from 'react'
export default function Counter() {
  const [count, setCount] = useState(0)
  return <button onClick={() => setCount(count + 1)}>Count {count}</button>
}`,
`<script>
  let count = $state(0)
</script>
<button onclick={() => count++}>Count {count}</button>`],
  List: [
`props items
if items.length
  ul
    for item of items key item.id
      li | {item.name}
else
  p | Empty`,
`export default function List({items}) {
  if (!items.length) return <p>Empty</p>
  return <ul>
    {items.map(item => <li key={item.id}>{item.name}</li>)}
  </ul>
}`,
`<script>
  let {items} = $props()
</script>
{#if items.length}
  <ul>
    {#each items as item (item.id)}
      <li>{item.name}</li>
    {/each}
  </ul>
{:else}
  <p>Empty</p>
{/if}`],
  Toggle: [
`state open = false
button @click={open=!open} | Toggle
if open
  p | Details`,
`import {useState} from 'react'
export default function Toggle() {
  const [open, setOpen] = useState(false)
  return <>
    <button onClick={() => setOpen(!open)}>Toggle</button>
    {open && <p>Details</p>}
  </>
}`,
`<script>
  let open = $state(false)
</script>
<button onclick={() => open = !open}>Toggle</button>
{#if open}
  <p>Details</p>
{/if}`],
  Echo: [
`state text = ""
input value={text} @input={text=event.target.value}
output | {text}`,
`import {useState} from 'react'
export default function Echo() {
  const [text, setText] = useState("")
  return <>
    <input value={text} onChange={e => setText(e.target.value)}/>
    <output>{text}</output>
  </>
}`,
`<script>
  let text = $state("")
</script>
<input bind:value={text}/>
<output>{text}</output>`]
}
