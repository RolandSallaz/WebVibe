import { createInterface } from 'node:readline'
import { context, diagnostic, snapshot } from './context.js'
import { impact, plan, report } from './analysis.js'
import { skills, skill } from './skills.js'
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
  tool('wv_check','Check templates, dependencies and form schemas. Return the first diagnostic.'),
  tool('wv_skill','List skills or read one local guide.',{name:{type:'string',enum:skills}}),
  tool('wv_task','Rank contracts and skills for a task. Budget applies to compact JSON.',
    {task:{type:'string',minLength:1,maxLength:1000},budget:{type:'integer',minimum:64,maximum:8192}},['task']),
  tool('wv_impact','Find parents, affected routes and shared stores.',{name:{type:'string'}},['name']),
  tool('wv_tokens','Measure o200k_base tokens for components and index.',{name:{type:'string'}})
]
function call(name,args,cache) {
  const spec = tools.find(t=>t.name===name)
  if (!spec || !args || typeof args!=='object' || Array.isArray(args) ||
      Object.keys(args).some(k=>!Object.hasOwn(spec.inputSchema.properties,k)) ||
      spec.inputSchema.required.some(k=>!Object.hasOwn(args,k)) ||
      Object.entries(args).some(([key,value])=>{
        const type = spec.inputSchema.properties[key].type
        return type === 'integer' ? !Number.isInteger(value) : typeof value !== type
      }))
    throw Error('Invalid tool arguments')
  if (name==='wv_context') return context(args.name,args.source)
  if (name==='wv_skill') return args.name===undefined ? skills : {name:args.name,body:skill(args.name)}
  const data = snapshot(cache)
  const {index,stats} = data
  if (name==='wv_task') return plan(data,args.task,args.budget)
  if (name==='wv_impact') return impact(index,args.name)
  if (name==='wv_tokens') return report(data,args.name)
  if (name==='wv_check') return {ok:true,stats}
  return {components:Object.keys(index.components),routes:index.routes,stores:Object.keys(index.stores)}
}

export function serve(input=process.stdin,output=process.stdout) {
  const cache = new Map()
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
      const text = JSON.stringify(call(params.name,params.arguments ?? {},cache))
      send({id,result:{content:[{type:'text',text}]}})
    } catch (err) {
      send({id,result:{isError:true,content:[{type:'text',text:diagnostic(err)}]}})
    }
  })
}
