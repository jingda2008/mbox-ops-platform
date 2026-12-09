import {useEffect,useState,type FormEvent} from 'react'
import { useConfirmationDialog } from './ConfirmationDialog'
import type {NormalizedApiClient} from '../normalized-api'
import {displayGroups,displayLanguages,orderChoices,pageNames,readPageDisplay,type OrderGroup,type PageDisplay} from '../shared/wechat-page-display'

type StoryEdits = Record<string,{title:string;body:string}>
type PublishedPage = {configuration:PageDisplay;revision:string;previous?:PageDisplay|null}
type LocalDraft = {draft:PageDisplay;edits:StoryEdits;revision:string}
export function WechatPageDisplayPanel({api,owner}:{api:NormalizedApiClient;owner:string}) {
  const {confirmAction}=useConfirmationDialog()
  const [page,setPage]=useState('profile'),[lang,setLang]=useState('zh')
  const [draft,setDraft]=useState<PageDisplay>({}),[revision,setRevision]=useState('')
  const [loaded,setLoaded]=useState(''),[refresh,setRefresh]=useState(0),[saving,setSaving]=useState(false)
  const [notice,setNotice]=useState('')
  const [edits,setEdits]=useState<Record<string,{title:string;body:string}>>({})
  const [published,setPublished]=useState<PublishedPage|null>(null)
  const draftKey='mbox.wechat-display.draft.'+owner+'.'+page
  const dirty=loaded===page && published && (JSON.stringify(published.configuration)!==JSON.stringify(draft) || Object.keys(edits).length>0)
  const conflict=!!published && published.revision!==revision
  useEffect(()=>{
    if(loaded!==page || !published)return
    try {
      if(dirty)sessionStorage.setItem(draftKey,JSON.stringify({draft,edits,revision}))
      else if(!conflict)sessionStorage.removeItem(draftKey)
    } catch { if(dirty)setNotice('浏览器未能保留草稿，请在离开前保存。') }
  },[draftKey,loaded,page,published,draft,edits,revision,dirty,conflict])
  useEffect(()=>{
    let current=true
    setLoaded('');setNotice('');setEdits({})
    api.getEndpoint<{data:PublishedPage}>('/api/staff/wechat/page-display/'+page).then(({data})=>{
      if(!current)return
      let saved:LocalDraft|null=null
      try {saved=JSON.parse(sessionStorage.getItem(draftKey)??'null')} catch { /* unusable session draft */ }
      setPublished(data);setDraft(saved?.draft??data.configuration);setEdits(saved?.edits??{});setRevision(saved?.revision??data.revision);setLoaded(page)
      if(saved)setNotice(saved.revision===data.revision?'已恢复未发布的草稿。':'其他员工已更新此页，草稿已保留。请核对后再发布。')
    }).catch(error=>{if(current)setNotice(error instanceof Error?error.message:'读取失败')})
    return ()=>{current=false}
  },[api,page,refresh,draftKey])
  const story=draft.stories?.[lang]
  const storyTitle=edits[lang]?.title??story?.title??''
  const storyBody=edits[lang]?.body??story?.sections.map(section=>[section.heading,...section.paragraphs].join('\n')).join('\n\n')??''
  const ready=loaded===page&&!saving
  function move(group:OrderGroup,id:string,delta:number) {
    const values=[...(draft[group]??Object.keys(orderChoices[group]))]
    const index=values.indexOf(id);values.splice(index,1);values.splice(index+delta,0,id)
    setDraft({...draft,[group]:values})
  }
  async function save(event:FormEvent,reset=false,undo=false) {
    event.preventDefault()
    if(!ready || conflict)return
    if(undo && (!published?.previous || !await confirmAction({title:'撤回本页最近一次发布？',description:'恢复上次发布前的页面设置。',confirmLabel:'撤回发布'})))return
    if(reset && !await confirmAction({title:'恢复本页默认设置？',description:'本页所有语言和排序将恢复为小程序内置设置。',confirmLabel:'恢复默认'}))return
    setSaving(true);setNotice('')
    try {
      const result:PageDisplay=reset?{}:{...draft,titles:{...draft.titles},stories:{...draft.stories}}
      if(!reset){
        for(const [key,value] of Object.entries(result.titles!)) if(!value.trim())delete result.titles![key]
        if(page==='brand-story') for(const [language,edit] of Object.entries(edits)){
          if(edit.title.trim()||edit.body.trim()){
            result.stories![language]={title:edit.title.trim(),sections:edit.body.trim().split(/\n\s*\n/).map(block=>{
              const [heading,...paragraphs]=block.split('\n').map(s=>s.trim());return {heading,paragraphs}
            })}
          }else delete result.stories![language]
        }
        if(!Object.keys(result.stories!).length)delete result.stories
      }
      const configuration=readPageDisplay(page,undo ? published!.previous : result)
      await api.putEndpoint('/api/staff/customer-experience/features/wechat.display.'+page,{
        configuration,expectedRevision:revision,rolloutState:Object.keys(configuration).length?'enabled':'disabled',
        reason:undo?'撤回最近一次微信页面发布':reset?'恢复微信页面默认设置':'更新微信页面展示',
      },{idempotencyKey:'wechat-page-'+crypto.randomUUID()})
      const {data}=await api.getEndpoint<{data:PublishedPage}>('/api/staff/wechat/page-display/'+page)
      sessionStorage.removeItem(draftKey);setPublished(data);setDraft(data.configuration);setEdits({});setRevision(data.revision);setNotice('已保存，顾客端刷新设置后生效。')
    }catch(error){setNotice(error instanceof Error?error.message:'设置未保存')}
    finally{setSaving(false)}
  }
  return <section className="wechat-page-display">
    <div className="wechat-page-selectors"><label>页面<select aria-label="页面" value={page} disabled={saving} onChange={e=>setPage(e.target.value)}>{Object.entries(pageNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <label>显示语言<select value={lang} disabled={saving} onChange={e=>setLang(e.target.value)}>{Object.entries(displayLanguages).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label></div>
    <form onSubmit={save}><fieldset disabled={!ready}><legend>{pageNames[page]}</legend>
      <label>导航标题<input maxLength={36} value={draft.titles?.[lang]??''} placeholder="使用小程序默认标题" onChange={e=>setDraft({...draft,titles:{...draft.titles,[lang]:e.target.value}})}/></label>
      {displayGroups(page).map(group=><fieldset className="wechat-page-order" key={group}><legend>{{primaryServices:'常用服务顺序',personalServices:'个人服务顺序',seats:'座位偏好顺序',occasions:'到店场景顺序'}[group]}</legend>
        {(draft[group]??Object.keys(orderChoices[group])).map((id,index,all)=><div className="actions" key={id}><span>{(orderChoices[group] as Record<string,string>)[id]}</span>
          <button type="button" disabled={index===0} onClick={()=>move(group,id,-1)}>上移</button><button type="button" disabled={index===all.length-1} onClick={()=>move(group,id,1)}>下移</button></div>)}</fieldset>)}
      {page==='brand-story'&&<><label>文章标题<input maxLength={100} value={storyTitle} onChange={e=>setEdits({...edits,[lang]:{title:e.target.value,body:storyBody}})}/></label>
        <label className="wide">文章正文<textarea rows={8} value={storyBody} placeholder={'第一节小标题\n正文段落\n\n第二节小标题\n正文段落'} onChange={e=>setEdits({...edits,[lang]:{title:storyTitle,body:e.target.value}})}/></label></>}
      <details className="wide"><summary>顾客页面预览</summary>
        <strong>{draft.titles?.[lang]?.trim() || pageNames[page]}</strong>
        {displayGroups(page).map(group=><p key={group}>{(draft[group]??Object.keys(orderChoices[group])).map(id=>(orderChoices[group] as Record<string,string>)[id]).join(' · ')}</p>)}
        {page==='brand-story'&&<article><h3>{storyTitle}</h3><div style={{whiteSpace:'pre-line'}}>{storyBody}</div></article>}
      </details>
      {conflict&&<div className="actions"><button type="button" onClick={()=>setRevision(published!.revision)}>已核对，沿用我的草稿</button></div>}
      {dirty&&<button type="button" onClick={async()=>{if(await confirmAction({title:'放弃本页草稿？',description:'重新显示当前发布版本。',confirmLabel:'放弃草稿'})){setDraft(published!.configuration);setEdits({});setRevision(published!.revision)}}}>放弃草稿</button>}
      <div className="actions wide"><button type="submit" disabled={conflict}>保存本页设置</button>{published?.previous&&<button type="button" disabled={conflict} onClick={e=>void save(e,false,true)}>撤回最近发布</button>}<button type="button" disabled={conflict} onClick={e=>void save(e,true)}>恢复本页默认</button></div>
    </fieldset></form>
    {notice&&<p role="status">{notice}</p>}<button type="button" disabled={saving} onClick={()=>setRefresh(r=>r+1)}>重新读取</button>
  </section>
}
