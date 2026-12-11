import { isWechatPackageVersion } from '../../src/shared/wechat-package-version.js'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { ScopedPostgresTransactionRunner, StoreScope } from './transaction-runner.js'

const stages = ['menu','first_add_ready','add','submit','find_order','image_recovered','image_missing','first_screen_image']
const networks = ['wifi','2g','3g','4g','5g','none','unknown']
const environments = ['develop','trial','release']

export async function saveWechatOrderBatch(request: FastifyRequest, reply: FastifyReply, scope: StoreScope, transactions: Pick<ScopedPostgresTransactionRunner,'run'>) {
  const body = request.body as Record<string,unknown> | null
  if (!body || !isWechatPackageVersion(body.version)
      || typeof body.batchId !== 'string' || !/^[a-z0-9-]{16,64}$/.test(body.batchId)
      || !environments.includes(String(body.environment)) || !Array.isArray(body.samples) || !body.samples.length || body.samples.length > 32) return reply.code(400).send({error:{code:'INVALID_SAMPLE_BATCH'}})
  const samples: {stage:string; network:string; ms:number; ok:boolean}[] = []
  for (const event of body.samples) {
    if (!event || !stages.includes(event.stage) || !networks.includes(event.network) || typeof event.ok !== 'boolean' || !Number.isInteger(event.ms) || event.ms<0 || event.ms>120000) return reply.code(400).send({error:{code:'INVALID_SAMPLE'}})
    samples.push({stage:event.stage,network:event.network,ms:event.ms,ok:event.ok})
  }
  await transactions.run(scope, async tx => {
    await tx.query(`INSERT INTO mbox.wechat_order_samples(tenant_id,store_id,batch_id,version,environment,samples) VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING`,[scope.tenantId,scope.storeId,body.batchId,body.version,body.environment,JSON.stringify(samples)])
    await tx.query(`DELETE FROM mbox.wechat_order_samples WHERE tenant_id=$1 AND store_id=$2 AND batch_id IN (SELECT batch_id FROM mbox.wechat_order_samples WHERE tenant_id=$1 AND store_id=$2 AND received_at<now()-interval '30 days' ORDER BY received_at LIMIT 64)`,[scope.tenantId,scope.storeId])
  })
  return reply.code(204).send()
}
