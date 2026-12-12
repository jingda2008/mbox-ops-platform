import {allPages} from './miniprogram-routes.cjs'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate} from 'node:timers/promises'
import test from 'node:test'
import vm from 'node:vm'

const root = new URL('../miniprogram/',import.meta.url)
const source = path => readFileSync(new URL(path,root),'utf8')

test('every registered page keeps a local title and participates in published display updates',()=>{
  const pages = allPages(JSON.parse(source('app.json')))
  const module={exports:{}}
  vm.runInNewContext(source('utils/language-titles.js'),{module})
  assert.deepEqual(Object.keys(module.exports).sort(),pages.slice().sort())
  const schema = source('../src/shared/wechat-page-display.ts').split('export const displayLanguages')[0]
  for (const route of pages) {
    assert.match(source(route+'.js'),/language\?\.show\(this\)/)
    assert.ok(schema.includes('"'+route.split('/')[1]+'":'))
  }
})

function fixture(storage=new Map()) {
  const config={storeId:'store-a',apiBaseUrl:'https://example.test'}
  const calls=[], titles=[], pending=[]
  const module={exports:{}}
  let visible, now=100
  vm.runInNewContext(source('utils/wechat-page-display.js'),{
    module, Date:{now:()=>now},getCurrentPages:()=>[visible],
    wx:{getStorageSync:key=>storage.get(key),setStorageSync:(key,data)=>storage.set(key,data),setNavigationBarTitle:({title})=>titles.push(title)},
    require:()=>({request:(path,options)=>{
      assert.equal(options.credentialDomain,'none')
      assert.equal(options.requireTableSession,false)
      calls.push(path)
      return new Promise((resolve,reject)=>pending.push({resolve,reject}))
    }}),
  })
  return {calls,titles,pending,storage, advance:()=>{now+=120001},
    show(page,lang='zh',store=config) {visible=page;module.exports.show(page,store,lang,'Default')},
  }
}

test('cold pages render immediately, share one read, ignore inactive pages and restore defaults after withdrawal',async()=>{
  const f=fixture(), updates=[], page={route:'pages/profile/index',data:{},applyOperatingDisplay:s=>updates.push(s.primaryServices||null)}
  const early={route:'pages/home/index',data:{}}
  f.show(early);f.show(page)
  assert.equal(f.calls.length,0)
  await setImmediate()
  assert.equal(f.calls.length,1)
  f.pending.shift().resolve({data:{pages:{home:{titles:{zh:'旧页'}},profile:{revision:'1',titles:{zh:'我的服务'},primaryServices:['orders']}}}})
  await setImmediate()
  assert.deepEqual(f.titles,['我的服务'])
  f.show(page);assert.equal(f.calls.length,1)
  f.advance();f.show(page);await setImmediate()
  f.pending.shift().reject(new Error('offline'));await setImmediate()
  assert.deepEqual(updates,[['orders']])
  f.advance();f.show(page);await setImmediate()
  f.pending.shift().resolve({data:{pages:{}}});await setImmediate()
  assert.deepEqual(f.titles,['我的服务','Default'])
  assert.deepEqual(updates,[['orders'],null])
})

test('warm restart reuses a fresh store cache and a different store reads its own settings',async()=>{
  const warm=fixture()
  const page={route:'pages/home/index',data:{}}
  warm.show(page);await setImmediate()
  warm.pending.shift().resolve({data:{pages:{home:{revision:'4',titles:{zh:'现场'}}}}});await setImmediate()
  const fresh=fixture(warm.storage)
  fresh.show({...page,_operatingTitle:undefined});await setImmediate()
  assert.deepEqual(fresh.titles,['现场']);assert.equal(fresh.calls.length,0)
  fresh.show({route:'pages/home/index',data:{}},'zh',{storeId:'store-b',apiBaseUrl:'https://example.test'})
  await setImmediate();assert.equal(fresh.calls.length,1)
  assert.deepEqual(fresh.titles,['现场'])
})

test('story response from previous language cannot replace the active language',async()=>{
  const f=fixture(),page={route:'pages/brand-story/index',data:{uiLanguage:'en'},applyPublishedStory(story){this.data.storyTitle=story?.title||''}}
  f.show(page,'en');await setImmediate()
  f.pending.shift().resolve({data:{pages:{'brand-story':{hasStories:true,revision:'2'}}}});await setImmediate()
  page.data.uiLanguage='ja'
  f.show(page,'ja');await setImmediate()
  assert.ok(f.calls[1].endsWith('lang=en'));assert.ok(f.calls[2].endsWith('lang=ja'))
  f.pending[1].resolve({data:{revision:'2',story:null}})
  f.pending[0].resolve({data:{revision:'2',story:{title:'English'}}})
  await setImmediate();assert.equal(page.data.storyTitle,undefined)
  page.data.uiLanguage='en';f.show(page,'en');await setImmediate()
  assert.equal(page.data.storyTitle,'English')
  assert.equal(f.calls.length,3)
})

test('changing reservation option order keeps the same selected seat and occasion',()=>{
  let page
  vm.runInNewContext(source('pages/reservations/index.js'),{require:()=>({}),Page:p=>{page=p},Date})
  page.setData=patch=>Object.assign(page.data,patch)
  const seat=page.data.seatOptions[2],occasion=page.data.occasionOptions[3]
  page.data.seatIndex=2;page.data.occasionIndex=3
  page.applyOperatingDisplay({seats:['quiet_chat','stage_atmosphere','comfortable_booth','outdoor_view','no_preference'],
    occasions:['friends','normal','business','proposal','date','birthday']})
  assert.equal(page.data.seatOptions[0].code,'quiet_chat')
  assert.equal(page.data.seatOptions[page.data.seatIndex].code,seat.code)
  assert.equal(page.data.occasionOptions[page.data.occasionIndex].code,occasion.code)
  page.applyOperatingDisplay({})
  assert.equal(page.data.seatIndex,2);assert.equal(page.data.occasionIndex,3)
})
