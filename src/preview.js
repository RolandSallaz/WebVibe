import { validate } from './validation.js'

// Match the bound loopback address even when DNS resolves another host to it.
export function previewAllowed(req) {
  const h=req.headers
  const host='127.0.0.1:4173'
  return h.host===host && (!('origin' in h) || h.origin==='http://'+host) &&
    (!('sec-fetch-site' in h) || ['none','same-origin'].includes(h['sec-fetch-site'])) &&
    req.url.startsWith('/') && !req.url.startsWith('//')
}

// Local demo only. No persistence or external calls.
export async function preview(req,res,schema) {
  const finish = (status,data={}) => {
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
    res.end(JSON.stringify(data))
  }
  if (req.method !== 'POST') return finish(405)
  if (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:4173') return finish(403)
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return finish(415)
  let data
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 65536) return finish(413)
      chunks.push(chunk)
    }
    data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  } catch { return finish(400) }
  const checked = validate(schema,data)
  if (!checked.ok) return finish(422)
  const {title,days} = checked.data
  return finish(200,{summary:title + ' · ' + days + ' дн.'})
}
