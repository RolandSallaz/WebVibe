// Shared by the build and the browser. Resolve URLs before inspecting the scheme.
export function safeURL(value) {
  if (typeof value !== 'string' || !value || /[\x00-\x20\x7f\\]/.test(value) || value.startsWith('//')) return false
  try {
    const url = new URL(value,'https://webvibe.invalid/')
    return ['http:','https:'].includes(url.protocol) && !url.username && !url.password
  } catch { return false }
}

export function attribute(node,key,value) {
  if (key === 'value' && ['INPUT','TEXTAREA','SELECT'].includes(node.tagName)) {
    const next = String(value ?? '')
    if (node.value !== next) node.value = next
    return
  }
  if (key === 'checked' && node.tagName === 'INPUT') {
    node.checked = !!value
    return
  }
  if (value == null || (['href','src'].includes(key) && !safeURL(value))) {
    node.removeAttribute(key)
    return
  }
  if (['disabled','checked','required','readonly','hidden','multiple','selected'].includes(key)) {
    node.toggleAttribute(key,!!value)
    return
  }
  node.setAttribute(key,String(value))
}
