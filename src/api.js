import { checkSchema, validate } from './validation.js'

export class ApiError extends Error {
  constructor(code,status=0) {
    super(code)
    this.code = code
    this.status = status
  }
}

export function checkPath(path) {
  if (typeof path !== 'string' || !/^\/api\/[\w-]+(?:\/[\w-]+)*$/.test(path))
    throw new ApiError('PATH')
}

const limit = 65536
async function readJSON(response) {
  const reader = response.body?.getReader()
  if (!reader) throw new ApiError('JSON')
  const bytes = new Uint8Array(limit)
  let offset = 0
  try {
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      if (offset + value.length > limit) throw new ApiError('SIZE')
      bytes.set(value,offset)
      offset += value.length
    }
    try {
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)))
    } catch { throw new ApiError('JSON') }
  } finally { reader.releaseLock() }
}

export async function request(path,{method='GET',input,data,output,signal,timeout=8000}={}) {
  checkPath(path)
  checkSchema(output)
  if (!['GET','POST','PUT','PATCH','DELETE'].includes(method)) throw new ApiError('METHOD')
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60000) throw new ApiError('TIMEOUT_RANGE')
  const headers = { Accept:'application/json' }
  let body
  if (method === 'GET') {
    if (data !== undefined || input !== undefined) throw new ApiError('INPUT')
  } else {
    const checked = validate(input,data)
    if (!checked.ok) throw new ApiError('INPUT')
    body = JSON.stringify(checked.data)
    if (new TextEncoder().encode(body).length > limit) throw new ApiError('SIZE')
    headers['Content-Type'] = 'application/json'
  }
  const deadline = AbortSignal.timeout(timeout)
  const combined = signal ? AbortSignal.any([signal,deadline]) : deadline
  let response
  try {
    combined.throwIfAborted()
    response = await fetch(path,{ method,body,headers,signal:combined,
      mode:'same-origin',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer' })
    if (!response.ok) throw new ApiError('HTTP',response.status)
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      throw new ApiError('TYPE')
    const checked = validate(output,await readJSON(response))
    if (!checked.ok) throw new ApiError('OUTPUT')
    return checked.data
  } catch (err) {
    if (response?.body && !response.body.locked) response.body.cancel().catch(()=>{})
    if (combined.aborted) throw new ApiError(signal?.aborted ? 'ABORT' : 'TIMEOUT')
    if (err instanceof ApiError) throw err
    throw new ApiError('NETWORK')
  }
}
