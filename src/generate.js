import { lstatSync, writeFileSync } from 'node:fs'
import { compile } from './compiler.js'

export const templates = {
  Modal: `div widget="modal"
  button.wv-button type="button" aria-haspopup="dialog" | Открыть окно
  dialog.wv-panel.wv-dialog aria-label="Подтверждение" animate="zoom"
    h2 | Подтверждение
    p | Здесь можно разместить подробности действия.
    button.wv-button.wv-primary type="button" | Закрыть`,
  Tabs: `div.wv-stack widget="tabs"
  div.wv-row role="tablist" aria-label="Информация"
    button.wv-button type="button" role="tab" | Описание
    button.wv-button type="button" role="tab" | Условия
  div role="tabpanel" tabindex="0" | Описание проекта
  div role="tabpanel" tabindex="0" | Условия участия`,
  Accordion: `div.wv-stack
  details
    summary.wv-summary | Как начать?
    p | Запустите npm run dev в папке сайта.
  details
    summary.wv-summary | Как собрать сайт?
    p | Выполните npm run build.`,
  Dropdown: `details
  summary.wv-summary | Перейти
  nav.wv-stack aria-label="Быстрые ссылки" animate="fade-up"
    a href="#/" | На главную
    a href="#/history" | История`,
  Switch: `state enabled = false
button.wv-button type="button" role="switch" aria-checked={enabled} @click={enabled=!enabled} press="scale"
  span | Уведомления
  span aria-hidden="true" |  {enabled ? "Вкл" : "Выкл"}`,
  Toast: `state shown = false
div.wv-stack
  button.wv-button type="button" @click={shown=!shown} | {shown ? "Скрыть сообщение" : "Показать сообщение"}
  div role="status"
    if shown
      p.wv-panel animate="fade-up" | Сообщение получено`,
  Pagination: `state page = 1
nav.wv-row aria-label="Страницы"
  button.wv-button type="button" disabled={page===1} @click={page--} | Назад
  output aria-live="polite" | {page} из 5
  button.wv-button type="button" disabled={page===5} @click={page++} | Далее`,
  Table: `table aria-label="Задачи"
  thead
    tr
      th | Задача
      th | Состояние
  tbody
    tr
      td | Макет
      td | Готово`,
  Card: `article.wv-panel.wv-stack animate="fade-up"
  h2 | Новый проект
  p.wv-muted | Добавьте описание проекта.
  a href="#/" | На главную`,
  Carousel: `state current = 0
computed title = current===0 ? "Идея" : current===1 ? "Макет" : "Запуск"
section.wv-stack aria-label="Этапы проекта" aria-roledescription="Карусель"
  div aria-live="polite"
    p.wv-panel animate="fade" | {title}
  div.wv-row
    button.wv-button type="button" @click={current=(current+2)%3} | Назад
    output | {current+1} из 3
    button.wv-button type="button" @click={current=(current+1)%3} | Далее`
}

export function add(kind,name) {
  if (!kind || kind==='--list') return Object.keys(templates).map(k=>k.toLowerCase()).join(' ')
  const key = Object.keys(templates).find(k=>k.toLowerCase()===kind.toLowerCase())
  if (!key) throw Error('Unknown template. Run wv add --list')
  name ??= key
  if (!/^[A-Z]\w*$/.test(name) || /^(CON|AUX|PRN|NUL|LPT\d|COM\d|Main|Api|Runtime|Forms|Stores|Definitions|Reactivity|Validation|Policy)$/i.test(name))
    throw Error('Invalid component name')
  if (!lstatSync('example').isDirectory()) throw Error('Expected a local example directory')
  compile(templates[key],name)
  const file = 'example/' + name + '.wv'
  writeFileSync(file,templates[key]+'\n',{flag:'wx'})
  return file
}
