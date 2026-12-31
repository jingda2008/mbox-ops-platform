import {STAFF_SESSION_BINDING_HEADER} from '../../shared/staff-session-binding'

export type SponsorAttempt={key:string;id:string}
export function readAttempt(storage:string){
 const raw=localStorage.getItem(storage)
 if(!raw)return null
 const attempt=JSON.parse(raw) as SponsorAttempt
 if(typeof attempt?.key!=='string'||!attempt.key.startsWith('sponsor-')||!attempt.id)
   throw new Error('代付请求记录不完整，请交收银核对原单')
 return attempt
}
export function startAttempt(storage:string,id:string){
 if(readAttempt(storage))throw new Error('上笔代付尚待核对，未再次上单')
 const attempt={key:'sponsor-'+crypto.randomUUID(),id}
 localStorage.setItem(storage,JSON.stringify(attempt))
 return attempt
}
export function clearAttempt(storage:string,key:string){
 if(readAttempt(storage)?.key===key)localStorage.removeItem(storage)
}
export async function checkAttempt(storage:string,tableSessionId:string,staffSessionId?:string){
 const attempt=readAttempt(storage)
 if(!attempt)throw new Error('其他窗口已核对原请求，请重新进入原桌查看')
 const headers=new Headers({'content-type':'application/json','idempotency-key':attempt.key})
 if(staffSessionId)headers.set(STAFF_SESSION_BINDING_HEADER,staffSessionId)
 const response=await fetch('/api/commerce/points-sponsorship',{method:'POST',headers,credentials:'include',
    signal:AbortSignal.timeout(12000),body:JSON.stringify({action:'order-result',tableSessionId,id:attempt.id})})
 const body=await response.json()
 if(!response.ok)throw new Error(body.error?.message??'原单结果未知，请再核对')
 const result=body.data
 if(!result||result.id!==attempt.id||!(result.orderNo===null&&result.points===0||
    typeof result.orderNo==='string'&&result.orderNo&&Number.isSafeInteger(result.points)&&result.points>0))
   throw new Error('原单结果不完整，请交收银核对')
 clearAttempt(storage,attempt.key)
 return result.orderNo?'原单 '+result.orderNo+' 已扣 '+result.points+' 分，请勿重复上单':'已核实原请求未入账，未出品，可重新开单'
}
