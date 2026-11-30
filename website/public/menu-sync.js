import {normalizeMenu,renderMenu} from './menu-model.js'
import {MENU_COPY,TRANSLATIONS} from './menu-copy.js'
const root=document.querySelector('#dynamic-menu')
if(root){
  const lang=document.body.dataset.language
  let pending=false
  async function refresh(){
    if(pending)return
    pending=true
    try {
      let data=null
      try {
        const response=await fetch('/api/website/menu',{cache:'no-store',signal:AbortSignal.timeout(9000)})
        if(response.ok)data=normalizeMenu(await response.json())
      } catch { /* Render the existing unavailable state when the menu cannot be checked. */ }
      if(data && data.version===root.dataset.version){
        const stamp=root.querySelector('.menu-sync-status span')
        if(stamp)stamp.textContent=MENU_COPY[lang].checked+' · '+new Intl.DateTimeFormat(lang,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Shanghai'}).format(new Date(data.checkedAt))+' · Shanghai UTC+8'
        return
      }
      const search=root.querySelector('#menu-search')
      const query=search?.value||''
      const filter=root.querySelector('.filter.active')?.dataset.filter||'all'
      const focusId=root.contains(document.activeElement)?document.activeElement.id:''
      const cursor=focusId==='menu-search'?[search.selectionStart,search.selectionEnd]:null
      root.innerHTML=renderMenu(data,lang,MENU_COPY[lang],root.dataset.view,TRANSLATIONS)
      root.dataset.version=data?.version||''
      root.dataset.available=String(!!data)
      window.dispatchEvent(new CustomEvent('menu-updated',{detail:{query,filter}}))
      if(focusId)document.getElementById(focusId)?.focus({preventScroll:true})
      if(cursor)root.querySelector('#menu-search')?.setSelectionRange(...cursor)
    } finally {pending=false}
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()})
  setInterval(()=>{if(!document.hidden)refresh()},300000)
  if(root.dataset.available!=='true')refresh()
}
