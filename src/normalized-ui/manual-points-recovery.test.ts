import {it,expect,vi} from 'vitest'
import {ManualPointsRecovery,type ManualPointsCommand} from './manual-points-recovery'
import type {ManualPointsResult} from '../shared/manual-points'
const rights=['loyalty.adjust.manual','loyalty.accrual.approve'],command:ManualPointsCommand={kind:'request',body:{memberNo:'MBX001',pointsDelta:10,reason:'核对原补发依据'}}
const receipt:ManualPointsResult={requestId:'11111111-1111-4111-8111-111111111111',status:'requested',pointsDelta:10,availableDelta:0,balance:0,pendingRecoveryPoints:0}
function storage(){const m=new Map<string,string>();return{getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v)},removeItem:(k:string)=>{m.delete(k)}}}
it('persists the original quantity, actor and key before sending and restores after reload without making a new request',async()=>{
 const saved=storage(),r=new ManualPointsRecovery('tenant:store','actor',saved),send=vi.fn(async()=>{expect(r.pending()?.body).toEqual(command.body);throw new Error('network')})
 await expect(r.execute(command,rights,send,async()=>{})).rejects.toThrow('network')
 const intent=r.pending(),reload=new ManualPointsRecovery('tenant:store','actor',saved)
 await expect(reload.execute({...command,body:{...command.body,pointsDelta:20}},rights,send,async()=>{})).rejects.toThrow('先恢复')
 const restore=vi.fn(async()=>receipt);await reload.execute(null,rights,restore,async()=>{});expect(restore).toHaveBeenCalledWith(intent);expect(reload.pending()).toBeNull()
})
it('does not send when durable storage fails, permissions were revoked or requester tries self-review',async()=>{
 const send=vi.fn(async()=>receipt)
 const saved=storage();saved.setItem=()=>{throw new Error('quota')}
 await expect(new ManualPointsRecovery('s','a',saved).execute(command,rights,send,async()=>{})).rejects.toThrow('quota')
 await expect(new ManualPointsRecovery('s','a',storage()).execute(command,[],send,async()=>{})).rejects.toThrow('无权')
 await expect(new ManualPointsRecovery('s','a',storage()).execute({kind:'decision',requestedBy:'a',body:{requestId:receipt.requestId,decision:'approve',reason:'独立复核依据'}},rights,send,async()=>{})).rejects.toThrow('无权')
 expect(send).not.toHaveBeenCalled()
})
it('keeps unknown, rejected authorization and mismatched receipts pending; only explicit business rollback permits correction',async()=>{
 for(const error of [Object.assign(new Error('denied'),{status:403,code:'MANUAL_POINTS_LIMIT',commitDisposition:'not_committed'}),Object.assign(new Error('conflict'),{status:409,code:'IDEMPOTENCY_CONFLICT',commitDisposition:'not_committed'}),new Error('network')]){
  const r=new ManualPointsRecovery('s','a',storage());await expect(r.execute(command,rights,async()=>{throw error},async()=>{})).rejects.toThrow();expect(r.pending()).not.toBeNull()
 }
 const r=new ManualPointsRecovery('s','a',storage());await expect(r.execute(command,rights,async()=>({...receipt,pointsDelta:20}),async()=>{})).rejects.toThrow('回执');expect(r.pending()).not.toBeNull()
 await expect(r.execute(null,rights,async()=>{throw Object.assign(new Error('limit'),{status:409,code:'MANUAL_POINTS_LIMIT',commitDisposition:'not_committed'})},async()=>{})).rejects.toThrow('limit');expect(r.pending()).toBeNull()
})
it('keeps committed receipt after failed readback, deduplicates in-flight recovery and separates actors and stores',async()=>{
 const saved=storage(),r=new ManualPointsRecovery('s','a',saved)
 await expect(r.execute(command,rights,async()=>receipt,async()=>{throw new Error('read timeout')})).rejects.toThrow('read timeout');expect(r.pending()).not.toBeNull()
 expect(new ManualPointsRecovery('s','b',saved).pending()).toBeNull();expect(new ManualPointsRecovery('t','a',saved).pending()).toBeNull()
 let finish!:(v:ManualPointsResult)=>void;const send=vi.fn(()=>new Promise<ManualPointsResult>(resolve=>{finish=resolve})),read=vi.fn(async()=>{})
 const a=r.execute(null,rights,send,read),b=r.execute(null,rights,send,read);await Promise.resolve();expect(send).toHaveBeenCalledTimes(1);finish(receipt);await Promise.all([a,b]);expect(read).toHaveBeenCalledTimes(1);expect(r.pending()).toBeNull()
})
it('recovers a direct owner gift with its original key and rejects wrong receipts or lost owner access',async()=>{
 const saved=storage(),r=new ManualPointsRecovery('store','employee',saved,true)
 const gift={kind:'gift' as const,body:{memberNo:'TEST-1',pointsDelta:500,reason:'会员关怀赠分'}}
 const result={...receipt,pointsDelta:500,availableDelta:500,balance:500,status:'gifted' as const}
 const read=vi.fn(async()=>{})
 await expect(r.execute(gift,rights,async()=>({...result,status:'approved'}),read)).rejects.toThrow('回执不完整')
 const original=r.pending()
 expect(original?.kind).toBe('gift')
 const send=vi.fn(async()=>result)
 await expect(new ManualPointsRecovery('store','employee',saved).execute(null,rights,send,read)).rejects.toThrow('老板')
 expect(send).not.toHaveBeenCalled()
 await expect(r.execute(null,rights,send,async()=>{throw Error('读取失败')})).rejects.toThrow('读取失败')
 expect(r.pending()).toEqual(original)
 await expect(r.execute(null,rights,send,read)).resolves.toEqual(result)
 expect(send).toHaveBeenCalledWith(original)
 expect(r.pending()).toBeNull()
})
it('never sends direct gifts without both permissions or with a non-positive or oversized amount',async()=>{
 const saved=storage(),r=new ManualPointsRecovery('store','employee',saved,true)
 const send=vi.fn(async()=>receipt),read=async()=>{}
 const gift={kind:'gift' as const,body:{memberNo:'TEST-2',pointsDelta:1,reason:'会员关怀赠分'}}
 await expect(r.execute(gift,[],send,read)).rejects.toThrow('无权')
 for(const pointsDelta of [-1,0,1.5,501]){
  await expect(r.execute({...gift,body:{...gift.body,pointsDelta}},rights,send,read)).rejects.toThrow('积分数量')
 }
 expect(send).not.toHaveBeenCalled()
 expect(r.pending()).toBeNull()
})
it('requires a signed debit and an exact receipt, and never persists the owner password',async()=>{
 const saved=storage(),recovery=new ManualPointsRecovery('store','owner',saved,true)
 const debit={kind:'deduct' as const,body:{memberNo:'TEST-3',pointsDelta:-40,reason:'核对重复积分'}}
 const result={...receipt,status:'deducted' as const,pointsDelta:-40,availableDelta:-40,balance:60}
 const send=vi.fn(async()=>result),read=vi.fn(async()=>{})
 for(const pointsDelta of [0,1,-1.5,-501]){
  await expect(recovery.execute({...debit,body:{...debit.body,pointsDelta}},rights,send,read)).rejects.toThrow('积分数量')
 }
 const extra={...debit,body:{...debit.body,password:'do-not-save'}}
 await expect(recovery.execute(extra,rights,send,read)).rejects.toThrow('积分数量')
 await expect(recovery.execute(debit,[],send,read)).rejects.toThrow('无权')
 await expect(new ManualPointsRecovery('store','owner',saved).execute(debit,rights,send,read)).rejects.toThrow('老板')
 expect(send).not.toHaveBeenCalled()
 expect(recovery.pending()).toBeNull()
 const wrongPassword=Object.assign(Error('密码错误'),{status:409,code:'MANUAL_POINTS_GIFT_PASSWORD'})
 await expect(recovery.execute(debit,rights,async()=>{throw wrongPassword},read)).rejects.toThrow('密码错误')
 expect(recovery.pending()).toBeNull()
 await expect(recovery.execute(debit,rights,async()=>({...result,availableDelta:-39}),read)).rejects.toThrow('回执不完整')
 const original=recovery.pending()
 expect(original?.kind).toBe('deduct')
 await expect(recovery.execute(null,rights,async()=>{throw wrongPassword},read)).rejects.toThrow('密码错误')
 await expect(recovery.execute(null,rights,async()=>({...result,status:'gifted'}),read)).rejects.toThrow('回执不完整')
 await expect(new ManualPointsRecovery('store','owner',saved).execute(null,rights,send,read)).rejects.toThrow('老板')
 expect(recovery.pending()).toEqual(original)
 expect(read).not.toHaveBeenCalled()
 await expect(recovery.execute(null,rights,send,read)).resolves.toEqual(result)
 expect(send).toHaveBeenCalledWith(original)
 expect(recovery.pending()).toBeNull()
})
