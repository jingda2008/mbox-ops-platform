import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDownWideNarrow, ArrowLeft, CalendarDays, ChartNoAxesColumn, ChevronDown, ChevronRight,
  CircleHelp, CornerDownRight, ListFilter, RefreshCw, Search, SearchX, X,
} from 'lucide-react'
import { NormalizedApiError, type NormalizedApiClient } from '../normalized-api'
import type { MenuMetric, MenuReport } from '../shared/menu-insights'
import './menu-insights.css'

const labels = {category:'分类',product:'单品',bundle:'套餐',ticket:'门票',shortcut:'快捷入口'} as const
type Section = MenuMetric['type']
const sorts = {viewers:'浏览人数',visitors:'详情点击人数',added:'加购人数',converted:'浏览后购买人数'} as const
type Sort = keyof typeof sorts
type Dates = { start:string; end:string }
type Props = Dates & { api:NormalizedApiClient; current:string; onLoginRequired:()=>void }

function previousDay(day:string,offset:number) {
  const date=new Date(day+'T00:00:00Z')
  date.setUTCDate(date.getUTCDate()-offset)
  return date.toISOString().slice(0,10)
}

function dateLabel({start,end}:Dates) {
  const text=(day:string)=>day.replaceAll('-','.')
  return start===end ? text(start) : text(start)+' – '+text(end).slice(start.slice(0,4)===end.slice(0,4)?5:0)
}

function validReport(data:MenuReport) {
  return Array.isArray(data?.rows) && Array.isArray(data.items) && Array.isArray(data.shortcuts)
    && (data.firstDay===null || /^\d{4}-\d{2}-\d{2}$/.test(data.firstDay))
    && [...data.rows,...data.items,...data.shortcuts].every(r=>
      typeof r?.code==='string' && typeof r.name==='string'
      && [r.visitors,r.taps,r.inclusive,r.viewers,r.added,r.converted].every(n=>Number.isSafeInteger(n)&&n>=0)
      && r.converted<=r.viewers && r.visitors<=r.taps && r.visitors<=r.inclusive)
}

export function MenuInsights(props:Props) {
  const [open,setOpen]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null)
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const sheet=dialog.current, opener=trigger.current
    if (!open || !sheet) return
    const dismiss=()=>setOpen(false)
    sheet.showModal()
    window.addEventListener('popstate',dismiss)
    return ()=>{
      window.removeEventListener('popstate',dismiss)
      sheet.close()
      opener?.focus({preventScroll:true})
    }
  },[open])
  return <>
    <button className="menu-report-entry" type="button" ref={trigger} aria-haspopup="dialog" onClick={()=>setOpen(true)}>
      <span><ChartNoAxesColumn size={21} aria-hidden="true"/></span>
      微信菜单统计
      <small>浏览与购买</small><ChevronRight size={18} aria-hidden="true"/>
    </button>
    {open && createPortal(
      <dialog ref={dialog} className="menu-insights" aria-label="微信菜单统计" onCancel={event=>{if(event.target===event.currentTarget)setOpen(false)}}>
        <MenuScreen {...props} close={()=>setOpen(false)}/>
      </dialog>,document.body)}
  </>
}

function MenuScreen({api,start,end,current,onLoginRequired,close}:Props & {close:()=>void}) {
  const earliest=previousDay(current,29)
  const [period,choose]=useState<Dates>({start:end<earliest?start:start<earliest?earliest:start,end})
  const [section,select]=useState<Section>('category')
  const [attempt,retry]=useState(0)
  const [response,setResponse]=useState<{key:string;data:MenuReport|null}|null>(null)
  const [search,setSearch]=useState('')
  const [category,filter]=useState('')
  const [sort,order]=useState<Sort>('viewers')
  const [limit,show]=useState(12)
  const [help,setHelp]=useState(false)
  const scroll=useRef<HTMLDivElement>(null)
  const input=useRef<HTMLInputElement>(null)
  const login=useRef(onLoginRequired)
  login.current=onLoginRequired
  const url=`/api/commercial-ops/menu-insights?startDate=${period.start}&endDate=${period.end}`
  const key=url+'#'+attempt
  const expired=period.end<earliest
  const loading=!expired && response?.key!==key
  const report=loading || expired ? null : response?.data
  useEffect(()=>{
    if (expired) return
    const controller=new AbortController()
    void api.getEndpoint<{data:MenuReport}>(url,{signal:controller.signal})
      .then(({data})=>{
        if (controller.signal.aborted) return
        if (!validReport(data)) throw Error('invalid menu report')
        setResponse({key,data})
      }).catch(reason=>{
        if (controller.signal.aborted) return
        setResponse({key,data:null})
        if (reason instanceof NormalizedApiError && reason.recovery==='login') login.current()
      })
    return ()=>controller.abort()
  },[api,url,key,expired])
  const presets=[
    {label:'今日',start:current,end:current},
    {label:'昨日',start:previousDay(current,1),end:previousDay(current,1)},
    {label:'近7天',start:previousDay(current,6),end:current},
    {label:'近30天',start:earliest,end:current},
  ]
  function resetList() {
    show(12)
    if (scroll.current) scroll.current.scrollTop=0
  }
  function changePeriod(next:Dates) {
    choose(next)
    resetList()
  }
  function clearFilters() {
    setSearch(''); filter(''); resetList()
  }
  function changeSection(next:Section) {
    if (section!==next) { select(next); clearFilters(); order('viewers') }
    else resetList()
  }
  const categories=new Map(report?.rows.map(r=>[r.code,r]))
  const roots=(report?.rows??[]).filter(r=>!r.parent || !categories.has(r.parent))
    .sort((a,b)=>b.inclusive-a.inclusive || b.viewers-a.viewers)
  const children=new Map<string,MenuMetric[]>()
  for (const row of categories.values()) {
    if (row.parent && categories.has(row.parent)) {
      if (!children.has(row.parent)) children.set(row.parent,[])
      children.get(row.parent)!.push(row)
    }
  }
  const tree=roots.flatMap(root=>[root,...(children.get(root.code)??[])])
  const isItem=section!=='shortcut' && section!=='category'
  const term=search.trim().toLowerCase()
  const matches=(r:MenuMetric)=>r.name.toLowerCase().includes(term)
  const rows=!report ? [] : section==='category' ? tree.filter(r=>matches(r) ||
    (r.parent && categories.has(r.parent) && matches(categories.get(r.parent)!)) ||
    children.get(r.code)?.some(matches)) :
    section==='shortcut' ? report.shortcuts.filter(r=>r.taps>0).sort((a,b)=>b.visitors-a.visitors) :
    report.items.filter(r=>r.type===section && matches(r)
      && (!category || r.parent===category || categories.get(r.parent??'')?.parent===category))
      .sort((a,b)=>b[sort]-a[sort] || b.viewers-a.viewers)
  return <>
    <header className="mi-header">
      <button type="button" aria-label="返回经营数据" onClick={close}><ArrowLeft size={21}/></button>
      <h2>微信菜单统计</h2>
      <button type="button" aria-label="刷新菜单统计" disabled={loading || expired}
        onClick={()=>{retry(n=>n+1);resetList()}}><RefreshCw size={18}/></button>
      <button type="button" aria-label="统计说明" aria-haspopup="dialog" onClick={()=>setHelp(true)}><CircleHelp size={20}/></button>
    </header>
    <div className="mi-sections" role="group" aria-label="统计内容">
      {(Object.keys(labels) as Section[]).map(tab=><button key={tab} type="button" aria-pressed={section===tab}
        onClick={()=>changeSection(tab)}>{labels[tab]}</button>)}
    </div>
    <div className="mi-scroll" ref={scroll} aria-busy={loading}>
      <div className="mi-period" role="group" aria-label="菜单统计营业日">
        {presets.map(p=><button key={p.label} type="button" aria-pressed={p.start===period.start&&p.end===period.end}
          onClick={()=>changePeriod(p)}>{p.label}</button>)}
        <label className="mi-calendar"><CalendarDays size={19} aria-hidden="true"/>
          <input type="date" aria-label="指定营业日" value={period.start===period.end && !expired?period.end:''}
            min={earliest} max={current} onChange={e=>{
              const day=e.target.value
              if (day>=earliest && day<=current) changePeriod({start:day,end:day})
            }}/>
        </label>
      </div>
      <div className="mi-caption"><span>{dateLabel(period)}</span><span>按账号去重</span>
        {report?.firstDay && report.firstDay>period.start && <span className="mi-first">本期首条记录 {report.firstDay}</span>}
      </div>
      {expired ? <Empty text="仅能查询最近 30 个营业日" action="查看近30天" onClick={()=>changePeriod(presets[3]!)}/> :
        loading ? <div role="status" className="mi-loading">正在读取菜单统计…</div> :
        !report ? <Empty text="菜单统计读取失败" action="重新读取" onClick={()=>retry(n=>n+1)} error/> :
        !report.firstDay ? <Empty text="本期暂无上报记录" hint="没有记录不代表没人点开，可切换营业日查看。"/> :
        <>
          {section!=='shortcut' && <div className="mi-tools">
            <div className="mi-search">
              <Search size={18} aria-hidden="true"/>
              <input ref={input} type="search" enterKeyHint="search" placeholder={'搜索'+labels[section]+'名称'} aria-label="搜索菜单名称"
                value={search} onChange={e=>{setSearch(e.target.value);show(12)}} onKeyDown={e=>{
                  if (e.key==='Enter' && !e.nativeEvent.isComposing) input.current?.blur()
                }}/>
              {search && <button type="button" aria-label="清除搜索" onClick={()=>{setSearch('');show(12);input.current?.focus()}}><X size={17}/></button>}
            </div>
            {isItem && <div className="mi-options">
              <label><ListFilter size={16}/><span>{categories.get(category)?.name || (category?'原分类':'全部分类')}</span><ChevronDown size={14}/>
                <select aria-label="筛选菜单分类" value={category} onChange={e=>{filter(e.target.value);show(12)}}>
                  <option value="">全部分类</option>
                  {tree.map(row=><option key={row.code} value={row.code}>{row.parent?'　':''}{row.name}</option>)}
                </select>
              </label>
              <label><ArrowDownWideNarrow size={16}/><span>{sorts[sort].replace('浏览后','').replace('详情点击','详情')}</span><ChevronDown size={14}/>
                <select aria-label="按人数从高到低排序" value={sort} onChange={e=>{order(e.target.value as Sort);show(12)}}>
                  {(Object.keys(sorts) as Sort[]).filter(k=>section!=='ticket'||k!=='added').map(k=>
                    <option key={k} value={k}>{sorts[k]} ↓</option>)}
                </select>
              </label>
            </div>}
          </div>}
          {!rows.length ? (term || category ? <Empty text={'未找到匹配的'+labels[section]} action="清除筛选" onClick={clearFilters}/> :
            <Empty text={section==='shortcut'?'本期没有收到入口点击记录':'本期暂无'+labels[section]+'数据'}/>) : <>
            <div className="menu-metrics">
              {(isItem?rows.slice(0,limit):rows).map((r,i)=><MetricCard key={section+r.code} row={r}
                rank={isItem || section==='shortcut'?i+1:0} parent={r.parent?categories.get(r.parent)?.name:undefined}
                hasChildren={section==='category'&&children.has(r.code)} sort={isItem?sort:'visitors'}/>)}
            </div>
            {isItem && limit<rows.length && <button type="button" className="mi-more" onClick={()=>show(n=>n+12)}>
              再看 {Math.min(12,rows.length-limit)} 款 <ChevronDown size={16}/></button>}
            <div className="mi-foot" role="status">
              {isItem?'已显示 '+Math.min(limit,rows.length)+' / '+rows.length+' 款':section==='shortcut'?'仅列出有点击记录的入口':'父类浏览、加购和购买含子类'}
            </div>
          </>}
        </>}
    </div>
    {help && <Definitions close={()=>setHelp(false)}/>}
  </>
}

function Empty({text,hint,action,onClick,error}:{text:string;hint?:string;action?:string;onClick?:()=>void;error?:boolean}) {
  return <div role={error?'alert':'status'} className="mi-empty">
    <SearchX size={32} aria-hidden="true"/>
    <strong>{text}</strong>{hint&&<span>{hint}</span>}
    {action&&<button type="button" onClick={onClick}>{action}</button>}
  </div>
}

function MetricCard({row:r,rank,parent,hasChildren,sort}:{
  row:MenuMetric;rank:number;parent?:string;hasChildren:boolean;sort:Sort
}) {
  const shortcut=r.type==='shortcut', category=r.type==='category', child=category&&Boolean(parent)
  const percent=r.viewers?100*r.converted/r.viewers:null
  const ticket=r.type==='ticket' && r.name.match(/^(.+) · (\d{4}-\d{2}-\d{2} \d{2}:\d{2} · .+ v\d+)$/)
  const subtitle=ticket ? ticket[2] : category ? undefined : parent
  const metrics = [
    ...(!shortcut?[['viewers','浏览人数',r.viewers]]:[]),
    ['visitors',shortcut||category?'点击人数':'详情人数',r.visitors],
    ['taps',shortcut||category?'点击次数':'详情次数',r.taps],
    ...(!shortcut && r.type!=='ticket'?[['added','加购人数',r.added]]:[]),
    ...(!shortcut?[['converted','购买人数',r.converted]]:[]),
  ] as const
  return <section className={'mi-card'+(child?' mi-child':'')+(shortcut?' mi-shortcut':'')}>
    <div className="mi-title">
      {child && <CornerDownRight size={16} aria-hidden="true"/>}
      {rank>0 && <span className="mi-rank">{rank}</span>}
      <h3>{ticket ? ticket[1] : r.name}</h3>
      {!shortcut && <span className="mi-conversion">
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"/><circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${percent??0} 100`}/></svg>
        转化 <b>{percent===null?'—':percent.toFixed(1)+'%'}</b>
      </span>}
    </div>
    {hasChildren && <small>含子类点击去重 {r.inclusive} 人</small>}
    {subtitle && <small>{subtitle}</small>}
    <dl className={metrics.some(([, ,value])=>Number(value)>9999)?'mi-long-values':undefined}>{metrics.map(([key,label,value])=><div key={key} className={key===sort?'mi-selected':''}>
      <dt>{label}</dt><dd>{value}</dd>
    </div>)}</dl>
  </section>
}

function Definitions({close}:{close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const sheet=ref.current!
    const opener=document.activeElement
    sheet.showModal()
    return ()=>{
      sheet.close()
      if (opener instanceof HTMLElement) opener.focus({preventScroll:true})
    }
  },[])
  return <dialog ref={ref} className="mi-help" aria-label="统计说明" onCancel={event=>{event.stopPropagation(); close()}}>
    <header><h3>统计说明</h3><button type="button" aria-label="关闭说明" onClick={close}><X size={20}/></button></header>
    <dl>
      <dt>点击与详情</dt><dd>主动点分类才算点击。点父类后再点子类，合计人数只算一人。详情包括打开商品、选套餐规格或点门票卡片。默认选中“全部”不计点击。</dd>
      <dt>浏览与加购</dt><dd>商品或票档至少一半进入屏幕才算浏览，搜索结果也算。加购只计成功增加数量。门票无需加购。</dd>
      <dt>购买与转化</dt><dd>同一账号浏览后，在同一营业日提交同款且已付清、未退款才算购买。购买人数除以浏览人数就是转化率。没有浏览记录时显示“—”。</dd>
      <dt>统计范围</dt><dd>按门店营业日统计，最多查最近 30 天。父类的浏览、加购、购买包含子类。弱网、同桌代点或会话未建立可能漏记。</dd>
    </dl>
  </dialog>
}
