import { lstatSync, readFileSync } from 'node:fs'

const catalog = {
  core:/autopilot|passkey|ship\b|generate|автопилот|роль|роли|app\.wv|патч|patch/i,
  autonomy:/автоном|autonomy|wv auto/i,
  planning:/планирован|planning/i,
  'self-repair':/самоисправ|self.repair/i,
  'token-budget':/бюджет токен|token budget/i,
  context:/контекст|context/i,
  'code-review':/ревью|code review/i,
  'incident-response':/инцидент|incident/i,
  dependencies:/зависимост|dependencies|firewall/i,
  backup:/резервн|backup/i,
  'agent-sandbox':/agent sandbox|изоляци.*агент/i,
  guard:/guard|майнер|sentinel|карантин|quarantine|подпис.*релиз|wv-g\d/i,
  ssh:/ssh|vps|впс|удалённ.*сервер/i,
  deploy:/acme|ssl|откат|https|депло|разв[её]ртыван|продакш|production|deploy|tls|сертификат/i,
  fullstack:/fullstack|backend|фуллстек|б[еэ]кенд|сервер|\bgo\b/i,
  database:/sqlite|миграци|crud|баз[аыуе] данных|database|schema/i,
  auth:/авторизац|аутентиф|парол|логин|сесси|регистрац|auth|login|session/i,
  components:/компонент|состояни|список|маршрут|хранилищ|component|state|store|route|list/i,
  design:/дизайн|верстк|вёрстк|стил|интерфейс|макет|design|layout|css|редизайн/i,
  forms:/форм[аыуеой]|запрос|пол[ея]|валидац|form|api|submit|input|validat/i,
  sandbox:/sandbox|landlock|изоляци|cgroup|лимит.*(cpu|памят)|seccomp|майнер/i,
  security:/sandbox|изоляци|майнер|landlock|seccomp|cgroup|целостност|безопас|защит|уязвим|security|csp|xss|wv-s\d/i,
  testing:/тест|провер|test|check/i,
  debugging:/баг|ошиб|слом|исправ|bug|error|fix|wv-[es]\d/i,
  performance:/скорост|медлен|оптим|производитель|токен|perf|token|slow/i,
  accessibility:/доступност|клавиатур|фокус|accessib|a11y|aria|focus/i,
  animation:/анимац|движени|переходы|animat|motion|transition/i,
  seo:/поиск|индексац|метатег|seo|metadata|title tag/i,
  prompts:/промпт|prompt/i
}
export const skills = Object.keys(catalog)
export const suggest = task => skills.filter(name=>catalog[name].test(task))

export function skill(name) {
  if (typeof name !== 'string' || !skills.includes(name)) throw Error('Unknown skill')
  const file = '.ai/skills/' + name + '.md'
  for (const dir of ['.ai','.ai/skills']) {
    const stat = lstatSync(dir,{throwIfNoEntry:false})
    if (stat && !stat.isDirectory()) throw Error('Expected local skill directory')
  }
  const local = lstatSync(file,{throwIfNoEntry:false})
  if (local && !local.isFile()) throw Error('Expected regular skill file')
  const path = local ? file : new URL('../' + file,import.meta.url)
  return readFileSync(path,'utf8').replaceAll('\r\n','\n').trim()
}
