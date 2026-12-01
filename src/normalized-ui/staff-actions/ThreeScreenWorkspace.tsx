import {useCallback,useMemo,useRef,useState} from 'react'
import {KitchenProductionBoard} from './KitchenProductionBoard'
import {BarTicketLookup} from './BarTicketLookup'
import type {NormalizedApiClient} from '../../normalized-api'
import {PickupBoard} from './PickupBoard'
import {StaffActionsApi} from './staff-actions-api'
import './three-screen-workspace.css'

import type {ThreeScreenMode} from './three-screen-route'

/** Authenticated dedicated tablet shell. The server still authorizes every read and command. */
export function ThreeScreenWorkspace({mode,client,employeeId,staffSessionId,canViewOriginalTasks,onExit,onLoginRequired,onOpenServiceHistory}:{
  client:NormalizedApiClient;mode:ThreeScreenMode;employeeId:string;staffSessionId:string;canViewOriginalTasks:boolean;onExit:()=>void;onLoginRequired:()=>void;onOpenServiceHistory:()=>void
}) {
  const api=useMemo(()=>new StaffActionsApi({staffSessionId}),[staffSessionId])
  const [legacy,setLegacy]=useState<string[]>([])
  const changed=useCallback(async()=>{window.dispatchEvent(new Event('mbox:production-changed'))},[])
  const menu = useRef<HTMLDetailsElement>(null)
  const more = <details className="station-more" ref={menu} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
  }} onKeyDown={event => {
    if (event.key === 'Escape' && event.currentTarget.open) {
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')?.focus()
    }
  }}>
    <summary role="button" aria-label="更多">更多<span aria-hidden="true">▾</span></summary>
    <button type="button" onClick={() => {
      if (menu.current) {
        menu.current.open = false
        menu.current.querySelector('summary')?.focus()
      }
      onOpenServiceHistory()
    }}>全店桌台服务记录</button>
  </details>
  if(mode==='pickup')return <PickupBoard moreActions={more} staffSessionId={staffSessionId} canViewOriginalTasks={canViewOriginalTasks} onExit={onExit} onLoginRequired={onLoginRequired}/>
  return <section className="three-screen-production" aria-label={mode==='bar'?'酒水制作屏':'后厨制作屏'}>
    <KitchenProductionBoard key={`${staffSessionId}:${mode}`} api={api} employeeId={employeeId} stationCode={mode}
      barTicketAction={<BarTicketLookup api={client} employeeId={employeeId} sessionId={staffSessionId}/>}
      headerActions={<><button type="button" onClick={onExit}>返回出品</button>{more}{legacy.length>0&&<button type="button" onClick={onExit}>其他待办 {legacy.length}</button>}</>}
      blocked={false} onChanged={changed} onLegacy={setLegacy} onLoginRequired={onLoginRequired}/>
  </section>
}
