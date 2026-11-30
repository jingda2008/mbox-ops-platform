import { useMemo, useState } from 'react'
import { signedMinorAmount, type EmployeeSalesView } from './employee-sales-presentation'

function amount(value: bigint, currency: string) {
  const abs = value < 0n ? -value : value
  return (currency === 'CNY' ? '¥' : currency+' ') + (value < 0n ? '-' : '') + (abs/100n) + '.' + String(abs%100n).padStart(2,'0')
}

function EmployeeGroup({rows}: { rows: EmployeeSalesView[] }) {
  const [limit,setLimit] = useState(30)
  const first = rows[0]!
  const total = rows.reduce((sum,row) => sum+BigInt(row.salesAmountMinor),0n)
  return <details className="employee-sales-group"><summary>
    <span>{first.employeeDisplayName}<small>{first.employeeCode} · {rows.length} 种商品</small></span>
    <strong className={total<0n?'is-negative':''}>{amount(total, first.currency)}</strong>
  </summary>
    <div className="staff-module-list">{rows.slice(0,limit).map(item => <article key={item.productCode}>
      <div><strong>{item.productName}</strong><small>净数量 {item.quantity}件</small></div>
      <b className={item.salesAmountMinor<0?'is-negative':''}>{item.currency==='CNY'?'¥':item.currency+' '}{signedMinorAmount(item.salesAmountMinor)}</b>
    </article>)}</div>
    {limit < rows.length && <><p>已显示 {limit} / {rows.length} 条销售归属</p><button type="button" onClick={()=>setLimit(value=>value+30)}>显示更多销售归属</button></>}
  </details>
}

export function EmployeeSalesSummary({ sales }: { sales: EmployeeSalesView[] }) {
  const groups = useMemo(()=>{
    const result = new Map<string, EmployeeSalesView[]>()
    for(const row of sales) {
      const key = JSON.stringify([row.employeeCode,row.currency])
      const group = result.get(key)
      if(group) group.push(row)
      else result.set(key,[row])
    }
    return result
  },[sales])
  if (!sales.length) return <div className="staff-module-empty">当前范围暂无销售归属数据</div>
  return <><p className="staff-module-footnote">销售归属净额含退款冲减。展开员工查看商品和净数量。</p>
    {Array.from(groups, ([key,rows]) => <EmployeeGroup key={key} rows={rows}/>)}
  </>
}
