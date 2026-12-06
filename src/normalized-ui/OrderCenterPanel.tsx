import {useEffect,useState} from 'react'
import {NormalizedApiError, type NormalizedApiClient} from '../normalized-api'
import type {OperatingHistory} from '../shared/operating-history'
import {readOrderCenterFilters} from './order-center-filters'
import {OperatingHistoryPanel} from './OperatingHistoryPanel'

export function OrderCenterPanel({api,onLoginRequired,employeeId,printEmployeeId,inventoryEmployeeId,onOpenCashier}:{api:NormalizedApiClient;onLoginRequired():void;employeeId:string;printEmployeeId?:string;inventoryEmployeeId?:string;onOpenCashier?(route:string):void}) {
  const [initial,setInitial]=useState<{data:OperatingHistory;currentBusinessDate?:string}|null>(null)
  const [error,setError]=useState(''),[retry,setRetry]=useState(0)
  useEffect(()=>{
    let active=true
    setError('')
    const params=new URLSearchParams({view:'orders'})
    const saved=readOrderCenterFilters(employeeId)
    if(saved)for(const [key,value] of Object.entries(saved))params.set(key,value)
    void api.getEndpoint<{data:OperatingHistory;currentBusinessDate?:string}>(`/api/operations/history?${params}`).then(response=>{
      if(active)setInitial(response)
    }).catch(reason=>{
      if(!active)return
      if(reason instanceof NormalizedApiError&&reason.recovery==='login'){onLoginRequired();return}
      setError(reason instanceof Error?reason.message:'订单暂时无法读取')
    })
    return()=>{active=false}
  },[api,retry,onLoginRequired,employeeId])
  if(error)return <div role="alert">{error}<button onClick={()=>setRetry(value=>value+1)}>重新查询</button></div>
  if(!initial)return <p role="status">正在读取门店营业日及订单…</p>
  return <OperatingHistoryPanel api={api} businessDate={initial.currentBusinessDate??initial.data.businessDate} standalone initialData={initial.data} employeeId={employeeId} printEmployeeId={printEmployeeId} inventoryEmployeeId={inventoryEmployeeId} onOpenCashier={onOpenCashier}/>
}
