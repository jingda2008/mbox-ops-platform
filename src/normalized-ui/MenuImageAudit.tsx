import { useEffect, useRef, useState } from 'react'

interface ImageProduct { id:string; name:string; guestVisible:boolean; status:string; productSnapshot:Record<string,unknown> }

export function catalogImageSource(snapshot:Record<string,unknown>):string {
  const legacy = snapshot.source && typeof snapshot.source === 'object' ? snapshot.source as Record<string,unknown> : {}
  return [snapshot.imageUrl, legacy.imageUrl].find((value):value is string=>typeof value==='string' && value.trim().length>0)?.trim() || ''
}

function decodes(src:string):Promise<boolean> {
  return new Promise(resolve => {
    const image = new Image()
    const timer = window.setTimeout(() => finish(false),8000)
    function finish(ok:boolean) {
      clearTimeout(timer); image.onload=null; image.onerror=null; resolve(ok)
    }
    image.onload=()=>finish(image.naturalWidth>0 && image.naturalHeight>0)
    image.onerror=()=>finish(false)
    image.src=src
  })
}
export async function checkMenuImage(source:string):Promise<string|null> {
  if (!source) return '未配图'
  let url:URL
  try {url=new URL(source,window.location.origin)} catch {return '图片地址无效'}
  if (url.origin!==window.location.origin || url.search || url.hash) return '图片地址不在门店图库'
  let decoded:string
  try {decoded=decodeURI(url.pathname)} catch {return '图片地址无效'}
  const path=url.pathname
  const thumbnail=/^\/api\/public\/media-assets\/MA[0-9A-F]{32}$/.test(path) ? path+'?variant=menu320'
    : /^\/menu\/.+\.(jpe?g|png|webp)$/i.test(path) ? '/api/public/menu-thumbnail?path='+encodeURIComponent(decoded) : null
  if (!thumbnail) return '图片地址不在门店图库'
  const [small, original]=await Promise.all([decodes(thumbnail),decodes(path)])
  if (!small && !original) return '缩略图和原图未加载'
  return !small ? '缩略图未加载' : !original ? '原图未加载' : null
}
export function MenuImageAudit<T extends ImageProduct>({products,edit}:{products:readonly T[];edit:(product:T)=>void}) {
  const generation=useRef(0)
  const [busy,setBusy]=useState(false), [issues,setIssues]=useState<{product:T;reason:string}[]>([]), [total,setTotal]=useState<number|null>(null)
  useEffect(()=>{generation.current++;setBusy(false);setTotal(null);setIssues([]);return ()=>{generation.current++}},[products])
  async function scan() {
    const run=++generation.current
    setBusy(true);setIssues([]);setTotal(null)
    const rows=products.filter(p=>p.guestVisible && p.status==='active')
    const results=new Map<string,string|null>()
    for (const product of rows) {
      if (generation.current!==run) return
      const url=catalogImageSource(product.productSnapshot)
      if (!results.has(url)) results.set(url,await checkMenuImage(url))
    }
    if (generation.current!==run) return
    setIssues(rows.flatMap(product=>{const reason=results.get(catalogImageSource(product.productSnapshot));return reason?[{product,reason}]:[]}));setTotal(rows.length);setBusy(false)
  }
  return <details><summary>菜单图片巡检</summary><button type="button" disabled={busy} onClick={()=>void scan()}>{busy?'正在检查…':'检查在售商品图片'}</button>
    {total!==null && <p role="status">已查 {total} 项 · {issues.length} 项需查看</p>}
    {issues.map(({product,reason})=><p key={product.id}>{product.name} · {reason} <button type="button" onClick={()=>edit(product)}>更换图片</button></p>)}
  </details>
}
