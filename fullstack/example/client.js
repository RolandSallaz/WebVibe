// The builder supplies models from the validated backend/schema.json.
const el = id => document.getElementById(id)
if(access.email){
  el('name').maxLength=254
  el('login-hint').textContent='Логин или адрес электронной почты'
}
const select = el('model')
const labels = {projects:'Проекты',title:'Название',days:'Срок в днях',done:'Готово'}
for (const key of Object.keys(models)) select.add(new Option(labels[key] || key,key))
if (models.projects) select.value='projects'
select.hidden = select.length===1
const resource = () => select.value
let editing, cursor, busy=false, grants={}, account=''
async function ceremony({ceremony,options}) {
  if(!ceremony)return
  const create=ceremony==='bind'
  const parse=create?'parseCreationOptionsFromJSON':'parseRequestOptionsFromJSON'
  if(!globalThis.PublicKeyCredential?.[parse])throw Error('webauthn')
  const credential=await navigator.credentials[create?'create':'get']({publicKey:PublicKeyCredential[parse](options.publicKey)})
  await api('auth/'+ceremony,'POST',credential.toJSON())
}
function filter(){
  const term=el('filter').value.trim().toLowerCase()
  for(const row of el('records').children)row.hidden=!row.textContent.toLowerCase().includes(term)
}
el('filter').oninput=filter
async function sessions(){
  const data=await api('auth/sessions')
  account=data.name
  el('identity').textContent=data.name+' · Сеансов '+data.sessions.length+(data.sessions.some(s=>s.agentChanged)?' · Браузер изменился':'')
}
el('sessions').onclick=run(sessions)
el('revoke').onclick=run(async()=>{await api('auth/revoke-others','POST');await sessions()})
el('enroll').onclick=run(async()=>{
  const password=el('confirm-password').value
  el('confirm-password').value=''
  if(!password)return
  await ceremony(await api('auth/enroll','POST',{name:account,password}))
  await sessions()
  el('message').textContent='Второй фактор подключён.'
})
const controls = new Map()
async function api(path,method='GET',data) {
  const response = await fetch('/api/'+path,{method,mode:'same-origin',credentials:'same-origin',
    redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json','X-WebVibe':'1'},
    body:JSON.stringify(data)})
  if (!response.ok) throw Error(String(response.status))
  if (response.status!==204) return response.json()
}
function run(fn) {
  return async event => {
    event?.preventDefault()
    if (busy) return
    busy=true
    el('message').textContent=''
    select.disabled=true
    try { await fn(event) }
    catch (e) {
      if (e.message==='401') signedOut()
      el('message').textContent=({'401':'Войдите снова или проверьте логин и пароль.',
        '409':'Логин занят. Выберите другой.','422':'Проверьте формат и длину полей.',
        '429':'Слишком много попыток. Подождите минуту.'})[e.message] || 'Не удалось выполнить запрос. Повторите попытку.'
    } finally {busy=false;select.disabled=false}
  }
}
function signedOut() {
  el('desk').hidden=el('logout').hidden=true
  el('welcome').hidden=false
  el('confirm-password').value=''
  el('records').replaceChildren()
  el('editor').reset()
  el('password').value=''
  el('name').focus()
}
function reset() {
  editing=null
  el('editor').reset()
  el('save').textContent='Добавить'
  el('cancel').hidden=true
}
async function openModel(){
  reset()
  el('filter').value=''
  el('editor').hidden=grants[resource()]==='read'
  controls.clear()
  el('fields').replaceChildren()
  for (const [key,type] of Object.entries(models[resource()])) {
    const rule=access.rules?.[resource()]?.[key]||{}
    const input=document.createElement(rule.enum?'select':'input')
    if(rule.enum)for(const v of rule.enum)input.add(new Option(v,v))
    else input.type={text:'text',integer:'number',boolean:'checkbox'}[type]
    if(rule.required)input.required=true
    if(rule.min!=null)input.min=rule.min
    if(rule.kind==='email')input.type='email'
    input.id='field-'+key
    if (type!=='boolean') input.className='wv-input'
    if (type==='integer') input.defaultValue='0'
    const label=document.createElement('label')
    label.htmlFor=input.id
    label.textContent=labels[key] || key
    el('fields').append(label,input)
    controls.set(key,input)
  }
  await list()
}
async function signedIn(){
  el('auth').reset()
  el('welcome').hidden=true
  el('desk').hidden=el('logout').hidden=false
  el('heading').focus()
  const info=await api('auth/access')
  grants=info.grants
  select.replaceChildren()
  for(const name of Object.keys(grants))select.add(new Option(labels[name]||name,name))
  select.hidden=select.length<=1
  if(grants.projects)select.value='projects'
  el('profile').hidden=!(access.profile||access.passkeys)
  el('confirm-password').hidden=el('enroll').hidden=!access.passkeys||location.protocol!=='https:'
  if(!el('profile').hidden)await sessions()
  const pages=el('pages')
  pages.replaceChildren()
  for(const [path,page] of Object.entries(access.pages||{})){
    if(page.role&&page.role!=='auth'&&info.role!==page.role)continue
    if(page.model&&!grants[page.model])continue
    const link=document.createElement('a')
    link.href='#'+path
    link.textContent=page.title
    pages.append(link)
  }
  pages.hidden=!pages.childElementCount
  if(!select.length){el('editor').hidden=true;el('records').textContent='Нет доступных разделов.';return}
  if(access.pages?.[location.hash.slice(1)]?.model&&grants[access.pages[location.hash.slice(1)].model])select.value=access.pages[location.hash.slice(1)].model
  await openModel()
}
function button(text,fn){
  const b=document.createElement('button')
  b.className='wv-button'
  b.textContent=text
  b.onclick=run(fn)
  return b
}
async function list(append=false) {
  const records=el('records')
  if (!append) {records.replaceChildren();el('more').hidden=true}
  records.setAttribute('aria-busy','true')
  const rows=await api(resource()+(append?'?before='+cursor:''))
  for (const row of rows) {
    const item=document.createElement('li')
    const description=document.createElement('p')
    description.textContent=Array.from(controls.keys(),key=>{
      const value=row[key]
      return (labels[key] || key)+' — '+(typeof value==='boolean'?(value?'да':'нет'):value)
    }).join(' · ')
    const edit=button('Изменить',async()=>{
      const data=await api(resource()+'/'+row.id)
      for (const [key,input] of controls)
        input[input.type==='checkbox'?'checked':'value']=data[key]
      editing=row.id
      el('save').textContent='Сохранить'
      el('cancel').hidden=false
      controls.values().next().value.focus()
    })
    const remove=button('Удалить',async()=>{
      if (remove.textContent==='Удалить') {remove.textContent='Подтвердить удаление';return}
      await api(resource()+'/'+row.id,'DELETE')
      if (editing===row.id) reset()
      await list()
    })
    remove.onblur=()=>{remove.textContent='Удалить'}
    item.append(description)
    if(grants[resource()]!=='read')item.append(edit,remove)
    records.append(item)
    cursor=row.id
  }
  records.removeAttribute('aria-busy')
  filter()
  el('more').hidden=rows.length<100
  if (!records.childElementCount) records.textContent='Здесь пока нет записей.'
}
el('auth').onsubmit=run(async e=>{
  const credentials={name:el('name').value,password:el('password').value}
  el('password').value=''
  await ceremony(await api('auth/'+(e.submitter===el('register')?'register':'login'),'POST',credentials))
  await signedIn()
})
el('logout').onclick=run(async()=>{await api('auth/logout','POST');signedOut()})
select.onchange=run(openModel)
window.addEventListener('hashchange',run(async()=>{
  const page=access.pages?.[location.hash.slice(1)]
  if(!el('desk').hidden&&page?.model&&grants[page.model]){select.value=page.model;await openModel()}
}))
el('more').onclick=run(()=>list(true))
el('cancel').onclick=reset
el('editor').onsubmit=run(async()=>{
  const data={}
  for (const [key,input] of controls)
    data[key]=input.type==='checkbox'?input.checked:input.type==='number'?input.valueAsNumber:input.value
  await api(resource()+(editing?'/'+editing:''),editing?'PUT':'POST',data)
  reset()
  await list()
})
await run(async()=>{
  const me=await api('auth/me')
  el('register').hidden=!me.registration
  if (me.name) await signedIn()
})()
el('login').disabled=el('register').disabled=false
