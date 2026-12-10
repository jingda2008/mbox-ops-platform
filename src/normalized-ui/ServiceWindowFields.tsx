import { useState } from 'react'
import { DEFAULT_PRODUCT_SERVICE_WINDOW, parseProductServiceWindow, serviceWindowState, type ProductServiceWindow } from '../shared/product-service-window.js'

const clock = (minute: number) => [Math.floor(minute % 1440 / 60), minute % 60]
  .map(part => String(part).padStart(2, '0')).join(':')
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

function DailyRange({title, start, end, change}: {
  title: string; start: number; end: number; change: (start: number, end: number) => void
}) {
  const allDay = start === 0 && end === 1440
  function changeClocks(from:number, until:number) {
    change(from, until <= from ? until + 1440 : until)
  }
  return <fieldset className="service-daily-range" aria-label={title}>
    <legend>{title} <small>{allDay ? '全天' : `${clock(start)}–${end >= 1440 ? '次日 ' : ''}${clock(end)}`}</small></legend>
    <label><input type="checkbox" checked={allDay} onChange={e => e.target.checked ? change(0, 1440) : change(1080, 1380)}/>全天</label>
    {!allDay && <>
      <label>开始时间<input type="time" required value={clock(start)} onChange={e => {if (e.target.value) changeClocks(minutes(e.target.value), end % 1440)}}/></label>
      <label>结束时间<input type="time" required value={clock(end)} onChange={e => {if (e.target.value) changeClocks(start, minutes(e.target.value))}}/></label>
      {end >= 1440 && <small className="service-next-day">次日 {clock(end)} 结束</small>}
    </>}
  </fieldset>
}

export function ServiceWindowFields({value, onChange, disabled = false, initialWindow = DEFAULT_PRODUCT_SERVICE_WINDOW}: {
  value: ProductServiceWindow | null | undefined
  onChange: (window: ProductServiceWindow | null) => void
  disabled?: boolean
  initialWindow?: ProductServiceWindow
}) {
  const [previewTime, setPreviewTime] = useState('')
  const set = (patch: Partial<ProductServiceWindow>) => {if (value) onChange({...value, ...patch})}
  let error = ''
  try { parseProductServiceWindow(value ?? null) } catch (cause) {error = cause instanceof Error ? cause.message : '请核对时段'}
  const instant = new Date(previewTime + ':00+08:00')
  const canPreview = !!value && !error && Number.isFinite(instant.getTime())
  const previewResult = canPreview && (serviceWindowState(value, instant, 'Asia/Shanghai','sale').active ? '在展示和下单时段内'
    : serviceWindowState(value, instant, 'Asia/Shanghai','visible').active ? '在展示时段内，此时不能下单' : '在展示时段外')
  return <fieldset className="service-schedule catalog-wide" disabled={disabled}>
    <legend>展示与下单时间</legend>
    <label><input type="checkbox" checked={!!value} onChange={e => onChange(e.target.checked ? {...initialWindow} : null)}/>按日期和星期设置时段</label>
    {value && <>
      <div className="service-calendar">
        <label>生效日期<input type="date" value={value.dateFrom ?? ''} onChange={e => set({dateFrom:e.target.value || null})}/></label>
        <label>截止日期<input type="date" value={value.dateThrough ?? ''} onChange={e => set({dateThrough:e.target.value || null})}/></label>
      </div>
      <div className="service-weekdays" aria-label="适用星期">{['一','二','三','四','五','六','日'].map((day, i) =>
        <label key={day}><input type="checkbox" checked={value.weekdays.includes(i+1)} onChange={e => set({weekdays:e.target.checked ? [...value.weekdays,i+1].sort((a,b)=>a-b) : value.weekdays.filter(d=>d!==i+1)})}/>周{day}</label>)}</div>
      <DailyRange title="顾客看得见" start={value.visibleStartMinute} end={value.visibleEndMinute} change={(start,end)=>set({visibleStartMinute:start, visibleEndMinute:end})}/>
      <DailyRange title="顾客能下单" start={value.saleStartMinute} end={value.saleEndMinute} change={(start,end)=>set({saleStartMinute:start, saleEndMinute:end})}/>
      <small>两组时段使用上方的日期和星期。跨午夜按开始当天计算。</small>
      {error && <p role="status">{error}</p>}
      <details className="service-time-check"><summary>试算某个时间</summary>
        <label>门店时间（北京时间）<input type="datetime-local" value={previewTime} onChange={e => setPreviewTime(e.target.value)}/></label>
        {previewResult && <output aria-live="polite">{previewResult}</output>}
      </details>
    </>}
  </fieldset>
}
