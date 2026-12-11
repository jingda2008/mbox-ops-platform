import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'

export async function checkRapidScan(root, dispatch, token, product, legacy) {
  const storage = new Map(), modules = new Map(), app = {globalData:{}}, events = []
  let dropNextScan = false
  const config = {apiBaseUrl:'https://local.test', storeId:'local', mode:'production', requestTimeoutMs:5000}
  const wx = {
    getStorageSync:k=>storage.get(k), setStorageSync:(k,v)=>storage.set(k,v), removeStorageSync:k=>storage.delete(k),
    request:async input=>{
      const path=new URL(input.url).pathname
      const payload={...input.data}
      if(legacy)delete payload.needsGuestCredential
      const result=await dispatch(path,input.method,input.header,input.data ? payload : undefined)
      const body=JSON.parse(result.body)
      events.push({path,status:result.statusCode,scan:body.data?.status,cookieSent:!!input.header.cookie,cookieIssued:!!result.headers['set-cookie']})
      if(dropNextScan && path.endsWith('/session/scan')){
        dropNextScan=false
        input.fail({errMsg:'request:fail timeout'})
        return
      }
      input.success({statusCode:result.statusCode, data:body, header:result.headers})
    }
  }
  function load(file) {
    if(file.endsWith('/config/index.js'))return {getRuntimeConfig:()=>config}
    if(file.endsWith('/utils/auth.js'))return {ensureWechatIdentity:async()=>null}
    if(modules.has(file))return modules.get(file).exports
    const module={exports:{}};modules.set(file,module)
    vm.runInNewContext(readFileSync(file,'utf8'),{module,exports:module.exports,wx,Date,Promise,Map,Set,setTimeout,clearTimeout,getApp:()=>app,
      require:spec=>load(resolve(dirname(file),spec+'.js'))},{filename:file})
    return module.exports
  }
  const session=load(resolve(root,'utils/session.js')), api=load(resolve(root,'utils/api.js'))
  const scan=async()=>{
    app.globalData.tableSession=session.applyLaunchSession({query:{token},forceTableScan:true},config)
    return (await api.getGuestSession()).data.status
  }

  await scan()
  const add = async key => {
    const cart=await api.getSharedCart()
    return api.adjustSharedCart(product,1,cart.generation,cart.version,key)
  }
  const first=await add('first-cart-operation')
  const key='original-guest-checkout-key'
  const checkout=await api.checkoutSharedCart({expectedGeneration:first.generation,expectedVersion:first.version},key)
  const original=checkout.data.order.publicId
  await add('second-cart-operation')

  // Model the first scan on returning to an existing visit. Lose its response after commit.
  if(legacy)await new Promise(r=>setTimeout(r,5100))
  dropNextScan=true
  await assert.rejects(scan(),{code:'NETWORK_ERROR'})
  const started=Date.now()
  await scan()
  const current=await api.getSharedCart()
  const recovered=await api.getCheckoutStatus(key)
  const elapsed=Date.now()-started
  assert.equal(current.lines.length,1)
  assert.equal(current.lines[0].productId,product)
  assert.equal(current.lines[0].quantity,1)
  assert.equal(recovered.order.publicId,original)
  assert.equal(events.filter(e=>e.path.endsWith('/checkout')).length,1)
  assert.ok(events.every(e=>e.status<400))
  if(!legacy){
    assert.ok(elapsed<5000)
    // Both successful deliveries describe the same still-valid credential.
    const accepted=events.filter(e=>e.path.endsWith('/session/scan') && e.status===200)
    assert.equal(accepted.length,3)
    assert.ok(accepted.every(e=>e.cookieIssued))
  }
  console.log('scan_recovery',JSON.stringify({legacy,elapsedMs:elapsed,cartQuantity:1,originalRecovered:true,checkoutRequests:1}))
}
