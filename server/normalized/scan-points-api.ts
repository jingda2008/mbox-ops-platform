import { z } from 'zod'
import sharp from 'sharp'
import type { FastifyInstance } from 'fastify'
import { scanPointsCommand, scanPointsClaimSchema, scanPointsScene } from '../../src/shared/scan-points.js'
import type { ChannelApiOptions } from './channel-distribution-api.js'
import { ChannelDistributionRepository } from './channel-distribution-repository.js'
import { WechatMiniProgramCodeError } from './wechat-mini-program-code.js'
import {
  changePointsRound,
  pointsAdmin,
  pointsBoard,
  publicPointsRound,
  requirePointsOfficer,
} from './scan-points-rounds.js'
import { claimPoints, previewPoints } from './scan-points-claim.js'
import type { JsonCodec, JsonValue } from './command-executor.js'
import { lockStaffAccessConfiguration } from './staff-access-version.js'
import type { ScopedTransaction } from './transaction-runner.js'

const key = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/)
const codec: JsonCodec<unknown> = { encode: (v) => v as JsonValue, decode: (v) => v }
const staffPath = '/staff/channel/scan-points'
const selfPath = '/public/mini/channel/scan-points'

export function registerScanPoints(app: FastifyInstance, options: ChannelApiOptions) {
  app.get(staffPath, async (request) => {
    const ctx = await options.resolveStaffContext(request)
    return {
      data: await options.transactions.run(
        ctx.scope,
        async (tx) => {
          await requirePointsOfficer(tx, ctx.employeeId)
          return pointsAdmin(tx)
        },
        { readOnly: true, isolation: 'repeatable-read' },
      ),
    }
  })
  app.get(staffPath + '/code', async (request) => {
    const ctx = await options.resolveStaffContext(request)
    await options.transactions.run(ctx.scope, (tx) => requirePointsOfficer(tx, ctx.employeeId), { readOnly: true })
    if (!options.miniCode)
      throw new WechatMiniProgramCodeError('未配置微信小程序码服务', 'WECHAT_MINI_CODE_CONFIGURATION_INVALID')
    try {
      const bytes = await options.miniCode.render({
        scene: scanPointsScene,
        page: 'pages/channel-coupons/index',
        environment: 'release',
        width: 1024,
      })
      const png = await sharp(bytes).png().toBuffer()
      return { data: { base64: png.toString('base64') } }
    } catch (e) {
      if (e instanceof WechatMiniProgramCodeError) throw e
      throw new WechatMiniProgramCodeError(
        '微信小程序码暂时无法下载，请重试',
        'WECHAT_MINI_CODE_PROVIDER_UNAVAILABLE',
      )
    }
  })
  app.post(staffPath, { bodyLimit: 4096 }, async (request) => {
    const ctx = await options.resolveStaffContext(request),
      input = scanPointsCommand.parse(request.body)
    const authorize = async (tx: ScopedTransaction) => {
      await lockStaffAccessConfiguration(tx)
      await requirePointsOfficer(tx, ctx.employeeId)
    }
    const result = await options.commands.execute(
      {
        scope: ctx.scope,
        operationScope: 'loyalty.scan-points.change',
        idempotencyKey: key.parse(request.headers['idempotency-key']),
        requestFingerprint: JSON.stringify({ employeeId: ctx.employeeId, input }),
        resultCodec: codec,
        retainReceipt: true,
        replayOnly: request.headers['x-channel-recovery'] === '1',
        rejectExpiredReceipt: true,
        authorizeReplay: authorize,
      },
      async (tx) => {
        const response = await changePointsRound(tx, ctx.employeeId, input)
        return {
          result: response,
          auditEvents: [
            {
              actor: { type: 'employee', employeeId: ctx.employeeId },
              businessDate: ctx.businessDate,
              action: 'loyalty.scan-points.' + input.kind,
              objectType: 'scan_points_request',
              objectId: response.id,
              afterData: { decision: input.kind },
            },
          ],
          outboxMessages: [],
        }
      },
      authorize,
    )
    return { data: result.value, meta: { replayed: result.replayed } }
  })
  // Logged-out visitors see the switch and times without requesting any member data.
  app.get('/public/mini/scan-points/status', async () => {
    if (!options.webScope) return { data: { state: 'closed' } }
    return {
      data: await options.transactions.run(options.webScope, async (tx) => publicPointsRound(await pointsBoard(tx)), {
        readOnly: true,
      }),
    }
  })
  app.get(selfPath, async (request) => {
    const ctx = await options.resolveSelfContext(request)
    return {
      data: await options.transactions.run(ctx.scope, (tx) => previewPoints(tx, ctx.customerId), {
        readOnly: true,
        isolation: 'repeatable-read',
      }),
    }
  })
  app.post(selfPath, { bodyLimit: 1024 }, async (request) => {
    const ctx = await options.resolveSelfContext(request),
      input = scanPointsClaimSchema.parse(request.body)
    const result = await options.commands.execute(
      {
        scope: ctx.scope,
        operationScope: 'loyalty.scan-points.claim',
        idempotencyKey: key.parse(request.headers['idempotency-key']),
        requestFingerprint: JSON.stringify({ customerId: ctx.customerId, input }),
        resultCodec: codec,
        retainReceipt: true,
        rejectExpiredReceipt: true,
        authorizeReplay: async (tx) => {
          await new ChannelDistributionRepository(tx).verifiedCustomer(ctx.customerId)
        },
      },
      async (tx) => {
        const grant = await claimPoints(tx, ctx.customerId, input)
        return {
          result: grant,
          auditEvents: grant.reused
            ? []
            : [
                {
                  actor: { type: 'guest', ref: ctx.actorRef },
                  businessDate: ctx.businessDate,
                  action: 'loyalty.scan-points.claim',
                  objectType: 'scan_points_round',
                  objectId: input.roundId,
                  afterData: {
                    points: grant.points,
                    credited: grant.credited,
                    revision: input.revision,
                    expiresAt: grant.expiresAt,
                  },
                },
              ],
          outboxMessages: [],
        }
      },
    )
    return { data: result.value, meta: { replayed: result.replayed } }
  })
}
