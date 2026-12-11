import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runNormalizedMigrations } from '../migrate-normalized.js'
import { ScopedPostgresTransactionRunner, type PostgresPool } from './transaction-runner.js'
import { saveWechatOrderBatch } from './wechat-order-samples.js'

const database=process.env.TEST_NORMALIZED_DATABASE_URL
const runtime=process.env.TEST_NORMALIZED_RUNTIME_DATABASE_URL
const suite=database && runtime ? describe : describe.skip
suite('WeChat package versions in persisted order samples',()=>{
  const scope={tenantId:randomUUID(),storeId:randomUUID()}
  const app=Fastify()
  let owner:Pool, restricted:Pool
  beforeAll(async()=>{
    await runNormalizedMigrations(database!)
    owner=new Pool({connectionString:database})
    restricted=new Pool({connectionString:runtime})
    await owner.query('INSERT INTO mbox.tenants(id,code,name) VALUES($1,$2,$2)',[scope.tenantId,'sample-'+scope.tenantId])
    await owner.query("INSERT INTO mbox.stores(id,tenant_id,code,name) VALUES($1,$2,'sample','sample')",[scope.storeId,scope.tenantId])
    const transactions=new ScopedPostgresTransactionRunner(restricted as unknown as PostgresPool)
    app.post('/samples',(request,reply)=>saveWechatOrderBatch(request,reply,scope,transactions))
  })
  afterAll(async()=>{await app.close();await restricted?.end();await owner?.end()})
  it('accepts shipped UI versions and build metadata, deduplicates retries and rejects invalid samples',async()=>{
    const payload={environment:'release',samples:[{stage:'menu',network:'wifi',ok:true,ms:50}]}
    const send=(body:object)=>app.inject({method:'POST',url:'/samples',payload:body})
    const versions=['1.0.0','1.0.0-rc.340','1.0.0-rc.340-ui.8','1.0.0-rc.342-ui.1','1.0.0-rc.345+Build.1']
    for(const version of versions){
      const batch={...payload,version,batchId:randomUUID()}
      expect((await send(batch)).statusCode).toBe(204)
      expect((await send(batch)).statusCode).toBe(204)
    }
    for(const version of ['1.2','1.2.3-rc..1','1.0.0 rc.342','a'.repeat(256)]){
      expect((await send({...payload,version,batchId:randomUUID()})).json()).toEqual({error:{code:'INVALID_SAMPLE_BATCH'}})
    }
    expect((await send({...payload,version:versions[3],batchId:randomUUID(),samples:[{stage:'unknown'}]})).json()).toEqual({error:{code:'INVALID_SAMPLE'}})
    const rows=await owner.query('SELECT version FROM mbox.wechat_order_samples WHERE tenant_id=$1 AND store_id=$2',[scope.tenantId,scope.storeId])
    expect(rows.rows.map(r=>r.version).sort()).toEqual(versions.sort())
  })
})
