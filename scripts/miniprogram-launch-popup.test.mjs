import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const context={module:{exports:{}}}
vm.runInNewContext(readFileSync(new URL('../miniprogram/utils/launch-popup-policy.js',import.meta.url),'utf8'),context)
const {popupShouldDisplay}=context.module.exports
test('daily uses Shanghai day supplied by component; navigation and reopening same day do not repeat',()=>{
 const popup={enabled:true,title:'今日推荐',frequency:'daily'}
 assert.equal(popupShouldDisplay(popup,{day:'2026-09-17',storedDay:'2026-09-16'}),true)
 assert.equal(popupShouldDisplay(popup,{day:'2026-09-17',storedDay:'2026-09-17'}),false)
})
test('session and foreground frequency differ, disabled/unknown configuration remains silent',()=>{
 const popup={enabled:true,title:'推荐'}
 assert.equal(popupShouldDisplay({...popup,frequency:'session'},{sessionSeen:true}),false)
 assert.equal(popupShouldDisplay({...popup,frequency:'always'},{sessionSeen:true,foregroundSeen:false}),true)
 assert.equal(popupShouldDisplay({...popup,frequency:'always'},{foregroundSeen:true}),false)
 assert.equal(popupShouldDisplay({...popup,enabled:false,frequency:'daily'},{}),false)
 assert.equal(popupShouldDisplay({...popup,frequency:'invalid'},{}),false)
})

test('recommendation uses full API images, falls back to placeholder and keeps slide/menu controls',async()=>{
 let component, navigatedTo, reads = 0, owner = null
 const sandbox={Component:value=>component=value,require:name=>({
  '../../utils/auth':{ensureCustomerSession:async()=>{}},
  '../../utils/request':{request:async()=>{reads++;return {data:{enabled:true,title:'推荐',frequency:'always',products:[{id:'a',name:'套餐',amountMinor:250,currency:'CNY',imageUrl:'/menu/a.jpg'},{id:'b',amountMinor:null,imageUrl:null},...Array.from({length:6},(_,i)=>({id:'extra-'+i,name:'推荐'+i,amountMinor:4800,currency:'CNY',imageUrl:'/menu/'+i+'.jpg'}))]}}}},
  '../../utils/media':{publicImageUrl:(value,variant)=>value?(variant==='menu'?'thumb:'+value:'original:'+value):''},
  '../../utils/launch-popup-policy':{popupShouldDisplay},
 })[name],getApp:()=>({globalData:{foregroundSequence:1}}),wx:{getWindowInfo:()=>({windowWidth:390}),getStorageSync:key=>key==='mbox.http.cookie.reservation.v2'?owner:null,setStorageSync:()=>{},switchTab:options=>{navigatedTo=options.url}}}
 vm.runInNewContext(readFileSync(new URL('../miniprogram/components/launch-popup/index.js',import.meta.url),'utf8'),sandbox)
 const target={data:{},setData(patch){for(const [key,value]of Object.entries(patch)){const match=key.match(/^popup\.products\[(\d+)\]$/);if(match)this.data.popup.products[Number(match[1])]=value;else this.data[key]=value}},...component.methods}
 await Promise.all([target.loadPopup(),target.loadPopup()]);assert.equal(reads,1);assert.equal(target.data.popup.products[0].imageUrl,'original:/menu/a.jpg');assert.equal(target.data.popup.products[1].imageUrl,'')
 target.imageFailed({currentTarget:{dataset:{index:0}}});assert.equal(target.data.popup.products[0].imageUrl,'original:/menu/a.jpg');assert.equal(target.data.popup.products[0].imageFailed,true)
 assert.equal(target.data.popup.products.length,8)
 assert.equal(target.data.posterWidth,322.4)
 target.imageLoaded({currentTarget:{dataset:{index:0}},detail:{width:1200,height:900}})
 assert.equal(target.data.posterHeight,322.4*.75)
 target.imageLoaded({currentTarget:{dataset:{index:1}},detail:{width:900,height:1200}})
 assert.equal(target.data.posterHeight,322.4*.75,'off-screen image loading must not resize the current poster')
 target.changeSlide({detail:{current:1}});assert.equal(target.data.posterHeight,322.4*.75,'slide changes must not move the frame or close button')
 target.updatePosterSize(720);assert.equal(target.data.posterWidth,480);assert.equal(target.data.posterHeight,360)
 target.imageLoaded({currentTarget:{dataset:{index:1}},detail:{width:0,height:1200}});assert.equal(target.data.posterHeight,360)
 target.updatePosterSize(390)

 for(let current=0;current<8;current++){target.changeSlide({detail:{current}});assert.equal(target.data.currentIndex,current)}
 target.changeSlide({detail:{current:8}});assert.equal(target.data.currentIndex,7)
 target.order();assert.equal(target.data.visible,false);assert.equal(navigatedTo,'/pages/order/index')
 await target.loadPopup();assert.equal(target.data.currentIndex,0);assert.equal(target.data.visible,true)
 assert.equal(reads,1);owner="different-session";await target.loadPopup();assert.equal(reads,2)
 target.close();assert.equal(target.data.visible,false)
})

test('local posters load only in trial builds for matching campaigns, never in release or after hide', async () => {
 const read = path => readFileSync(new URL('../miniprogram/'+path, import.meta.url), 'utf8')
 const config = JSON.parse(read('app.json'))
 assert.ok(config.subPackages.some(pkg => pkg.root === 'assets/trial-posters'))
 const local = {module:{exports:{}}}
 vm.runInNewContext(read('assets/trial-posters/index.js'),local)
 const paths = local.module.exports
 assert.equal(paths.length,5)
 for (const path of paths) assert.ok(readFileSync(new URL('../miniprogram'+path,import.meta.url)).length>0)
 const original='https://mbox.shmbox.com/api/public/media-assets/MA7D639F89CBF64BB5A334FBE4428FF8BB'
 for (const mode of ['release','develop','trial','failure','hidden','unmatched','disabled']) {
  let component, packages = 0, requested, writes = 0
  const app = {globalData:{foregroundSequence:1}}
  const imageUrl = mode==='unmatched'?'https://example.com/other.jpg':original
  const popup = {enabled:mode!=='disabled',frequency:'daily',title:'推荐',products:[{imageUrl}]}
  const require = name => ({
   '../../utils/auth':{ensureCustomerSession:async()=>{}},
   '../../utils/request':{request:async()=>({data:popup})},
   '../../utils/media':{publicImageUrl:v=>v},'../../utils/launch-popup-policy':{popupShouldDisplay},
  })[name]
  const wx = {getAccountInfoSync:()=>({miniProgram:{envVersion:['release','develop'].includes(mode)?mode:'trial'}}),
   getStorageSync:()=>null,setStorageSync:()=>{writes++},getWindowInfo:()=>({windowWidth:390})}
  vm.runInNewContext(read('components/launch-popup/index.js'),{Component:c=>{component=c},getApp:()=>app,require,wx})
  const target={...component.methods,data:{},setData(patch){Object.assign(this.data,patch)}}
  require.async=async path=>{
   packages++; requested=path
   if(mode==='failure')throw Error('offline')
   if(mode==='hidden')component.pageLifetimes.hide.call(target)
   return paths
  }
  await target.loadPopup()
  assert.equal(packages,['release','unmatched','disabled'].includes(mode)?0:1,mode)
  if (packages) assert.equal(requested,'../../assets/trial-posters/index.js')
  if (mode==='hidden'||mode==='disabled') {
   assert.ok(!target.data.visible)
   assert.equal(writes,0)
   assert.equal(app.globalData.launchPopupSeen,undefined)
   continue
  }
  assert.equal(writes,1)
  const first=target.data.popup.products[0]
  assert.equal(first.originalImageUrl,imageUrl)
  assert.equal(first.imageUrl,['develop','trial'].includes(mode)?paths[0]:imageUrl,mode)
 }
})
