import {Search} from 'lucide-react'
import {readOrderCenterFilters,rememberOrderCenterFilters} from './order-center-filters'
import {OrderStockReturnPending} from './OrderStockReturnPending'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {OrderCallContact} from './OrderCallContact'
import type {NormalizedApiClient} from '../normalized-api'
import type {OperatingHistory} from '../shared/operating-history'
import {groupOrdersBySession,historyItemPriceLabel} from '../shared/order-history-presentation'
import {hasPendingDailyPrint, OrderBillPrintButton} from './OrderBillPrintButton'
import {OrderStockReturnForm} from './OrderStockReturnForm'
import './operating-history-panel.css'

export function OperatingHistoryPanel({api,businessDate,standalone=false,initialData=null,employeeId,printEmployeeId,inventoryEmployeeId,onOpenCashier}:{api:NormalizedApiClient;businessDate:string;standalone?:boolean;initialData?:OperatingHistory|null;employeeId?:string;printEmployeeId?:string;inventoryEmployeeId?:string;onOpenCashier?(route:string):void}) {
  const filterKey=`mbox-history-filters:${employeeId??printEmployeeId??inventoryEmployeeId??'anonymous'}:${businessDate}`
  const [saved]=useState(()=>{
    const remembered=employeeId?readOrderCenterFilters(employeeId):null
    return remembered?.rememberedOn===businessDate?remembered:null
  })
  const [date,setDate]=useState(saved?.businessDate||businessDate),[table,setTable]=useState(saved?.table||''),[employee,setEmployee]=useState(saved?.employee||'')
  const [endDate,setEndDate]=useState(saved?.endDate||businessDate)
  const [data,setData]=useState<OperatingHistory|null>(initialData),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [search,setSearch]=useState(saved?.search||''),[area,setArea]=useState(saved?.area||''),[paymentStatus,setPaymentStatus]=useState(saved?.paymentStatus||'')
  const generation=useRef(0)
  const resultsHeading = useRef<HTMLHeadingElement>(null)
  const readError = useRef<HTMLParagraphElement>(null)
  const revealPage = useRef(false)
  useLayoutEffect(() => {
    if (!revealPage.current) return
    revealPage.current = false
    const target = error ? readError.current : resultsHeading.current
    target?.focus({preventScroll: true})
    target?.scrollIntoView({block:'start', behavior:'instant'})
  }, [data, error])
  const positionKey=`${filterKey}:position`
  const rememberedPosition=useRef<number|null>(null)
  const positionRestored=useRef(false)
  const latestPosition=useRef(0)
  useEffect(()=>{
    if(!standalone||!employeeId)return
    try{const raw=sessionStorage.getItem(positionKey);const value=raw===null?NaN:Number(raw);rememberedPosition.current=Number.isFinite(value)&&value>=0?value:null}catch{/* Optional position memory. */}
    const remember=()=>{if(positionRestored.current)latestPosition.current=window.scrollY}
    const save=()=>{if(positionRestored.current)try{sessionStorage.setItem(positionKey,String(latestPosition.current))}catch{/* Storage can be unavailable. */}}
    // A document can leave before the next scroll event is dispatched. Capture
    // its actual last position on pagehide; React cleanup retains the last event
    // position because another route may already have reset the viewport.
    const saveBeforeLeaving=()=>{remember();save()}
    window.addEventListener('scroll',remember,{passive:true});window.addEventListener('pagehide',saveBeforeLeaving)
    return()=>{save();window.removeEventListener('scroll',remember);window.removeEventListener('pagehide',saveBeforeLeaving)}
  },[standalone,employeeId,positionKey])
  useEffect(()=>{
    if(!standalone||!data||busy||positionRestored.current)return
    const frame=requestAnimationFrame(()=>{
      if(rememberedPosition.current!==null)window.scrollTo({top:rememberedPosition.current,behavior:'instant'})
      latestPosition.current=window.scrollY;positionRestored.current=true
    })
    return()=>cancelAnimationFrame(frame)
  },[standalone,data,busy])
  function selectDay(day:string){reset();setDate(day);setEndDate(day);void read(0, {range: {date:day,endDate:day}})}

  useEffect(()=>{if(standalone&&initialData===null)void read(Number(saved?.page)||0);return()=>{generation.current++}},[api,businessDate,standalone])
  function selectPaymentStatus(value: string) {
    reset()
    setPaymentStatus(value)
    if (standalone && date && endDate && date <= endDate) {
      void read(0, { criteria: { ...filters, paymentStatus: value } })
    }
  }
  const filters = { table, employee, search, area, paymentStatus }
  const advancedFilters = [area && `区域 ${area}`, table && `桌号 ${table}`, employee && `员工 ${employee}`].filter(Boolean)
  const hasFilters = Object.values(filters).some(Boolean)
  function clearFilters() {
    reset()
    setTable(''); setEmployee(''); setSearch(''); setArea(''); setPaymentStatus('')
    // Keep the selected business dates and do not read the previous render's filters.
    if (date && endDate && date <= endDate) void read(0, {criteria: {table:'', employee:'', search:'', area:'', paymentStatus:''}})
  }
  async function read(page=0, {range={date,endDate}, criteria=filters, requireFresh=false, paging=false} = {}) {
    const version=++generation.current
    setBusy(true);setError('')
    try {
      const params=new URLSearchParams({businessDate:range.date,endDate:range.endDate,...criteria,page:String(page)})
      if(standalone)params.set('view','orders')
      const response=await api.getEndpoint<{data:OperatingHistory}>(`/api/operations/history?${params}`)
      if(requireFresh&&(!response?.data||!Array.isArray(response.data.orders)))throw new Error('原商品剩余数量未能读取完整')
      if(version===generation.current){
        revealPage.current = paging
        setData(response.data)
        if(standalone&&employeeId)rememberOrderCenterFilters(employeeId,{
          rememberedOn:businessDate,businessDate:range.date,endDate:range.endDate,...criteria,page:String(response.data.page),
        })
      }
      else if(requireFresh)throw new Error('筛选范围已变化，请重新核对原商品剩余数量')
    } catch(reason) {
      if (version === generation.current) {
        revealPage.current = paging
        setError(reason instanceof Error ? reason.message : '账务历史暂未读取成功')
      }
      if (requireFresh) throw reason
    }
    finally{if(version===generation.current)setBusy(false)}
  }
  function reset() {rememberedPosition.current=null;positionRestored.current=true;latestPosition.current=0;generation.current++;setData(null);setBusy(false);setError('')}
  async function exportAll(strictDates=false) {
    const version=++generation.current
    setBusy(true);setError('')
    try {
      const params=new URLSearchParams({businessDate:date,endDate,table,employee,search,area,paymentStatus,exportAll:'true',...(strictDates?{strictDates:'true'}:{})})
      const response=await api.getEndpoint<{data:OperatingHistory}>(`/api/operations/history?${params}`)
      if(version===generation.current)download(response.data,true)
    }catch(reason){if(version===generation.current)setError(reason instanceof Error?reason.message:'导出未完成，请重试')}
    finally{if(version===generation.current)setBusy(false)}
  }
  function download(snapshot:OperatingHistory|null=data,all=false) {
    if(!snapshot)return
    const rows=[['营业日','订单','桌台','桌次','下单员工','下单时间','菜品','数量','计价说明','单价','优惠后小计','履约状态','商品备注','制作员工','制作完成时间','送达员工','送达时间'],
      ...snapshot.orders.flatMap(order=>order.items.map(item=>[order.businessDate??snapshot.businessDate,order.publicId,order.tableCode,order.sessionPublicId??order.tableSessionId??'未留存',order.employeeName??'顾客自助',
        time(order.submittedAt),item.name,String(item.quantity),item.includedInBundle?'套餐内商品，不另收费':'订单成交价',item.includedInBundle?'':money(item.unitPriceMinor),item.includedInBundle?'':money(item.totalMinor),(item.fulfillmentClosureNote??status(item.status)),item.note??'',item.preparedBy??'',item.preparedAt?time(item.preparedAt):'',item.deliveredBy??'',item.deliveredAt?time(item.deliveredAt):'']))]
    const csv='\uFEFF'+rows.map(row=>row.map(cell=>`"${(/^[=+@\-\t\r]/.test(cell)?"'"+cell:cell).replaceAll('"','""')}"`).join(',')).join('\r\n')
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
    const includesCarryover=snapshot.orders.some(order=>order.businessDate&&order.businessDate<snapshot.businessDate)
    const period=snapshot.endDate&&snapshot.endDate!==snapshot.businessDate?`${snapshot.businessDate}至${snapshot.endDate}`:snapshot.businessDate
    const link=document.createElement('a');link.href=url;link.download=`营业明细-${period}-${all?'全部筛选结果':`第${snapshot.page+1}页`}${includesCarryover?'-含跨日待办':''}.csv`;link.click()
    setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  const Container = standalone ? 'section' : 'details'
  const clearAction = <button type="button" onClick={clearFilters} disabled={busy} title="保留营业日，清除其他筛选">清除筛选</button>
  const dateNavigation = <nav className={standalone ? 'history-date-presets' : undefined} aria-label="常用营业日">
    <button type="button" disabled={busy} aria-pressed={standalone ? date === businessDate && endDate === date : undefined} onClick={()=>selectDay(businessDate)}>当前营业日</button>
    <button type="button" disabled={busy} aria-pressed={standalone ? date === previousBusinessDate(businessDate) && endDate === date : undefined} onClick={()=>selectDay(previousBusinessDate(businessDate))}>上一营业日</button>
    <span className={standalone && date === businessDate && date === endDate ? 'staff-phone-label' : undefined}>
      {standalone && date === endDate ? date : `${date} 至 ${endDate}`}
    </span>
  </nav>
  const paymentFilter = <label className={standalone ? 'history-payment-filter' : undefined}><span className={standalone ? 'staff-phone-label' : undefined}>支付状态</span><select value={paymentStatus} onChange={event => selectPaymentStatus(event.target.value)}>
    <option value="">全部支付状态</option><option value="unpaid">待支付</option><option value="pending">支付中</option><option value="partially_paid">部分付款</option><option value="paid">已支付</option><option value="partially_refunded">部分退款</option><option value="refunded">已退款</option>
  </select></label>
  const earlierOrders = data?.orders.filter(order => order.businessDate && order.businessDate < data.businessDate) ?? []
  return <Container className={`operating-history-panel${standalone ? ' is-order-center' : ''}`} aria-label="营业日账务与历史订单">
    {!standalone && <summary>营业日账务与历史订单</summary>}
    {!standalone && <p>按营业日查询；超期未结和退款待办保留可见。查看历史记录不会增加退款或打印权限。</p>}
    {!standalone && dateNavigation}
    <form className="history-order-filters" onSubmit={event=>{event.preventDefault();void read()}}>
      <label className={standalone ? 'history-search-field' : undefined}>{standalone ? <><span>搜索订单</span><Search size={18} aria-hidden="true" /></> : '搜索'}<input enterKeyHint="search" value={search} maxLength={80} placeholder={standalone?'桌号、订单号或金额':'完整桌号优先匹配，也可查订单号或金额'} onChange={event=>{reset();setSearch(event.target.value)}} /></label>
      <button type="submit" disabled={busy}>{busy?'读取中':'查找订单'}</button>
      {standalone && paymentFilter}
      <details className="history-more-filters"><summary>日期与更多筛选</summary><div className={standalone ? 'history-extra-fields' : undefined}>
      {!standalone && paymentFilter}
      <label>开始营业日<input type="date" required value={date} max={endDate} onChange={event=>{reset();setDate(event.target.value)}} /></label>
      <label>结束营业日<input type="date" required value={endDate} min={date} onChange={event=>{reset();setEndDate(event.target.value)}} /></label>
      <label>区域<input value={area} maxLength={80} placeholder="全部区域" onChange={event=>{reset();setArea(event.target.value)}} /></label>
      <label>桌号<input value={table} maxLength={80} onChange={event=>{reset();setTable(event.target.value)}} /></label>
      <label className="history-employee-field">下单员工<input value={employee} maxLength={80} placeholder="留空含顾客自助" onChange={event=>{reset();setEmployee(event.target.value)}} /></label>
      </div></details>
    </form>
    {hasFilters && (!standalone || advancedFilters.length > 0) && <div className="history-active-filters">
      <span>{advancedFilters.join(' · ')}</span>{clearAction}
    </div>}
    {standalone && <div className="history-result-tools">
      {dateNavigation}
      {hasFilters && !advancedFilters.length && <div className="history-clear-only">{clearAction}</div>}
      {data && <header className="history-results-heading">
        <h3 ref={resultsHeading} tabIndex={-1} className="staff-phone-label">订单列表</h3>
        {data.orders.length > 0 && <span aria-live="polite">本页 {data.orders.length} 单</span>}
        {earlierOrders.length > 0 && <button type="button" onClick={()=>document.getElementById('history-carryover-orders')?.scrollIntoView({block:'start'})}>本页跨日待办 {earlierOrders.length} 单</button>}
      </header>}
    </div>}
    {standalone && !data && !busy && !error && <p className="history-search-feedback" role="status">
      {!date || !endDate || date > endDate ? '请展开日期筛选，检查起止营业日。' : '点「查找订单」查看结果。'}
    </p>}
    {error&&<p ref={readError} tabIndex={-1} role="alert">{error}；可重新查询，原账务不会被修改。</p>}
    {standalone&&inventoryEmployeeId&&<OrderStockReturnPending api={api} employeeId={inventoryEmployeeId} visibleItemIds={data?.orders.filter(order=>['refunded','partially_refunded'].includes(order.paymentStatus)||order.items.some(item=>item.stockReturn?.canReturnUnmade||item.stockReturn?.canReturnUnopened)).flatMap(order=>order.items.filter(item=>!item.quantities).map(item=>item.id))??[]} onChanged={()=>read(data?.page??0,{requireFresh:true})}/>}
    {data&&<>
      {!standalone && data.financialSummaryVisible!==false && <StoreHistoryTotals key={`${printEmployeeId}:${data.businessDate}:${data.endDate}`} api={api} data={data} standalone={standalone} printEmployeeId={printEmployeeId}/>}
      {!standalone && <h4 ref={resultsHeading} tabIndex={-1}>历史订单与送达状态</h4>}
      {!standalone && earlierOrders.length > 0 && <p className="history-carryover-note">所选日期外的待收和退款等未结事项会单列。导出全部筛选结果包含这些跨日待办。</p>}
      {(data.page>0||data.hasMore)&&<nav className="history-result-pages" aria-label="顶部订单翻页">
        <button type="button" disabled={busy||data.page===0} onClick={()=>void read(data.page - 1, {paging:true})}>上一页</button>
        <span>第{data.page+1}页</span><button type="button" disabled={busy||!data.hasMore} onClick={()=>void read(data.page + 1, {paging:true})}>下一页</button>
      </nav>}
      {!standalone && <p>每页50单；送达员工与时间取自正式送达操作记录，缺失凭据不推测。当前为查询结果，营业日是否已结账请查看日结状态</p>}
      {data.orders.length===0&&<p className={standalone ? 'history-search-feedback' : undefined}>没有符合筛选条件的订单。</p>}
      {[{ id: 'period', label: '所选营业日', orders: data.orders.filter(order => !order.businessDate || order.businessDate >= data.businessDate) },
        { id: 'carryover', label: '跨日待办', orders: earlierOrders }]
        .filter(bucket => bucket.orders.length > 0).map(bucket => <section className={standalone ? 'history-order-bucket' : undefined} id={standalone && bucket.id === 'carryover' ? 'history-carryover-orders' : undefined} key={bucket.id} aria-label={bucket.label}>
        {bucket.id === 'carryover' && <header className="history-carryover-heading"><h4>跨日待办</h4>{standalone&&<small>按原单完成收款、退款或退库后，待办会自动移除。</small>}</header>}
        {groupOrdersBySession(bucket.orders).map(group=><section className={standalone ? 'history-session-card' : undefined} key={group.key}>
        <header className="history-session-heading">
          <h4><span className="history-session-table">{group.orders[0].tableCode}</span>{standalone && group.orders[0].areaName && <small>{group.orders[0].areaName}</small>}{(!standalone || group.orders.length > 1) && <small>本页 {group.orders.length} 单</small>}</h4>
          {standalone&&printEmployeeId&&group.orders[0].tableSessionId&&<OrderBillPrintButton api={api} orderId={group.orders[0].id} tableSessionId={group.orders[0].tableSessionId} employeeId={printEmployeeId}/>}
        </header>
        {(!standalone || group.orders[0].sessionPublicId || group.orders[0].tableSessionId) && <p className="history-session-meta">
          {!standalone&&`${group.orders[0].areaName??''} · `}桌次 {group.orders[0].sessionPublicId??group.key}</p>}
      {group.orders.map(order=><div key={order.id}>
      <details id={`history-order-${order.id}`} className={standalone ? 'history-order-card' : undefined} open={!standalone||data.orders.length===1}>
        {standalone ? <OrderCenterSummary order={order} carryover={bucket.id === 'carryover'}/> : <summary>
          {order.businessDate&&order.businessDate<data.businessDate&&<strong className="history-carryover-note">跨日待办 · {order.businessDate} · </strong>}{order.tableCode} · ¥{money(order.effectiveAmountMinor??order.totalMinor)} · {time(order.submittedAt)} · {order.publicId} · {status(order.status)}</summary>}
        <div className={standalone ? 'history-order-body' : undefined}>
        {(order.receivableIncreaseMinor??0)>0&&<p>原应付 ¥{money(order.totalMinor)} · 套餐按单点价补差 ¥{money(order.receivableIncreaseMinor!)} · 当前应付 ¥{money(order.effectiveAmountMinor!)}</p>}
        {(order.stoppedAmountMinor??0)>0&&<p>原应付 ¥{money(order.totalMinor)} · 退菜减额 ¥{money(order.stoppedAmountMinor!)} · 当前应付 ¥{money(order.effectiveAmountMinor!)}</p>}
        {!standalone && <p>{order.publicId} · {order.employeeName??'顾客自助'} · {status(order.status)}</p>}
        {order.hasCallContact && <OrderCallContact key={order.id}
          load={() => api.postEndpoint<{contact:string}>(`/api/commerce/orders/${encodeURIComponent(order.publicId)}/after-sales-call-contact`,{})}
          end={() => api.postEndpoint(`/api/commerce/orders/${encodeURIComponent(order.publicId)}/after-sales-call-contact`,{action:'end'})} />}
        {standalone&&printEmployeeId&&<OrderBillPrintButton api={api} orderId={order.id} employeeId={printEmployeeId}/>}
        {standalone&&inventoryEmployeeId&&(['refunded','partially_refunded'].includes(order.paymentStatus)||order.items.some(item=>item.stockReturn?.canReturnUnmade||item.stockReturn?.canReturnUnopened))&&<div id={`history-stock-return-${order.id}`} tabIndex={-1}>
          {order.items.map(item=><section key={`return-${item.id}`}><strong>{item.name} ×{item.quantity} · 库存已恢复 {item.returnedQuantity??0} 份</strong>{!item.quantities&&<OrderStockReturnForm api={api} itemId={item.id} quantity={item.stockReturn?.remainingQuantity??item.quantity-(item.returnedQuantity??0)} capability={item.stockReturn} label={`${order.tableCode} · ${item.name}`} employeeId={inventoryEmployeeId} onChanged={()=>read(data.page,{requireFresh:true})}/>}<p>{item.stockReturn?.reason}</p></section>)}
        </div>}
        {order.items.map(item=><article key={item.id}><strong>{item.name} ×{item.quantity}</strong><span>{historyItemPriceLabel(item)} · {(item.fulfillmentClosureNote??status(item.status))}</span>{item.quantities&&<p>暂停 {item.quantities.held} · 停止 {item.quantities.stopped} · 已备齐 {item.quantities.ready} · 已送达 {item.quantities.delivered} · 库存恢复 {item.returnedQuantity??0} · 已消耗不回库 {item.quantities.usedLoss} 份</p>}{item.note&&<p>商品备注：{item.note}</p>}{item.preparedAt&&<p>制作完成：{item.preparedBy??'员工信息未留存'} · {time(item.preparedAt)}</p>}{item.status==='delivered'&&<p>{item.deliveredAt?`送达：${item.deliveredBy??'员工信息未留存'} · ${time(item.deliveredAt)}`:'已送达，历史送达凭据未留存'}</p>}</article>)}
        </div>
      </details>
      {standalone&&bucket.id==='carryover'&&order.attention&&<CarryoverOrderActions order={order} onOpenCashier={onOpenCashier} canReturnStock={Boolean(inventoryEmployeeId)}/>}
      </div>)}

      </section>)}
      </section>)}
      {(data.page > 0 || data.hasMore) && <nav className="history-result-pages" aria-label="订单结果翻页">
        <button type="button" disabled={busy || data.page === 0} onClick={() => void read(data.page - 1, {paging:true})}>上一页</button>
        <span>第{data.page + 1}页</span>
        <button type="button" disabled={busy || !data.hasMore} onClick={() => void read(data.page + 1, {paging:true})}>下一页</button>
      </nav>}
      {standalone && data.financialSummaryVisible!==false && <StoreHistoryTotals key={`${printEmployeeId}:${data.businessDate}:${data.endDate}`} api={api} data={data} standalone={standalone} printEmployeeId={printEmployeeId}/>}
      {data.orders.length > 0 && <div className="history-export-tools">
        <div role="group" aria-label="导出订单">
          <button type="button" disabled={busy} onClick={() => download()}>导出本页明细</button>
          <button type="button" disabled={busy} onClick={() => void exportAll()}>导出全部筛选结果</button>
        </div>
        {standalone&&<button type="button" disabled={busy} onClick={()=>void exportAll(true)}>只导出所选营业日</button>}
        <small>导出按同一查询时点统计，最多 5000 单。</small>
      </div>}
    </>}
  </Container>
}
const historyPaymentLabels: Record<string, string> = {
  unpaid: '待支付', pending: '支付中', partially_paid: '部分付款', paid: '已支付',
  partially_refunded: '部分退款', refunded: '已退款', failed: '支付失败', closed: '支付已关闭',
}

function OrderCenterSummary({order,carryover}:{order:OperatingHistory['orders'][number];carryover:boolean}) {
  const payment = order.payment
  const points = payment?.points
  const itemsCancelled = allHistoryItemsCancelled(order)
  const pointsSettled = points?.state==='consumed' && points.used>0 && points.credited<points.used && order.paymentStatus==='paid'
    && payment?.receivedMinor===0 && payment.outstandingMinor===0
  const paymentLabel = pointsSettled ? '积分已结清' : order.status === 'cancelled' && order.paymentStatus === 'unpaid'
    ? '未支付' : historyPaymentLabels[order.paymentStatus] ?? '支付状态待核对'
  const products = order.items.filter(item=>!item.includedInBundle)
  const previewItems = products.length ? products : order.items
  const preview = previewItems.slice(0,2).map(item=>`${item.name} ×${item.quantity}`).join('、')
  return <summary className="history-order-summary">
    <span className="history-order-main">
      <span className="history-order-states"><span className="history-payment-status" data-payment={order.paymentStatus} data-cancelled={order.status === 'cancelled'}>{paymentLabel}</span><span>{itemsCancelled&&order.status!=='cancelled'?'商品已取消':status(order.status)}</span></span>
      <strong className="history-order-number">{order.publicId}</strong>
      <span className="history-order-source"><time dateTime={order.submittedAt}>{shortOrderTime(order.submittedAt)}</time><span>{order.employeeName??'顾客自助'}</span></span>
    </span>
    <span className="history-order-amount"><span>{points?.state==='consumed'?'抵扣后应付':'订单金额'}</span><strong>¥{money(order.effectiveAmountMinor??order.totalMinor)}</strong></span>
    {carryover && <span className="history-order-date">原营业日 {order.businessDate}</span>}
    {preview && <span className="history-order-preview">{preview}{previewItems.length>2?'等':''}</span>}
    {payment && <span className="history-order-funds" aria-label="本单收款明细">
      <span>实收 <strong>¥{money(payment.receivedMinor)}</strong></span>
      {points && points.state!=='released' && <span>{points.state==='held'?'积分占用':'积分抵扣'} <strong>{formatHistoryPoints(points.used)} 分</strong></span>}
      {payment.refundedMinor>0 && <span>已退款 <strong>¥{money(payment.refundedMinor)}</strong></span>}
      {points && points.credited>0 && <span>已返积分 <strong>{formatHistoryPoints(points.credited)} 分</strong></span>}
      <span data-due={payment.outstandingMinor>0}>
        {payment.outstandingMinor>0 && (payment.refundedMinor>0||itemsCancelled)?'账差待核对':'待收'} <strong>¥{money(payment.outstandingMinor)}</strong>
      </span>
    </span>}
  </summary>
}

const carryoverRefundLabels = {
  requested:'退款待复核', approved:'退款待执行', processing:'退款处理中', failed:'退款失败待核对',
}
const formatHistoryPoints = new Intl.NumberFormat('zh-CN').format
function allHistoryItemsCancelled(order:OperatingHistory['orders'][number]) {
  return order.items.length>0&&order.items.every(item=>item.status==='cancelled')
}
function CarryoverOrderActions({order,onOpenCashier,canReturnStock}:{order:OperatingHistory['orders'][number];onOpenCashier?(route:string):void;canReturnStock:boolean}) {
  const {collection,refundStatuses,stockReturn}=order.attention!
  const needsCashier=collection||refundStatuses.length>0
  if(!needsCashier&&!stockReturn)return null
  function openStockReturn() {
    const detail=document.getElementById(`history-order-${order.id}`)
    if(detail instanceof HTMLDetailsElement)detail.open=true
    document.getElementById(`history-stock-return-${order.id}`)?.focus()
  }
  return <div className="history-carryover-actions">
    <span>{[
      ...(collection?[order.payment?.refundedMinor?'退款后账差待核对':allHistoryItemsCancelled(order)?'商品已取消，原账差待核对':order.paymentStatus==='pending'?'付款结果待核对':'原单待收']:[]),
      ...refundStatuses.map(value=>carryoverRefundLabels[value]),
      ...(stockReturn?['原商品待退库']:[]),
    ].join(' · ')}</span>
    {needsCashier&&(onOpenCashier
      ? <button type="button" onClick={()=>onOpenCashier(`/staff/payments?${new URLSearchParams({collectionScope:'history',query:order.publicId,orderId:order.id})}`)}>到收银核对原单</button>
      : <small>请交收银按原单处理</small>)}
    {stockReturn&&canReturnStock&&<button type="button" onClick={openStockReturn}>核对原商品退库</button>}
  </div>
}

function previousBusinessDate(date:string){return new Date(Date.parse(`${date}T00:00:00Z`)-86400000).toISOString().slice(0,10)}
const orderTime = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
function shortOrderTime(value:string){const date=new Date(value);return Number.isFinite(date.getTime()) ? orderTime.format(date) : '时间未留存'}

function StoreHistoryTotals({ api, data, standalone, printEmployeeId }: {
  api: NormalizedApiClient
  data: OperatingHistory
  standalone: boolean
  printEmployeeId?: string
}) {
  const [restorePrint] = useState(() => !!printEmployeeId && hasPendingDailyPrint(printEmployeeId, data.businessDate, data.endDate))
  const [disclosure, setDisclosure] = useState<'initial'|'open'|'closed'>(restorePrint ? 'open' : 'initial')
  const totals = <>
      {standalone&&printEmployeeId&&<><p>扎账打印使用所选营业日期间的全店数据，不套用下方桌号、员工或搜索筛选。</p><OrderBillPrintButton api={api} employeeId={printEmployeeId} orderId="" businessDate={data.businessDate} endDate={data.endDate}/></>}
      {data.financialSummaryDeferred
        ? (disclosure === 'open' && <DeferredHistoryMoney api={api} range={data}/>)
        : <HistoryMoney data={data}/>}
    </>
  if (!standalone) return totals
  return <details className="history-store-totals" open={restorePrint || undefined} onToggle={event => setDisclosure(event.currentTarget.open ? 'open' : 'closed')}>
    <summary>{printEmployeeId ? '全店资金与扎账打印' : '全店资金汇总'}</summary>
    {disclosure !== 'initial' && totals}
  </details>
}

function DeferredHistoryMoney({api,range}:{api:NormalizedApiClient;range:OperatingHistory}) {
  const [retry,setRetry] = useState(0)
  const [result,setResult] = useState<{range:OperatingHistory; data?:OperatingHistory; error?:string} | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({view:'summary',businessDate:range.businessDate,endDate:range.endDate ?? range.businessDate})
    void api.getEndpoint<{data:OperatingHistory}>(`/api/operations/history?${params}`, {signal:controller.signal}).then(({data}) => {
      if (!controller.signal.aborted) setResult({range,data})
    }).catch(error => {
      if (!controller.signal.aborted) setResult({range,error:error instanceof Error ? error.message : '全店资金暂未读取'})
    })
    return () => controller.abort()
  },[api,range,retry])
  if (result?.range !== range) return <p role="status">正在读取所选期间全店资金…</p>
  if (!result.data) return <p role="alert">{result.error} <button type="button" onClick={() => {setResult(null);setRetry(value=>value+1)}}>重读全店资金</button></p>
  if (result.data.financialSummaryVisible === false) return <p>当前账号没有该期间的资金查看权限。</p>
  return <HistoryMoney data={result.data}/>
}

function HistoryMoney({data}:{data:OperatingHistory}) {
  return <>
      <h4>{data.businessDate}{data.endDate&&data.endDate!==data.businessDate?` 至 ${data.endDate}`:''} 全店已入账资金</h4>
      <p>按流水记账营业日统计，包含活动收退款；不受桌号和员工筛选影响。不将未确认支付算作收入，也不将零元赠送算作收款。</p>
      {data.summary&&<p>所选期间销售 ¥{money(Number(data.summary.orderAmountMinor))} · 这些订单当前尚待收款 ¥{money(Number(data.summary.outstandingMinor))}。历史未完事项不计入这两项；打印使用当时最新金额，后续到账可能改变金额。</p>}
      {data.financialStartDate&&data.financialStartDate!==data.businessDate&&<p>岗位权限限制：资金统计仅包含 {data.financialStartDate} 起至所选结束日；更早待处理订单仅保留个案查询。</p>}
      {data.receipts.length===0?<p>所选期间没有已入账收退款流水；不代表没有订单或渠道待核对款项。</p>:data.receipts.map(row=><article key={row.provider}>
        <strong>{provider(row.provider)}</strong><span>收款 ¥{money(row.receivedMinor)} · 退款 ¥{money(row.refundedMinor)} · 净收 ¥{money(row.netMinor)}</span>
      </article>)}
  </>
}

function money(value:number){return(value/100).toFixed(2)}
function time(value:string){return new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}
function provider(value:string){return({cash:'现金',postar:'星驿',wechat:'微信',physical_pos:'实体POS',external_manual:'其他线下',simulation:'模拟'} as Record<string,string>)[value]??value}
function status(value:string){return({draft:'草稿',submitted:'已下单',confirmed:'已确认',fulfilling:'履约中',completed:'已完成',cancelled:'已取消',accepted:'已接单',preparing:'制作中',ready:'待送达',delivered:'已送达'} as Record<string,string>)[value]??value}
