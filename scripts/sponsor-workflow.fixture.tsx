import {SponsorCashier} from '../src/normalized-ui/SponsorCashier'
import {createRoot} from 'react-dom/client'
import {AssistedOrderSheet} from '../src/normalized-ui/staff-actions/AssistedOrderSheet'
import {ManualPointsPanel} from '../src/normalized-ui/ManualPointsPanel'
import {ConfirmationDialogProvider} from '../src/normalized-ui/ConfirmationDialog'
import '../src/normalized-base.css'
import '../src/normalized-ui/staff-actions/staff-actions-panel.css'
import '../src/normalized-ui/customer-experience-management-panel.css'
import '../src/normalized-ui/staff-form-layout.css'
import '../src/normalized-ui/manual-points.css'
const emp='6e3376fd-dd6f-45af-83ae-d1c45561a2bb',session='9123dc7b-7530-4859-8d38-1f0d4f2241ab'
const root=createRoot(document.getElementById('root'))
const mode=location.search.slice(1)
const owner=mode==='owner'
const req='5ff93fcd-9930-4f26-a385-1d10cb0cc1f2'
const api={
 loadAssistedOrderAccess:async()=>({employeeId:emp,canCreateOrder:true,canInitiatePayment:true}),
 loadAssistedOrderCatalog:async()=>[{id:'prod1',code:'WATER',name:'依云矿泉水',categoryCode:'water',categoryName:'饮品',guestVisible:true,productKind:'single',bundleComponents:[],isAvailable:true,inventoryAvailable:true,inventoryConfigurationComplete:true,productSnapshot:{},fulfillmentStation:'bar',status:'active',maxOrderQuantity:50,allowedChannels:['staff_assisted'],standardPrice:{amountMinor:7800}}],
 issueAssistedOrderContext:async()=>session,
 submitAssistedOrder:async body=>{window.receipt=body
 if(mode==='weak'){sessionStorage.setItem('sent-key',body.sponsorAttemptKey);throw new Error('模拟响应丢失')}
 return {id:'order',paymentNextStep:{status:'settled',amountMinor:0}}},
 getEndpoint:async()=>({data:{employeeId:emp,scopeKey:'store:test',page:0,hasMore:false,ownerGiftEnabled:owner,ownerDeductionEnabled:owner,items:owner?[]:[{id:req,memberNo:'123456',pointsDelta:-501,requestedBy:session,requesterName:'老板',status:'requested',reason:'退款纠错核对',ownerReview:true}]}}),
 postEndpoint:async(path,body,options)=>{
  if(mode==='batch'){
    const date=new Date().toISOString(),id='auth1'
    if(body.action==='list')return {data:{groups:[{id,home:'VIP1',session,operator:'测试收银',tail:'3456',active:true,cap:2000,used:sessionStorage.getItem('test-result')?1200:0,who:'本次同行客人',createdAt:date,expires:new Date(Date.now()+4*3600000).toISOString()}]}}
    if(body.action==='details')return {data:{id,active:true,batch:true,remaining:2000,tables:['VIP1','VIP2','VIP3'],paid:[],
      orders:[780,420,168].map((points,i)=>({code:i?'VIP3':'VIP2',businessDate:'2027-01-01',createdAt:date,prior:true,points,orderNo:'SAMPLE-ORDER-'+i,version:'v'+i,blocked:i===2,
        items:[{name:i?'测试餐饮':'依云矿泉水',quantity:i?1:10,amount:points*100}]}))}}
    if(body.action==='settle'){sessionStorage.setItem('test-result',JSON.stringify({key:options.idempotencyKey,body}));throw new Error('模拟网络中断')}
    if(body.action==='recover'){
      const earlier=JSON.parse(sessionStorage.getItem('test-result'))
      if(earlier.key!==options.idempotencyKey||JSON.stringify(earlier.body.selected)!==JSON.stringify(body.selected))throw new Error('恢复请求不一致')
      return {data:{id,batch:'sample-20270101',total:1200,remaining:800,orderNos:body.selected.map(o=>o.orderNo)}}
    }
    throw new Error('未知操作')
  }
  window.receipt={path,body};return {status:owner?'requested':'approved',requestId:req,pointsDelta:-501,availableDelta:owner?0:-501,balance:800,pendingRecoveryPoints:0}}
}
const auth={employee:{id:emp,roleCodes:[owner?'OWNER':'CASHIER']},session:{id:session},permissions:[owner?'loyalty.adjust.manual':'loyalty.owner.review']}
root.render(<ConfirmationDialogProvider>{mode==='batch'?<SponsorCashier api={api} employeeId={emp} refresh={async()=>{}}/>:mode==='owner'||mode==='cashier'?<ManualPointsPanel api={api} auth={auth}/>:<AssistedOrderSheet api={api} staffSessionId={session} table={{code:mode==='manage'?'VIP1':'VIP2',activeSession:{id:session,guestCount:3}}} mode="paid" onClose={()=>{}} onSubmitted={text=>window.message=text}/>}</ConfirmationDialogProvider>)
