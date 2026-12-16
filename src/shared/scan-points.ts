import { z } from 'zod'

export const defaultScanPoints = 50
export const scanPointsScene = 'CH_MBOXPOINTS'
const instant = z.iso.datetime({ offset: true })
const expected = { roundId: z.string().uuid().nullable(), revision: z.number().int().nonnegative() }
export const scanPointsClaimSchema = z
  .object({ roundId: z.string().uuid(), revision: z.number().int().positive() })
  .strict()
export const scanPointsSettings = z
  .object({
    title: z.string().trim().min(1).max(60),
    enabled: z.boolean(),
    startsAt: instant,
    endsAt: instant,
    expiresAt: instant.nullable(),
    validDays: z.number().int().min(1).max(3650).nullable(),
    points: z.number().int().min(1).max(100000),
    claimLimit: z.number().int().min(1).max(1000000),
  })
  .strict()
  .superRefine((v, c) => {
    if (Date.parse(v.endsAt) <= Date.parse(v.startsAt)) c.addIssue({ code: 'custom', message: '领取结束须晚于开始' })
    if ((v.validDays === null) === (v.expiresAt === null))
      c.addIssue({ code: 'custom', message: '请选择一种积分有效期' })
    if (v.expiresAt && Date.parse(v.expiresAt) < Date.parse(v.endsAt))
      c.addIssue({ code: 'custom', message: '积分到期不能早于领取结束' })
  })
export const scanPointsChangeSchema = z.discriminatedUnion('action', [
  z.object({ ...expected, action: z.literal('next'), settings: scanPointsSettings }).strict(),
  z.object({ ...expected, action: z.literal('edit'), settings: scanPointsSettings }).strict(),
  z.object({ ...expected, action: z.literal('toggle'), enabled: z.boolean() }).strict(),
])
export type ScanPointsChange = z.infer<typeof scanPointsChangeSchema>
export type ScanPointsRound = z.infer<typeof scanPointsSettings> & {
  id: string
  roundNo: number
  revision: number
  claimed: number
  issued: number
}
export type ScanPointsBoard = { current: ScanPointsRound | null; now: string; paused: boolean }
export function roundState(round: ScanPointsRound, now: string): 'off' | 'scheduled' | 'ended' | 'full' | 'open' {
  if (!round.enabled) return 'off'
  if (Date.parse(now) < Date.parse(round.startsAt)) return 'scheduled'
  if (Date.parse(now) >= Date.parse(round.endsAt)) return 'ended'
  if (round.claimed >= round.claimLimit) return 'full'
  return 'open'
}

export const scanPointsCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('propose'), change: scanPointsChangeSchema }).strict(),
  z.object({ kind: z.literal('approve'), requestId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('dismiss'), requestId: z.string().uuid() }).strict(),
])
export type ScanPointsCommand = z.infer<typeof scanPointsCommand>
export type ScanPointsRole = 'ADMIN' | 'OWNER'
export function scanPointsRoles(roles: readonly string[], permissions: readonly string[]) {
  return (['ADMIN', 'OWNER'] as const).filter(
    (role) => roles.includes(role) && permissions.includes('loyalty.promotion.view'),
  )
}
export type ScanPointsPending = {
  id: string
  change: ScanPointsChange
  proposedBy: string
  proposedAs: ScanPointsRole
  proposedAt: string
}
export type ScanPointsAdmin = ScanPointsBoard & { pending: ScanPointsPending | null }
