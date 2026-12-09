import { readPageDisplay } from '../../src/shared/wechat-page-display.js'
import { reauthorizingCommands, staffAuthorizedCommands } from './staff-authorized-command.js'
import { NativeCommandNotCommittedError } from './command-executor.js'
import {editActivityParty,activityAddonProducts,resolveActivityParent,customerActivityServiceView} from './activity-customer-service.js'
import {CustomerRepository} from './customer-repository.js'
import QRCode from 'qrcode'
import {ActivityServiceRepository,activityCredential,ActivityServiceError} from './activity-service-repository.js'
import type {ActivityPurchaseOptions} from './activity-purchase-support.js'
import {ExperiencePlanLifecycleRepository} from './experience-plan-lifecycle-repository.js'
import { createHash, randomUUID } from 'node:crypto'
import type {
  AuditActor,
  CommandExecution,
  JsonCodec,
  JsonObject,
  NormalizedCommandExecutor,
} from './command-executor.js'
import type { CustomerCommandService } from './customer-repository.js'
import {
  CustomerExperienceRepository,
  CustomerExperienceRequestError,
  type ProtectedActivityRegistrationContact,
  type PublicPortalSnapshot,
  type PublicActivitySharePreview,
  type RecommendationAnswer,
  type RecommendationIntent,
  type RecommendationResult,
  type TableExperienceContext,
  type ExperiencePlanView,
  type ExperiencePlanIntentView,
  type CheckoutBasketLine,
  type PortalPage,
  type CheckoutUpgradeOfferView,
  type RegistrationHistoryQuery,
  type ActivityFeeBasis,
  type ActivityPaymentChoice,
  type ActivityPaymentMode,
  type CustomerProductRestrictionView,
  type PerformancePhaseCode,
  type PerformancePhaseEventView,
} from './customer-experience-repository.js'
import {
  CustomerExperienceObservationRepository,
  type ObservationDraftView,
  type ObservationEventInput,
  type ObservationHistoryView,
  type ObservationInputKind,
} from './customer-experience-observation-repository.js'
import { ServiceTaskRepository } from './service-task-repository.js'
import { StaffAccessRepository } from './staff-access-repository.js'
import type { ScopedPostgresTransactionRunner, ScopedTransaction, StoreScope } from './transaction-runner.js'
import type { PaymentMethod } from './payment-repository.js'
import { LoyaltyAccrualRepository, LoyaltyRefundReviewRequiredError } from './loyalty-accrual-repository.js'
import { LoyaltyPositiveAccrualPausedError } from './loyalty-operational-control-repository.js'
import { CustomerNotificationConsentRepository } from './customer-notification-consent-repository.js'
import {
  LoyaltyRedemptionError,
  LoyaltyRedemptionRepository,
  type MemberRedemptionView,
  type RedemptionFailureCode,
} from './loyalty-redemption-repository.js'
import { CheckoutUpgradeManagementRepository } from './checkout-upgrade-management-repository.js'
import { lockBoundGuestTablePosition } from './guest-table-authority.js'
import { isPublicMediaAssetUrl } from './media-asset-url.js'
import {
  EmployeeTableAccessDeniedError,
  assertEmployeeEffectivePermission,
  assertEmployeeTableSessionAccess,
} from './employee-table-access.js'

import type {ActivityContactProtectionKeyring} from './personal-contact-protection.js'
import {saveTicketOffer,publishTicketDrafts,type TicketDraftSelection,type TableTicketOfferInput} from './table-ticket-offer-repository.js'
import {buyTableTickets,publicTableTickets,type TablePurchaseInput} from './table-ticket-purchase.js'
type TransactionRunner = Pick<ScopedPostgresTransactionRunner, 'run'>

export interface PublicCustomerExperienceContext {
  scope: Readonly<StoreScope>
  customerId: string
  actorRef: string
  businessDate: string
}

export interface StaffCustomerExperienceContext {
  scope: Readonly<StoreScope>
  employeeId: string
  businessDate: string
}

export class CustomerExperienceService {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly commands: Pick<NormalizedCommandExecutor, 'execute'>,
    private readonly customers: Pick<CustomerCommandService, 'updateProfile'>,
    private readonly activityPaymentProviderConfigured = false,
    private readonly ticketContactProtection?:ActivityContactProtectionKeyring,
  ) {}

  portal(context: PublicCustomerExperienceContext, page?: PortalPage): Promise<PublicPortalSnapshot> {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction, this.activityPaymentProviderConfigured).publicPortal(context.customerId, page)
    ), { readOnly: true })
  }

  loyaltyEarningPolicy(context: PublicCustomerExperienceContext) {
    return this.transactions.run(context.scope, transaction => (
      new CustomerExperienceRepository(transaction).publicEarningPolicy()
    ), { readOnly: true })
  }

  loyalty(context: PublicCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).publicLoyalty(context.customerId)
    ), { readOnly: true })
  }

  recordBirthdayBenefitConsent(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ birthdayMonthDay: string; idempotencyKey: string }>,
  ) {
    if (!/^\d{2}-\d{2}$/.test(input.birthdayMonthDay) || !validMonthDay(input.birthdayMonthDay)) {
      throw new CustomerExperienceRequestError('生日日期格式不正确，请填写月日', 'BIRTHDAY_MONTH_DAY_INVALID', 400)
    }
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.annual-benefit.birthday-consent',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ ...input, customerId: context.customerId }),
      retainReceipt: true,
      resultCodec: objectCodec<{ birthdayMonthDay: string; consentStatus: 'granted' }>(),
    }, async (transaction) => {
      const canonical = requiredRow((await transaction.query<{ id: string }>(`
        SELECT mbox.canonical_customer_id($1::uuid,$2::uuid,$3::uuid) AS id
      `, [transaction.scope.tenantId, transaction.scope.storeId, context.customerId])).rows[0], 'Canonical customer')
      const previous = (await transaction.query<{
        birthday_month_day: string | null
        change_allowed: boolean
      }>(`
        SELECT CASE WHEN jsonb_typeof(preference_value)='string'
            THEN preference_value #>> '{}' ELSE NULL END AS birthday_month_day,
          updated_at<=clock_timestamp()-interval '30 days' AS change_allowed
        FROM mbox.customer_preferences
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND customer_id=$3::uuid
          AND preference_key='birthdayMonthDay'
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, canonical.id])).rows[0]
      if (previous?.birthday_month_day !== null && previous?.birthday_month_day !== undefined
        && previous.birthday_month_day !== input.birthdayMonthDay
        && previous.change_allowed !== true) {
        throw new CustomerExperienceRequestError(
          '生日月日每30天只能修改一次；如需立即更正，请联系门店核验',
          'BIRTHDAY_CHANGE_TOO_FREQUENT',
          409,
        )
      }
      await transaction.query(`
        INSERT INTO mbox.customer_preferences(
          tenant_id,store_id,customer_id,preference_key,preference_value,visibility,source,observed_at
        ) VALUES($1::uuid,$2::uuid,$3::uuid,'birthdayMonthDay',$4::jsonb,'public','annual_benefit_consent',clock_timestamp())
        ON CONFLICT (tenant_id,store_id,customer_id,preference_key) DO UPDATE
        SET preference_value=EXCLUDED.preference_value,visibility='public',source=EXCLUDED.source,
          observed_at=clock_timestamp(),updated_at=clock_timestamp()
      `, [transaction.scope.tenantId, transaction.scope.storeId, canonical.id, JSON.stringify(input.birthdayMonthDay)])
      await transaction.query(`
        INSERT INTO mbox.customer_annual_benefit_consents(
          tenant_id,store_id,customer_id,consent_type,status,source
        ) VALUES($1::uuid,$2::uuid,$3::uuid,'birthday_month_day','granted','mini_program')
        ON CONFLICT DO NOTHING
      `, [transaction.scope.tenantId, transaction.scope.storeId, canonical.id])
      const result = { birthdayMonthDay: input.birthdayMonthDay, consentStatus: 'granted' as const }
      return {
        result,
        auditEvents: [{ actor: { type: 'guest', ref: context.actorRef }, action: 'customer.annual-benefit.birthday-consent.granted',
          objectType: 'customer_annual_benefit_consent', objectId: canonical.id, businessDate: context.businessDate,
          beforeData: { birthdayMonthDay: previous?.birthday_month_day ?? null },
          afterData: { consentType: 'birthday_month_day', consentStatus: 'granted', birthdayMonthDay: input.birthdayMonthDay } }],
        outboxMessages: [{ businessEventKey: `customer.annual-benefit.birthday-consent.granted:${canonical.id}:${input.idempotencyKey}`,
          aggregateType: 'customer_annual_benefit_consent', aggregateId: canonical.id, aggregateVersion: 1,
          eventType: 'customer.annual-benefit.birthday-consent.granted.v1', payload: { consentType: 'birthday_month_day' } }],
      }
    }).catch((error: unknown) => { throw error instanceof NativeCommandNotCommittedError ? error.original : error })
  }

  withdrawBirthdayBenefitConsent(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ reason: string; idempotencyKey: string }>,
  ) {
    const withdrawalReason = input.reason.trim()
    if (withdrawalReason.length < 2 || withdrawalReason.length > 500) {
      throw new CustomerExperienceRequestError('撤回说明长度不正确', 'BIRTHDAY_CONSENT_WITHDRAWAL_REASON_INVALID', 400)
    }
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.annual-benefit.birthday-consent.withdraw',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ ...input, customerId: context.customerId }),
      retainReceipt: true,
      resultCodec: objectCodec<{ consentStatus: 'withdrawn' }>(),
    }, async (transaction) => {
      const canonical = requiredRow((await transaction.query<{ id: string }>(`
        SELECT mbox.canonical_customer_id($1::uuid,$2::uuid,$3::uuid) AS id
      `, [transaction.scope.tenantId, transaction.scope.storeId, context.customerId])).rows[0], 'Canonical customer')
      const changed = await transaction.query(`
        UPDATE mbox.customer_annual_benefit_consents SET status='withdrawn',withdrawn_at=clock_timestamp(),
          withdrawal_reason=$4,updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND customer_id=$3::uuid
          AND consent_type='birthday_month_day' AND status='granted'
      `, [transaction.scope.tenantId, transaction.scope.storeId, canonical.id, withdrawalReason])
      if (changed.rowCount !== 1) throw new CustomerExperienceRequestError(
        '没有可撤回的生日礼遇授权', 'BIRTHDAY_CONSENT_NOT_GRANTED', 409,
      )
      await transaction.query(`UPDATE mbox.customer_preferences SET preference_value='null'::jsonb,
        observed_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND customer_id=$3::uuid AND preference_key='birthdayMonthDay'`,
      [transaction.scope.tenantId, transaction.scope.storeId, canonical.id])
      const result = { consentStatus: 'withdrawn' as const }
      return {
        result,
        auditEvents: [{ actor: { type: 'guest', ref: context.actorRef }, action: 'customer.annual-benefit.birthday-consent.withdrawn',
          objectType: 'customer_annual_benefit_consent', objectId: canonical.id, businessDate: context.businessDate,
          afterData: { consentType: 'birthday_month_day', consentStatus: 'withdrawn', withdrawalReason } }],
        outboxMessages: [{ businessEventKey: `customer.annual-benefit.birthday-consent.withdrawn:${canonical.id}:${input.idempotencyKey}`,
          aggregateType: 'customer_annual_benefit_consent', aggregateId: canonical.id, aggregateVersion: 2,
          eventType: 'customer.annual-benefit.birthday-consent.withdrawn.v1', payload: { consentType: 'birthday_month_day' } }],
      }
    }).catch((error: unknown) => { throw error instanceof NativeCommandNotCommittedError ? error.original : error })
  }

  listCustomerPublicationEmployees(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, async (transaction) => {
      const result = await transaction.query<{
        id: string; employee_code: string; display_name: string
      }>(`
        SELECT id,employee_code,display_name
        FROM mbox.employees
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND status='active'
        ORDER BY display_name,employee_code,id
      `, [context.scope.tenantId, context.scope.storeId])
      return result.rows.map((row) => ({
        id: row.id, employeeCode: row.employee_code, displayName: row.display_name,
      }))
    }, { readOnly: true })
  }

  listCustomerPublicProfiles(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, async (transaction) => {
      const result = await transaction.query<{
        id: string; employee_id: string; employee_display_name: string; public_display_name: string
        status: 'draft' | 'published' | 'withdrawn'; drafted_by_employee_id: string | null
        approved_by_employee_id: string | null; approved_at: string | null; effective_at: string | null
        withdrawn_at: string | null; withdrawal_reason: string | null; approval_reference: string | null
        created_at: string; updated_at: string
      }>(`
        SELECT profile.id,profile.employee_id,employee.display_name AS employee_display_name,
          profile.public_display_name,profile.status,profile.drafted_by_employee_id,
          profile.approved_by_employee_id,profile.approved_at::text,profile.effective_at::text,
          profile.withdrawn_at::text,profile.withdrawal_reason,profile.approval_reference,
          profile.created_at::text,profile.updated_at::text
        FROM mbox.employee_customer_public_profiles profile
        JOIN mbox.employees employee
          ON employee.tenant_id=profile.tenant_id AND employee.store_id=profile.store_id
         AND employee.id=profile.employee_id
        WHERE profile.tenant_id=$1::uuid AND profile.store_id=$2::uuid
        ORDER BY employee.display_name,profile.created_at DESC,profile.id DESC
      `, [context.scope.tenantId, context.scope.storeId])
      return result.rows.map((row) => ({
        id: row.id, employeeId: row.employee_id, employeeDisplayName: row.employee_display_name,
        publicDisplayName: row.public_display_name, status: row.status,
        draftedByEmployeeId: row.drafted_by_employee_id,
        approvedByEmployeeId: row.approved_by_employee_id, approvedAt: row.approved_at,
        effectiveAt: row.effective_at, withdrawnAt: row.withdrawn_at,
        withdrawalReason: row.withdrawal_reason, approvalReference: row.approval_reference,
        createdAt: row.created_at, updatedAt: row.updated_at,
      }))
    }, { readOnly: true })
  }

  draftCustomerPublicProfile(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      employeeId: string; publicDisplayName: string; reason: string; idempotencyKey: string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'customer.public-profile.manage').execute({
      scope: context.scope,
      operationScope: 'customer.public-profile.draft',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; employeeId: string; publicDisplayName: string; status: 'draft' }>(),
    }, async (transaction) => {
      const existing = await transaction.query<{ id: string }>(`
        SELECT id FROM mbox.employee_customer_public_profiles
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND employee_id=$3::uuid
          AND status='draft'
        ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.employeeId])
      const current = existing.rows[0]
      const drafted = current
        ? await transaction.query<{ id: string; employee_id: string; public_display_name: string }>(`
          UPDATE mbox.employee_customer_public_profiles
          SET public_display_name=$4,drafted_by_employee_id=$5::uuid,
            approved_by_employee_id=NULL,approved_at=NULL,effective_at=NULL,
            approval_reference=NULL,withdrawn_at=NULL,withdrawal_reason=NULL
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='draft'
          RETURNING id,employee_id,public_display_name
        `, [
          transaction.scope.tenantId, transaction.scope.storeId, current.id,
          input.publicDisplayName, context.employeeId,
        ])
        : await transaction.query<{ id: string; employee_id: string; public_display_name: string }>(`
          INSERT INTO mbox.employee_customer_public_profiles (
            tenant_id,store_id,employee_id,public_display_name,status,drafted_by_employee_id
          ) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'draft',$5::uuid)
          RETURNING id,employee_id,public_display_name
        `, [
          transaction.scope.tenantId, transaction.scope.storeId, input.employeeId,
          input.publicDisplayName, context.employeeId,
        ])
      const row = drafted.rows[0]
      if (!row) throw new CustomerExperienceRequestError('顾客公开服务名草稿保存失败', 'CUSTOMER_PUBLIC_PROFILE_DRAFT_FAILED', 409)
      const result = { id: row.id, employeeId: row.employee_id, publicDisplayName: row.public_display_name, status: 'draft' as const }
      return commandOutcome(
        result, staffActor(context), 'customer.public-profile.drafted', 'employee_customer_public_profile', row.id,
        context.businessDate, { employeeId: row.employee_id, publicDisplayName: row.public_display_name, reason: input.reason },
      )
    })
  }

  publishCustomerPublicProfile(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      profileId: string; approvalReference: string; effectiveAt: string; reason: string; idempotencyKey: string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'customer.public-profile.publish').execute({
      scope: context.scope,
      operationScope: 'customer.public-profile.publish',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; employeeId: string; publicDisplayName: string; status: 'published'; effectiveAt: string }>(),
    }, async (transaction) => {
      const selected = await transaction.query<{
        id: string; employee_id: string; public_display_name: string; drafted_by_employee_id: string | null
      }>(`
        SELECT id,employee_id,public_display_name,drafted_by_employee_id
        FROM mbox.employee_customer_public_profiles
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='draft'
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.profileId])
      const profile = selected.rows[0]
      if (!profile || profile.drafted_by_employee_id === null) throw new CustomerExperienceRequestError(
        '只有有效的顾客公开服务名草稿可以发布', 'CUSTOMER_PUBLIC_PROFILE_NOT_DRAFT', 409,
      )
      if (profile.employee_id === context.employeeId || profile.drafted_by_employee_id === context.employeeId) {
        throw new CustomerExperienceRequestError(
          '服务名所属员工和草拟人不能自行发布', 'CUSTOMER_PUBLIC_PROFILE_PUBLISHER_NOT_INDEPENDENT', 409,
        )
      }
      const replaced = await transaction.query(`
        UPDATE mbox.employee_customer_public_profiles
        SET status='withdrawn',withdrawn_at=clock_timestamp(),
          withdrawal_reason='已由新批准的顾客公开服务名替换'
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND employee_id=$3::uuid
          AND status='published'
      `, [transaction.scope.tenantId, transaction.scope.storeId, profile.employee_id])
      if ((replaced.rowCount ?? 0) > 1) throw new Error('Customer public profile publication has multiple active records')
      const published = await transaction.query<{
        id: string; employee_id: string; public_display_name: string; effective_at: string
      }>(`
        UPDATE mbox.employee_customer_public_profiles
        SET status='published',approved_by_employee_id=$4::uuid,approved_at=clock_timestamp(),
          effective_at=$5::timestamptz,approval_reference=$6
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='draft'
        RETURNING id,employee_id,public_display_name,effective_at::text
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, input.profileId,
        context.employeeId, input.effectiveAt, input.approvalReference,
      ])
      const row = published.rows[0]
      if (!row) throw new CustomerExperienceRequestError('顾客公开服务名发布失败', 'CUSTOMER_PUBLIC_PROFILE_PUBLISH_FAILED', 409)
      const result = {
        id: row.id, employeeId: row.employee_id, publicDisplayName: row.public_display_name,
        status: 'published' as const, effectiveAt: row.effective_at,
      }
      return commandOutcome(
        result, staffActor(context), 'customer.public-profile.published', 'employee_customer_public_profile', row.id,
        context.businessDate, { employeeId: row.employee_id, publicDisplayName: row.public_display_name, effectiveAt: row.effective_at, reason: input.reason },
      )
    })
  }

  withdrawCustomerPublicProfile(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ profileId: string; reason: string; idempotencyKey: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'customer.public-profile.publish').execute({
      scope: context.scope,
      operationScope: 'customer.public-profile.withdraw',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; status: 'withdrawn'; withdrawnAt: string }>(),
    }, async (transaction) => {
      const withdrawn = await transaction.query<{ id: string; withdrawn_at: string }>(`
        UPDATE mbox.employee_customer_public_profiles
        SET status='withdrawn',withdrawn_at=clock_timestamp(),withdrawal_reason=$4
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='published'
        RETURNING id,withdrawn_at::text
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.profileId, input.reason])
      const row = withdrawn.rows[0]
      if (!row) throw new CustomerExperienceRequestError(
        '只有已发布的顾客公开服务名可以撤下', 'CUSTOMER_PUBLIC_PROFILE_NOT_PUBLISHED', 409,
      )
      const result = { id: row.id, status: 'withdrawn' as const, withdrawnAt: row.withdrawn_at }
      return commandOutcome(
        result, staffActor(context), 'customer.public-profile.withdrawn', 'employee_customer_public_profile', row.id,
        context.businessDate, { reason: input.reason },
      )
    })
  }

  listPrivacyPolicyReleases(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, async (transaction) => {
      const result = await transaction.query<{
        id: string; policy_version: string; content_markdown: string; content_sha256: string
        operator_name: string; contact: string; data_retention_policy_version: string
        third_party_register_version: string; status: 'draft' | 'published' | 'withdrawn'
        drafted_by_employee_id: string | null; approved_by: string | null; approved_at: string | null
        effective_at: string | null; withdrawn_at: string | null; withdrawal_reason: string | null
        approval_reference: string | null; created_at: string; updated_at: string
      }>(`
        SELECT id,policy_version,content_markdown,content_sha256,operator_name,contact,
          data_retention_policy_version,third_party_register_version,status,drafted_by_employee_id,
          approved_by,approved_at::text,effective_at::text,withdrawn_at::text,withdrawal_reason,
          approval_reference,created_at::text,updated_at::text
        FROM mbox.privacy_policy_releases
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid
        ORDER BY created_at DESC,id DESC
      `, [context.scope.tenantId, context.scope.storeId])
      return result.rows.map((row) => ({
        id: row.id, policyVersion: row.policy_version, content: row.content_markdown,
        contentSha256: row.content_sha256, operatorName: row.operator_name, contact: row.contact,
        dataRetentionPolicyVersion: row.data_retention_policy_version,
        thirdPartyRegisterVersion: row.third_party_register_version, status: row.status,
        draftedByEmployeeId: row.drafted_by_employee_id, approvedBy: row.approved_by,
        approvedAt: row.approved_at, effectiveAt: row.effective_at, withdrawnAt: row.withdrawn_at,
        withdrawalReason: row.withdrawal_reason, approvalReference: row.approval_reference,
        createdAt: row.created_at, updatedAt: row.updated_at,
      }))
    }, { readOnly: true })
  }

  draftPrivacyPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      policyVersion: string; content: string; contentSha256: string; operatorName: string; contact: string
      dataRetentionPolicyVersion: string; thirdPartyRegisterVersion: string; reason: string; idempotencyKey: string
    }>,
  ) {
    if (createHash('sha256').update(input.content).digest('hex') !== input.contentSha256) {
      throw new CustomerExperienceRequestError('政策内容摘要与正文不一致', 'PRIVACY_POLICY_HASH_MISMATCH', 409)
    }
    return staffAuthorizedCommands(this.commands, context.employeeId, 'privacy.policy.manage').execute({
      scope: context.scope,
      operationScope: 'privacy.policy.draft',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; policyVersion: string; contentSha256: string; status: 'draft' }>(),
    }, async (transaction) => {
      const drafted = await transaction.query<{ id: string; policy_version: string; content_sha256: string }>(`
        INSERT INTO mbox.privacy_policy_releases (
          tenant_id,store_id,policy_version,content_markdown,content_sha256,operator_name,contact,
          data_retention_policy_version,third_party_register_version,status,drafted_by_employee_id
        ) VALUES (
          $1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,'draft',$10::uuid
        )
        ON CONFLICT (tenant_id,store_id,policy_version) DO UPDATE
        SET content_markdown=EXCLUDED.content_markdown,content_sha256=EXCLUDED.content_sha256,
          operator_name=EXCLUDED.operator_name,contact=EXCLUDED.contact,
          data_retention_policy_version=EXCLUDED.data_retention_policy_version,
          third_party_register_version=EXCLUDED.third_party_register_version,
          drafted_by_employee_id=EXCLUDED.drafted_by_employee_id,updated_at=clock_timestamp()
        WHERE mbox.privacy_policy_releases.status='draft'
        RETURNING id,policy_version,content_sha256
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, input.policyVersion, input.content,
        input.contentSha256, input.operatorName, input.contact, input.dataRetentionPolicyVersion,
        input.thirdPartyRegisterVersion, context.employeeId,
      ])
      const row = drafted.rows[0]
      if (!row) throw new CustomerExperienceRequestError(
        '已发布或已撤下的隐私政策不能直接改写，请建立新版本', 'PRIVACY_POLICY_IMMUTABLE', 409,
      )
      const result = { id: row.id, policyVersion: row.policy_version, contentSha256: row.content_sha256, status: 'draft' as const }
      return commandOutcome(
        result, staffActor(context), 'privacy.policy.drafted', 'privacy_policy_release', row.id,
        context.businessDate, { policyVersion: row.policy_version, contentSha256: row.content_sha256, reason: input.reason },
      )
    })
  }

  publishPrivacyPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      policyVersion: string; approvedBy: string; approvalReference: string; effectiveAt: string
      reason: string; idempotencyKey: string
    }>,
  ) {
    if (Date.parse(input.effectiveAt) > Date.now() + 60_000) throw new CustomerExperienceRequestError(
      '当前隐私政策仅支持立即生效；未来版本请在生效时重新发布', 'PRIVACY_POLICY_SCHEDULE_UNSUPPORTED', 409,
    )
    return staffAuthorizedCommands(this.commands, context.employeeId, 'privacy.policy.publish').execute({
      scope: context.scope,
      operationScope: 'privacy.policy.publish',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; policyVersion: string; contentSha256: string; status: 'published'; effectiveAt: string }>(),
    }, async (transaction) => {
      const selected = await transaction.query<{
        id: string; policy_version: string; content_sha256: string; drafted_by_employee_id: string | null
      }>(`
        SELECT id,policy_version,content_sha256,drafted_by_employee_id
        FROM mbox.privacy_policy_releases
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND policy_version=$3 AND status='draft'
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.policyVersion])
      const policy = selected.rows[0]
      if (!policy || policy.drafted_by_employee_id === null) throw new CustomerExperienceRequestError(
        '只有有效的隐私政策草稿可以发布', 'PRIVACY_POLICY_NOT_DRAFT', 409,
      )
      if (policy.drafted_by_employee_id === context.employeeId) throw new CustomerExperienceRequestError(
        '隐私政策草拟人不能自行发布', 'PRIVACY_POLICY_PUBLISHER_NOT_INDEPENDENT', 409,
      )
      const active = await transaction.query<{ id: string }>(`
        SELECT id FROM mbox.privacy_policy_releases
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND status='published' AND withdrawn_at IS NULL
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId])
      for (const previous of active.rows) {
        await transaction.query(`
          UPDATE mbox.privacy_policy_releases
          SET status='withdrawn',withdrawn_at=clock_timestamp(),withdrawal_reason=$4
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='published'
        `, [
          transaction.scope.tenantId, transaction.scope.storeId, previous.id,
          `已由正式隐私政策 ${policy.policy_version} 替换`,
        ])
      }
      const published = await transaction.query<{
        id: string; policy_version: string; content_sha256: string; effective_at: string
      }>(`
        UPDATE mbox.privacy_policy_releases
        SET status='published',approved_by=$4,approved_at=clock_timestamp(),effective_at=$5::timestamptz,
          approval_reference=$6
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='draft'
        RETURNING id,policy_version,content_sha256,effective_at::text
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, policy.id,
        input.approvedBy, input.effectiveAt, input.approvalReference,
      ])
      const row = published.rows[0]
      if (!row) throw new CustomerExperienceRequestError('隐私政策发布失败', 'PRIVACY_POLICY_PUBLISH_FAILED', 409)
      const result = {
        id: row.id, policyVersion: row.policy_version, contentSha256: row.content_sha256,
        status: 'published' as const, effectiveAt: row.effective_at,
      }
      return commandOutcome(
        result, staffActor(context), 'privacy.policy.published', 'privacy_policy_release', row.id,
        context.businessDate, { policyVersion: row.policy_version, contentSha256: row.content_sha256, effectiveAt: row.effective_at, reason: input.reason },
      )
    })
  }

  withdrawPrivacyPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ policyVersion: string; reason: string; idempotencyKey: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'privacy.policy.publish').execute({
      scope: context.scope,
      operationScope: 'privacy.policy.withdraw',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; policyVersion: string; status: 'withdrawn'; withdrawnAt: string }>(),
    }, async (transaction) => {
      const withdrawn = await transaction.query<{
        id: string; policy_version: string; withdrawn_at: string
      }>(`
        UPDATE mbox.privacy_policy_releases
        SET status='withdrawn',withdrawn_at=clock_timestamp(),withdrawal_reason=$4
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND policy_version=$3
          AND status='published' AND withdrawn_at IS NULL
        RETURNING id,policy_version,withdrawn_at::text
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.policyVersion, input.reason])
      const row = withdrawn.rows[0]
      if (!row) throw new CustomerExperienceRequestError(
        '只有当前已发布的隐私政策可以撤下', 'PRIVACY_POLICY_NOT_PUBLISHED', 409,
      )
      const result = {
        id: row.id, policyVersion: row.policy_version,
        status: 'withdrawn' as const, withdrawnAt: row.withdrawn_at,
      }
      return commandOutcome(
        result, staffActor(context), 'privacy.policy.withdrawn', 'privacy_policy_release', row.id,
        context.businessDate, { policyVersion: row.policy_version, reason: input.reason },
      )
    })
  }

  notificationConsent(
    context: PublicCustomerExperienceContext,
    policy: Readonly<{ serviceTemplateId: string; policyVersion: string }> | null,
  ) {
    return this.transactions.run(context.scope, async (transaction) => {
      const current = await new CustomerNotificationConsentRepository(transaction).current(
        context.customerId, 'wechat', 'transactional_service',
      )
      return {
        available: policy !== null,
        templateId: policy?.serviceTemplateId ?? null,
        policyVersion: policy?.policyVersion ?? null,
        decision: current?.decision ?? null,
        consentVersion: current?.consentVersion ?? 0,
        changedAt: current?.occurredAt ?? null,
      }
    }, { readOnly: true })
  }

  recordNotificationConsent(
    context: PublicCustomerExperienceContext,
    policy: Readonly<{ serviceTemplateId: string; policyVersion: string }> | null,
    input: Readonly<{
      expectedVersion: number
      authorizationContext: 'loyalty_accrual' | 'reservation' | 'activity' | 'service'
      platformResult: 'accept' | 'reject' | 'ban' | 'revoke'
      platformEventReference: string
      idempotencyKey: string
    }>,
  ) {
    const decision = input.platformResult === 'accept' ? 'granted'
      : input.platformResult === 'revoke' ? 'revoked' : 'denied'
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.notification-consent.record',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ ...input, customerId: context.customerId }),
      resultCodec: objectCodec<{
        decision: 'granted' | 'denied' | 'revoked'; consentVersion: number; changedAt: string
      }>(),
    }, async (transaction) => {
      const repository = new CustomerNotificationConsentRepository(transaction)
      const previous = decision === 'granted' ? null : await repository.current(context.customerId, 'wechat', 'transactional_service')
      const evidence = previous ? { serviceTemplateId: previous.templateId, policyVersion: previous.policyVersion } : policy
      if (evidence === null || (decision === 'granted' && policy === null)) throw new CustomerExperienceRequestError(
        '微信服务通知模板尚未配置，且没有可撤回的原授权', 'WECHAT_NOTIFICATION_TEMPLATE_NOT_CONFIGURED', 503,
      )
      const consent = await repository.record({
        customerId: context.customerId,
        channel: 'wechat',
        purpose: 'transactional_service',
        decision,
        expectedVersion: input.expectedVersion,
        policyVersion: evidence.policyVersion,
        source: input.platformResult === 'revoke' ? 'customer_self_service' : 'wechat_authorization',
        sourceReference: input.authorizationContext,
        templateId: evidence.serviceTemplateId,
        authorizationContext: input.authorizationContext,
        platformResult: input.platformResult === 'revoke' ? null : input.platformResult,
        platformEventReference: input.platformResult === 'revoke' ? null : input.platformEventReference,
        actorType: 'customer',
        actorRef: context.actorRef,
      })
      const output = {
        decision: consent.decision,
        consentVersion: consent.consentVersion,
        changedAt: consent.occurredAt,
      }
      return commandOutcome(
        output, guestActor(context), 'customer.notification-consent.recorded',
        'customer_notification_consent', consent.id, context.businessDate,
        { channel: 'wechat', purpose: 'transactional_service', decision,
          authorizationContext: input.authorizationContext, policyVersion: evidence.policyVersion },
      )
    })
  }

  redemptionCatalog(context: PublicCustomerExperienceContext, now = new Date().toISOString()) {
    return this.transactions.run(context.scope, (transaction) => (
      new LoyaltyRedemptionRepository(transaction).catalog(context.customerId, context.businessDate, now)
    ), { readOnly: true })
  }

  redemptions(context: PublicCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new LoyaltyRedemptionRepository(transaction).listMine(context.customerId)
    ), { readOnly: true })
  }

  createRedemption(
    context: PublicCustomerExperienceContext,
    input: Readonly<{
      catalogItemPublicId: string
      tableAuthority: { tableSessionId:string; customerId:string; actorRef:string } | null
      idempotencyKey: string
    }>,
  ) {
    const now = new Date().toISOString()
    const request = { ...input, customerId: context.customerId }
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'loyalty.redemption.create',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(request),
      resultCodec: objectCodec<MemberRedemptionView>(),
    }, async (transaction) => {
      const result = await new LoyaltyRedemptionRepository(transaction).create({
        customerId: context.customerId,
        catalogItemPublicId: input.catalogItemPublicId,
        tableSessionId: input.tableAuthority?.tableSessionId ?? null,
        businessDate: context.businessDate,
        now,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint(request),
        actorRef: input.tableAuthority?.actorRef,
      })
      return commandOutcome(
        result, guestActor(context), 'loyalty.redemption.created', 'member_redemption',
        await experienceAggregateId(transaction, 'member_redemption', result.publicId), context.businessDate,
        { publicId: result.publicId, catalogItemPublicId: result.catalogItemPublicId,
          pointsUsed: result.pointsUsed, status: result.status },
      )
    }).catch(mapRedemptionError)
  }

  cancelRedemption(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ publicId: string; reason: string; idempotencyKey: string }>,
  ) {
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'loyalty.redemption.cancel',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ ...input, customerId: context.customerId }),
      resultCodec: objectCodec<MemberRedemptionView>(),
    }, async (transaction) => {
      const result = await new LoyaltyRedemptionRepository(transaction).cancel({
        customerId: context.customerId,
        publicId: input.publicId,
        now: new Date().toISOString(),
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      })
      return commandOutcome(
        result, guestActor(context), 'loyalty.redemption.cancelled', 'member_redemption',
        await experienceAggregateId(transaction, 'member_redemption', result.publicId), context.businessDate,
        { publicId: result.publicId, pointsRestored: result.pointsUsed, status: result.status, reason: input.reason },
      )
    }).catch(mapRedemptionError)
  }

  fulfillRedemption(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ publicId: string; reason: string; idempotencyKey: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.redemption.fulfill').execute({
      scope: context.scope,
      operationScope: 'loyalty.redemption.fulfill',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<MemberRedemptionView>(),
    }, async (transaction) => {
      await assertStaffRedemptionTableAccess(transaction, context.employeeId, input.publicId)
      const result = await new LoyaltyRedemptionRepository(transaction).fulfill({
        publicId: input.publicId,
        employeeId: context.employeeId,
        now: new Date().toISOString(),
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      })
      return commandOutcome(
        result, staffActor(context), 'loyalty.redemption.fulfilled', 'member_redemption',
        await experienceAggregateId(transaction, 'member_redemption', result.publicId), context.businessDate,
        { publicId: result.publicId, status: result.status, reason: input.reason },
      )
    }).catch(mapRedemptionError)
  }

  failRedemption(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      publicId: string
      failureCode: Exclude<RedemptionFailureCode, 'customer_cancelled'>
      reason: string
      confirmedUnfulfilled: boolean
      idempotencyKey: string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.redemption.exception').execute({
      scope: context.scope,
      operationScope: 'loyalty.redemption.fail',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<MemberRedemptionView>(),
    }, async (transaction) => {
      await assertStaffRedemptionTableAccess(transaction, context.employeeId, input.publicId)
      const result = await new LoyaltyRedemptionRepository(transaction).fail({
        ...input,
        employeeId: context.employeeId,
        now: new Date().toISOString(),
      })
      return commandOutcome(
        result,staffActor(context),'loyalty.redemption.failed','member_redemption',
        await experienceAggregateId(transaction, 'member_redemption', result.publicId),context.businessDate,
        { publicId: result.publicId,status: result.status,failureCode: input.failureCode,
          pointsRestored: result.pointsRestored,reason: input.reason },
      )
    }).catch(mapRedemptionError)
  }

  listLoyaltyPolicies(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, async (transaction) => {
      const result = await transaction.query<{
        id: string
        policy_code: string
        version: number
        status: string
        cash_redemption_enabled: boolean
        points_rounding_scope: 'cumulative' | 'order'
        points_numerator: number
        points_denominator_minor: number
        growth_numerator: number
        growth_denominator_minor: number
        rounding_mode: string
        points_validity_months: number
        effective_from: string | null
        effective_until: string | null
        drafted_by_employee_id: string
        approved_by_employee_id: string | null
        approved_at: string | null
        published_by_employee_id: string | null
        published_at: string | null
        publication_mode: string
        reason: string
      }>(`
        SELECT id, policy_code, version, status, points_numerator, points_rounding_scope, cash_redemption_enabled,
          points_denominator_minor, growth_numerator, growth_denominator_minor,
          rounding_mode, points_validity_months, effective_from::text,
          effective_until::text, drafted_by_employee_id, approved_by_employee_id,
          approved_at::text, published_by_employee_id, published_at::text,
          publication_mode, reason
        FROM mbox.loyalty_policy_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid
        ORDER BY policy_code, version DESC, id DESC
      `, [transaction.scope.tenantId, transaction.scope.storeId])
      return result.rows.map((row) => ({
        id: row.id,
        policyCode: row.policy_code,
        version: row.version,
        status: row.status,
        cashRedemptionEnabled: row.cash_redemption_enabled,
        pointsRoundingScope: row.points_rounding_scope,
        pointsNumerator: row.points_numerator,
        pointsDenominatorMinor: row.points_denominator_minor,
        growthNumerator: row.growth_numerator,
        growthDenominatorMinor: row.growth_denominator_minor,
        roundingMode: row.rounding_mode,
        pointsValidityMonths: row.points_validity_months,
        effectiveFrom: row.effective_from,
        effectiveUntil: row.effective_until,
        draftedByEmployeeId: row.drafted_by_employee_id,
        approvedByEmployeeId: row.approved_by_employee_id,
        approvedAt: row.approved_at,
        publishedByEmployeeId: row.published_by_employee_id,
        publishedAt: row.published_at,
        publicationMode: row.publication_mode,
        reason: row.reason,
      }))
    }, { readOnly: true })
  }

  draftLoyaltyPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      policyCode: string
      cashRedemptionEnabled?: boolean
      pointsRoundingScope?: 'cumulative' | 'order'
      pointsNumerator: number
      pointsDenominatorMinor: number
      growthNumerator: number
      growthDenominatorMinor: number
      roundingMode: 'floor' | 'nearest'
      pointsValidityMonths: number
      reason: string
      idempotencyKey: string
    }>,
  ) {
    if ((input.pointsRoundingScope === 'order' && (input.pointsNumerator !== 1 || ![1000, 2000].includes(input.pointsDenominatorMinor) || input.roundingMode !== 'floor'))
      || (input.cashRedemptionEnabled && (input.pointsRoundingScope !== 'order' || input.policyCode !== 'BASE'))) {
      throw new CustomerExperienceRequestError('逐单积分须按每10元或20元积1分，向下取整。启用抵扣时请选择逐单取整的基础积分规则。', 'LOYALTY_POLICY_RULE_INVALID', 400)
    }
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.policy.manage').execute({
      scope: context.scope,
      operationScope: 'loyalty.policy.draft',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; policyCode: string; version: number; status: string }>(),
    }, async (transaction) => {
      await transaction.query(`
        SELECT id FROM mbox.stores
        WHERE tenant_id=$1::uuid AND id=$2::uuid
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId])
      const result = await transaction.query<{
        id: string
        policy_code: string
        version: number
        status: string
      }>(`
        WITH next_version AS (
          SELECT COALESCE(MAX(version), 0) + 1 AS version
          FROM mbox.loyalty_policy_versions
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND policy_code=$3
        )
        INSERT INTO mbox.loyalty_policy_versions (
          tenant_id, store_id, policy_code, version, status,
          points_numerator, points_denominator_minor,
          growth_numerator, growth_denominator_minor,
          rounding_mode, points_validity_months, drafted_by_employee_id, reason, points_rounding_scope, cash_redemption_enabled
        ) SELECT $1::uuid,$2::uuid,$3,version,'draft',$4,$5,$6,$7,$8,$9,$10::uuid,$11,$12,$13
        FROM next_version
        RETURNING id, policy_code, version, status
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, input.policyCode,
        input.pointsNumerator, input.pointsDenominatorMinor,
        input.growthNumerator, input.growthDenominatorMinor,
        input.roundingMode, input.pointsValidityMonths, context.employeeId, input.reason, input.pointsRoundingScope ?? 'cumulative', input.cashRedemptionEnabled ?? false,
      ])
      const row = result.rows[0]
      if (!row) throw new CustomerExperienceRequestError('会员规则草稿没有保存', 'LOYALTY_POLICY_DRAFT_FAILED', 409)
      const output = { id: row.id, policyCode: row.policy_code, version: row.version, status: row.status }
      return commandOutcome(
        output,
        staffActor(context),
        'loyalty.policy.drafted',
        'loyalty_policy_version',
        row.id,
        context.businessDate,
        { policyCode: row.policy_code, version: row.version, reason: input.reason },
      )
    })
  }

  approveLoyaltyPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ policyId: string; reason: string; idempotencyKey: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.policy.approve').execute({
      scope: context.scope,
      operationScope: 'loyalty.policy.approve',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; policyCode: string; version: number; status: string }>(),
    }, async (transaction) => {
      const updated = await transaction.query<{
        id: string; policy_code: string; version: number; status: string
      }>(`
        UPDATE mbox.loyalty_policy_versions
        SET status='approved',approved_by_employee_id=$4::uuid,
          approved_at=clock_timestamp(),reason=$5
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
          AND status='draft' AND drafted_by_employee_id<>$4::uuid
        RETURNING id,policy_code,version,status
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.policyId, context.employeeId, input.reason])
      const row = updated.rows[0]
      if (!row) throw new CustomerExperienceRequestError(
        '只有他人起草且尚未审批的会员规则可以审批', 'LOYALTY_POLICY_APPROVAL_DENIED', 409,
      )
      const output = { id: row.id, policyCode: row.policy_code, version: row.version, status: row.status }
      return commandOutcome(output, staffActor(context), 'loyalty.policy.approved',
        'loyalty_policy_version', row.id, context.businessDate,
        { policyCode: row.policy_code, version: row.version, reason: input.reason })
    })
  }

  publishLoyaltyPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      policyId: string
      effectiveFrom: string
      effectiveUntil: string | null
      reason: string
      idempotencyKey: string
    }>,
  ) {
    assertReleaseWindow(input.effectiveFrom, input.effectiveUntil)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.policy.publish').execute({
      scope: context.scope,
      operationScope: 'loyalty.policy.publish',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; policyCode: string; version: number; status: string }>(),
    }, async (transaction) => {
      const selected = await transaction.query<{
        id: string
        policy_code: string
        version: number
        drafted_by_employee_id: string
        approved_by_employee_id: string
        status: string
      }>(`
        SELECT id,policy_code,version,drafted_by_employee_id,approved_by_employee_id,status
        FROM mbox.loyalty_policy_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.policyId])
      const policy = selected.rows[0]
      if (!policy || policy.status !== 'approved') throw new CustomerExperienceRequestError(
        '只有已经独立审批的会员规则可以发布', 'LOYALTY_POLICY_NOT_APPROVED', 409,
      )
      if (policy.drafted_by_employee_id === context.employeeId
        || policy.approved_by_employee_id === context.employeeId) throw new CustomerExperienceRequestError(
        '规则起草人和审批人不能执行正式发布', 'LOYALTY_POLICY_PUBLISHER_NOT_INDEPENDENT', 409,
      )
      const previous = (await transaction.query<{ id: string; effective_from: string; effective_until: string | null }>(`
        SELECT id,effective_from::text,effective_until::text
        FROM mbox.loyalty_policy_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND policy_code=$3
          AND status='published' ORDER BY effective_from DESC,id DESC LIMIT 1 FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, policy.policy_code])).rows[0]
      assertAppendOnlyRelease(previous, input.effectiveFrom, '会员规则')
      await transaction.query('SET CONSTRAINTS mbox.loyalty_policy_versions_no_published_overlap_excl DEFERRED')
      const updated = await transaction.query<{
        id: string
        policy_code: string
        version: number
        status: string
      }>(`
        UPDATE mbox.loyalty_policy_versions
        SET status='published', effective_from=$4::timestamptz,
          effective_until=$5::timestamptz,published_by_employee_id=$6::uuid,
          published_at=clock_timestamp(),publication_mode='separated',reason=$7
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='approved'
        RETURNING id, policy_code, version, status
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, input.policyId,
        input.effectiveFrom, input.effectiveUntil, context.employeeId, input.reason,
      ])
      const row = updated.rows[0]
      if (!row) throw new CustomerExperienceRequestError('会员规则发布失败', 'LOYALTY_POLICY_PUBLISH_FAILED', 409)
      if (previous) await transaction.query(`
        UPDATE mbox.loyalty_policy_versions SET effective_until=$4::timestamptz
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='published'
      `, [transaction.scope.tenantId, transaction.scope.storeId, previous.id, input.effectiveFrom])
      const output = { id: row.id, policyCode: row.policy_code, version: row.version, status: row.status }
      return commandOutcome(
        output,
        staffActor(context),
        'loyalty.policy.published',
        'loyalty_policy_version',
        row.id,
        context.businessDate,
        { policyCode: row.policy_code, version: row.version, effectiveFrom: input.effectiveFrom, reason: input.reason },
      )
    })
  }

  listLoyaltyTierPolicies(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, async (transaction) => {
      const result = await transaction.query<{
        id: string; version: number; status: string; evaluation_window_months: number
        tier_period_months: number; downgrade_grace_days: number
        silver_upgrade_growth: number; silver_retain_growth: number
        gold_upgrade_growth: number; gold_retain_growth: number
        silver_points_multiplier_numerator: number; silver_points_multiplier_denominator: number
        gold_points_multiplier_numerator: number; gold_points_multiplier_denominator: number
        effective_from: string | null; effective_until: string | null
        drafted_by_employee_id: string; approved_by_employee_id: string | null
        approved_at: string | null; published_by_employee_id: string | null
        published_at: string | null; publication_mode: string; reason: string
      }>(`
        SELECT id,version,status,evaluation_window_months,tier_period_months,downgrade_grace_days,
          silver_upgrade_growth,silver_retain_growth,gold_upgrade_growth,gold_retain_growth,
          silver_points_multiplier_numerator,silver_points_multiplier_denominator,
          gold_points_multiplier_numerator,gold_points_multiplier_denominator,
          effective_from::text,effective_until::text,drafted_by_employee_id,
          approved_by_employee_id,approved_at::text,published_by_employee_id,
          published_at::text,publication_mode,reason
        FROM mbox.loyalty_tier_policy_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid
        ORDER BY version DESC,id DESC
      `, [transaction.scope.tenantId, transaction.scope.storeId])
      return result.rows.map((row) => ({
        id: row.id, version: row.version, status: row.status,
        evaluationWindowMonths: row.evaluation_window_months,
        tierPeriodMonths: row.tier_period_months,
        downgradeGraceDays: row.downgrade_grace_days,
        silverUpgradeGrowth: row.silver_upgrade_growth,
        silverRetainGrowth: row.silver_retain_growth,
        goldUpgradeGrowth: row.gold_upgrade_growth,
        goldRetainGrowth: row.gold_retain_growth,
        silverPointsMultiplierNumerator: row.silver_points_multiplier_numerator,
        silverPointsMultiplierDenominator: row.silver_points_multiplier_denominator,
        goldPointsMultiplierNumerator: row.gold_points_multiplier_numerator,
        goldPointsMultiplierDenominator: row.gold_points_multiplier_denominator,
        effectiveFrom: row.effective_from, effectiveUntil: row.effective_until,
        draftedByEmployeeId: row.drafted_by_employee_id,
        approvedByEmployeeId: row.approved_by_employee_id,
        approvedAt: row.approved_at,
        publishedByEmployeeId: row.published_by_employee_id,
        publishedAt: row.published_at,
        publicationMode: row.publication_mode,
        reason: row.reason,
      }))
    }, { readOnly: true })
  }

  draftLoyaltyTierPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      evaluationWindowMonths: number; tierPeriodMonths: number; downgradeGraceDays: number
      silverUpgradeGrowth: number; silverRetainGrowth: number
      goldUpgradeGrowth: number; goldRetainGrowth: number
      silverPointsMultiplierNumerator: number; silverPointsMultiplierDenominator: number
      goldPointsMultiplierNumerator: number; goldPointsMultiplierDenominator: number
      reason: string; idempotencyKey: string
    }>,
  ) {
    assertTierPolicy(input)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.policy.manage').execute({
      scope: context.scope,
      operationScope: 'loyalty.tier-policy.draft',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; version: number; status: string }>(),
    }, async (transaction) => {
      await transaction.query(`SELECT id FROM mbox.stores WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, [
        transaction.scope.tenantId, transaction.scope.storeId,
      ])
      const inserted = await transaction.query<{ id: string; version: number; status: string }>(`
        WITH next_version AS (
          SELECT COALESCE(max(version),0)+1 AS version FROM mbox.loyalty_tier_policy_versions
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid
        )
        INSERT INTO mbox.loyalty_tier_policy_versions (
          tenant_id,store_id,version,status,evaluation_window_months,tier_period_months,
          downgrade_grace_days,silver_upgrade_growth,silver_retain_growth,
          gold_upgrade_growth,gold_retain_growth,
          silver_points_multiplier_numerator,silver_points_multiplier_denominator,
          gold_points_multiplier_numerator,gold_points_multiplier_denominator,
          drafted_by_employee_id,reason
        ) SELECT $1::uuid,$2::uuid,version,'draft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::uuid,$15
        FROM next_version RETURNING id,version,status
      `, [
        transaction.scope.tenantId, transaction.scope.storeId,
        input.evaluationWindowMonths, input.tierPeriodMonths, input.downgradeGraceDays,
        input.silverUpgradeGrowth, input.silverRetainGrowth,
        input.goldUpgradeGrowth, input.goldRetainGrowth,
        input.silverPointsMultiplierNumerator, input.silverPointsMultiplierDenominator,
        input.goldPointsMultiplierNumerator, input.goldPointsMultiplierDenominator,
        context.employeeId, input.reason,
      ])
      const row = requiredRow(inserted.rows[0], 'Loyalty tier policy draft')
      return commandOutcome(row, staffActor(context), 'loyalty.tier-policy.drafted',
        'loyalty_tier_policy_version', row.id, context.businessDate,
        { version: row.version, status: row.status, reason: input.reason })
    })
  }

  approveLoyaltyTierPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      policyId: string; impactPreviewAcknowledged: boolean; reason: string; idempotencyKey: string
    }>,
  ) {
    if (!input.impactPreviewAcknowledged) throw new CustomerExperienceRequestError(
      '审批等级规则前必须确认已复核历史会员分布与权益成本影响',
      'LOYALTY_TIER_IMPACT_NOT_ACKNOWLEDGED', 409,
    )
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.policy.approve').execute({
      scope: context.scope,
      operationScope: 'loyalty.tier-policy.approve',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; version: number; status: string }>(),
    }, async (transaction) => {
      const row = (await transaction.query<{ id: string; version: number; status: string }>(`
        UPDATE mbox.loyalty_tier_policy_versions
        SET status='approved',approved_by_employee_id=$4::uuid,
          approved_at=clock_timestamp(),reason=$5
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
          AND status='draft' AND drafted_by_employee_id<>$4::uuid
        RETURNING id,version,status
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.policyId, context.employeeId, input.reason])).rows[0]
      if (!row) throw new CustomerExperienceRequestError(
        '只有他人起草且尚未审批的等级规则可以审批', 'LOYALTY_TIER_POLICY_APPROVAL_DENIED', 409,
      )
      return commandOutcome(row, staffActor(context), 'loyalty.tier-policy.approved',
        'loyalty_tier_policy_version', row.id, context.businessDate,
        { version: row.version, impactPreviewAcknowledged: true, reason: input.reason })
    })
  }

  publishLoyaltyTierPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      policyId: string; effectiveFrom: string; effectiveUntil: string | null
      reason: string; idempotencyKey: string
    }>,
  ) {
    assertReleaseWindow(input.effectiveFrom, input.effectiveUntil)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.policy.publish').execute({
      scope: context.scope,
      operationScope: 'loyalty.tier-policy.publish',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; version: number; status: string }>(),
    }, async (transaction) => {
      const selected = await transaction.query<{
        id: string; version: number; status: string
        drafted_by_employee_id: string; approved_by_employee_id: string
      }>(`
        SELECT id,version,status,drafted_by_employee_id,approved_by_employee_id
        FROM mbox.loyalty_tier_policy_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.policyId])
      const policy = selected.rows[0]
      if (!policy || policy.status !== 'approved') throw new CustomerExperienceRequestError(
        '只有已经独立审批的等级规则可以发布', 'LOYALTY_TIER_POLICY_NOT_APPROVED', 409,
      )
      if (policy.drafted_by_employee_id === context.employeeId
        || policy.approved_by_employee_id === context.employeeId) throw new CustomerExperienceRequestError(
        '等级规则起草人和审批人不能执行正式发布',
        'LOYALTY_TIER_POLICY_PUBLISHER_NOT_INDEPENDENT', 409,
      )
      const previous = (await transaction.query<{ id: string; effective_from: string; effective_until: string | null }>(`
        SELECT id,effective_from::text,effective_until::text
        FROM mbox.loyalty_tier_policy_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND status='published'
        ORDER BY effective_from DESC,id DESC LIMIT 1 FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId])).rows[0]
      assertAppendOnlyRelease(previous, input.effectiveFrom, '会员等级规则')
      await transaction.query('SET CONSTRAINTS mbox.loyalty_tier_policy_versions_no_published_overlap_excl DEFERRED')
      const updated = await transaction.query<{ id: string; version: number; status: string }>(`
        UPDATE mbox.loyalty_tier_policy_versions
        SET status='published',effective_from=$4::timestamptz,effective_until=$5::timestamptz,
          published_by_employee_id=$6::uuid,published_at=clock_timestamp(),
          publication_mode='separated',reason=$7
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='approved'
        RETURNING id,version,status
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, input.policyId,
        input.effectiveFrom, input.effectiveUntil, context.employeeId, input.reason,
      ])
      const row = requiredRow(updated.rows[0], 'Loyalty tier policy publication')
      if (previous) await transaction.query(`
        UPDATE mbox.loyalty_tier_policy_versions SET effective_until=$4::timestamptz
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='published'
      `, [transaction.scope.tenantId, transaction.scope.storeId, previous.id, input.effectiveFrom])
      return commandOutcome(row, staffActor(context), 'loyalty.tier-policy.published',
        'loyalty_tier_policy_version', row.id, context.businessDate,
        { version: row.version, status: row.status, effectiveFrom: input.effectiveFrom, reason: input.reason })
    })
  }

  pendingRedemptions(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, async (transaction) => {
      const pending = await transaction.query<{
        public_id: string; member_no: string; item_name: string; points_used: number
        fulfillment_kind: string; status: string; expires_at: string; created_at: string
        failure_code: string | null; recovery_state: string
        recovery_requested_at: string | null; points_restored: number
      }>(`
        SELECT redemption.public_id,membership.member_no,item.name AS item_name,
          redemption.points_used,redemption.fulfillment_kind,redemption.status,
          redemption.expires_at::text,redemption.created_at::text,
          redemption.failure_code,redemption.recovery_state,
          redemption.recovery_requested_at::text,redemption.points_restored
        FROM mbox.member_redemptions redemption
        JOIN mbox.customer_memberships membership
          ON membership.tenant_id=redemption.tenant_id AND membership.store_id=redemption.store_id
         AND membership.id=redemption.membership_id
        JOIN mbox.redemption_catalog_items item
          ON item.tenant_id=redemption.tenant_id AND item.store_id=redemption.store_id
         AND item.id=redemption.catalog_item_id
        WHERE redemption.tenant_id=$1::uuid AND redemption.store_id=$2::uuid
          AND redemption.status='awaiting_fulfillment'
          AND EXISTS (
            SELECT 1 FROM mbox.employees employee
            WHERE employee.tenant_id=redemption.tenant_id AND employee.store_id=redemption.store_id
              AND employee.id=$3::uuid AND employee.status='active'
              AND (
                mbox.employee_has_effective_permission(
                  employee.tenant_id,employee.store_id,employee.id,'table.view_all'
                )
                OR (
                  redemption.table_session_id IS NOT NULL
                  AND EXISTS (
                    SELECT 1
                    FROM mbox.table_sessions session
                    JOIN mbox.table_assignments assignment
                      ON assignment.tenant_id=session.tenant_id AND assignment.store_id=session.store_id
                     AND assignment.table_id=session.table_id AND assignment.employee_id=employee.id
                     AND assignment.assignment_type IN ('primary','backup')
                     AND assignment.starts_at<=clock_timestamp()
                     AND (assignment.ends_at IS NULL OR assignment.ends_at>clock_timestamp())
                    WHERE session.tenant_id=redemption.tenant_id AND session.store_id=redemption.store_id
                      AND session.id=redemption.table_session_id AND session.status IN ('open','closing')
                  )
                )
              )
          )
        ORDER BY redemption.expires_at,redemption.id LIMIT 200
      `, [transaction.scope.tenantId, transaction.scope.storeId, context.employeeId])
      return pending.rows.map((row) => ({
        publicId: row.public_id, memberNo: row.member_no, itemName: row.item_name,
        pointsUsed: row.points_used, fulfillmentKind: row.fulfillment_kind,
        status: row.status, expiresAt: row.expires_at, createdAt: row.created_at,
        failureCode: row.failure_code, recoveryState: row.recovery_state,
        recoveryRequestedAt: row.recovery_requested_at, pointsRestored: row.points_restored,
      }))
    }, { readOnly: true })
  }

  redemptionConfiguration(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, async (transaction) => {
      const control = await transaction.query<{
          state: string; pilot_starts_at: string | null; pilot_ends_at: string | null
          reason: string; changed_by_employee_id: string; changed_at: string
        }>(`
          SELECT state,pilot_starts_at::text,pilot_ends_at::text,reason,
            changed_by_employee_id,changed_at::text
          FROM mbox.loyalty_redemption_controls
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid
        `, [transaction.scope.tenantId, transaction.scope.storeId])
      const versions = await transaction.query<{
          id: string; version: number; status: string; effective_from: string | null
          effective_until: string | null; drafted_by_employee_id: string
          approved_by_employee_id: string | null; approved_at: string | null
          published_by_employee_id: string | null; published_at: string | null
          publication_mode: string; reason: string; item_count: number
        }>(`
          SELECT version.id,version.version,version.status,version.effective_from::text,
            version.effective_until::text,version.drafted_by_employee_id,
            version.approved_by_employee_id,version.approved_at::text,
            version.published_by_employee_id,version.published_at::text,
            version.publication_mode,version.reason,count(item.id)::integer AS item_count
          FROM mbox.redemption_catalog_versions version
          LEFT JOIN mbox.redemption_catalog_items item
            ON item.tenant_id=version.tenant_id AND item.store_id=version.store_id
           AND item.catalog_version_id=version.id
          WHERE version.tenant_id=$1::uuid AND version.store_id=$2::uuid
          GROUP BY version.id ORDER BY version.version DESC,version.id DESC
        `, [transaction.scope.tenantId, transaction.scope.storeId])
      const items = await transaction.query<{
          catalog_id: string; catalog_version: number; catalog_status: string
          public_id: string; item_code: string; name: string; fulfillment_kind: string
          product_id: string | null; product_name: string | null
          benefit_definition_id: string | null; activity_id: string | null; points_required: number
          cost_amount_minor: string | number; currency: string
          total_inventory: number | null; daily_inventory: number | null
          member_daily_limit: number; member_rolling_30_day_limit: number
          member_lifetime_limit: number | null
          minimum_tier: string; available_from: string; available_until: string | null
          requires_table_session: boolean; requires_employee_fulfillment: boolean
          cancellation_allowed_before_fulfillment: boolean; restore_expired_points_days: number
          fulfillment_timeout_minutes: number; status: string; display_snapshot: unknown
        }>(`
          SELECT version.id AS catalog_id,version.version AS catalog_version,
            version.status AS catalog_status,item.public_id,item.item_code,item.name,
            item.fulfillment_kind,item.product_id,product.name AS product_name,
            item.benefit_definition_id,item.activity_id,
            item.points_required,item.cost_amount_minor,item.currency,
            item.total_inventory,item.daily_inventory,item.member_daily_limit,
            item.member_rolling_30_day_limit,item.member_lifetime_limit,item.minimum_tier,
            item.requires_table_session,item.requires_employee_fulfillment,
            item.cancellation_allowed_before_fulfillment,item.restore_expired_points_days,
            item.fulfillment_timeout_minutes,item.available_from::text,item.available_until::text,
            item.status,item.display_snapshot
          FROM mbox.redemption_catalog_items item
          JOIN mbox.redemption_catalog_versions version
            ON version.tenant_id=item.tenant_id AND version.store_id=item.store_id
           AND version.id=item.catalog_version_id
          LEFT JOIN mbox.products product
            ON product.tenant_id=item.tenant_id AND product.store_id=item.store_id
           AND product.id=item.product_id
          WHERE item.tenant_id=$1::uuid AND item.store_id=$2::uuid
          ORDER BY version.version DESC,item.points_required,item.name,item.id
          LIMIT 500
        `, [transaction.scope.tenantId, transaction.scope.storeId])
      return {
        control: control.rows[0] ? {
          state: control.rows[0].state,
          pilotStartsAt: control.rows[0].pilot_starts_at,
          pilotEndsAt: control.rows[0].pilot_ends_at,
          reason: control.rows[0].reason,
          changedByEmployeeId: control.rows[0].changed_by_employee_id,
          changedAt: control.rows[0].changed_at,
        } : { state: 'disabled', pilotStartsAt: null, pilotEndsAt: null, reason: '尚未配置' },
        versions: versions.rows.map((row) => ({
          id: row.id, version: row.version, status: row.status,
          effectiveFrom: row.effective_from, effectiveUntil: row.effective_until,
          draftedByEmployeeId: row.drafted_by_employee_id,
          approvedByEmployeeId: row.approved_by_employee_id,
          approvedAt: row.approved_at,
          publishedByEmployeeId: row.published_by_employee_id,
          publishedAt: row.published_at,
          publicationMode: row.publication_mode,
          reason: row.reason, itemCount: row.item_count,
        })),
        items: items.rows.map((row) => ({
          catalogId: row.catalog_id, catalogVersion: row.catalog_version,
          catalogStatus: row.catalog_status, publicId: row.public_id,
          itemCode: row.item_code, name: row.name, fulfillmentKind: row.fulfillment_kind,
          productId: row.product_id, productName: row.product_name,
          benefitDefinitionId: row.benefit_definition_id, activityId: row.activity_id,
          pointsRequired: row.points_required, costAmountMinor: Number(row.cost_amount_minor),
          currency: row.currency, totalInventory: row.total_inventory,
          dailyInventory: row.daily_inventory, memberDailyLimit: row.member_daily_limit,
          memberRolling30DayLimit: row.member_rolling_30_day_limit,
          memberLifetimeLimit: row.member_lifetime_limit,
          minimumTier: row.minimum_tier, availableFrom: row.available_from,
          availableUntil: row.available_until, status: row.status,
          requiresTableSession: row.requires_table_session,
          requiresEmployeeFulfillment: row.requires_employee_fulfillment,
          cancellationAllowedBeforeFulfillment: row.cancellation_allowed_before_fulfillment,
          restoreExpiredPointsDays: row.restore_expired_points_days,
          fulfillmentTimeoutMinutes: row.fulfillment_timeout_minutes,
          display: isObject(row.display_snapshot) ? row.display_snapshot : {},
        })),
      }
    }, { readOnly: true })
  }

  draftRedemptionCatalog(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      reason: string
      items: ReadonlyArray<Readonly<{
        publicId: string; itemCode: string; name: string
        fulfillmentKind: 'product' | 'benefit' | 'activity' | 'service'
        productId: string | null; benefitDefinitionId: string | null; activityId: string | null
        pointsRequired: number; costAmountMinor: number; currency: string
        totalInventory: number | null; dailyInventory: number | null
        memberDailyLimit: number; memberRolling30DayLimit: number; memberLifetimeLimit: number | null
        minimumTier: 'member' | 'silver' | 'gold'; requiresTableSession: boolean
        requiresEmployeeFulfillment: boolean; cancellationAllowedBeforeFulfillment: boolean
        restoreExpiredPointsDays: number; availableFrom: string; availableUntil: string | null
        fulfillmentTimeoutMinutes: number; display: JsonObject
      }>>
      idempotencyKey: string
    }>,
  ) {
    if (input.items.length < 1 || input.items.length > 200) throw new CustomerExperienceRequestError(
      '兑换目录必须包含1至200个兑换项', 'LOYALTY_REDEMPTION_CATALOG_INVALID', 409,
    )
    if (new Set(input.items.map((item) => item.itemCode)).size !== input.items.length
      || new Set(input.items.map((item) => item.publicId)).size !== input.items.length) {
      throw new CustomerExperienceRequestError('兑换项代码或公开编号重复', 'LOYALTY_REDEMPTION_CATALOG_DUPLICATE', 409)
    }
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.redemption.catalog.manage').execute({
      scope: context.scope,
      operationScope: 'loyalty.redemption.catalog.draft',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; version: number; status: string; itemCount: number }>(),
    }, async (transaction) => {
      await transaction.query(`SELECT id FROM mbox.stores WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE`, [
        transaction.scope.tenantId, transaction.scope.storeId,
      ])
      const version = requiredRow((await transaction.query<{ id: string; version: number; status: string }>(`
        WITH next_version AS (
          SELECT COALESCE(max(version),0)+1 AS version FROM mbox.redemption_catalog_versions
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid
        )
        INSERT INTO mbox.redemption_catalog_versions (
          tenant_id,store_id,version,status,drafted_by_employee_id,reason
        ) SELECT $1::uuid,$2::uuid,version,'draft',$3::uuid,$4 FROM next_version
        RETURNING id,version,status
      `, [transaction.scope.tenantId, transaction.scope.storeId, context.employeeId, input.reason])).rows[0], 'Redemption catalog draft')
      for (const item of input.items) {
        await transaction.query(`
          INSERT INTO mbox.redemption_catalog_items (
            tenant_id,store_id,catalog_version_id,public_id,item_code,name,fulfillment_kind,
            product_id,benefit_definition_id,activity_id,points_required,cost_amount_minor,currency,
            total_inventory,daily_inventory,member_daily_limit,member_rolling_30_day_limit,
            member_lifetime_limit,minimum_tier,requires_table_session,requires_employee_fulfillment,
            cancellation_allowed_before_fulfillment,restore_expired_points_days,available_from,
            available_until,fulfillment_timeout_minutes,status,display_snapshot
          ) VALUES (
            $1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8::uuid,$9::uuid,$10::uuid,$11,$12::bigint,$13,
            $14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::timestamptz,$25::timestamptz,$26,'active',$27::jsonb
          )
        `, [
          transaction.scope.tenantId, transaction.scope.storeId, version.id,
          item.publicId, item.itemCode, item.name, item.fulfillmentKind,
          item.productId, item.benefitDefinitionId, item.activityId,
          item.pointsRequired, item.costAmountMinor, item.currency,
          item.totalInventory, item.dailyInventory, item.memberDailyLimit,
          item.memberRolling30DayLimit, item.memberLifetimeLimit, item.minimumTier,
          item.requiresTableSession, item.requiresEmployeeFulfillment,
          item.cancellationAllowedBeforeFulfillment, item.restoreExpiredPointsDays,
          item.availableFrom, item.availableUntil, item.fulfillmentTimeoutMinutes,
          JSON.stringify(item.display),
        ])
      }
      const result = { ...version, itemCount: input.items.length }
      return commandOutcome(result, staffActor(context), 'loyalty.redemption.catalog.drafted',
        'redemption_catalog_version', version.id, context.businessDate,
        { version: version.version, itemCount: input.items.length, reason: input.reason })
    })
  }

  approveRedemptionCatalog(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      catalogId: string; costAndFulfillmentReviewed: boolean; reason: string; idempotencyKey: string
    }>,
  ) {
    if (!input.costAndFulfillmentReviewed) throw new CustomerExperienceRequestError(
      '审批前必须确认真实成本、库存与履约能力已经复核',
      'LOYALTY_REDEMPTION_REVIEW_REQUIRED', 409,
    )
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.redemption.catalog.approve').execute({
      scope: context.scope, operationScope: 'loyalty.redemption.catalog.approve',
      idempotencyKey: input.idempotencyKey, requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; version: number; status: string; itemCount: number }>(),
    }, async (transaction) => {
      const catalog = (await transaction.query<{
        id: string; version: number; status: string; drafted_by_employee_id: string
      }>(`
        SELECT id,version,status,drafted_by_employee_id FROM mbox.redemption_catalog_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.catalogId])).rows[0]
      if (!catalog || catalog.status!=='draft') throw new CustomerExperienceRequestError(
        '只有兑换目录草稿可以审批', 'LOYALTY_REDEMPTION_CATALOG_NOT_DRAFT', 409,
      )
      if (catalog.drafted_by_employee_id===context.employeeId) throw new CustomerExperienceRequestError(
        '兑换目录起草人不能审批自己的目录', 'LOYALTY_REDEMPTION_CATALOG_SELF_APPROVAL_DENIED', 409,
      )
      const validation = await validateRedemptionCatalog(transaction, input.catalogId)
      const row = requiredRow((await transaction.query<{ id: string; version: number; status: string }>(`
        UPDATE mbox.redemption_catalog_versions
        SET status='approved',approved_by_employee_id=$4::uuid,
          approved_at=clock_timestamp(),reason=$5
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='draft'
        RETURNING id,version,status
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.catalogId, context.employeeId, input.reason])).rows[0],
      'Redemption catalog approval')
      const result = { ...row, itemCount: validation.item_count }
      return commandOutcome(result, staffActor(context), 'loyalty.redemption.catalog.approved',
        'redemption_catalog_version', row.id, context.businessDate,
        { version: row.version, itemCount: validation.item_count,
          costAndFulfillmentReviewed: true, reason: input.reason })
    })
  }

  publishRedemptionCatalog(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      catalogId: string; effectiveFrom: string; effectiveUntil: string | null
      reason: string; idempotencyKey: string
    }>,
  ) {
    assertReleaseWindow(input.effectiveFrom, input.effectiveUntil)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.redemption.catalog.publish').execute({
      scope: context.scope, operationScope: 'loyalty.redemption.catalog.publish',
      idempotencyKey: input.idempotencyKey, requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id: string; version: number; status: string; itemCount: number }>(),
    }, async (transaction) => {
      const selected = await transaction.query<{
        id: string; version: number; status: string; drafted_by_employee_id: string
        approved_by_employee_id: string
      }>(`
        SELECT id,version,status,drafted_by_employee_id,approved_by_employee_id
        FROM mbox.redemption_catalog_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.catalogId])
      const catalog = selected.rows[0]
      if (!catalog || catalog.status !== 'approved') throw new CustomerExperienceRequestError(
        '只有已经独立审批的兑换目录可以发布', 'LOYALTY_REDEMPTION_CATALOG_NOT_APPROVED', 409,
      )
      if (catalog.drafted_by_employee_id===context.employeeId
        || catalog.approved_by_employee_id===context.employeeId) throw new CustomerExperienceRequestError(
        '兑换目录起草人和审批人不能执行正式发布',
        'LOYALTY_REDEMPTION_CATALOG_PUBLISHER_NOT_INDEPENDENT', 409,
      )
      const validation = await validateRedemptionCatalog(transaction, input.catalogId)
      const previous = (await transaction.query<{ id: string; effective_from: string; effective_until: string | null }>(`
        SELECT id,effective_from::text,effective_until::text FROM mbox.redemption_catalog_versions
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND status='published'
        ORDER BY effective_from DESC,id DESC LIMIT 1 FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId])).rows[0]
      assertAppendOnlyRelease(previous, input.effectiveFrom, '积分兑换目录')
      await transaction.query('SET CONSTRAINTS mbox.redemption_catalog_versions_no_published_overlap_excl DEFERRED')
      const row = requiredRow((await transaction.query<{ id: string; version: number; status: string }>(`
        UPDATE mbox.redemption_catalog_versions
        SET status='published',effective_from=$4::timestamptz,effective_until=$5::timestamptz,
          published_by_employee_id=$6::uuid,published_at=clock_timestamp(),
          publication_mode='separated',reason=$7
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='approved'
        RETURNING id,version,status
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, input.catalogId,
        input.effectiveFrom, input.effectiveUntil, context.employeeId, input.reason,
      ])).rows[0], 'Redemption catalog publication')
      if (previous) await transaction.query(`
        UPDATE mbox.redemption_catalog_versions SET effective_until=$4::timestamptz
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='published'
      `, [transaction.scope.tenantId, transaction.scope.storeId, previous.id, input.effectiveFrom])
      const result = { ...row, itemCount: validation.item_count }
      return commandOutcome(result, staffActor(context), 'loyalty.redemption.catalog.published',
        'redemption_catalog_version', row.id, context.businessDate,
        { version: row.version, itemCount: validation.item_count,
          effectiveFrom: input.effectiveFrom, reason: input.reason })
    })
  }

  setRedemptionControl(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      state: 'disabled' | 'pilot' | 'enabled' | 'paused'
      pilotStartsAt: string | null; pilotEndsAt: string | null
      reason: string; idempotencyKey: string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.redemption.control').execute({
      scope: context.scope, operationScope: 'loyalty.redemption.control',
      idempotencyKey: input.idempotencyKey, requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ state: string; pilotStartsAt: string | null; pilotEndsAt: string | null }>(),
    }, async (transaction) => {
      if (['pilot', 'enabled'].includes(input.state)) {
        const ready = await transaction.query<{ ready: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM mbox.redemption_catalog_versions version
            WHERE version.tenant_id=$1::uuid AND version.store_id=$2::uuid
              AND version.status='published' AND version.effective_from<=clock_timestamp()
              AND (version.effective_until IS NULL OR version.effective_until>clock_timestamp())
          ) AS ready
        `, [transaction.scope.tenantId, transaction.scope.storeId])
        if (ready.rows[0]?.ready !== true) throw new CustomerExperienceRequestError(
          '没有当前有效且完成双人复核的兑换目录，不能开放兑换', 'LOYALTY_REDEMPTION_CATALOG_NOT_READY', 409,
        )
      }
      await transaction.query(`
        INSERT INTO mbox.loyalty_redemption_controls (
          tenant_id,store_id,state,pilot_starts_at,pilot_ends_at,reason,changed_by_employee_id
        ) VALUES ($1::uuid,$2::uuid,$3,$4::timestamptz,$5::timestamptz,$6,$7::uuid)
        ON CONFLICT (tenant_id,store_id) DO UPDATE SET state=EXCLUDED.state,
          pilot_starts_at=EXCLUDED.pilot_starts_at,pilot_ends_at=EXCLUDED.pilot_ends_at,
          reason=EXCLUDED.reason,changed_by_employee_id=EXCLUDED.changed_by_employee_id,
          changed_at=clock_timestamp()
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, input.state,
        input.pilotStartsAt, input.pilotEndsAt, input.reason, context.employeeId,
      ])
      const result = { state: input.state, pilotStartsAt: input.pilotStartsAt, pilotEndsAt: input.pilotEndsAt }
      return commandOutcome(result, staffActor(context), 'loyalty.redemption.control.changed',
        'loyalty_redemption_control', transaction.scope.storeId, context.businessDate,
        { ...result, reason: input.reason })
    })
  }

  loyaltyReconciliation(context: StaffCustomerExperienceContext, pagination?:{offset:number;limit:number}) {
    if(pagination&&(!Number.isSafeInteger(pagination.offset)||pagination.offset<0||pagination.offset>1000000||pagination.limit!==101))throw new TypeError("Invalid supplement pagination")
    return this.transactions.run(context.scope, async (transaction) => {
      const result = await transaction.query<{
        order_public_id: string
        member_no: string
        eligible_amount_minor: string | number
        expected_points: number
        expected_growth: number
        existing_points: number
        existing_growth: number
        status: string
        review_refund_public_ids: string[]
      }>(`
        WITH RECURSIVE paid_orders AS (
          SELECT ordering.id, ordering.public_id, ordering.created_by_customer_id,
            ordering.loyalty_policy_version_id,
            ordering.loyalty_points_multiplier_numerator,
            ordering.loyalty_points_multiplier_denominator
          FROM mbox.orders ordering
          WHERE ordering.tenant_id=$1::uuid AND ordering.store_id=$2::uuid
            AND ordering.payment_status IN ('paid','partially_refunded','refunded')
            AND ordering.created_by_customer_id IS NOT NULL
            AND ordering.loyalty_policy_version_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM mbox.order_payment_facts payment
              WHERE payment.tenant_id=ordering.tenant_id AND payment.store_id=ordering.store_id
                AND payment.order_id=ordering.id AND payment.succeeded_at IS NOT NULL
                AND payment.status IN ('succeeded','partially_refunded','refunded')
            )
        ), ancestry AS (
          SELECT paid.id AS order_id, customer.id, customer.merged_into_customer_id
          FROM paid_orders paid
          JOIN mbox.customers customer
            ON customer.tenant_id=$1::uuid AND customer.store_id=$2::uuid
           AND customer.id=paid.created_by_customer_id
          UNION ALL
          SELECT child.order_id, parent.id, parent.merged_into_customer_id
          FROM ancestry child
          JOIN mbox.customers parent ON parent.tenant_id=$1::uuid AND parent.store_id=$2::uuid
            AND parent.id=child.merged_into_customer_id
        ), canonical AS (
          SELECT order_id,id FROM ancestry WHERE merged_into_customer_id IS NULL
        ), family AS (
          SELECT order_id,id FROM canonical
          UNION ALL
          SELECT parent.order_id, child.id
          FROM family parent
          JOIN mbox.customers child ON child.tenant_id=$1::uuid AND child.store_id=$2::uuid
            AND child.merged_into_customer_id=parent.id
        ), active_memberships AS (
          SELECT DISTINCT ON (family.order_id) family.order_id,
            membership.id AS membership_id, membership.member_no
          FROM family
          JOIN mbox.customer_memberships membership
            ON membership.tenant_id=$1::uuid AND membership.store_id=$2::uuid
           AND membership.customer_id=family.id AND membership.status='active'
          ORDER BY family.order_id, membership.joined_at, membership.id
        ), eligible AS (
          SELECT paid.id AS order_id,
            COALESCE(SUM(item.amount_minor) FILTER (WHERE item.loyalty_eligible),0)::bigint AS eligible_amount_minor
          FROM paid_orders paid
          LEFT JOIN mbox.loyalty_order_item_basis item
            ON item.tenant_id=$1::uuid AND item.store_id=$2::uuid AND item.order_id=paid.id
          GROUP BY paid.id
        ), base_rewards AS (
          SELECT paid.id, paid.public_id, membership.member_no,
            eligible.eligible_amount_minor,
            paid.loyalty_points_multiplier_numerator,
            paid.loyalty_points_multiplier_denominator,
            policy.rounding_mode, policy.points_rounding_scope,
            CASE policy.rounding_mode WHEN 'nearest'
              THEN ((eligible.eligible_amount_minor * policy.points_numerator
                + policy.points_denominator_minor / 2) / policy.points_denominator_minor)::bigint
              ELSE ((eligible.eligible_amount_minor * policy.points_numerator)
                / policy.points_denominator_minor)::bigint END AS base_points,
            CASE policy.rounding_mode WHEN 'nearest'
              THEN ((eligible.eligible_amount_minor * policy.growth_numerator
                + policy.growth_denominator_minor / 2) / policy.growth_denominator_minor)::integer
              ELSE ((eligible.eligible_amount_minor * policy.growth_numerator)
                / policy.growth_denominator_minor)::integer END AS expected_growth
          FROM paid_orders paid
          JOIN active_memberships membership ON membership.order_id=paid.id
          JOIN eligible ON eligible.order_id=paid.id
          JOIN mbox.loyalty_policy_versions policy
            ON policy.tenant_id=$1::uuid AND policy.store_id=$2::uuid
           AND policy.id=paid.loyalty_policy_version_id
        ), expected AS (
          SELECT base.*, CASE WHEN base.points_rounding_scope='order' THEN base.base_points::integer
            WHEN base.rounding_mode='nearest'
            THEN ((base.base_points * base.loyalty_points_multiplier_numerator
              + base.loyalty_points_multiplier_denominator / 2)
              / base.loyalty_points_multiplier_denominator)::integer
            ELSE ((base.base_points * base.loyalty_points_multiplier_numerator)
              / base.loyalty_points_multiplier_denominator)::integer END AS expected_points
          FROM base_rewards base
        )
        SELECT expected.public_id AS order_public_id, expected.member_no,
          expected.eligible_amount_minor, expected.expected_points, expected.expected_growth,
          ARRAY(SELECT refund.public_id FROM mbox.loyalty_unresolved_refund_reviews review
            JOIN mbox.refunds refund ON refund.tenant_id=review.tenant_id AND refund.store_id=review.store_id
              AND refund.id=review.refund_id
            WHERE review.tenant_id=$1::uuid AND review.store_id=$2::uuid AND review.order_id=expected.id
            ORDER BY review.created_at,review.refund_id) AS review_refund_public_ids,
          COALESCE(award.awarded_points,0) AS existing_points,
          COALESCE(award.awarded_growth,0) AS existing_growth,
          CASE WHEN EXISTS(SELECT 1 FROM mbox.loyalty_unresolved_refund_reviews review
            WHERE review.tenant_id=$1::uuid AND review.store_id=$2::uuid AND review.order_id=expected.id)
            THEN 'refund_review_required'
            WHEN award.id IS NULL THEN 'missing'
            WHEN award.calculation_model='exact_carry' THEN 'matched'
            WHEN award.awarded_points<>expected.expected_points
              OR award.awarded_growth<>expected.expected_growth
              THEN 'mismatch' ELSE 'matched' END AS status
        FROM expected
        LEFT JOIN mbox.loyalty_order_awards award
          ON award.tenant_id=$1::uuid AND award.store_id=$2::uuid AND award.order_id=expected.id
        ORDER BY CASE WHEN award.id IS NULL THEN 0 ELSE 1 END, expected.public_id
        LIMIT $3 OFFSET $4
      `, [transaction.scope.tenantId, transaction.scope.storeId,pagination?.limit??200,pagination?.offset??0])
      return result.rows.map((row) => ({
        orderPublicId: row.order_public_id,
        memberNo: row.member_no,
        eligibleAmountMinor: Number(row.eligible_amount_minor),
        expectedPoints: row.expected_points,
        expectedGrowth: row.expected_growth,
        existingPoints: row.existing_points,
        existingGrowth: row.existing_growth,
        status: row.status,
        reviewRefundPublicIds: row.review_refund_public_ids,
      }))
    }, { readOnly: true })
  }

  loyaltySupplementRequests(context: StaffCustomerExperienceContext, pagination?:{offset:number;limit:number}) {
    if(pagination&&(!Number.isSafeInteger(pagination.offset)||pagination.offset<0||pagination.offset>1000000||pagination.limit!==101))throw new TypeError("Invalid supplement pagination")
    return this.transactions.run(context.scope, async (transaction) => {
      const result = await transaction.query<{
        public_id: string
        order_public_id: string
        member_no: string
        requested_points: number
        requested_growth: number
        status: string
        reason: string
        requested_by_employee_id: string
        requested_by_name: string
        approved_by_name: string | null
        decision_reason: string | null
        created_at: string
      }>(`
        SELECT request.public_id, ordering.public_id AS order_public_id,
          membership.member_no, request.requested_points, request.requested_growth,
          request.status, request.reason, request.requested_by_employee_id,
          requester.display_name AS requested_by_name,
          approver.display_name AS approved_by_name, request.decision_reason,
          request.created_at::text
        FROM mbox.loyalty_supplement_requests request
        JOIN mbox.orders ordering
          ON ordering.tenant_id=request.tenant_id AND ordering.store_id=request.store_id
         AND ordering.id=request.order_id
        JOIN mbox.customer_memberships membership
          ON membership.tenant_id=request.tenant_id AND membership.store_id=request.store_id
         AND membership.id=request.membership_id
        JOIN mbox.employees requester
          ON requester.tenant_id=request.tenant_id AND requester.store_id=request.store_id
         AND requester.id=request.requested_by_employee_id
        LEFT JOIN mbox.employees approver
          ON approver.tenant_id=request.tenant_id AND approver.store_id=request.store_id
         AND approver.id=request.approved_by_employee_id
        WHERE request.tenant_id=$1::uuid AND request.store_id=$2::uuid
        ORDER BY CASE request.status WHEN 'requested' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
          request.created_at DESC, request.id DESC
        LIMIT $3 OFFSET $4
      `, [transaction.scope.tenantId, transaction.scope.storeId,pagination?.limit??200,pagination?.offset??0])
      return result.rows.map((row) => ({
        publicId: row.public_id,
        orderPublicId: row.order_public_id,
        memberNo: row.member_no,
        requestedPoints: row.requested_points,
        requestedGrowth: row.requested_growth,
        status: row.status,
        reason: row.reason,
        requestedByEmployeeId: row.requested_by_employee_id,
        requestedByName: row.requested_by_name,
        approvedByName: row.approved_by_name,
        decisionReason: row.decision_reason,
        createdAt: row.created_at,
      }))
    }, { readOnly: true })
  }

  requestLoyaltySupplement(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ orderPublicId: string; reason: string; idempotencyKey: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.accrual.request').execute({
      scope: context.scope,
      operationScope: 'loyalty.supplement.request',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ publicId: string; status: string; requestedPoints: number; requestedGrowth: number }>(),
    }, async (transaction) => {
      const pendingReview = await transaction.query(`
        SELECT 1 FROM mbox.loyalty_unresolved_refund_reviews review JOIN mbox.orders ordering
          ON ordering.tenant_id=review.tenant_id AND ordering.store_id=review.store_id AND ordering.id=review.order_id
        WHERE review.tenant_id=$1::uuid AND review.store_id=$2::uuid AND ordering.public_id=$3 LIMIT 1
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.orderPublicId])
      if (pendingReview.rowCount) throw new CustomerExperienceRequestError(
        '该订单退款分摊待核，请先核对原订单、收款与退款，不能直接补发', 'LOYALTY_REFUND_REVIEW_REQUIRED', 409,
      )
      const selected = await transaction.query<{
        order_id: string
        membership_id: string
        customer_id: string
        policy_version_id: string
        expected_points: number
        expected_growth: number
        existing_points: number
        existing_growth: number
      }>(`
        WITH RECURSIVE target AS (
          SELECT ordering.id AS order_id, ordering.created_by_customer_id AS customer_id,
            ordering.loyalty_policy_version_id AS policy_version_id,
            ordering.loyalty_points_multiplier_numerator AS multiplier_numerator,
            ordering.loyalty_points_multiplier_denominator AS multiplier_denominator
          FROM mbox.orders ordering
          WHERE ordering.tenant_id=$1::uuid AND ordering.store_id=$2::uuid
            AND ordering.public_id=$3
            AND ordering.payment_status IN ('paid','partially_refunded','refunded')
            AND ordering.created_by_customer_id IS NOT NULL
            AND ordering.loyalty_policy_version_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM mbox.order_payment_facts payment
              WHERE payment.tenant_id=ordering.tenant_id AND payment.store_id=ordering.store_id
                AND payment.order_id=ordering.id AND payment.succeeded_at IS NOT NULL
                AND payment.status IN ('succeeded','partially_refunded','refunded')
            )
        ), ancestry AS (
          SELECT customer.id, customer.merged_into_customer_id
          FROM target
          JOIN mbox.customers customer
            ON customer.tenant_id=$1::uuid AND customer.store_id=$2::uuid
           AND customer.id=target.customer_id
          UNION ALL
          SELECT parent.id, parent.merged_into_customer_id
          FROM mbox.customers parent JOIN ancestry child ON parent.id=child.merged_into_customer_id
          WHERE parent.tenant_id=$1::uuid AND parent.store_id=$2::uuid
        ), canonical AS (
          SELECT id FROM ancestry WHERE merged_into_customer_id IS NULL LIMIT 1
        ), family AS (
          SELECT id FROM canonical
          UNION ALL
          SELECT child.id FROM mbox.customers child JOIN family parent
            ON child.merged_into_customer_id=parent.id
          WHERE child.tenant_id=$1::uuid AND child.store_id=$2::uuid
        ), eligible AS (
          SELECT COALESCE(SUM(item.amount_minor) FILTER (WHERE item.loyalty_eligible),0)::bigint AS amount_minor
          FROM target
          LEFT JOIN mbox.loyalty_order_item_basis item
            ON item.tenant_id=$1::uuid AND item.store_id=$2::uuid AND item.order_id=target.order_id
          GROUP BY target.order_id
        ), calculated AS (
          SELECT target.order_id, target.customer_id, target.policy_version_id,
            target.multiplier_numerator, target.multiplier_denominator,
            membership.id AS membership_id, policy.rounding_mode, policy.points_rounding_scope,
            CASE policy.rounding_mode WHEN 'nearest'
              THEN ((eligible.amount_minor * policy.points_numerator + policy.points_denominator_minor / 2)
                / policy.points_denominator_minor)::bigint
              ELSE ((eligible.amount_minor * policy.points_numerator)
                / policy.points_denominator_minor)::bigint END AS base_points,
            CASE policy.rounding_mode WHEN 'nearest'
              THEN ((eligible.amount_minor * policy.growth_numerator + policy.growth_denominator_minor / 2)
                / policy.growth_denominator_minor)::integer
              ELSE ((eligible.amount_minor * policy.growth_numerator)
                / policy.growth_denominator_minor)::integer END AS expected_growth
          FROM target
          CROSS JOIN eligible
          JOIN mbox.loyalty_policy_versions policy
            ON policy.tenant_id=$1::uuid AND policy.store_id=$2::uuid AND policy.id=target.policy_version_id
          JOIN mbox.customer_memberships membership
            ON membership.tenant_id=$1::uuid AND membership.store_id=$2::uuid
           AND membership.customer_id IN (SELECT id FROM family) AND membership.status='active'
          ORDER BY membership.joined_at, membership.id LIMIT 1
        ), expected AS (
          SELECT calculated.*, CASE WHEN calculated.points_rounding_scope='order' THEN calculated.base_points::integer
            WHEN calculated.rounding_mode='nearest'
            THEN ((calculated.base_points * calculated.multiplier_numerator
              + calculated.multiplier_denominator / 2) / calculated.multiplier_denominator)::integer
            ELSE ((calculated.base_points * calculated.multiplier_numerator)
              / calculated.multiplier_denominator)::integer END AS expected_points
          FROM calculated
        )
        SELECT expected.order_id, expected.membership_id, expected.customer_id,
          expected.policy_version_id, expected.expected_points, expected.expected_growth,
          CASE WHEN award.calculation_model='exact_carry' THEN expected.expected_points
            ELSE COALESCE(award.awarded_points,0) END AS existing_points,
          CASE WHEN award.calculation_model='exact_carry' THEN expected.expected_growth
            ELSE COALESCE(award.awarded_growth,0) END AS existing_growth
        FROM expected
        LEFT JOIN mbox.loyalty_order_awards award
          ON award.tenant_id=$1::uuid AND award.store_id=$2::uuid
         AND award.order_id=expected.order_id
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.orderPublicId])
      const row = selected.rows[0]
      if (!row) throw new CustomerExperienceRequestError(
        '订单不存在、尚未权威付款或没有有效会员', 'LOYALTY_SUPPLEMENT_ORDER_INELIGIBLE', 409,
      )
      const requestedPoints = Math.max(0, row.expected_points - row.existing_points)
      const requestedGrowth = Math.max(0, row.expected_growth - row.existing_growth)
      if (requestedPoints === 0 && requestedGrowth === 0) throw new CustomerExperienceRequestError(
        '该订单积分与成长值已经完整入账', 'LOYALTY_SUPPLEMENT_NOT_REQUIRED', 409,
      )
      const publicId = `LSP-${randomUUID()}`
      const inserted = await transaction.query<{ id: string }>(`
        INSERT INTO mbox.loyalty_supplement_requests (
          tenant_id, store_id, public_id, membership_id, customer_id, order_id,
          policy_version_id, expected_points, existing_points, requested_points,
          expected_growth, existing_growth, requested_growth, reason, requested_by_employee_id
        ) VALUES (
          $1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6::uuid,$7::uuid,$8,$9,$10,$11,$12,$13,$14,$15::uuid
        ) RETURNING id
      `, [
        transaction.scope.tenantId, transaction.scope.storeId, publicId,
        row.membership_id, row.customer_id, row.order_id, row.policy_version_id,
        row.expected_points, row.existing_points, requestedPoints,
        row.expected_growth, row.existing_growth, requestedGrowth,
        input.reason, context.employeeId,
      ])
      const request = inserted.rows[0]
      if (!request) throw new Error('Loyalty supplement request was not inserted')
      const output = { publicId, status: 'requested', requestedPoints, requestedGrowth }
      return commandOutcome(output, staffActor(context), 'loyalty.supplement.requested',
        'loyalty_supplement_request', request.id, context.businessDate,
        { orderPublicId: input.orderPublicId, requestedPoints, requestedGrowth, reason: input.reason })
    })
  }

  decideLoyaltySupplement(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ publicId: string; decision: 'approve' | 'reject'; reason: string; idempotencyKey: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'loyalty.accrual.approve').execute({
      scope: context.scope,
      operationScope: `loyalty.supplement.${input.decision}`,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ publicId: string; status: string; pointsDelta: number; growthDelta: number }>(),
    }, async (transaction) => {
      const selected = await transaction.query<{
        id: string
        requested_by_employee_id: string
        status: string
      }>(`
        SELECT id, requested_by_employee_id, status
        FROM mbox.loyalty_supplement_requests
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND public_id=$3
        FOR UPDATE
      `, [transaction.scope.tenantId, transaction.scope.storeId, input.publicId])
      const request = selected.rows[0]
      if (!request || request.status !== 'requested') throw new CustomerExperienceRequestError(
        '补发申请不存在或已处理', 'LOYALTY_SUPPLEMENT_NOT_PENDING', 409,
      )
      if (request.requested_by_employee_id === context.employeeId) throw new CustomerExperienceRequestError(
        '补发申请人不能复核自己的申请', 'LOYALTY_SUPPLEMENT_SELF_APPROVAL_DENIED', 409,
      )
      if (input.decision === 'reject') {
        await transaction.query(`
          UPDATE mbox.loyalty_supplement_requests
          SET status='rejected', approved_by_employee_id=$4::uuid,
              decision_reason=$5, decided_at=clock_timestamp()
          WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='requested'
        `, [transaction.scope.tenantId, transaction.scope.storeId, request.id, context.employeeId, input.reason])
        const output = { publicId: input.publicId, status: 'rejected', pointsDelta: 0, growthDelta: 0 }
        return commandOutcome(output, staffActor(context), 'loyalty.supplement.rejected',
          'loyalty_supplement_request', request.id, context.businessDate, { reason: input.reason })
      }
      await transaction.query(`
        UPDATE mbox.loyalty_supplement_requests
        SET status='approved', approved_by_employee_id=$4::uuid,
            decision_reason=$5, decided_at=clock_timestamp()
        WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='requested'
      `, [transaction.scope.tenantId, transaction.scope.storeId, request.id, context.employeeId, input.reason])
      let applied
      try {
        applied = await new LoyaltyAccrualRepository(transaction).executeApprovedSupplement({
          requestId: request.id,
          occurredAt: new Date().toISOString(),
        })
      } catch (error) {
        if (error instanceof LoyaltyRefundReviewRequiredError) {
          throw new CustomerExperienceRequestError(
            '这笔订单存在退款积分待核记录，请先核对订单和退款归属',
            'LOYALTY_REFUND_REVIEW_REQUIRED',
            409,
          )
        }
        if (error instanceof LoyaltyPositiveAccrualPausedError) {
          throw new CustomerExperienceRequestError(
            '新积分和成长值发放已由最高管理人员暂停，本次补发未执行',
            'LOYALTY_POINTS_ACCRUAL_PAUSED',
            409,
          )
        }
        throw error
      }
      const output = {
        publicId: input.publicId,
        status: applied.status,
        pointsDelta: applied.pointsDelta,
        growthDelta: applied.growthDelta,
      }
      return commandOutcome(output, staffActor(context), `loyalty.supplement.${applied.status}`,
        'loyalty_supplement_request', request.id, context.businessDate,
        { reason: input.reason, pointsDelta: applied.pointsDelta, growthDelta: applied.growthDelta })
    })
  }

  tableTicketOffers(scope: Readonly<StoreScope>,recommendedOnly=false) {
    return this.transactions.run(scope,tx=>publicTableTickets(tx,recommendedOnly),{readOnly:true})
  }

  purchaseTableTickets(context:PublicCustomerExperienceContext,input:TablePurchaseInput,key:string,ready:boolean) {
    return this.commands.execute({scope:context.scope,operationScope:'community.table_ticket.purchase',
      idempotencyKey:key,requestFingerprint:fingerprint({customer:context.customerId,input}),
      resultCodec:objectCodec<Awaited<ReturnType<typeof buyTableTickets>>>(),retainReceipt:true,
    },async tx=>{
      if (!this.ticketContactProtection) throw new CustomerExperienceRequestError('会员联系方式服务暂不可用','TICKET_CONTACT_UNAVAILABLE',503)
      if (!ready || !this.activityPaymentProviderConfigured) throw new CustomerExperienceRequestError('微信支付尚未就绪','WECHAT_IDENTITY_REQUIRED',409)
      const result=await buyTableTickets(tx,context.customerId,input,deterministicProviderId('TT',context.scope.storeId,key),
        deterministicProviderId('AP',context.scope.storeId,key),key,this.ticketContactProtection)
      return commandOutcome(result,guestActor(context),'community.table_ticket.purchased','community_activity_registration',
        result.id,context.businessDate,{quantity:input.quantity,offerId:input.offerId,amountMinor:result.amountMinor})
    })
  }

  activities(context: PublicCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction, this.activityPaymentProviderConfigured).publicActivities(context.customerId)
    ), { readOnly: true })
  }

  activity(context: PublicCustomerExperienceContext, publicId: string) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction, this.activityPaymentProviderConfigured).publicActivity(context.customerId, publicId)
    ), { readOnly: true })
  }

  activitySharePreview(scope: Readonly<StoreScope>, publicId: string): Promise<PublicActivitySharePreview> {
    return this.transactions.run(scope, (transaction) => (
      new CustomerExperienceRepository(transaction).publicActivitySharePreview(publicId)
    ), { readOnly: true })
  }

  activityRegistrations(context: PublicCustomerExperienceContext, history?: RegistrationHistoryQuery) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction, this.activityPaymentProviderConfigured).publicActivityRegistrations(context.customerId, history)
    ), { readOnly: true })
  }

  updatePreferences(
    context: PublicCustomerExperienceContext,
    input: Readonly<{
      displayName?: string | null
      preferences: JsonObject
      idempotencyKey: string
    }>,
  ) {
    return this.customers.updateProfile({
      scope: context.scope,
      actor: guestActor(context),
      businessDate: context.businessDate,
      customerId: context.customerId,
      profile: {
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
        preferences: input.preferences,
        publicPreferenceKeys: Object.keys(input.preferences),
      },
      reason: '客户在小程序中更新服务偏好',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({
        customerId: context.customerId,
        displayName: input.displayName ?? null,
        preferences: input.preferences,
      }),
    })
  }

  activityAddonProducts(context:PublicCustomerExperienceContext,publicId:string){return this.transactions.run(context.scope,tx=>activityAddonProducts(tx,context.customerId,publicId),{readOnly:true})}
  editActivityParty(context:PublicCustomerExperienceContext,publicId:string,partySize:number,key:string){return this.transactions.run(context.scope,tx=>editActivityParty(tx,context.customerId,publicId,partySize,key))}

  resolveActivityParent(context: PublicCustomerExperienceContext, activityPublicId: string, code: string) {
    return this.transactions.run(context.scope, tx => resolveActivityParent(tx, activityPublicId, code), {readOnly: true})
  }

  activityServiceCode(context: PublicCustomerExperienceContext, publicId: string) {
    return this.transactions.run(context.scope, async tx => {
      const repository = new ActivityServiceRepository(tx), row = await repository.registration(publicId)
      const owner = await new CustomerRepository(tx).resolveCanonical(String(row.customer_id))
      const current = await new CustomerRepository(tx).resolveCanonical(context.customerId)
      if (owner.id !== current.id) throw new ActivityServiceError('只可查看本人的活动凭证', 'ACTIVITY_CREDENTIAL_FORBIDDEN', 403)
      const service = customerActivityServiceView(await repository.view(publicId))
      if (row.purchase_kind === 'single_dish' || row.status === 'refunded') return {service}
      const code = activityCredential(row.public_id, row.credential_token)
      return {code, qrDataUrl: await QRCode.toDataURL(code, {width: 480, margin: 2, errorCorrectionLevel: 'M'}), service}
    }, {readOnly: true,isolation:'repeatable-read'})
  }

  registerActivity(
    context: PublicCustomerExperienceContext,
    input: Readonly<ActivityPurchaseOptions & {
      activityPublicId: string
      activityPackagePublicId: string | null
      partySize: number
      protectedContact: ProtectedActivityRegistrationContact
      termsAcknowledged: boolean
      acknowledgedSafetyPolicyVersion: string
      acknowledgedRefundPolicyVersion: string
      paymentChoice: ActivityPaymentChoice
      paymentMethod: Extract<PaymentMethod, 'jsapi'>
      jsapiReady: boolean
      idempotencyKey: string
    }>,
  ) {
    const registrationPublicId = deterministicPublicId('activity-registration', context.scope.storeId, input.idempotencyKey)
    const paymentPublicId = deterministicProviderId('AP', context.scope.storeId, input.idempotencyKey)
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'community.activity.register',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({
        customerId: context.customerId,
        activityPublicId: input.activityPublicId,
        activityPackagePublicId: input.activityPackagePublicId,purchaseKind:input.purchaseKind,parentRegistrationPublicId:input.parentRegistrationPublicId,parentCredential:input.parentCredential,productId:input.productId,quantity:input.quantity,selections:input.selections,note:input.note,
        partySize: input.partySize,
        contactType: input.protectedContact.contactType,
        contactHash: input.protectedContact.contactHash,
        contactSource: input.protectedContact.source,
        termsAcknowledged: input.termsAcknowledged,
        acknowledgedSafetyPolicyVersion: input.acknowledgedSafetyPolicyVersion,
        acknowledgedRefundPolicyVersion: input.acknowledgedRefundPolicyVersion,
        paymentChoice: input.paymentChoice,
        paymentMethod: input.paymentMethod,
      }),
      resultCodec: objectCodec<{
        publicId: string
        status: string
        paymentRequired: boolean
        paymentChoice: ActivityPaymentChoice
        totalFeeAmountMinor: number
        amountDueMinor: number
        remainingAmountMinor: number
        paymentDueAt: string | null
        seatHoldExpiresAt: string | null
        currency: string
        paymentRuleText: string
        paymentPublicId: string | null
      }>(),
    }, async (transaction) => {
      const registered = await new CustomerExperienceRepository(
        transaction,
        this.activityPaymentProviderConfigured,
      ).registerActivity({
        activityPublicId: input.activityPublicId,
        activityPackagePublicId: input.activityPackagePublicId,purchaseKind:input.purchaseKind,parentRegistrationPublicId:input.parentRegistrationPublicId,parentCredential:input.parentCredential,productId:input.productId,quantity:input.quantity,selections:input.selections,note:input.note,
        customerId: context.customerId,
        partySize: input.partySize,
        protectedContact: input.protectedContact,
        termsAcknowledged: input.termsAcknowledged,
        acknowledgedSafetyPolicyVersion: input.acknowledgedSafetyPolicyVersion,
        acknowledgedRefundPolicyVersion: input.acknowledgedRefundPolicyVersion,
        paymentChoice: input.paymentChoice,
        paymentMethod: input.paymentMethod,
        jsapiReady: input.jsapiReady,
        paymentPublicId,
        publicId: registrationPublicId,
        idempotencyKey: input.idempotencyKey,
      })
      const { id, registrationCycle, ...result } = registered
      return commandOutcome(
        result,
        guestActor(context),
        'community.activity.registered',
        'community_activity_registration',
        id,
        context.businessDate,
        { activityPublicId: input.activityPublicId, status: result.status, partySize: input.partySize },
        registrationCycle,
        registrationCycle > 1 ? `community.activity.registered:${id}:${registrationCycle}` : undefined,
      )
    })
  }

  cancelActivity(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ registrationPublicId: string; reason: string; idempotencyKey: string }>,
  ) {
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'community.activity.registration.cancel',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({
        customerId: context.customerId,
        registrationPublicId: input.registrationPublicId,
        reason: input.reason,
      }),
      resultCodec: objectCodec<{ publicId: string; status: 'cancelled' }>(),
    }, async (transaction) => {
      const cancelled = await new CustomerExperienceRepository(transaction).cancelActivityRegistration({
        registrationPublicId: input.registrationPublicId,
        customerId: context.customerId,
        reason: input.reason,
      })
      const { id, registrationCycle, ...result } = cancelled
      return commandOutcome(
        result,
        guestActor(context),
        'community.activity.registration.cancelled',
        'community_activity_registration',
        id,
        context.businessDate,
        { reason: input.reason },
        registrationCycle,
        registrationCycle > 1 ? `community.activity.registration.cancelled:${id}:${registrationCycle}` : undefined,
      )
    })
  }

  productRestrictions(context: PublicCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).customerProductRestrictions(context.customerId)
    ), { readOnly: true })
  }

  withdrawProductRestriction(
    context: PublicCustomerExperienceContext,
    input: Readonly<{ publicId: string; reason: string; idempotencyKey: string }>,
  ) {
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.product-restriction.withdraw',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ customerId: context.customerId, ...input }),
      resultCodec: objectCodec<CustomerProductRestrictionView>(),
    }, async (transaction) => {
      const result = await new CustomerExperienceRepository(transaction)
        .withdrawCustomerProductRestriction({
          publicId: input.publicId,
          customerId: context.customerId,
          reason: input.reason,
        })
      return commandOutcome(
        result,
        guestActor(context),
        'customer.product-restriction.withdrawn',
        'customer_product_restriction',
        await experienceAggregateId(transaction, 'customer_product_restriction', result.publicId),
        context.businessDate,
        { productId: result.productId, restrictionType: result.restrictionType },
      )
    })
  }

  performancePhases(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).currentPerformancePhaseEvents()
    ), { readOnly: true })
  }

  productPerformancePhases(context: StaffCustomerExperienceContext, productId: string) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).productPerformancePhases(productId)
    ), { readOnly: true })
  }

  configureProductPerformancePhases(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      productId: string
      phaseCodes: readonly PerformancePhaseCode[]
      reason: string
      idempotencyKey: string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'recommendation.phase.configure').execute({
      scope: context.scope,
      operationScope: 'recommendation.product-performance-phases.configure',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ productId: string; phaseCodes: PerformancePhaseCode[] }>(),
    }, async (transaction) => {
      const result = await new CustomerExperienceRepository(transaction)
        .configureProductPerformancePhases({
          productId: input.productId,
          phaseCodes: input.phaseCodes,
          employeeId: context.employeeId,
          reason: input.reason,
        })
      return commandOutcome(
        result,
        staffActor(context),
        'recommendation.product-performance-phases.configured',
        'product',
        result.productId,
        context.businessDate,
        { phaseCodes: result.phaseCodes, reason: input.reason },
        1, `recommendation.product-performance-phases.configured:${fingerprint(input.idempotencyKey)}`,
      )
    })
  }

  startPerformancePhase(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      scheduleId: string
      phaseCode: PerformancePhaseCode
      reason: string
      idempotencyKey: string
    }>,
  ) {
    const publicId = deterministicPublicId(
      'performance-phase', context.scope.storeId, input.idempotencyKey,
    )
    return staffAuthorizedCommands(this.commands, context.employeeId, 'performance.phase.manage').execute({
      scope: context.scope,
      operationScope: 'performance.phase.start',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<PerformancePhaseEventView>(),
    }, async (transaction) => {
      const result = await new CustomerExperienceRepository(transaction).startPerformancePhase({
        publicId,
        scheduleId: input.scheduleId,
        phaseCode: input.phaseCode,
        employeeId: context.employeeId,
        reason: input.reason,
      })
      return commandOutcome(
        result,
        staffActor(context),
        'performance.phase.started',
        'schedule_performance_phase_event',
        await experienceAggregateId(transaction, 'schedule_performance_phase_event', result.publicId),
        context.businessDate,
        { scheduleId: result.scheduleId, phaseCode: result.phaseCode, reason: input.reason },
      )
    })
  }

  transitionPerformancePhase(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      publicId: string
      action: 'end' | 'cancel'
      reason: string
      idempotencyKey: string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'performance.phase.manage').execute({
      scope: context.scope,
      operationScope: `performance.phase.${input.action}`,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<PerformancePhaseEventView>(),
    }, async (transaction) => {
      const result = await new CustomerExperienceRepository(transaction).transitionPerformancePhase({
        publicId: input.publicId,
        action: input.action,
        employeeId: context.employeeId,
        reason: input.reason,
      })
      return commandOutcome(
        result,
        staffActor(context),
        `performance.phase.${input.action === 'end' ? 'ended' : 'cancelled'}`,
        'schedule_performance_phase_event',
        await experienceAggregateId(transaction, 'schedule_performance_phase_event', result.publicId),
        context.businessDate,
        { scheduleId: result.scheduleId, phaseCode: result.phaseCode, reason: input.reason },
      )
    })
  }

  recommend(
    context: TableExperienceContext & { scope: Readonly<StoreScope> },
    answers: RecommendationAnswer,
    idempotencyKey: string,
    recommendationIntent: RecommendationIntent = 'guided',
  ): Promise<CommandExecution<RecommendationResult>> {
    const publicId = deterministicPublicId('recommendation', context.scope.storeId, idempotencyKey)
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.experience.recommend',
      idempotencyKey,
      requestFingerprint: fingerprint({ context, answers, recommendationIntent }),
      resultCodec: objectCodec<RecommendationResult>(),
    }, async (transaction) => {
      await assertBoundGuestTableMutation(transaction,context)
      const result = await new CustomerExperienceRepository(transaction).createRecommendationSession({
        context,
        answers,
        publicId,
        recommendationIntent,
      })
      return commandOutcome(
        result,
        guestActor(context),
        'customer.experience.recommended',
        'recommendation_session',
        await experienceAggregateId(transaction, 'recommendation_session', publicId),
        context.businessDate,
        {
          answers: {
            partySize: answers.partySize,
            occasion: answers.occasion,
            alcoholPreference: answers.alcoholPreference,
            experienceLevel: answers.experienceLevel,
            serviceIntensity: answers.serviceIntensity,
          },
          recommendationIntent,
          recommendationCount: result.recommendations.length,
        },
      )
    })
  }

  recommendationInputConfiguration(context: TableExperienceContext & { scope: Readonly<StoreScope> }) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).recommendationInputConfiguration()
    ), { readOnly: true })
  }

  recordRecommendationBehavior(
    context: TableExperienceContext & { scope: Readonly<StoreScope> },
    input: Readonly<{
      recommendationPublicId: string
      eventType: 'exposed' | 'viewed' | 'selected' | 'ignored' | 'rejected'
      productId: string | null
      reasonCode: string | null
      evidence: JsonObject
      idempotencyKey: string
    }>,
  ) {
    const restrictionPublicId = deterministicPublicId(
      'product-restriction', context.scope.storeId, input.idempotencyKey,
    )
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.experience.recommendation.behavior.record',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ context, ...input }),
      resultCodec: objectCodec<{
        recorded: true
        restriction: CustomerProductRestrictionView | null
      }>(),
    }, async (transaction) => {
      await assertBoundGuestTableMutation(transaction,context)
      const result = await new CustomerExperienceRepository(transaction).recordRecommendationBehavior({
        recommendationPublicId: input.recommendationPublicId,
        restrictionPublicId,
        customerId: context.customerId,
        tableSessionId: context.tableSessionId,
        eventType: input.eventType,
        productId: input.productId,
        actorRef: context.actorRef,
        reasonCode: input.reasonCode,
        evidence: input.evidence,
      })
      return commandOutcome(
        result,
        guestActor(context),
        'customer.experience.recommendation.behavior.recorded',
        'recommendation_session',
        await experienceAggregateId(transaction, 'recommendation_session', input.recommendationPublicId),
        context.businessDate,
        { eventType: input.eventType, productId: input.productId },
      )
    })
  }

  createPlan(
    context: TableExperienceContext & { scope: Readonly<StoreScope> },
    input: Readonly<{
      recommendationPublicId: string
      selectedProductId: string
      promiseSummary: string
      idempotencyKey: string
    }>,
  ): Promise<CommandExecution<ExperiencePlanIntentView>> {
    const publicId = deterministicPublicId('experience-intent', context.scope.storeId, input.idempotencyKey)
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.experience.intent.select',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({
        context,
        recommendationPublicId: input.recommendationPublicId,
        selectedProductId: input.selectedProductId,
        promiseSummary: input.promiseSummary,
      }),
      resultCodec: objectCodec<ExperiencePlanIntentView>(),
    }, async (transaction) => {
      await assertBoundGuestTableMutation(transaction,context)
      const result = await new CustomerExperienceRepository(transaction).createExperiencePlan({
        context,
        recommendationPublicId: input.recommendationPublicId,
        selectedProductId: input.selectedProductId,
        publicId,
        promiseSummary: input.promiseSummary,
      })
      return commandOutcome(
        result,
        guestActor(context),
        'customer.experience.intent.selected',
        'recommendation_session',
        await experienceAggregateId(transaction, 'recommendation_session', input.recommendationPublicId),
        context.businessDate,
        {
          tableSessionId: context.tableSessionId,
          selectedProductId: input.selectedProductId,
          planCreated: false,
        },
      )
    })
  }

  plan(context: TableExperienceContext & { scope: Readonly<StoreScope> }): Promise<ExperiencePlanView | null> {
    return this.transactions.run(context.scope, async (transaction) => {
      await assertBoundGuestTableMutation(transaction,context)
      return new CustomerExperienceRepository(transaction).findPlanByTable(context.tableSessionId)
    })
  }

  prepareCheckoutUpgrade(
    context: TableExperienceContext & { scope: Readonly<StoreScope> },
    input: Readonly<{
      items: readonly CheckoutBasketLine[]
      occasion?: RecommendationAnswer['occasion']
      alcoholPreference?: RecommendationAnswer['alcoholPreference']
      idempotencyKey: string
    }>,
  ): Promise<CommandExecution<CheckoutUpgradeOfferView | null>> {
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.checkout.upgrade.prepare',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({
        tableSessionId: context.tableSessionId,
        customerId: context.customerId,
        items: input.items,
        occasion: input.occasion ?? null,
        alcoholPreference: input.alcoholPreference ?? null,
      }),
      resultCodec: nullableObjectCodec<CheckoutUpgradeOfferView>(),
    }, async (transaction) => {
      await assertBoundGuestTableMutation(transaction,context)
      const result = await new CustomerExperienceRepository(transaction).prepareCheckoutUpgrade(context, input)
      return commandOutcome(
        result,
        guestActor(context),
        'customer.checkout.upgrade.prepared',
        'checkout_upgrade_offer',
        result === null ? context.tableSessionId : await experienceAggregateId(transaction, 'checkout_upgrade_offer', result.publicId),
        context.businessDate,
        { available: result !== null, publicId: result?.publicId ?? null },
      )
    })
  }

  recordCheckoutUpgradeOfferEvent(
    context: TableExperienceContext & { scope: Readonly<StoreScope> },
    input: Readonly<{
      publicId: string
      eventType: 'viewed' | 'declined'
      reasonCode: 'kept_original' | 'not_needed' | null
      idempotencyKey: string
    }>,
  ) {
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.checkout.upgrade.event',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({
        tableSessionId: context.tableSessionId,
        customerId: context.customerId,
        publicId: input.publicId,
        eventType: input.eventType,
        reasonCode: input.reasonCode,
      }),
      resultCodec: objectCodec<{
        publicId: string
        status: 'offered' | 'selected' | 'cancelled'
        eventType: 'viewed' | 'declined'
      }>(),
    }, async (transaction) => {
      await assertBoundGuestTableMutation(transaction,context)
      const value = await new CustomerExperienceRepository(transaction)
        .recordCheckoutUpgradeOfferEvent(context, input)
      return commandOutcome(
        value,
        guestActor(context),
        `customer.checkout.upgrade.${input.eventType}`,
        'checkout_upgrade_offer',
        await experienceAggregateId(transaction, 'checkout_upgrade_offer', input.publicId),
        context.businessDate,
        { eventType: input.eventType, status: value.status, reasonCode: input.reasonCode },
      )
    })
  }

  dashboard(context: StaffCustomerExperienceContext): Promise<JsonObject> {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).staffDashboard()
    ), { readOnly: true })
  }

  recommendationPolicyConfiguration(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).recommendationPolicyConfiguration()
    ), { readOnly: true })
  }

  supportContact(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CustomerExperienceRepository(transaction).staffSupportContact()
    ), { readOnly: true })
  }

  setFeature(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      expectedRevision?: string
      featureCode: string
      rolloutState: 'disabled' | 'shadow' | 'pilot' | 'enabled'
      configuration: JsonObject
      reason: string
      idempotencyKey: string
    }>,
  ) {
    if (input.featureCode === 'checkout_upgrade'
      && (input.rolloutState === 'pilot' || input.rolloutState === 'enabled')) {
      throw new CustomerExperienceRequestError(
        '付款前升级的本地交易与产能保护已完成；正式开关仍需通过门店产能配置、真实支付、岗位和营业现场验收，当前继续关闭且不影响原购物车结账',
        'CHECKOUT_UPGRADE_CAPACITY_NOT_READY',
        503,
      )
    }
    let configuration = input.featureCode === 'customer.support.contact'
      ? (input.rolloutState === 'disabled' && Object.keys(input.configuration).length === 0
        ? {} : supportContactConfiguration(input.configuration))
      : input.configuration
    const displayPage=input.featureCode.startsWith('wechat.display.')
    if (displayPage) {
      if (!input.expectedRevision || !['enabled','disabled'].includes(input.rolloutState)) throw new CustomerExperienceRequestError('请先读取页面设置再保存')
      try { configuration=readPageDisplay(input.featureCode.slice('wechat.display.'.length),input.configuration) as JsonObject }
      catch(error) { throw new CustomerExperienceRequestError(error instanceof Error?error.message:'页面设置无效') }
    }
    return staffAuthorizedCommands(this.commands, context.employeeId, input.featureCode === 'recommendation.engine' ? 'recommendation.rule.publish' : 'customer.experience.feature.manage').execute({
      scope: context.scope,
      operationScope: 'customer.experience.feature.set',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ ...input, configuration }),
      resultCodec: objectCodec<{ featureCode: string; rolloutState: string }>(),
    }, async (transaction) => {
      if (displayPage) {
        await transaction.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [[transaction.scope.tenantId, transaction.scope.storeId, input.featureCode].join(':')])
        const current=await transaction.query<{revision:string}>(`SELECT extract(epoch FROM effective_from)::text AS revision
          FROM mbox.customer_experience_features WHERE tenant_id=$1 AND store_id=$2 AND feature_code=$3`,
          [transaction.scope.tenantId, transaction.scope.storeId, input.featureCode])
        if ((current.rows[0]?.revision??'0')!==input.expectedRevision) throw new CustomerExperienceRequestError('其他员工刚刚修改了本页，请重新读取后再保存','WECHAT_DISPLAY_CHANGED',409)
      }
      const result = await transaction.query<{ id: string; feature_code: string; rollout_state: string }>(`
        INSERT INTO mbox.customer_experience_features (
          tenant_id, store_id, feature_code, rollout_state, configuration,
          reason, approved_by_employee_id, effective_from
        ) VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb, $6, $7::uuid, clock_timestamp())
        ON CONFLICT (tenant_id, store_id, feature_code) DO UPDATE
        SET rollout_state = EXCLUDED.rollout_state,
          configuration = EXCLUDED.configuration,
          reason = EXCLUDED.reason,
          approved_by_employee_id = EXCLUDED.approved_by_employee_id,
          effective_from = clock_timestamp(), effective_until = NULL
        RETURNING id, feature_code, rollout_state
      `, [
        transaction.scope.tenantId,
        transaction.scope.storeId,
        input.featureCode,
        input.rolloutState,
        JSON.stringify(configuration),
        input.reason,
        context.employeeId,
      ])
      const row = requiredRow(result.rows[0], 'customer experience feature')
      const value = { featureCode: row.feature_code, rolloutState: row.rollout_state }
      return commandOutcome(
        value,
        staffActor(context),
        'customer.experience.feature.set',
        'customer_experience_feature',
        row.id,
        context.businessDate,
        { featureCode: input.featureCode, rolloutState: input.rolloutState, configuration: input.configuration, reason: input.reason },
        1, `customer.experience.feature.set:${createHash('sha256').update(input.idempotencyKey).digest('hex')}`, input.featureCode,
      )
    })
  }

  upsertCheckoutUpgradeRule(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      qualification?:unknown
      code: string
      name: string
      sourceProductId: string
      targetProductId: string
      minimumPartySize: number
      maximumPartySize: number
      occasionTags: string[]
      alcoholPreferenceTags: string[]
      promptTitle: string
      promptBody: string
      callToAction: string
      priority: number
      offerValidMinutes: number
      minimumGrossMarginBasisPoints: number
      status: 'draft' | 'paused' | 'retired'
      idempotencyKey: string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'checkout.upgrade.rule.draft').execute({
      scope: context.scope,
      operationScope: 'customer.checkout.upgrade.rule.upsert',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ code: string; status: string }>(),
    }, async (transaction) => {
      const products = await transaction.query<{
        source_id: string
        target_id: string
        source_amount_minor: string | number | null
        target_amount_minor: string | number | null
        target_cost_amount_minor: string | number
        target_kind: string
        target_guest_visible: boolean
      }>(`
        SELECT source.id AS source_id, target.id AS target_id,
          source_price.amount_minor AS source_amount_minor,
          target_price.amount_minor AS target_amount_minor,
          target.cost_amount_minor AS target_cost_amount_minor,
          target.product_kind AS target_kind,
          target.guest_visible AS target_guest_visible
        FROM mbox.products AS source
        JOIN mbox.products AS target
          ON target.tenant_id = source.tenant_id AND target.store_id = source.store_id
         AND target.id = $4::uuid
        LEFT JOIN LATERAL (
          SELECT amount_minor FROM mbox.product_prices
          WHERE tenant_id = source.tenant_id AND store_id = source.store_id
            AND product_id = source.id AND price_type = 'standard'
            AND valid_from <= clock_timestamp() AND (valid_until IS NULL OR valid_until > clock_timestamp())
          ORDER BY valid_from DESC, id DESC LIMIT 1
        ) AS source_price ON true
        LEFT JOIN LATERAL (
          SELECT amount_minor FROM mbox.product_prices
          WHERE tenant_id = target.tenant_id AND store_id = target.store_id
            AND product_id = target.id AND price_type = 'standard'
            AND valid_from <= clock_timestamp() AND (valid_until IS NULL OR valid_until > clock_timestamp())
          ORDER BY valid_from DESC, id DESC LIMIT 1
        ) AS target_price ON true
        WHERE source.tenant_id = $1::uuid AND source.store_id = $2::uuid
          AND source.id = $3::uuid AND source.status = 'active' AND target.status = 'active'
        FOR KEY SHARE OF source, target
      `, [
        transaction.scope.tenantId,
        transaction.scope.storeId,
        input.sourceProductId,
        input.targetProductId,
      ])
      const product = products.rows[0]
      if (!product) throw new CustomerExperienceRequestError('升级商品不存在或未启用', 'CHECKOUT_UPGRADE_PRODUCT_INVALID', 409)
      if (input.status!=='draft') throw new CustomerExperienceRequestError(
        '规则停用和回滚必须通过版本发布流程，不能覆盖现有版本',
        'CHECKOUT_UPGRADE_RULE_IMMUTABLE',409,
      )
      const value = await new CheckoutUpgradeManagementRepository(transaction).insertRuleDraft({
        code:input.code,name:input.name,sourceProductId:input.sourceProductId,
        targetProductId:input.targetProductId,minimumPartySize:input.minimumPartySize,
        maximumPartySize:input.maximumPartySize,occasionTags:input.occasionTags,
        alcoholPreferenceTags:input.alcoholPreferenceTags,promptTitle:input.promptTitle,
        promptBody:input.promptBody,callToAction:input.callToAction,priority:input.priority,
        offerValidMinutes:input.offerValidMinutes,
        minimumGrossMarginBasisPoints:input.minimumGrossMarginBasisPoints,
        employeeId:context.employeeId,
        ...(input.qualification!==undefined?{qualification:input.qualification}:{}),
      })
      return commandOutcome(
        value,
        staffActor(context),
        'customer.checkout.upgrade.rule.saved',
        'checkout_upgrade_rule',
        value.id,
        context.businessDate,
        {
          status: value.status,
          revision: value.revision,
          sourceProductId: input.sourceProductId,
          targetProductId: input.targetProductId,
        },
      )
    })
  }

  approveCheckoutUpgradeRule(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ code: string; reason: string; idempotencyKey: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'checkout.upgrade.rule.approve').execute({
      scope: context.scope,
      operationScope: 'customer.checkout.upgrade.rule.approve',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ id:string; code: string; status: string; revision: number }>(),
    }, async (transaction) => {
      const approved = await transaction.query<{ id:string; code: string; status: string; revision: number }>(`
        WITH candidate AS (
          SELECT rule.id
          FROM mbox.checkout_upgrade_rules AS rule
          JOIN mbox.products AS source
            ON source.tenant_id=rule.tenant_id AND source.store_id=rule.store_id
           AND source.id=rule.source_product_id AND source.status='active'
          JOIN mbox.products AS target
            ON target.tenant_id=rule.tenant_id AND target.store_id=rule.store_id
           AND target.id=rule.target_product_id AND target.status='active'
           AND target.guest_visible=true AND target.product_kind='bundle'
           AND 'guest_qr'=ANY(target.allowed_channels)
          JOIN LATERAL (
            SELECT amount_minor FROM mbox.product_prices
            WHERE tenant_id=source.tenant_id AND store_id=source.store_id
              AND product_id=source.id AND price_type='standard'
              AND valid_from<=clock_timestamp()
              AND (valid_until IS NULL OR valid_until>clock_timestamp())
            ORDER BY valid_from DESC,id DESC LIMIT 1
          ) AS source_price ON true
          JOIN LATERAL (
            SELECT amount_minor FROM mbox.product_prices
            WHERE tenant_id=target.tenant_id AND store_id=target.store_id
              AND product_id=target.id AND price_type='standard'
              AND valid_from<=clock_timestamp()
              AND (valid_until IS NULL OR valid_until>clock_timestamp())
            ORDER BY valid_from DESC,id DESC LIMIT 1
          ) AS target_price ON true
          WHERE rule.tenant_id=$1::uuid AND rule.store_id=$2::uuid
            AND rule.code=$3 AND rule.status='draft'
            AND rule.drafted_by_employee_id IS NOT NULL
            AND rule.drafted_by_employee_id<>$4::uuid
            AND target.cost_amount_minor IS NOT NULL
            AND target_price.amount_minor>source_price.amount_minor
            AND floor((target_price.amount_minor-target.cost_amount_minor)*10000.0/target_price.amount_minor)
              >= rule.minimum_gross_margin_basis_points
            AND EXISTS (
              SELECT 1 FROM mbox.product_bundle_components component
              WHERE component.tenant_id=rule.tenant_id AND component.store_id=rule.store_id
                AND component.bundle_product_id=rule.target_product_id
            )
            AND NOT EXISTS (
              SELECT 1
              FROM mbox.product_bundle_components component
              JOIN mbox.products component_product
                ON component_product.tenant_id=component.tenant_id
               AND component_product.store_id=component.store_id
               AND component_product.id=component.component_product_id
              WHERE component.tenant_id=rule.tenant_id AND component.store_id=rule.store_id
                AND component.bundle_product_id=rule.target_product_id
                AND (
                  component_product.status<>'active'
                  OR (
                    component_product.fulfillment_station IN ('bar','kitchen')
                    AND component_product.inventory_control_mode='tracked'
                    AND NOT EXISTS (
                      SELECT 1
                      FROM mbox.recipes recipe
                      JOIN mbox.recipe_items recipe_item
                        ON recipe_item.tenant_id=recipe.tenant_id
                       AND recipe_item.store_id=recipe.store_id
                       AND recipe_item.recipe_id=recipe.id
                      JOIN mbox.inventory_items inventory
                        ON inventory.tenant_id=recipe_item.tenant_id
                       AND inventory.store_id=recipe_item.store_id
                       AND inventory.id=recipe_item.inventory_item_id
                       AND inventory.status='active'
                      WHERE recipe.tenant_id=component.tenant_id
                        AND recipe.store_id=component.store_id
                        AND recipe.product_id=component.component_product_id
                        AND recipe.status='active'
                        AND recipe.effective_at<=clock_timestamp()
                    )
                  )
                )
            )
          ORDER BY rule.revision DESC,rule.id
          LIMIT 1
          FOR UPDATE OF rule, source, target
        )
        UPDATE mbox.checkout_upgrade_rules AS rule
        SET status='approved', approved_by_employee_id=$4::uuid,
          approved_at=clock_timestamp(), approval_reason=$5, updated_at=clock_timestamp()
        FROM candidate
        WHERE rule.tenant_id=$1::uuid AND rule.store_id=$2::uuid
          AND rule.id=candidate.id
        RETURNING rule.id, rule.code, rule.status, rule.revision
      `, [
        transaction.scope.tenantId,
        transaction.scope.storeId,
        input.code,
        context.employeeId,
        input.reason,
      ])
      const value = approved.rows[0]
      if (!value) {
        throw new CustomerExperienceRequestError(
          '规则必须由另一名授权人员复核，且商品、价格、毛利、套餐组件和配方均须有效',
          'CHECKOUT_UPGRADE_RULE_NOT_READY',
          409,
        )
      }
      return commandOutcome(
        value,
        staffActor(context),
        'customer.checkout.upgrade.rule.approved',
        'checkout_upgrade_rule',
        value.id,
        context.businessDate,
        { revision: value.revision, reason: input.reason },
      )
    })
  }

  checkoutUpgradeRules(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CheckoutUpgradeManagementRepository(transaction).listRules()
    ), { readOnly:true })
  }

  checkoutUpgradeOutcomes(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CheckoutUpgradeManagementRepository(transaction).listOutcomes()
    ), { readOnly:true })
  }

  publishCheckoutUpgradeRule(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ ruleId:string; reason:string; idempotencyKey:string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'checkout.upgrade.rule.publish').execute({
      scope:context.scope,operationScope:'customer.checkout.upgrade.rule.publish',
      idempotencyKey:input.idempotencyKey,requestFingerprint:fingerprint(input),
      resultCodec:objectCodec<{ id:string; code:string; revision:number; status:string }>(),
    }, async (transaction) => {
      const value = await new CheckoutUpgradeManagementRepository(transaction)
        .publishRule(input.ruleId,context.employeeId,input.reason)
      return commandOutcome(value,staffActor(context),'customer.checkout.upgrade.rule.published',
        'checkout_upgrade_rule',value.id,context.businessDate,
        { code:value.code,revision:value.revision,status:value.status,reason:input.reason })
    })
  }

  rollbackCheckoutUpgradeRule(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ ruleId:string; reason:string; idempotencyKey:string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'checkout.upgrade.rule.publish').execute({
      scope:context.scope,operationScope:'customer.checkout.upgrade.rule.rollback-draft',
      idempotencyKey:input.idempotencyKey,requestFingerprint:fingerprint(input),
      resultCodec:objectCodec<{ id:string; code:string; revision:number; status:string }>(),
    }, async (transaction) => {
      const value = await new CheckoutUpgradeManagementRepository(transaction)
        .cloneRuleForRollback(input.ruleId,context.employeeId)
      return commandOutcome(value,staffActor(context),'customer.checkout.upgrade.rule.rollback-drafted',
        'checkout_upgrade_rule',value.id,context.businessDate,
        { sourceRuleId:input.ruleId,code:value.code,revision:value.revision,reason:input.reason })
    })
  }

  fulfillmentCapacityPolicies(context: StaffCustomerExperienceContext) {
    return this.transactions.run(context.scope, (transaction) => (
      new CheckoutUpgradeManagementRepository(transaction).listCapacityPolicies()
    ), { readOnly:true })
  }

  draftFulfillmentCapacity(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      stationCode:'bar'|'kitchen'|'cashier'
      reason:string
      windows:Array<{ startsAt:string; endsAt:string; capacityLimitUnits:number }>
      idempotencyKey:string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'fulfillment.capacity.draft').execute({
      scope:context.scope,operationScope:'fulfillment.capacity.draft',
      idempotencyKey:input.idempotencyKey,requestFingerprint:fingerprint(input),
      resultCodec:objectCodec<{ id:string; stationCode:string; policyVersion:number; status:string }>(),
    }, async (transaction) => {
      const value = await new CheckoutUpgradeManagementRepository(transaction).draftCapacity({
        stationCode:input.stationCode,reason:input.reason,windows:input.windows,
        employeeId:context.employeeId,
      })
      return commandOutcome(value,staffActor(context),'fulfillment.capacity.drafted',
        'fulfillment_capacity_policy',value.id,context.businessDate,
        { stationCode:value.stationCode,policyVersion:value.policyVersion,windowCount:value.windows.length,reason:input.reason })
    })
  }

  transitionFulfillmentCapacity(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      policyId:string
      action:'approve'|'publish'
      reason:string
      idempotencyKey:string
    }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, `fulfillment.capacity.${input.action}`).execute({
      scope:context.scope,operationScope:`fulfillment.capacity.${input.action}`,
      idempotencyKey:input.idempotencyKey,requestFingerprint:fingerprint(input),
      resultCodec:objectCodec<{ id:string; stationCode:string; policyVersion:number; status:string }>(),
    }, async (transaction) => {
      const repository = new CheckoutUpgradeManagementRepository(transaction)
      const value = input.action==='approve'
        ? await repository.approveCapacity(input.policyId,context.employeeId)
        : await repository.publishCapacity(input.policyId,context.employeeId)
      return commandOutcome(value,staffActor(context),`fulfillment.capacity.${input.action}d`,
        'fulfillment_capacity_policy',value.id,context.businessDate,
        { stationCode:value.stationCode,policyVersion:value.policyVersion,status:value.status,reason:input.reason })
    })
  }

  createActivity(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      kind: string
      title: string
      summary: string
      coverUrl: string | null
      startsAt: string
      endsAt: string
      assemblyLocation: string
      capacity: number
      feeAmountMinor: number
      depositAmountMinor: number
      feeBasis: ActivityFeeBasis
      paymentMode: ActivityPaymentMode
      paymentDeadlineMinutes: number
      paymentRuleText: string
      refundPolicySnapshot: JsonObject
      pointsReward: number
      visibility: 'public' | 'member' | 'segment'
      audienceRule: JsonObject
      safetySnapshot: JsonObject
      salesCopy: JsonObject
      idempotencyKey: string
    }>,
  ) {
    validateActivityPaymentConfiguration(input)
    const audienceRule = normalizeActivityAudienceRule(input.visibility, input.audienceRule)
    const audienceMemberLevels = input.visibility === 'segment'
      ? audienceRule.memberLevels as string[]
      : []
    const publication = normalizeActivityPublicationFields(
      input.safetySnapshot,
      input.refundPolicySnapshot,
      input.salesCopy,
    )
    const publicId = deterministicPublicId('community-activity', context.scope.storeId, input.idempotencyKey)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'community.activity.manage').execute({
      scope: context.scope,
      operationScope: 'community.activity.create',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({ ...input, audienceRule }),
      resultCodec: objectCodec<{ publicId: string; status: 'draft' }>(),
    }, async (transaction) => {
      const result = await transaction.query<{ id: string; public_id: string; status: 'draft' }>(`
        INSERT INTO mbox.community_activities (
          tenant_id, store_id, public_id, activity_kind, title, summary,
          cover_url, starts_at, ends_at, assembly_location, capacity,
          fee_amount_minor, deposit_amount_minor, fee_basis, registration_payment_mode,
          payment_deadline_minutes, payment_rule_text, refund_policy_snapshot,
          points_reward, visibility, audience_member_levels,
          audience_lifecycle_stages, safety_snapshot, sales_copy,
          safety_policy_version, safety_acknowledgement_text, safety_requirements,
          refund_policy_version, refund_policy_summary, activity_details,
          included_items, participation_requirements, contact_instructions,
          member_benefit_text,
          status, created_by_employee_id
        ) VALUES (
          $1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::timestamptz,
          $9::timestamptz, $10, $11, $12::bigint, $13::bigint, $14, $15,
          $16, $17, $18::jsonb, $19, $20, $21::text[], '{}'::text[], $22::jsonb,
          $23::jsonb, $24, $25, $26::text[], $27, $28, $29,
          $30::text[], $31::text[], $32, $33,
          'draft', $34::uuid
        ) RETURNING id, public_id, status
      `, [
        transaction.scope.tenantId,
        transaction.scope.storeId,
        publicId,
        input.kind,
        input.title,
        input.summary,
        input.coverUrl,
        input.startsAt,
        input.endsAt,
        input.assemblyLocation,
        input.capacity,
        input.feeAmountMinor,
        input.depositAmountMinor,
        input.feeBasis,
        input.paymentMode,
        input.paymentDeadlineMinutes,
        input.paymentRuleText,
        JSON.stringify(input.refundPolicySnapshot),
        input.pointsReward,
        input.visibility,
        audienceMemberLevels,
        JSON.stringify(input.safetySnapshot),
        JSON.stringify(input.salesCopy),
        publication.safetyPolicyVersion,
        publication.safetyAcknowledgementText,
        publication.safetyRequirements,
        publication.refundPolicyVersion,
        publication.refundPolicySummary,
        publication.activityDetails,
        publication.includedItems,
        publication.participationRequirements,
        publication.contactInstructions,
        publication.memberBenefitText,
        context.employeeId,
      ])
      const value = requiredRow(result.rows[0], 'community activity')
      const output = { publicId: value.public_id, status: value.status }
      return commandOutcome(
        output,
        staffActor(context),
        'community.activity.created',
        'community_activity',
        value.id,
        context.businessDate,
        { title: input.title, status: 'draft' },
        1,
        undefined,
        publicId,
      )
    })
  }

  publishActivity(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ publicId: string; idempotencyKey: string; ticketOffer?: TableTicketOfferInput; draftBatch?:{drafts:TicketDraftSelection[];termsVersion:number}; expectedUpdatedAt?: string }>,
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, 'community.activity.publish').execute({
      scope: context.scope,
      operationScope: input.draftBatch?'community.table_ticket.review_batch':input.ticketOffer ? 'community.table_ticket.review_publish' : 'community.activity.publish',
      retainReceipt: !!(input.ticketOffer || input.draftBatch),
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input.ticketOffer || input.draftBatch ? {...input,actor:context.employeeId} : input),
      resultCodec: objectCodec<{ publicId: string; status: 'published' }>(),
    }, async (transaction) => {
      if (input.ticketOffer || input.draftBatch) {
        const {rows:[event]}=await transaction.query<{status:string;own:boolean;current:boolean;upcoming:boolean}>(`
          SELECT status, created_by_employee_id=$4::uuid AS own, updated_at=$5::timestamptz AS current,
            starts_at>clock_timestamp() AS upcoming
          FROM mbox.community_activities
          WHERE tenant_id=$1 AND store_id=$2 AND public_id=$3 FOR UPDATE
        `,[transaction.scope.tenantId,transaction.scope.storeId,input.publicId,context.employeeId,input.expectedUpdatedAt])
        if(event?.current && event.status==='published' && input.draftBatch){
          const saved=await publishTicketDrafts(transaction,input.publicId,context.employeeId,input.draftBatch.drafts,input.draftBatch.termsVersion)
          return {result:{publicId:input.publicId,status:'published' as const},auditEvents:saved.map(offer=>({
            actor:staffActor(context),action:'community.table_ticket.offer_saved',objectType:'table_ticket_offer',objectId:offer.id,
            businessDate:context.businessDate,afterData:{version:offer.version}
          })),outboxMessages:[]}
        }
        if (!event || event.status!=='draft' || !event.current) throw new CustomerExperienceRequestError(
          '场次资料已变化，请重新打开场次核对。','ACTIVITY_PUBLISH_DENIED',409)
        if (event.own) throw new CustomerExperienceRequestError(
          '场次由你创建，请由另一位有发布权限的员工复核。','ACTIVITY_PUBLISH_DENIED',409)
        if (!event.upcoming) throw new CustomerExperienceRequestError(
          '场次已经开始，不能首次发布。请核对演出时间。','ACTIVITY_PUBLISH_DENIED',409)
      }
      const result = await transaction.query<{ id: string; public_id: string; status: 'published' }>(`
        UPDATE mbox.community_activities
        SET status = 'published', approved_by_employee_id = $4::uuid,
          published_at = clock_timestamp()
        WHERE tenant_id = $1::uuid AND store_id = $2::uuid
          AND public_id = $3 AND status = 'draft'
          AND created_by_employee_id <> $4::uuid
          AND starts_at > clock_timestamp()
          AND safety_policy_version IS NOT NULL
          AND safety_acknowledgement_text IS NOT NULL
          AND cardinality(safety_requirements) > 0
          AND refund_policy_version IS NOT NULL
          AND refund_policy_summary IS NOT NULL
          AND activity_details IS NOT NULL
          AND contact_instructions IS NOT NULL
          AND (
            NOT package_selection_required
            OR EXISTS (
              SELECT 1 FROM mbox.community_activity_packages package
              WHERE package.tenant_id=community_activities.tenant_id
                AND package.store_id=community_activities.store_id
                AND package.activity_id=community_activities.id AND package.status='draft'
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM mbox.community_activity_packages package
            WHERE package.tenant_id=community_activities.tenant_id
              AND package.store_id=community_activities.store_id
              AND package.activity_id=community_activities.id
              AND (
                package.status<>'draft'
                OR package.capacity>community_activities.capacity
                OR package.available_from>=community_activities.ends_at
                OR package.available_until>community_activities.ends_at
                OR (package.available_from IS NOT NULL AND package.available_until IS NOT NULL
                  AND package.available_until<=package.available_from)
              )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM mbox.community_activity_packages package
            JOIN mbox.community_activity_package_components component
              ON component.tenant_id=package.tenant_id AND component.store_id=package.store_id
             AND component.activity_package_id=package.id
            JOIN mbox.inventory_items inventory_item
              ON inventory_item.tenant_id=component.tenant_id AND inventory_item.store_id=component.store_id
             AND inventory_item.id=component.inventory_item_id
            LEFT JOIN mbox.inventory_balances balance
              ON balance.tenant_id=component.tenant_id AND balance.store_id=component.store_id
             AND balance.inventory_item_id=component.inventory_item_id
            WHERE package.tenant_id=community_activities.tenant_id
              AND package.store_id=community_activities.store_id
              AND package.activity_id=community_activities.id
              AND (inventory_item.status<>'active'
                OR COALESCE(balance.on_hand_quantity,0)-COALESCE(balance.reserved_quantity,0)<component.quantity)
          )
          AND (
            (fee_amount_minor = 0 AND deposit_amount_minor = 0 AND registration_payment_mode = 'none')
            OR (
              $5::boolean
              AND EXISTS (
                SELECT 1 FROM mbox.store_commerce_policies policy
                WHERE policy.tenant_id=community_activities.tenant_id
                  AND policy.store_id=community_activities.store_id
                  AND policy.online_payment_enabled
              )
              AND EXISTS (
                SELECT 1 FROM mbox.customer_experience_features feature
                WHERE feature.tenant_id=community_activities.tenant_id
                  AND feature.store_id=community_activities.store_id
                  AND feature.feature_code='community.activity.payment'
                  AND feature.rollout_state IN ('pilot','enabled')
                  AND (feature.effective_from IS NULL OR feature.effective_from <= clock_timestamp())
                  AND (feature.effective_until IS NULL OR feature.effective_until > clock_timestamp())
              )
            )
          )
          AND (
            NOT EXISTS (
              SELECT 1 FROM mbox.community_activity_packages package
              WHERE package.tenant_id=community_activities.tenant_id
                AND package.store_id=community_activities.store_id
                AND package.activity_id=community_activities.id
                AND package.payment_mode<>'none'
            )
            OR (
              $5::boolean
              AND EXISTS (
                SELECT 1 FROM mbox.store_commerce_policies policy
                WHERE policy.tenant_id=community_activities.tenant_id
                  AND policy.store_id=community_activities.store_id
                  AND policy.online_payment_enabled
              )
              AND EXISTS (
                SELECT 1 FROM mbox.customer_experience_features feature
                WHERE feature.tenant_id=community_activities.tenant_id
                  AND feature.store_id=community_activities.store_id
                  AND feature.feature_code='community.activity.payment'
                  AND feature.rollout_state IN ('pilot','enabled')
                  AND (feature.effective_from IS NULL OR feature.effective_from <= clock_timestamp())
                  AND (feature.effective_until IS NULL OR feature.effective_until > clock_timestamp())
              )
            )
          )
        RETURNING id, public_id, status
      `, [
        transaction.scope.tenantId,
        transaction.scope.storeId,
        input.publicId,
        context.employeeId,
        this.activityPaymentProviderConfigured,
      ])
      const row = result.rows[0]
      if (!row) throw new CustomerExperienceRequestError(
        '活动必须由另一位授权人员审批，详情、退款和安全规则必须完整；收费活动需先完成权威活动支付接入',
        'ACTIVITY_PUBLISH_DENIED',
        409,
      )
      const output = { publicId: row.public_id, status: row.status }
      const outcome = commandOutcome(
        output,
        staffActor(context),
        'community.activity.published',
        'community_activity',
        row.id,
        context.businessDate,
        { approvedByEmployeeId: context.employeeId },
        1,
        undefined,
        input.publicId,
      )
      if(input.draftBatch){
        const saved=await publishTicketDrafts(transaction,input.publicId,context.employeeId,input.draftBatch.drafts,input.draftBatch.termsVersion)
        for(const offer of saved)outcome.auditEvents.push({actor:staffActor(context),action:'community.table_ticket.offer_saved',objectType:'table_ticket_offer',
          objectId:offer.id,businessDate:context.businessDate,afterData:{version:offer.version}})
      }
      if (input.ticketOffer) {
        const offer = await saveTicketOffer(transaction,input.publicId,context.employeeId,input.ticketOffer)
        outcome.auditEvents.push({actor:staffActor(context),action:'community.table_ticket.offer_saved',objectType:'table_ticket_offer',
          objectId:offer.id,businessDate:context.businessDate,afterData:{...input.ticketOffer,version:offer.version}})
      }
      return outcome
    })
  }

  adjustPoints(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      customerId: string
      pointsDelta: number
      reason: string
      sourceType: 'order' | 'activity' | 'benefit' | 'campaign' | 'service_recovery' | 'manual'
      sourceId: string
      idempotencyKey: string
    }>,
  ) {
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'loyalty.points.adjust',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ customerId: string; balance: number; delta: number }>(),
    }, async (transaction) => {
      let adjusted
      try {
        adjusted = await new LoyaltyAccrualRepository(transaction).adjustPoints({
          ...input,
          employeeId: context.employeeId,
          occurredAt: new Date().toISOString(),
        })
      } catch (error) {
        if (error instanceof LoyaltyPositiveAccrualPausedError) {
          throw new CustomerExperienceRequestError(
            '新积分发放已由最高管理人员暂停，本次正向调整未执行',
            'LOYALTY_POINTS_ACCRUAL_PAUSED',
            409,
          )
        }
        if (error instanceof RangeError) throw new CustomerExperienceRequestError(
          '积分余额不足', 'POINTS_BALANCE_INSUFFICIENT', 409,
        )
        if (error instanceof Error && error.message === 'Active loyalty account was not found') {
          throw new CustomerExperienceRequestError('客户尚未成为会员', 'MEMBERSHIP_REQUIRED', 409)
        }
        throw error
      }
      const output = { customerId: input.customerId, balance: adjusted.balance, delta: adjusted.delta }
      return commandOutcome(
        output,
        staffActor(context),
        'loyalty.points.adjusted',
        'loyalty_point_ledger',
        adjusted.ledgerEntryId,
        context.businessDate,
        { balance: adjusted.balance, delta: adjusted.delta, reason: input.reason },
      )
    })
  }

  createFollowup(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      customerId: string
      ownerEmployeeId: string
      sourceType: string
      sourceId: string | null
      priority: string
      action: string
      channel: string
      dueAt: string
      idempotencyKey: string
    }>,
  ) {
    const publicId = deterministicPublicId('customer-followup', context.scope.storeId, input.idempotencyKey)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'customer.relationship.manage').execute({
      scope: context.scope,
      operationScope: 'customer.followup.create',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ publicId: string; status: 'open' }>(),
    }, async (transaction) => {
      const result = await transaction.query<{ public_id: string; status: 'open' }>(`
        INSERT INTO mbox.customer_followup_tasks (
          tenant_id, store_id, public_id, customer_id, owner_employee_id,
          source_type, source_id, priority, recommended_action,
          recommended_channel, due_at, idempotency_key
        ) VALUES (
          $1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6, $7, $8,
          $9, $10, $11::timestamptz, $12
        ) RETURNING public_id, status
      `, [
        transaction.scope.tenantId,
        transaction.scope.storeId,
        publicId,
        input.customerId,
        input.ownerEmployeeId,
        input.sourceType,
        input.sourceId,
        input.priority,
        input.action,
        input.channel,
        input.dueAt,
        input.idempotencyKey,
      ])
      const row = requiredRow(result.rows[0], 'customer followup')
      const output = { publicId: row.public_id, status: row.status }
      return commandOutcome(
        output,
        staffActor(context),
        'customer.followup.created',
        'customer_followup_task',
        await experienceAggregateId(transaction, 'customer_followup_task', publicId),
        context.businessDate,
        { ownerEmployeeId: input.ownerEmployeeId, action: input.action },
      )
    })
  }

  parseObservation(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      nativeReceipt?:boolean
      tableSessionId: string
      rawContent: string
      inputKind: ObservationInputKind
      needsImmediateAction: boolean
      idempotencyKey: string
    }>,
  ): Promise<CommandExecution<ObservationDraftView>> {
    const publicId = deterministicPublicId('observation', context.scope.storeId, input.idempotencyKey)
    return reauthorizingCommands(this.commands).execute({
      scope: context.scope,
      operationScope: input.nativeReceipt ? 'customer.observation.parse.native' : 'customer.observation.parse',
      retainReceipt: input.nativeReceipt===true,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({...input,employeeId:context.employeeId}),
      resultCodec: objectCodec<ObservationDraftView>(),
    }, async (transaction) => {
      const access = await new StaffAccessRepository(transaction)
        .assertPermission(context.employeeId, 'observation.record')
      const result = await new CustomerExperienceObservationRepository(transaction).parse({
        ...input,
        publicId,
        employeeId: context.employeeId,
        allowAllTables: access.permissions.includes('observation.record.all'),
      })
      return commandOutcome(
        result,
        staffActor(context),
        'customer.observation.parsed',
        'observation_input',
        await experienceAggregateId(transaction, 'observation_input', publicId),
        context.businessDate,
        {
          tableSessionId: input.tableSessionId,
          inputKind: input.inputKind,
          needsImmediateAction: input.needsImmediateAction,
          candidateCount: result.candidates.length,
          parseConfidence: result.parseConfidence,
        },
      )
    }, async tx => {
      const access = await new StaffAccessRepository(tx).assertPermission(context.employeeId, 'observation.record')
      await new CustomerExperienceObservationRepository(tx).authorizeReceipt({
        tableSessionId: input.tableSessionId, employeeId: context.employeeId,
        allowAllTables: access.permissions.includes('observation.record.all'),
      })
    })
  }

  nativeObservationBoard(context:StaffCustomerExperienceContext,tableSessionId:string){
    return this.transactions.run(context.scope,async tx=>{
      const access=await new StaffAccessRepository(tx).assertPermission(context.employeeId,'observation.record')
      const repo=new CustomerExperienceObservationRepository(tx),allowAllTables=access.permissions.includes('observation.record.all')
      const items=await repo.recent({tableSessionId,employeeId:context.employeeId,allowAllTables,includeRaw:access.permissions.includes('observation.view.raw'),limit:5})
      const draft=await repo.latestOwnDraft(tableSessionId,context.employeeId,allowAllTables)
      return {tableSessionId,durable:true,history:{items,permissions:{canCorrect:access.permissions.includes('observation.correct'),canViewRaw:access.permissions.includes('observation.view.raw')}},draft}
    },{readOnly:true})
  }

  recentObservations(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ tableSessionId: string; limit: number }>,
  ): Promise<{
    items: ObservationHistoryView[]
    permissions: { canCorrect: boolean; canViewRaw: boolean }
  }> {
    return this.transactions.run(context.scope, async (transaction) => {
      const access = await new StaffAccessRepository(transaction)
        .assertPermission(context.employeeId, 'observation.record')
      const canCorrect = access.permissions.includes('observation.correct')
      const canViewRaw = access.permissions.includes('observation.view.raw')
      const items = await new CustomerExperienceObservationRepository(transaction).recent({
        tableSessionId: input.tableSessionId,
        employeeId: context.employeeId,
        allowAllTables: access.permissions.includes('observation.record.all'),
        includeRaw: canViewRaw,
        limit: input.limit,
      })
      return { items, permissions: { canCorrect, canViewRaw } }
    }, { readOnly: true })
  }

  confirmObservation(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ nativeReceipt?:boolean; publicId: string; events: readonly ObservationEventInput[]; idempotencyKey: string }>,
  ) {
    return reauthorizingCommands(this.commands).execute({
      scope: context.scope,
      operationScope: input.nativeReceipt ? 'customer.observation.confirm.native' : 'customer.observation.confirm',
      retainReceipt: input.nativeReceipt===true,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({...input,employeeId:context.employeeId}),
      resultCodec: objectCodec<{ publicId: string; status: 'confirmed'; events: JsonObject[]; serviceTaskId: string | null }>(),
    }, async (transaction) => {
      const access = await new StaffAccessRepository(transaction)
        .assertPermission(context.employeeId, 'observation.confirm')
      const result = await new CustomerExperienceObservationRepository(transaction).confirm({
        publicId: input.publicId,
        employeeId: context.employeeId,
        allowAllTables: access.permissions.includes('observation.record.all'),
        events: input.events,
      })
      return commandOutcome(
        result,
        staffActor(context),
        'customer.observation.confirmed',
        'observation_input',
        await experienceAggregateId(transaction, 'observation_input', input.publicId),
        context.businessDate,
        { eventCount: result.events.length, serviceTaskId: result.serviceTaskId },
      )
    }, async tx => {
      const access = await new StaffAccessRepository(tx).assertPermission(context.employeeId, 'observation.confirm')
      await new CustomerExperienceObservationRepository(tx).authorizeReceipt({
        publicId: input.publicId, employeeId: context.employeeId,
        allowAllTables: access.permissions.includes('observation.record.all'),
      })
    })
  }

  reviseObservation(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      nativeReceipt?:boolean
      publicId: string
      previousEventId: string
      reason: string
      replacement: ObservationEventInput
      idempotencyKey: string
    }>,
  ) {
    return reauthorizingCommands(this.commands).execute({
      scope: context.scope,
      operationScope: input.nativeReceipt ? 'customer.observation.revise.native' : 'customer.observation.revise',
      retainReceipt: input.nativeReceipt===true,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint({...input,employeeId:context.employeeId}),
      resultCodec: objectCodec<JsonObject>(),
    }, async (transaction) => {
      const access = await new StaffAccessRepository(transaction)
        .assertPermission(context.employeeId, 'observation.correct')
      const result = await new CustomerExperienceObservationRepository(transaction).revise({
        publicId: input.publicId,
        previousEventId: input.previousEventId,
        employeeId: context.employeeId,
        allowAllTables: access.permissions.includes('observation.record.all'),
        reason: input.reason,
        replacement: input.replacement,
      })
      return commandOutcome(
        result,
        staffActor(context),
        'customer.observation.revised',
        'observation_input',
        await experienceAggregateId(transaction, 'observation_input', input.publicId),
        context.businessDate,
        { previousEventId: input.previousEventId, reason: input.reason },
      )
    }, async tx => {
      const access = await new StaffAccessRepository(tx).assertPermission(context.employeeId, 'observation.correct')
      await new StaffAccessRepository(tx).assertPermission(context.employeeId, 'observation.view.raw')
      await new CustomerExperienceObservationRepository(tx).authorizeReceipt({
        publicId: input.publicId, employeeId: context.employeeId,
        allowAllTables: access.permissions.includes('observation.record.all'),
      })
    })
  }

  createRecommendationPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{
      code: string
      preferenceWeight: number
      sceneWeight: number
      marginWeight: number
      priorityWeight: number
      performanceWeight: number
      inventoryWeight: number
      capacityWeight: number
      minimumGrossMarginBasisPoints: number
      preferenceHalfLifeDays: number
      preferenceMaxAgeDays: number
      preferenceMinEffectiveScore: number
      preferenceMinConfidenceBasisPoints: number
      explanationTemplate: string
      displayConfiguration: JsonObject
      draftReason: string
      idempotencyKey: string
    }>,
  ) {
    const publicId = deterministicPublicId('recommendation-policy', context.scope.storeId, input.idempotencyKey)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'recommendation.rule.draft').execute({
      scope: context.scope,
      operationScope: 'customer.recommendation.policy.create',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ publicId: string; code: string; version: number; status: 'draft' }>(),
    }, async (transaction) => {
      const result = await new CustomerExperienceRepository(transaction).createRecommendationPolicy({
        ...input,
        publicId,
        employeeId: context.employeeId,
      })
      return commandOutcome(
        result,
        staffActor(context),
        'customer.recommendation.policy.created',
        'recommendation_policy_version',
        await experienceAggregateId(transaction, 'recommendation_policy_version', publicId),
        context.businessDate,
        { code: input.code, version: result.version },
      )
    })
  }

  cloneRecommendationPolicyDraft(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ sourcePublicId: string; draftReason: string; idempotencyKey: string }>,
  ) {
    const publicId = deterministicPublicId('recommendation-policy-clone', context.scope.storeId, input.idempotencyKey)
    return staffAuthorizedCommands(this.commands, context.employeeId, 'recommendation.rule.draft').execute({
      scope: context.scope,
      operationScope: 'customer.recommendation.policy.clone',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ publicId: string; code: string; version: number; status: 'draft' }>(),
    }, async (transaction) => {
      const result = await new CustomerExperienceRepository(transaction).cloneRecommendationPolicyDraft({
        sourcePublicId: input.sourcePublicId,
        publicId,
        employeeId: context.employeeId,
        draftReason: input.draftReason,
      })
      return commandOutcome(
        result,
        staffActor(context),
        'customer.recommendation.policy.cloned',
        'recommendation_policy_version',
        await experienceAggregateId(transaction, 'recommendation_policy_version', publicId),
        context.businessDate,
        { sourcePublicId: input.sourcePublicId, code: result.code, version: result.version },
      )
    })
  }

  approveRecommendationPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ publicId: string; reason: string; idempotencyKey: string }>,
  ) {
    return this.recommendationPolicyTransition(context, input, 'approve')
  }

  publishRecommendationPolicy(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ publicId: string; effectiveFrom: string; reason: string; idempotencyKey: string }>,
  ) {
    return this.recommendationPolicyTransition(context, input, 'publish')
  }

  private recommendationPolicyTransition(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ publicId: string; reason: string; effectiveFrom?: string; idempotencyKey: string }>,
    transition: 'approve' | 'publish',
  ) {
    return staffAuthorizedCommands(this.commands, context.employeeId, `recommendation.rule.${transition}`).execute({
      scope: context.scope,
      operationScope: `customer.recommendation.policy.${transition}`,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ publicId: string; status: 'approved' | 'published'; effectiveFrom?: string }>(),
    }, async (transaction) => {
      const repository = new CustomerExperienceRepository(transaction)
      if (transition === 'publish' && input.effectiveFrom === undefined) {
        throw new CustomerExperienceRequestError(
          '推荐规则发布必须提供生效时间', 'RECOMMENDATION_POLICY_EFFECTIVE_TIME_REQUIRED', 409,
        )
      }
      const result = transition === 'approve'
        ? await repository.approveRecommendationPolicy(input.publicId, context.employeeId, input.reason)
        : await repository.publishRecommendationPolicy({
          publicId: input.publicId,
          employeeId: context.employeeId,
          effectiveFrom: input.effectiveFrom as string,
          reason: input.reason,
        })
      return commandOutcome(
        result,
        staffActor(context),
        `customer.recommendation.policy.${transition}d`,
        'recommendation_policy_version',
        await experienceAggregateId(transaction, 'recommendation_policy_version', input.publicId),
        context.businessDate,
        { status: result.status, reason: input.reason, effectiveFrom: input.effectiveFrom ?? null },
      )
    })
  }

  completeCue(
    context: StaffCustomerExperienceContext,
    input: Readonly<{ cueId: string; note: string; idempotencyKey: string }>,
  ) {
    return this.commands.execute({
      scope: context.scope,
      operationScope: 'customer.experience.cue.complete',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint(input),
      resultCodec: objectCodec<{ cueId: string; status: 'completed' }>(),
    }, async (transaction) => {
      const lifecycle = new ExperiencePlanLifecycleRepository(transaction)
      const cue = await lifecycle.lockByCue(input.cueId)
      lifecycle.assertActionable(cue)
      const tasks = new ServiceTaskRepository(transaction)
      let task = cue.service_task_id === null ? null : await tasks.findById(cue.service_task_id)
      if (cue.service_task_id !== null && task?.status !== 'completed') {
        task = await tasks.complete({
          taskId: cue.service_task_id, actor: { type: 'employee', employeeId: context.employeeId },
          note: input.note, eventIdempotencyKey: `${input.idempotencyKey}:task`,
        })
      }
      await lifecycle.complete(cue, { employeeId: context.employeeId, note: input.note, task })
      const output = { cueId: cue.cue_id, status: 'completed' as const }
      return commandOutcome(
        output,
        staffActor(context),
        'customer.experience.cue.completed',
        'experience_plan_cue',
        cue.cue_id,
        context.businessDate,
        { note: input.note },
      )
    }, transaction => assertEmployeeEffectivePermission(transaction, context.employeeId, 'customer.experience.manage'))
  }
}

export async function resolveTableExperienceContext(
  transaction: ScopedTransaction,
  input: Readonly<{
    customerId: string
    tableSessionId: string
    businessDate: string
    actorRef: string
  }>,
): Promise<TableExperienceContext> {
  const result = await transaction.query<{ guest_count: number; guest_profile_snapshot: JsonObject }>(`
    SELECT session.guest_count, COALESCE(session.guest_profile_snapshot, '{}'::jsonb) AS guest_profile_snapshot
    FROM mbox.table_sessions AS session
    WHERE session.tenant_id = $1::uuid AND session.store_id = $2::uuid
      AND session.id = $3::uuid AND session.status = 'open'
      AND EXISTS (
        SELECT 1 FROM mbox.table_session_customer_participations participation
        WHERE participation.tenant_id=session.tenant_id AND participation.store_id=session.store_id
          AND participation.table_session_id=session.id AND participation.table_id=session.table_id
          AND participation.left_at IS NULL
          AND mbox.canonical_customer_id(
            participation.tenant_id,participation.store_id,participation.customer_id
          )=mbox.canonical_customer_id(session.tenant_id,session.store_id,$4::uuid)
      )
  `, [transaction.scope.tenantId, transaction.scope.storeId, input.tableSessionId,input.customerId])
  const row = result.rows[0]
  if (!row) throw new CustomerExperienceRequestError('当前客户不属于这桌，请重新扫码', 'TABLE_CUSTOMER_MISMATCH', 403)
  return {
    customerId: input.customerId,
    tableSessionId: input.tableSessionId,
    businessDate: input.businessDate,
    actorRef: input.actorRef,
    partySize: row.guest_count,
    recommendationScene: tableRecommendationScene(row.guest_profile_snapshot),
  }
}

function tableRecommendationScene(value: JsonObject): TableExperienceContext['recommendationScene'] {
  const scene = typeof value.recommendationScene === 'string' ? value.recommendationScene : ''
  return ['business', 'friends', 'date', 'birthday', 'music', 'relax', 'other'].includes(scene)
    ? scene as NonNullable<TableExperienceContext['recommendationScene']> : null
}

async function assertBoundGuestTableMutation(
  transaction: ScopedTransaction,
  context: Pick<TableExperienceContext,'tableSessionId'|'customerId'|'actorRef'>,
): Promise<void> {
  const session=await transaction.query<{ id:string }>(`
    SELECT id FROM mbox.table_sessions
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND id=$3::uuid AND status='open'
    FOR UPDATE
  `,[transaction.scope.tenantId,transaction.scope.storeId,context.tableSessionId])
  if (!session.rows[0]) throw new CustomerExperienceRequestError(
    '当前桌次位置已经变化，请重新扫描所在桌二维码','TABLE_CUSTOMER_MISMATCH',403,
  )
  if (!await lockBoundGuestTablePosition(transaction,context)) {
    throw new CustomerExperienceRequestError(
      '当前桌次位置已经变化，请重新扫描所在桌二维码','TABLE_CUSTOMER_MISMATCH',403,
    )
  }
}

const experienceAggregateTables = {
  member_redemption: 'member_redemptions',
  customer_product_restriction: 'customer_product_restrictions',
  schedule_performance_phase_event: 'schedule_performance_phase_events',
  recommendation_session: 'recommendation_sessions',
  checkout_upgrade_offer: 'checkout_upgrade_offers',
  customer_followup_task: 'customer_followup_tasks',
  observation_input: 'observation_inputs',
  recommendation_policy_version: 'recommendation_policy_versions',
} as const

async function experienceAggregateId(
  transaction: ScopedTransaction,
  kind: keyof typeof experienceAggregateTables,
  publicId: string,
): Promise<string> {
  // Public references remain in DTOs; outbox aggregates use the actual scoped row UUID.
  const row = await transaction.query<{ id: string }>(`
    SELECT id FROM mbox.${experienceAggregateTables[kind]}
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND public_id=$3
  `, [transaction.scope.tenantId, transaction.scope.storeId, publicId])
  return requiredRow(row.rows[0], kind).id
}

function commandOutcome<Result>(
  result: Result,
  actor: AuditActor,
  action: string,
  objectType: string,
  aggregateId: string,
  businessDate: string,
  afterData: JsonObject,
  aggregateVersion = 1,
  businessEventKey = `${action}:${aggregateId}`,
  auditObjectId = aggregateId,
) {
  return {
    result,
    auditEvents: [{ actor, action, objectType, objectId: auditObjectId, businessDate, afterData }],
    outboxMessages: [{
      businessEventKey,
      aggregateType: objectType,
      aggregateId,
      aggregateVersion,
      eventType: `${action}.v1`,
      payload: afterData,
    }],
  }
}

function guestActor(context: { actorRef: string }): AuditActor {
  return { type: 'guest', ref: context.actorRef }
}

function staffActor(context: { employeeId: string }): AuditActor {
  return { type: 'employee', employeeId: context.employeeId }
}

function mapRedemptionError(error: unknown): never {
  if (error instanceof LoyaltyRedemptionError) {
    throw new CustomerExperienceRequestError(error.message, error.code, error.statusCode)
  }
  throw error
}

function assertReleaseWindow(effectiveFrom: string, effectiveUntil: string | null): void {
  const startsAt = Date.parse(effectiveFrom)
  const endsAt = effectiveUntil === null ? null : Date.parse(effectiveUntil)
  if (!Number.isFinite(startsAt) || (endsAt !== null && (!Number.isFinite(endsAt) || endsAt <= startsAt))) {
    throw new CustomerExperienceRequestError('规则生效区间不正确', 'LOYALTY_POLICY_RELEASE_WINDOW_INVALID', 409)
  }
}

function assertAppendOnlyRelease(
  previous: Readonly<{ effective_from: string; effective_until: string | null }> | undefined,
  effectiveFrom: string,
  label: string,
): void {
  if (!previous) return
  const nextStartsAt = Date.parse(effectiveFrom)
  if (nextStartsAt <= Date.parse(previous.effective_from)) throw new CustomerExperienceRequestError(
    `${label}只能在最后一个已发布版本之后排期`, 'LOYALTY_POLICY_RELEASE_ORDER_INVALID', 409,
  )
  if (previous.effective_until !== null && Date.parse(previous.effective_until) < nextStartsAt) {
    throw new CustomerExperienceRequestError(
      `${label}发布会造成生效时间空档`, 'LOYALTY_POLICY_RELEASE_GAP', 409,
    )
  }
}

async function validateRedemptionCatalog(transaction: ScopedTransaction, catalogId: string) {
  const validation = requiredRow((await transaction.query<{ item_count: number; invalid_count: number }>(`
    SELECT count(item.id)::integer AS item_count,
      count(item.id) FILTER (WHERE
        (item.fulfillment_kind='product' AND NOT EXISTS (
          SELECT 1 FROM mbox.products product
          WHERE product.tenant_id=item.tenant_id AND product.store_id=item.store_id
            AND product.id=item.product_id AND product.status='active'
            AND product.cost_amount_minor=item.cost_amount_minor
        ))
        OR (item.fulfillment_kind='benefit' AND NOT EXISTS (
          SELECT 1 FROM mbox.loyalty_benefit_definitions definition
          WHERE definition.tenant_id=item.tenant_id AND definition.store_id=item.store_id
            AND definition.id=item.benefit_definition_id AND definition.status='active'
            AND definition.cost_amount_minor=item.cost_amount_minor
        ))
        OR (item.fulfillment_kind='activity' AND NOT EXISTS (
          SELECT 1 FROM mbox.community_activities activity
          WHERE activity.tenant_id=item.tenant_id AND activity.store_id=item.store_id
            AND activity.id=item.activity_id AND activity.status='published'
        ))
      )::integer AS invalid_count
    FROM mbox.redemption_catalog_items item
    WHERE item.tenant_id=$1::uuid AND item.store_id=$2::uuid AND item.catalog_version_id=$3::uuid
  `, [transaction.scope.tenantId, transaction.scope.storeId, catalogId])).rows[0], 'Redemption catalog validation')
  if (validation.item_count<1) throw new CustomerExperienceRequestError(
    '兑换目录至少需要一个兑换项', 'LOYALTY_REDEMPTION_CATALOG_EMPTY', 409,
  )
  if (validation.invalid_count>0) throw new CustomerExperienceRequestError(
    '兑换项商品、活动、权益定义或真实成本已变化，请建立新草稿复核',
    'LOYALTY_REDEMPTION_CATALOG_STALE', 409,
  )
  return validation
}

function assertTierPolicy(input: Readonly<{
  evaluationWindowMonths: number; tierPeriodMonths: number; downgradeGraceDays: number
  silverUpgradeGrowth: number; silverRetainGrowth: number
  goldUpgradeGrowth: number; goldRetainGrowth: number
  silverPointsMultiplierNumerator: number; silverPointsMultiplierDenominator: number
  goldPointsMultiplierNumerator: number; goldPointsMultiplierDenominator: number
}>): void {
  if (input.silverRetainGrowth > input.silverUpgradeGrowth
    || input.goldRetainGrowth > input.goldUpgradeGrowth
    || input.goldUpgradeGrowth <= input.silverUpgradeGrowth
    || input.goldRetainGrowth < input.silverRetainGrowth) {
    throw new CustomerExperienceRequestError('等级升级与保级门槛关系不正确', 'LOYALTY_TIER_POLICY_INVALID')
  }
  if (input.silverPointsMultiplierNumerator / input.silverPointsMultiplierDenominator < 1
    || input.goldPointsMultiplierNumerator / input.goldPointsMultiplierDenominator
      < input.silverPointsMultiplierNumerator / input.silverPointsMultiplierDenominator) {
    throw new CustomerExperienceRequestError('等级积分倍率必须从普通到银卡、金卡逐级不降低', 'LOYALTY_TIER_POLICY_INVALID')
  }
}

function objectCodec<Value>(): JsonCodec<Value> {
  return {
    encode: (value) => value as unknown as JsonObject,
    decode: (value) => {
      if (!isObject(value)) throw new TypeError('Stored customer experience result is invalid')
      return value as unknown as Value
    },
  }
}

function nullableObjectCodec<Value>(): JsonCodec<Value | null> {
  return {
    encode: (value) => value === null ? null : value as unknown as JsonObject,
    decode: (value) => {
      if (value === null) return null
      if (!isObject(value)) throw new TypeError('Stored customer experience result is invalid')
      return value as unknown as Value
    },
  }
}

function normalizeActivityPublicationFields(
  safety: JsonObject,
  refund: JsonObject,
  sales: JsonObject,
) {
  return {
    safetyPolicyVersion: requiredActivityText(safety.policyVersion, '安全规则版本', 1, 64),
    safetyAcknowledgementText: requiredActivityText(safety.acknowledgementText, '安全确认文案', 2, 1000),
    safetyRequirements: requiredActivityTextArray(safety.requirements, '安全参与要求', 1, 50),
    refundPolicyVersion: requiredActivityText(refund.policyVersion, '退款规则版本', 3, 64),
    refundPolicySummary: requiredActivityText(refund.summary, '退款规则说明', 2, 500),
    activityDetails: requiredActivityText(sales.details, '活动详情', 10, 4000),
    includedItems: requiredActivityTextArray(sales.includedItems, '包含内容', 0, 100),
    participationRequirements: requiredActivityTextArray(sales.participationRequirements, '参与条件', 0, 100),
    contactInstructions: requiredActivityText(sales.contactInstructions, '联系说明', 2, 1200),
    memberBenefitText: optionalActivityText(sales.memberBenefitText, '会员权益说明', 1000),
  }
}

function requiredActivityText(
  value: unknown,
  label: string,
  minimumLength: number,
  maximumLength: number,
): string {
  if (typeof value !== 'string') {
    throw new CustomerExperienceRequestError(`${label}必须填写`, 'ACTIVITY_PUBLICATION_FIELDS_INVALID')
  }
  const normalized = value.trim()
  if (normalized.length < minimumLength || normalized.length > maximumLength) {
    throw new CustomerExperienceRequestError(`${label}长度不符合要求`, 'ACTIVITY_PUBLICATION_FIELDS_INVALID')
  }
  return normalized
}

function optionalActivityText(value: unknown, label: string, maximumLength: number): string | null {
  if (value === undefined || value === null || value === '') return null
  return requiredActivityText(value, label, 1, maximumLength)
}

function requiredActivityTextArray(
  value: unknown,
  label: string,
  minimumItems: number,
  maximumItems: number,
): string[] {
  if (!Array.isArray(value) || value.length < minimumItems || value.length > maximumItems) {
    throw new CustomerExperienceRequestError(`${label}数量不符合要求`, 'ACTIVITY_PUBLICATION_FIELDS_INVALID')
  }
  const normalized = value.map((item) => requiredActivityText(item, label, 1, 500))
  return [...new Set(normalized)]
}

export function validateActivityPaymentConfiguration(input: Readonly<{
  feeAmountMinor: number
  depositAmountMinor: number
  paymentMode: ActivityPaymentMode
}>): void {
  if (input.depositAmountMinor > input.feeAmountMinor) {
    throw new CustomerExperienceRequestError('活动订金不能高于活动总费用', 'ACTIVITY_PAYMENT_CONFIGURATION_INVALID')
  }
  if (input.paymentMode === 'none' && input.depositAmountMinor !== 0) {
    throw new CustomerExperienceRequestError('无需预付的活动，订金必须为0', 'ACTIVITY_PAYMENT_CONFIGURATION_INVALID')
  }
  if ((input.paymentMode === 'deposit_optional' || input.paymentMode === 'deposit_required')
    && (input.depositAmountMinor <= 0 || input.feeAmountMinor <= 0)) {
    throw new CustomerExperienceRequestError('定金活动必须同时设置大于0的活动费用和订金', 'ACTIVITY_PAYMENT_CONFIGURATION_INVALID')
  }
  if (input.paymentMode === 'full_required' && (input.feeAmountMinor <= 0 || input.depositAmountMinor !== 0)) {
    throw new CustomerExperienceRequestError('全额预付活动必须设置活动费用，订金字段应为0', 'ACTIVITY_PAYMENT_CONFIGURATION_INVALID')
  }
}

// New activity promises follow the approved loyalty tier family. Historical
// black-segment activities remain readable, but no new draft may create or
// republish that unapproved tier contract.
const ACTIVITY_MEMBER_LEVELS = new Set(['member', 'silver', 'gold'])

export function normalizeActivityAudienceRule(
  visibility: 'public' | 'member' | 'segment',
  rule: JsonObject,
): JsonObject {
  if (Object.keys(rule).some((key) => key !== 'memberLevels')) {
    throw new CustomerExperienceRequestError('活动客群规则包含未支持字段', 'ACTIVITY_AUDIENCE_RULE_INVALID')
  }
  if (visibility !== 'segment') {
    if (Object.keys(rule).length > 0) {
      throw new CustomerExperienceRequestError('公开或全体会员活动不能附带分群条件', 'ACTIVITY_AUDIENCE_RULE_INVALID')
    }
    return {}
  }
  const source = rule.memberLevels
  if (!Array.isArray(source) || source.length === 0 || source.some((item) => (
    typeof item !== 'string' || !ACTIVITY_MEMBER_LEVELS.has(item)
  ))) {
    throw new CustomerExperienceRequestError('指定会员等级必须从已支持等级中选择', 'ACTIVITY_AUDIENCE_RULE_INVALID')
  }
  return { memberLevels: [...new Set(source)] }
}

async function assertStaffRedemptionTableAccess(
  transaction: ScopedTransaction,
  employeeId: string,
  publicId: string,
): Promise<void> {
  const selected = await transaction.query<{ table_session_id: string | null }>(`
    SELECT table_session_id
    FROM mbox.member_redemptions
    WHERE tenant_id=$1::uuid AND store_id=$2::uuid AND public_id=$3
    FOR SHARE
  `, [transaction.scope.tenantId, transaction.scope.storeId, publicId])
  const tableSessionId = selected.rows[0]?.table_session_id
  if (tableSessionId !== undefined && tableSessionId !== null) {
    await assertEmployeeTableSessionAccess(transaction, { employeeId, tableSessionId })
    return
  }
  const global = await transaction.query<{ allowed: boolean }>(`
    SELECT employee.status='active'
      AND mbox.employee_has_effective_permission(
        employee.tenant_id,employee.store_id,employee.id,'table.view_all'
      ) AS allowed
    FROM mbox.employees employee
    WHERE employee.tenant_id=$1::uuid AND employee.store_id=$2::uuid
      AND employee.id=$3::uuid
    FOR SHARE
  `, [transaction.scope.tenantId, transaction.scope.storeId, employeeId])
  if (global.rows[0]?.allowed !== true) throw new EmployeeTableAccessDeniedError(
    '当前员工无权处理非本人负责桌次的会员兑换',
  )
}

function deterministicPublicId(kind: string, storeId: string, idempotencyKey: string): string {
  const digest = createHash('sha256').update(`${kind}:${storeId}:${idempotencyKey}`).digest('hex').slice(0, 24)
  return `${kind}-${digest}`
}

function deterministicProviderId(prefix: string, storeId: string, idempotencyKey: string): string {
  const digest = createHash('sha256').update(`${prefix}:${storeId}:${idempotencyKey}`).digest('hex').slice(0, 32)
  return `${prefix}${digest}`
}

function supportContactConfiguration(value: JsonObject): JsonObject {
  const allowed = new Set(['phone', 'phoneLabel', 'wecomName', 'wecomQrImageUrl'])
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new CustomerExperienceRequestError(
      '门店联系配置只支持电话、电话名称、企业微信名称和企业微信二维码',
      'SUPPORT_CONTACT_CONFIGURATION_INVALID',
    )
  }
  const phone = supportText(value.phone, '门店联系电话', 6, 31)
  if (!/^[+0-9][0-9 -]{5,30}$/.test(phone)) {
    throw new CustomerExperienceRequestError('门店联系电话格式不正确', 'SUPPORT_CONTACT_CONFIGURATION_INVALID')
  }
  const phoneLabel = supportText(value.phoneLabel, '电话名称', 2, 40)
  const wecomName = supportText(value.wecomName, '企业微信名称', 2, 40)
  const qr = value.wecomQrImageUrl === null || value.wecomQrImageUrl === undefined || value.wecomQrImageUrl === ''
    ? null : supportText(value.wecomQrImageUrl, '企业微信二维码地址', 1, 1000)
  if (qr !== null && !isPublicMediaAssetUrl(qr)) {
    throw new CustomerExperienceRequestError('企业微信二维码必须从站内图片库选择，单张不超过200KB', 'SUPPORT_CONTACT_CONFIGURATION_INVALID')
  }
  return { phone, phoneLabel, wecomName, wecomQrImageUrl: qr }
}

function supportText(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') throw new CustomerExperienceRequestError(`${label}格式不正确`, 'SUPPORT_CONTACT_CONFIGURATION_INVALID')
  const normalized = value.trim()
  if (normalized.length < min || normalized.length > max) {
    throw new CustomerExperienceRequestError(`${label}长度不正确`, 'SUPPORT_CONTACT_CONFIGURATION_INVALID')
  }
  return normalized
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex')
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isObject(value)) return `{${Object.keys(value).toSorted().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

function validMonthDay(value: string): boolean {
  const match = /^(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return false
  const month = Number(match[1])
  const day = Number(match[2])
  const date = new Date(Date.UTC(2000, month - 1, day))
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredRow<Row>(row: Row | undefined, label: string): Row {
  if (!row) throw new Error(`${label} did not return a row`)
  return row
}

export function createCustomerExperienceId(): string {
  return randomUUID()
}
