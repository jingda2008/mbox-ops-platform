import { useEffect,useState } from 'react'
import type { NormalizedApiClient } from '../normalized-api'
interface Row {version:string;network:string;stage:string;samples:number;failures:number;p95:number|null}
const names:Record<string,string>={menu:'菜单可见',first_add_ready:'首次可加购',add:'加购',submit:'提交订单',find_order:'查询原单',first_screen_image:'首屏图片',image_recovered:'原图补救成功',image_missing:'图片最终未加载'}
export function WechatOrderExperiencePanel({api}:{api:NormalizedApiClient}) {
  const [open,setOpen]=useState(false),[env,setEnv]=useState('release'),[refresh,setRefresh]=useState(0)
  const [rows,setRows]=useState<Row[]>([]),[status,setStatus]=useState('')
  useEffect(()=>{
    if (!open) return
    let current=true
    setStatus('读取中…');setRows([])
    api.getEndpoint<{data:Row[]}>('/api/staff/customer-experience/analytics/wechat-order?environment='+env)
      .then(({data})=>{if(current){setRows(data);setStatus(data.length?'':'近 7 天暂无样本')}})
      .catch(()=>{if(current)setStatus('暂时无法读取，请刷新')})
    return ()=>{current=false}
  },[api,env,open,refresh])
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>微信点单体验 · 近 7 天</summary>
    <label>版本环境 <select value={env} onChange={e=>setEnv(e.target.value)}><option value="release">正式版</option><option value="trial">体验版</option><option value="develop">开发版</option></select></label> <button type="button" onClick={()=>setRefresh(refresh+1)}>刷新</button>
    <p>按访问抽样 10%。耗时为成功操作的第 95 百分位。</p>{status && <p role="status">{status}</p>}
    {rows.map(r=><div key={[r.version,r.network,r.stage].join('/')}><strong>{names[r.stage] || r.stage}</strong> · {r.version} · {r.network} · {r.samples} 次{r.stage.startsWith('image_')?'':` · 失败 ${r.failures} 次 (${Math.round(100*r.failures/r.samples)}%)${r.p95===null?'':' · '+r.p95+' ms'}`}</div>)}
  </details>
}
