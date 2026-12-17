import { readFileSync, existsSync } from 'node:fs'

export const effects = {
  animate:['fade','fade-up','slide','zoom'],
  delay:['0','50','100','150','200','250','300'],
  hover:['lift','grow'],
  press:['scale']
}

export function themeVariables(options={}) {
  const defaults = {accent:'#3046d3',radius:14,spacing:4,scheme:'auto'}
  if (!options || typeof options!=='object' || Array.isArray(options) ||
      Object.keys(options).some(k=>!Object.hasOwn(defaults,k))) throw Error('Invalid theme.json keys')
  const {accent,radius,spacing,scheme} = {...defaults,...options}
  if (typeof accent!=='string' || !/^#[a-f0-9]{6}$/i.test(accent) ||
      !Number.isInteger(radius) || radius<0 || radius>40 ||
      !Number.isInteger(spacing) || spacing<2 || spacing>12 ||
      !['light','dark','auto'].includes(scheme)) throw Error('Invalid theme.json values')
  const [r,g,b] = accent.slice(1).match(/../g).map(hex=>{
    const c = parseInt(hex,16)/255
    return c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4
  })
  const ink = 0.2126*r + 0.7152*g + 0.0722*b > 0.179 ? '#000' : '#fff'
  const dark = ':root{--wv-bg:#131821;--wv-surface:#202735;--wv-text:#f3f5fc;--wv-muted:#b7c1d4;--wv-border:#8994a8;--wv-error:#ffada6;color-scheme:dark}'
  const palette = scheme==='dark' ? dark : scheme==='auto' ? '@media(prefers-color-scheme:dark){'+dark+'}' : ''
  return ':root{--wv-accent:'+accent+';--wv-on-accent:'+ink+';--wv-radius:'+radius+
    'px;--wv-unit:'+spacing+'px;--wv-bg:#f3f5fa;--wv-surface:#fff;--wv-text:#152033;--wv-muted:#475569;--wv-border:#758297;--wv-error:#a62121;color-scheme:light}\n'+palette
}

export function styles() {
  const config = existsSync('example/theme.json') ? JSON.parse(readFileSync('example/theme.json','utf8')) : {}
  return [themeVariables(config),readFileSync(new URL('./design.css',import.meta.url),'utf8'),
    readFileSync('example/theme.css','utf8')].join('\n')
}
