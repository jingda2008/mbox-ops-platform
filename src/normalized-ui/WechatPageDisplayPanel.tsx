import {useEffect,useState,type FormEvent} from 'react'
import { useConfirmationDialog } from './ConfirmationDialog'
import type {NormalizedApiClient} from '../normalized-api'
import {displayGroups,displayLanguages,orderChoices,pageNames,readPageDisplay,type OrderGroup,type PageDisplay} from '../shared/wechat-page-display'

export function WechatPageDisplayPanel({api}:{api:NormalizedApiClient}) {
  const {confirmAction}=useConfirmationDialog()
  const [page,setPage]=useState('profile'),[lang,setLang]=useState('zh')
  const [draft,setDraft]=useState<PageDisplay>({}),[revision,setRevision]=useState('')
  const [loaded,setLoaded]=useState(''),[refresh,setRefresh]=useState(0),[saving,setSaving]=useState(false)
  const [notice,setNotice]=useState('')
  const [edits,setEdits]=useState<Record<string,{title:string;body:string}>>({})
  useEffect(()=>{
    let current=true
    setLoaded('');setNotice('');setEdits({})
    api.getEndpoint<{data:{configuration:PageDisplay;revision:string}}>('/api/staff/wechat/page-display/'+page).then(({data})=>{
      if(current){setDraft(data.configuration);setRevision(data.revision);setLoaded(page)}
    }).catch(error=>{if(current)setNotice(error instanceof Error?error.message:'读取失败')})
    return ()=>{current=false}
  },[api,page,refresh])
  const story=draft.stories?.[lang]
  const storyTitle=edits[lang]?.title??story?.title??''
  const storyBody=edits[lang]?.body??story?.sections.map(section=>[section.heading,...section.paragraphs].join('\n')).join('\n\n')??''
  const ready=loaded===page&&!saving
  function move(group:OrderGroup,id:string,delta:number) {
    const values=[...(draft[group]??Object.keys(orderChoices[group]))]
    const index=values.indexOf(id);values.splice(index,1);values.splice(index+delta,0,id)
    setDraft({...draft,[group]:values})
  }
  async function save(event:FormEvent,reset=false) {
    event.preventDefault()
    if(!ready)return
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
      const configuration=readPageDisplay(page,result)
      await api.putEndpoint('/api/staff/customer-experience/features/wechat.display.'+page,{
        configuration,expectedRevision:revision,rolloutState:Object.keys(configuration).length?'enabled':'disabled',
        reason:reset?'恢复微信页面默认设置':'更新微信页面展示',
      },{idempotencyKey:'wechat-page-'+crypto.randomUUID()})
      const {data}=await api.getEndpoint<{data:{configuration:PageDisplay;revision:string}}>('/api/staff/wechat/page-display/'+page)
      setDraft(data.configuration);setEdits({});setRevision(data.revision);setNotice('已保存，顾客端刷新设置后生效。')
    }catch(error){setNotice(error instanceof Error?error.message:'设置未保存')}
    finally{setSaving(false)}
  }
  return <section className="wechat-page-display">
    <div className="wechat-page-selectors"><label>页面<select value={page} disabled={saving} onChange={e=>setPage(e.target.value)}>{Object.entries(pageNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <label>显示语言<select value={lang} disabled={saving} onChange={e=>setLang(e.target.value)}>{Object.entries(displayLanguages).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label></div>
    <form onSubmit={save}><fieldset disabled={!ready}><legend>{pageNames[page]}</legend>
      <label>导航标题<input maxLength={36} value={draft.titles?.[lang]??''} placeholder="使用小程序默认标题" onChange={e=>setDraft({...draft,titles:{...draft.titles,[lang]:e.target.value}})}/></label>
      {displayGroups(page).map(group=><fieldset className="wechat-page-order" key={group}><legend>{{primaryServices:'常用服务顺序',personalServices:'个人服务顺序',seats:'座位偏好顺序',occasions:'到店场景顺序'}[group]}</legend>
        {(draft[group]??Object.keys(orderChoices[group])).map((id,index,all)=><div className="actions" key={id}><span>{(orderChoices[group] as Record<string,string>)[id]}</span>
          <button type="button" disabled={index===0} onClick={()=>move(group,id,-1)}>上移</button><button type="button" disabled={index===all.length-1} onClick={()=>move(group,id,1)}>下移</button></div>)}</fieldset>)}
      {page==='brand-story'&&<><label>文章标题<input maxLength={100} value={storyTitle} onChange={e=>setEdits({...edits,[lang]:{title:e.target.value,body:storyBody}})}/></label>
        <label className="wide">文章正文<textarea rows={8} value={storyBody} placeholder={'第一节小标题\n正文段落\n\n第二节小标题\n正文段落'} onChange={e=>setEdits({...edits,[lang]:{title:storyTitle,body:e.target.value}})}/></label></>}
      <div className="actions wide"><button type="submit">保存本页设置</button><button type="button" onClick={e=>void save(e,true)}>恢复本页默认</button></div>
    </fieldset></form>
    {notice&&<p role="status">{notice}</p>}<button type="button" disabled={saving} onClick={()=>setRefresh(r=>r+1)}>重新读取</button>
  </section>
}
