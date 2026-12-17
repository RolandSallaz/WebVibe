import { createInterface } from 'node:readline'
import { context, diagnostic, inspectProject } from './context.js'
import pkg from '../package.json' with {type:'json'}

const versions = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05']
function tool(name,description,properties={},required=[]) {
  return {name,description,annotations:{readOnlyHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties,required,additionalProperties:false}}
}
const tools = [
  tool('wv_map','List components, routes and stores without values.'),
  tool('wv_context','Read one component contract. Include source only when requested.',
    {name:{type:'string',pattern:'^[A-Z]\\w*$'},source:{type:'boolean'}},['name']),
  tool('wv_check','Check templates, dependencies and form schemas. Return the first diagnostic.')
]
function call(name,args) {
  const spec = tools.find(t=>t.name===name)
  if (!spec || !args || typeof args!=='object' || Array.isArray(args) ||
      Object.keys(args).some(k=>!Object.hasOwn(spec.inputSchema.properties,k)) ||
      (name==='wv_context' && (typeof args.name!=='string' ||
        (args.source!==undefined && typeof args.source!=='boolean'))))
    throw Error('Invalid tool arguments')
  if (name==='wv_context') return context(args.name,args.source)
  const index = inspectProject()
  if (name==='wv_check') return {ok:true}
  return {components:Object.keys(index.components),routes:index.routes,stores:Object.keys(index.stores)}
}

export function serve(input=process.stdin,output=process.stdout) {
  let initialized = false
  const send = obj => output.write(JSON.stringify({jsonrpc:'2.0',...obj}) + '\n')
  const error = (id,code,message) => send({id,error:{code,message}})
  createInterface({input,crlfDelay:Infinity}).on('line',line=>{
    let msg
    try { msg = JSON.parse(line) } catch { return error(null,-32700,'Parse error') }
    if (msg?.jsonrpc!=='2.0' || typeof msg.method!=='string') return error(null,-32600,'Invalid request')
    const {id,method,params} = msg
    if (id===undefined) return
    if (!['string','number'].includes(typeof id)) return error(null,-32600,'Invalid id')
    if (method==='ping') return send({id,result:{}})
    if (method==='initialize') {
      initialized = true
      const version = params?.protocolVersion
      return send({id,result:{protocolVersion:versions.includes(version)?version:versions[0],
        capabilities:{tools:{}},serverInfo:{name:'webvibe',version:pkg.version}}})
    }
    if (!initialized) return error(id,-32002,'Initialize first')
    if (method==='tools/list') return send({id,result:{tools}})
    if (method!=='tools/call') return error(id,-32601,'Method not found')
    if (!tools.some(t=>t.name===params?.name)) return error(id,-32602,'Unknown tool')
    try {
      const text = JSON.stringify(call(params.name,params.arguments ?? {}))
      send({id,result:{content:[{type:'text',text}]}})
    } catch (err) {
      send({id,result:{isError:true,content:[{type:'text',text:diagnostic(err)}]}})
    }
  })
}
