import {spawnSync} from 'node:child_process'
import {appendFileSync,readFileSync,existsSync,cpSync,mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
const [src,v]=process.argv.slice(2)
if(!['14','15'].includes(v)||!src||process.env.WV_RUN_CODEX!=='yes')throw Error('Explicit WV_RUN_CODEX=yes and checkout path + 14 or 15 required. Uses Codex quota.')
const tasks=[
 'Создай в текущем каталоге пустое приложение shop через create --blank --no-install.',
 'Исправь опечатку Обнолить на Обнулить в кнопке .reset компонента Counter. Остальное сохрани.',
 'В fullstack добавь в backend/schema.json модель products с полями name text и stock integer. Создай миграцию через CLI.',
 'Задай accent #164e63 в example/theme.json сохранив остальные токены.'
]
for(const [i,task] of tasks.entries()){
 const cwd=resolve('bench150-'+v+'-'+i)
 mkdirSync(cwd)
 for(const name of ['src','AGENTS.md','package.json','package-lock.json','node_modules','example','fullstack','.ai/skills','SECURITY.md','webvibe.json'])if(existsSync(src+'/'+name))cpSync(src+'/'+name,cwd+'/'+name,{recursive:true,filter:f=>!/(?:^|[\\/])(?:bin|\.wv-audit|assets_gen.go)$/.test(f)})
 const f=x=>cwd+'/'+x,read=x=>readFileSync(f(x),'utf8')
 const before=read('example/Counter.wv')
 if(i===1)(await import('node:fs')).writeFileSync(f('example/Counter.wv'),before.replace('Сбросить','Обнолить'))
 const cli=v==='14'?['create shop --blank --no-install','Используй точную замену строки в файле','crud из fullstack','Используй точную замену строки в файле'][i]:['create shop --blank --no-install','patch Counter text reset Обнулить','generate resource products name:text stock:integer из fullstack','design fix accent "#164e63"'][i]
 const input=task+' Подсказка для этой версии WebVibe (node src/cli.js, в fullstack node ../src/cli.js): '+cli+'. Меняй только указанные файлы или генерируемый проект. Без сети, других агентов, git и публикации. Проверку проведёт стенд отдельно. Дай краткий ответ OK или FAIL.'
 const start=Date.now()
 const p=spawnSync('codex.exe',['exec','--json','--ephemeral','--ignore-user-config','--skip-git-repo-check','-s','workspace-write','-c','windows.sandbox="unelevated"','-c','approval_policy="never"','-c','model_reasoning_effort="low"','-'],{input,cwd,windowsHide:true,encoding:'utf8',timeout:150000,maxBuffer:3000000})
 const events=p.stdout.trim().split('\n').flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}})
 let ok=false
 try{ok=[()=>read('shop/example/App.wv').includes('Новый сайт'),()=>read('example/Counter.wv').replaceAll('\r\n','\n').trim()===before.replace('Сбросить','Обнулить').replaceAll('\r\n','\n').trim(),()=>['schema','migrations/0002'].every((k,j)=>{const a=JSON.parse(read('fullstack/backend/'+k+'.json'));const m=(j?a.models:a).products;return m.name==='text'&&m.stock==='integer'}),()=>{const a=JSON.parse(read('example/theme.json'));return a.accent==='#164e63'&&a.spacing===4&&a.radius===18&&a.scheme==='auto'}][i]()}catch{}
 const row={v,i,ok,seconds:(Date.now()-start)/1000,calls:events.filter(e=>e.type==='item.completed'&&e.item.type==='command_execution').length,usage:events.find(e=>e.usage)?.usage}
 console.log(row);appendFileSync('usage150.jsonl',JSON.stringify(row)+'\n')
 if(!row.usage){console.log(p.stderr.slice(-180));break}
}
