import {describe, expect, it} from 'vitest'
import {scanMenuOrderChanges, type MenuOrderSlot} from './scan-menu-order'

const slot = (id:string, sortOrder:number, tier=1):MenuOrderSlot => ({id,sortOrder,tier})

describe('扫码菜单排序', () => {
  it('同号换位只改需要的序号，未选商品保持顾客看到的位置', () => {
    const rows = ['A','B','C','D'].map(id=>slot(id,999))
    expect(scanMenuOrderChanges(rows,['B','A'])).toEqual([{id:'B',before:999,after:998}])
    expect(scanMenuOrderChanges(rows,['C','A'])).toHaveLength(2)
    expect(scanMenuOrderChanges(rows,['A','C'])).toEqual([])
  })
  it('保留分层并拒绝重复、越层和缺失商品', () => {
    const rows = [slot('A',0,0),slot('B',1),slot('C',2)]
    for (const ids of [['B','A'],['C','C'],['B','unknown']]) expect(()=>scanMenuOrderChanges(rows,ids)).toThrow()
    expect(scanMenuOrderChanges(rows,['C','B'])).toHaveLength(2)
  })
  it('上下界、连续序号和同号组合均能还原目标顺序', () => {
    for (const start of [0,999,99997]) {
      for (const keys of [[0,0,0,0],[0,0,1,1],[0,1,1,3],[0,1,2,3]]) {
        const rows = ['A','B','C','D'].map((id,i)=>slot(id,start+keys[i]!))
        for (const selected of [['B','A'],['D','A'],['D','C','B','A'],['C','A','D','B']]) {
          const changes = new Map(scanMenuOrderChanges(rows,selected).map(c=>[c.id,c.after]))
          const order = (id:string) => changes.get(id) ?? rows.find(row=>row.id===id)!.sortOrder
          const actual = rows.map(row=>row.id).sort((a,b)=>order(a)-order(b) || a.localeCompare(b))
          let i = 0
          expect(actual).toEqual(rows.map(row=>selected.includes(row.id)?selected[i++]:row.id))
          for (const value of changes.values()) {
            expect(value).toBeGreaterThanOrEqual(0)
            expect(value).toBeLessThanOrEqual(100000)
          }
        }
      }
    }
  })
})
