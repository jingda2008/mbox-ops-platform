import { describe, expect, it } from 'vitest'
import {
  NORMALIZED_SCHEMA_FLAVOR,
  NormalizedRuntimeConfigurationError,
  loadNormalizedRuntimeConfig,
} from './normalized-runtime-config.js'
import { NORMALIZED_RUNTIME_CONFIG_VERSION } from './normalized-runtime-config-contract.js'

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://mbox_app@localhost/mbox_normalized_test',
  MBOX_TENANT_ID: '11111111-1111-4111-8111-111111111111',
  MBOX_STORE_ID: '22222222-2222-4222-8222-222222222222',
  MBOX_NORMALIZED_SECRET: '0123456789abcdef0123456789abcdef',
}

describe('loadNormalizedRuntimeConfig', () => {
  it('limits duplicate membership review to two distinct privately configured row IDs', () => {
    const ids = [base.MBOX_TENANT_ID, base.MBOX_STORE_ID]
    const config = (pair: string) => loadNormalizedRuntimeConfig({...base, MBOX_DUPLICATE_MEMBERSHIP_REVIEW_PAIR:pair})
    expect(loadNormalizedRuntimeConfig(base).duplicateMembershipReviewPair).toBeUndefined()
    expect(config(ids.join(',')).duplicateMembershipReviewPair).toEqual(ids)
    for (const invalid of [ids[0]!, ids.concat(ids[0]!).join(','), [ids[0],ids[0]].join(','), 'old,new']) {
      expect(() => config(invalid)).toThrow(/MBOX_DUPLICATE_MEMBERSHIP_REVIEW_PAIR/)
    }
  })
  it('keeps reception creation off until explicitly enabled and rejects malformed rollout values', () => {
    expect(loadNormalizedRuntimeConfig(base).reservationReceptionCreateEnabled).toBe(false)
    for (const [value, expected] of [['false', false], ['true', true]] as const) {
      expect(loadNormalizedRuntimeConfig({...base, MBOX_RESERVATION_RECEPTION_CREATE_ENABLED:value}).reservationReceptionCreateEnabled).toBe(expected)
    }
    for (const value of ['typo', '1', 'yes']) expect(() => loadNormalizedRuntimeConfig({...base, MBOX_RESERVATION_RECEPTION_CREATE_ENABLED:value})).toThrow(/MBOX_RESERVATION_RECEPTION_CREATE_ENABLED/)
  })

  it('opens web staff reservations independently of the native and public reception rollout', () => {
    const config = loadNormalizedRuntimeConfig(base)
    expect(config.reservationReceptionCreateEnabled).toBe(false)
    expect(config.reservationStaffCreateEnabled).toBe(true)
    expect(loadNormalizedRuntimeConfig({...base,MBOX_RESERVATION_STAFF_CREATE_ENABLED:'false'}).reservationStaffCreateEnabled).toBe(false)
    expect(()=>loadNormalizedRuntimeConfig({...base,MBOX_RESERVATION_STAFF_CREATE_ENABLED:'typo'})).toThrow(/MBOX_RESERVATION_STAFF_CREATE_ENABLED/)
  })
  it('keeps native updates disabled by default and accepts only an absolute public directory', () => {
    expect(loadNormalizedRuntimeConfig(base).nativeUpdatesDir).toBeNull()
    expect(loadNormalizedRuntimeConfig({ ...base, MBOX_NATIVE_UPDATES_DIR: '/run/mbox-native-updates' }).nativeUpdatesDir).toBe('/run/mbox-native-updates')
    for (const path of ['relative/files', '/run/../private']) {
      expect(() => loadNormalizedRuntimeConfig({ ...base, MBOX_NATIVE_UPDATES_DIR: path })).toThrow(/MBOX_NATIVE_UPDATES_DIR/)
    }
  })

  it('requires an explicit production database login and rejects maintenance credentials in app environment',()=>{
    for(const override of [{DATABASE_URL:'postgresql://localhost/mbox'}, {PGPASSFILE:'/run/admin-pass'},
      {PGPASSWORD:'maintenance-secret'}, {ADMIN_DATABASE_URL:'postgresql://admin:secret@db/mbox'}]){
      try{loadNormalizedRuntimeConfig({...base,MBOX_DEPLOYMENT_TIER:'production',...override});throw new Error('accepted')}
      catch(error){expect(error).toBeInstanceOf(NormalizedRuntimeConfigurationError)
        expect((error as NormalizedRuntimeConfigurationError).fields).toContain(Object.keys(override)[0])
        expect(String(error)).not.toContain('maintenance-secret');expect(String(error)).not.toContain('admin:secret')}
    }
  })
  it('keeps shared pickup and bar admission separate from the existing kitchen switch',()=>{
    expect(loadNormalizedRuntimeConfig(base).threeScreenWorkflowEnabled).toBe(false)
    expect(loadNormalizedRuntimeConfig({...base,MBOX_KITCHEN_BATCH_BOARD_ENABLED:'true'}).threeScreenWorkflowEnabled).toBe(false)
    expect(loadNormalizedRuntimeConfig({...base,MBOX_THREE_SCREEN_WORKFLOW_ENABLED:'true'}).threeScreenWorkflowEnabled).toBe(true)
    expect(()=>loadNormalizedRuntimeConfig({...base,MBOX_THREE_SCREEN_WORKFLOW_ENABLED:'typo'})).toThrow(/MBOX_THREE_SCREEN_WORKFLOW_ENABLED/)
  })
  it('enables the kitchen independently of quantity after-sales and rejects an invalid switch',()=>{
    expect(loadNormalizedRuntimeConfig(base).kitchenBatchBoardEnabled).toBe(false)
    const config=loadNormalizedRuntimeConfig({...base,MBOX_KITCHEN_BATCH_BOARD_ENABLED:'true'})
    expect(config.kitchenBatchBoardEnabled).toBe(true);expect(config.quantityAfterSalesEnabled).toBe(false)
    expect(()=>loadNormalizedRuntimeConfig({...base,MBOX_KITCHEN_BATCH_BOARD_ENABLED:'typo'})).toThrow(/MBOX_KITCHEN_BATCH_BOARD_ENABLED/)
  })
  it('requires an explicit valid quantity after-sales switch and keeps it disabled by default', () => {
    expect(loadNormalizedRuntimeConfig(base).quantityAfterSalesEnabled).toBe(false)
    expect(loadNormalizedRuntimeConfig({...base, MBOX_QUANTITY_AFTER_SALES_ENABLED:'true'}).quantityAfterSalesEnabled).toBe(true)
    expect(loadNormalizedRuntimeConfig({...base, MBOX_QUANTITY_AFTER_SALES_ENABLED:'false'}).quantityAfterSalesEnabled).toBe(false)
    expect(() => loadNormalizedRuntimeConfig({...base, MBOX_QUANTITY_AFTER_SALES_ENABLED:'typo'})).toThrowError(/MBOX_QUANTITY_AFTER_SALES_ENABLED/)
  })

  it('loads a non-production normalized service without enabling real payment', () => {
    const config = loadNormalizedRuntimeConfig(base)
    expect(config).toMatchObject({
      nodeEnv: 'test',
      deploymentTier: 'validation',
      payment: null,
      wechatIdentity: null,
      wechatServiceAccountCallback: null,
      alipayPhone: null,
      metricsToken: null,
      guestPaymentMode: 'simulation',
      inventoryEnforcementMode: 'audit_only',
      guestOrderSafetyPolicy: {
        duplicateWindowSeconds: 45,
        maxOrdersPerCustomerPerMinute: 5,
        maxOrdersPerTablePerMinute: 20,
      },
      schemaFlavor: NORMALIZED_SCHEMA_FLAVOR,
      releaseImageDigest: null,
      port: 3_000,
      poolMax: 12,
      workerPoolMax: 4,
      startWorkers: false,
      workerId: null,
      workerIntervalMs: 2_000,
      workerAdapterModule: null,
    })
  })

  it('loads an Alipay phone AES adapter without exposing the key', () => {
    const aesKey = 'alipay-aes-key16'
    const config = loadNormalizedRuntimeConfig({
      ...base,
      MBOX_ALIPAY_APP_ID: '2021006196615276',
      MBOX_ALIPAY_AES_KEY: aesKey,
    })
    expect(config.alipayPhone).toEqual({
      appId: '2021006196615276',
      aesKey,
    })
    expect(config.wechatIdentity).toBeNull()
  })

  it('loads a canonical 16-byte Base64 Alipay AES key', () => {
    const aesKey = Buffer.alloc(16, 9).toString('base64')
    const config = loadNormalizedRuntimeConfig({
      ...base,
      MBOX_ALIPAY_APP_ID: '2021006196615276',
      MBOX_ALIPAY_AES_KEY: aesKey,
    })
    expect(config.alipayPhone).toEqual({
      appId: '2021006196615276',
      aesKey,
    })
  })

  it('rejects a partial Alipay phone adapter', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_ALIPAY_APP_ID: '2021006196615276',
    })).toThrowError(NormalizedRuntimeConfigurationError)
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_ALIPAY_AES_KEY: Buffer.alloc(16, 9).toString('base64'),
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('loads a complete WeChat identity adapter without exposing its secrets', () => {
    const encryptionKey = Buffer.alloc(32, 7).toString('base64')
    const config = loadNormalizedRuntimeConfig({
      ...base,
      MBOX_WECHAT_ENABLED: 'true',
      MBOX_WECHAT_APP_ID: 'wxMboxCommercial01',
      MBOX_WECHAT_APP_SECRET: 'wechat-app-secret-value',
      MBOX_WECHAT_STATE_SECRET: 'wechat-state-secret-0123456789abcdef',
      MBOX_WECHAT_ENCRYPTION_KEY_VERSION: '1',
      MBOX_WECHAT_ENCRYPTION_KEY_BASE64: encryptionKey,
    })
    expect(config.wechatIdentity).toMatchObject({
      appId: 'wxMboxCommercial01',
      encryptionKeyVersion: 1,
    })
    expect(config.wechatIdentity?.encryptionKey).toEqual(Buffer.alloc(32, 7))

    const secret = 'do-not-leak-this-wechat-secret'
    try {
      loadNormalizedRuntimeConfig({
        ...base,
        MBOX_WECHAT_ENABLED: 'true',
        MBOX_WECHAT_APP_ID: 'invalid',
        MBOX_WECHAT_APP_SECRET: secret,
        MBOX_WECHAT_STATE_SECRET: 'short',
        MBOX_WECHAT_ENCRYPTION_KEY_VERSION: '0',
        MBOX_WECHAT_ENCRYPTION_KEY_BASE64: 'invalid',
      })
    } catch (error) {
      expect(String(error)).not.toContain(secret)
      expect((error as NormalizedRuntimeConfigurationError).fields).toEqual(expect.arrayContaining([
        'MBOX_WECHAT_APP_ID',
        'MBOX_WECHAT_STATE_SECRET',
        'MBOX_WECHAT_ENCRYPTION_KEY_VERSION',
        'MBOX_WECHAT_ENCRYPTION_KEY_BASE64',
      ]))
    }
  })

  it('rejects orphan WeChat credentials while identity is disabled', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_WECHAT_APP_ID: 'wxMboxCommercial01',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('loads a server-controlled WeChat service template only when template and policy are paired', () => {
    expect(loadNormalizedRuntimeConfig({
      ...base,
      MBOX_WECHAT_SERVICE_TEMPLATE_ID: 'wechatTemplate_001',
      MBOX_WECHAT_NOTIFICATION_POLICY_VERSION: 'service-notice-v1',
    }).wechatNotification).toEqual({
      serviceTemplateId: 'wechatTemplate_001', policyVersion: 'service-notice-v1',
    })
    expect(() => loadNormalizedRuntimeConfig({
      ...base, MBOX_WECHAT_SERVICE_TEMPLATE_ID: 'wechatTemplate_001',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('loads a complete service-account callback and rejects partial secrets', () => {
    const encodingAesKey = Buffer.alloc(32, 7).toString('base64').slice(0, -1)
    expect(loadNormalizedRuntimeConfig({
      ...base,
      MBOX_WECHAT_SERVICE_ACCOUNT_APP_ID: 'wxMboxService01',
      MBOX_WECHAT_SERVICE_ACCOUNT_CALLBACK_TOKEN: 'MBoxCallbackToken2026',
      MBOX_WECHAT_SERVICE_ACCOUNT_ENCODING_AES_KEY: encodingAesKey,
    }).wechatServiceAccountCallback).toEqual({
      appId: 'wxMboxService01',
      token: 'MBoxCallbackToken2026',
      encodingAesKey,
    })
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_WECHAT_SERVICE_ACCOUNT_APP_ID: 'wxMboxService01',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('rejects legacy Postar aliases instead of silently retaining inactive configuration', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_POSTAR_ENABLED: 'false',
      MBOX_POSTAR_ENVIRONMENT: 'test',
      MBOX_POSTAR_AGENCY_ID: 'inactive-agency',
      MBOX_POSTAR_MERCHANT_ID: 'inactive-merchant',
      MBOX_POSTAR_CALLBACK_URL: 'https://pay.shmbox.com/api/payments/providers/postar/callback',
      MBOX_GUEST_PAYMENT_MODE: 'simulation',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('does not let the legacy off switch disable an explicitly configured provider', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_POSTAR_ENABLED: 'false',
      MBOX_PAYMENT_PROVIDER: 'postar',
      POSTAR_ENVIRONMENT: 'uat',
      POSTAR_AGENCY_ID: 'agency-1',
      POSTAR_MERCHANT_ID: 'merchant-1',
      POSTAR_CALLBACK_URL: 'https://pay.shmbox.com/api/payments/providers/postar/callback',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('does not allow the legacy off switch to bypass production payment requirements', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      NODE_ENV: 'production',
      MBOX_DEPLOYMENT_TIER: 'production',
      MBOX_METRICS_TOKEN: 'production-metrics-token-0123456789abcdef',
      MBOX_CONTACT_ACTIVE_KEY_ID: 'contact-key-2026-01',
      MBOX_CONTACT_ACTIVE_KEY_BASE64: Buffer.alloc(32,11).toString('base64'),
      MBOX_CONTACT_LOOKUP_KEY_BASE64: Buffer.alloc(32,12).toString('base64'),
      MBOX_CONTACT_LEGACY_PHONE_LOOKUP_KEY_BASE64: Buffer.alloc(32,13).toString('base64'),
      MBOX_CONTACT_PREVIOUS_KEYS: `normalized-contact-v1=${Buffer.alloc(32,14).toString('base64')};normalized-phone-v1=${Buffer.alloc(32,15).toString('base64')}`,
      MBOX_POSTAR_ENABLED: 'false',
      MBOX_POSTAR_ENVIRONMENT: 'production',
      MBOX_POSTAR_AGENCY_ID: 'agency-1',
      MBOX_POSTAR_MERCHANT_ID: 'merchant-1',
      MBOX_POSTAR_CALLBACK_URL: 'https://pay.shmbox.com/api/payments/providers/postar/callback',
      MBOX_GUEST_PAYMENT_MODE: 'wechat_native_qr',
      MBOX_START_WORKERS: 'true',
      MBOX_WORKER_ID: 'mbox-worker-production-01',
      MBOX_WORKER_ADAPTER_MODULE: '/opt/mbox/worker-adapters.mjs',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('accepts only an immutable release image digest', () => {
    expect(loadNormalizedRuntimeConfig({
      ...base,
      MBOX_RELEASE_IMAGE_DIGEST: `sha256:${'a'.repeat(64)}`,
    }).releaseImageDigest).toBe(`sha256:${'a'.repeat(64)}`)
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_RELEASE_IMAGE_DIGEST: 'mbox-normalized:latest',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('fails closed without core production configuration and never includes secret values', () => {
    const leaked = 'short-secret-value'
    expect(() => loadNormalizedRuntimeConfig({
      NODE_ENV: 'production',
      MBOX_NORMALIZED_SECRET: leaked,
    })).toThrowError(NormalizedRuntimeConfigurationError)
    try {
      loadNormalizedRuntimeConfig({ NODE_ENV: 'production', MBOX_NORMALIZED_SECRET: leaked })
    } catch (error) {
      expect(String(error)).not.toContain(leaked)
      expect((error as NormalizedRuntimeConfigurationError).fields).toEqual(expect.arrayContaining([
        'DATABASE_URL',
        'MBOX_TENANT_ID',
        'MBOX_STORE_ID',
        'MBOX_NORMALIZED_SECRET',
        'MBOX_METRICS_TOKEN',
        'MBOX_RUNTIME_CONFIG_VERSION',
        'MBOX_PAYMENT_MODE',
        'MBOX_AI_MODE',
        'MBOX_PRINT_MODE',
        'MBOX_HEADSET_MODE',
        'MBOX_GUEST_PAYMENT_MODE',
        'MBOX_START_WORKERS',
      ]))
    }
  })

  it('accepts complete Postar production configuration and rejects simulation checkout', () => {
    const production = {
      ...base,
      NODE_ENV: 'production',
      MBOX_DEPLOYMENT_TIER: 'production',
      MBOX_RUNTIME_CONFIG_VERSION: NORMALIZED_RUNTIME_CONFIG_VERSION,
      MBOX_PAYMENT_MODE: 'production',
      MBOX_TRUST_PROXY_HOPS: '1',
      MBOX_AI_MODE: 'disabled',
      MBOX_PRINT_MODE: 'disabled',
      MBOX_HEADSET_MODE: 'disabled',
      MBOX_METRICS_TOKEN: 'production-metrics-token-0123456789abcdef',
      MBOX_CONTACT_ACTIVE_KEY_ID: 'contact-key-2026-01',
      MBOX_CONTACT_ACTIVE_KEY_BASE64: Buffer.alloc(32,11).toString('base64'),
      MBOX_CONTACT_LOOKUP_KEY_BASE64: Buffer.alloc(32,12).toString('base64'),
      MBOX_CONTACT_LEGACY_PHONE_LOOKUP_KEY_BASE64: Buffer.alloc(32,13).toString('base64'),
      MBOX_CONTACT_PREVIOUS_KEYS: `normalized-contact-v1=${Buffer.alloc(32,14).toString('base64')};normalized-phone-v1=${Buffer.alloc(32,15).toString('base64')}`,
      MBOX_PAYMENT_PROVIDER: 'postar',
      POSTAR_ENVIRONMENT: 'production',
      POSTAR_AGENCY_ID: 'agency-1',
      POSTAR_MERCHANT_ID: 'merchant-1',
      POSTAR_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----\nZmFrZQ==\n-----END PUBLIC KEY-----',
      POSTAR_CALLBACK_URL: 'https://pay.shmbox.com/api/payments/providers/postar/callback',
      MBOX_GUEST_PAYMENT_MODE: 'wechat_jsapi',
      MBOX_WECHAT_ENABLED: 'true',
      MBOX_WECHAT_APP_ID: 'wxMboxCommercial01',
      MBOX_WECHAT_APP_SECRET: 'wechat-app-secret-value',
      MBOX_WECHAT_STATE_SECRET: 'wechat-state-secret-0123456789abcdef',
      MBOX_WECHAT_ENCRYPTION_KEY_VERSION: '1',
      MBOX_WECHAT_ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 7).toString('base64'),
      POSTAR_WECHAT_APP_ID: 'wxMboxCommercial01',
      POSTAR_WECHAT_TRADE_TYPE: '8',
      MBOX_START_WORKERS: 'true',
      MBOX_WORKER_ID: 'mbox-worker-production-01',
      MBOX_WORKER_ADAPTER_MODULE: '/opt/mbox/worker-adapters.mjs',
    }
    expect(loadNormalizedRuntimeConfig(production).payment).toMatchObject({ provider: 'postar' })
    expect(loadNormalizedRuntimeConfig(production).guestPaymentMode).toBe('wechat_jsapi')
    expect(loadNormalizedRuntimeConfig(production).trustProxyHops).toBe(1)
    expect(loadNormalizedRuntimeConfig(production).inventoryEnforcementMode).toBe('strict')
    expect(loadNormalizedRuntimeConfig({
      ...production,MBOX_RUNTIME_ROLE:'contract_candidate',MBOX_START_WORKERS:'false',
      MBOX_WORKER_ID:undefined,MBOX_WORKER_ADAPTER_MODULE:undefined,
    })).toMatchObject({ runtimeRole:'contract_candidate',startWorkers:false,deploymentTier:'production' })
    expect(()=>loadNormalizedRuntimeConfig({
      ...production,MBOX_RUNTIME_ROLE:'contract_candidate',
    })).toThrowError(NormalizedRuntimeConfigurationError)
    expect(() => loadNormalizedRuntimeConfig({
      ...production,
      MBOX_GUEST_PAYMENT_MODE: 'simulation',
    })).toThrowError(NormalizedRuntimeConfigurationError)
    expect(() => loadNormalizedRuntimeConfig({
      ...production,
      MBOX_GUEST_PAYMENT_MODE: 'wechat_native_qr',
    })).toThrowError(NormalizedRuntimeConfigurationError)
    expect(() => loadNormalizedRuntimeConfig({
      ...production,
      MBOX_TRUST_PROXY_HOPS: '0',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('allows a production-optimized validation runtime without claiming commercial readiness', () => {
    const validation = loadNormalizedRuntimeConfig({
      ...base,
      NODE_ENV: 'production',
      MBOX_DEPLOYMENT_TIER: 'validation',
      MBOX_RUNTIME_CONFIG_VERSION: NORMALIZED_RUNTIME_CONFIG_VERSION,
      MBOX_PAYMENT_MODE: 'disabled',
      MBOX_AI_MODE: 'disabled',
      MBOX_PRINT_MODE: 'disabled',
      MBOX_HEADSET_MODE: 'disabled',
      MBOX_METRICS_TOKEN: 'validation-metrics-token-0123456789abcdef',
      MBOX_GUEST_PAYMENT_MODE: 'simulation',
      MBOX_INVENTORY_ENFORCEMENT_MODE: 'audit_only',
      MBOX_START_WORKERS: 'false',
    })
    expect(validation).toMatchObject({
      nodeEnv: 'production',
      deploymentTier: 'validation',
      payment: null,
      guestPaymentMode: 'simulation',
      inventoryEnforcementMode: 'audit_only',
      startWorkers: false,
    })
  })

  it('loads configurable guest duplicate and rate limits and rejects an invalid table limit', () => {
    expect(loadNormalizedRuntimeConfig({
      ...base,
      MBOX_GUEST_ORDER_DUPLICATE_WINDOW_SECONDS: '60',
      MBOX_GUEST_ORDER_CUSTOMER_LIMIT_PER_MINUTE: '4',
      MBOX_GUEST_ORDER_TABLE_LIMIT_PER_MINUTE: '12',
    }).guestOrderSafetyPolicy).toEqual({
      duplicateWindowSeconds: 60,
      maxOrdersPerCustomerPerMinute: 4,
      maxOrdersPerTablePerMinute: 12,
    })
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_GUEST_ORDER_CUSTOMER_LIMIT_PER_MINUTE: '8',
      MBOX_GUEST_ORDER_TABLE_LIMIT_PER_MINUTE: '4',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('rejects invalid deployment tiers and a production tier outside NODE_ENV production', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_DEPLOYMENT_TIER: 'staging',
    })).toThrowError(NormalizedRuntimeConfigurationError)
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_DEPLOYMENT_TIER: 'production',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('allows inventory audit mode only outside production', () => {
    expect(loadNormalizedRuntimeConfig({
      ...base,
      MBOX_INVENTORY_ENFORCEMENT_MODE: 'audit_only',
    }).inventoryEnforcementMode).toBe('audit_only')
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      NODE_ENV: 'production',
      MBOX_DEPLOYMENT_TIER: 'production',
      MBOX_METRICS_TOKEN: 'production-metrics-token-0123456789abcdef',
      MBOX_PAYMENT_PROVIDER: 'postar',
      POSTAR_AGENCY_ID: 'agency-1',
      POSTAR_MERCHANT_ID: 'merchant-1',
      POSTAR_PUBLIC_KEY: 'public-key',
      MBOX_GUEST_PAYMENT_MODE: 'wechat_native_qr',
      MBOX_START_WORKERS: 'true',
      MBOX_WORKER_ID: 'mbox-worker-production-01',
      MBOX_WORKER_ADAPTER_MODULE: '/opt/mbox/worker-adapters.mjs',
      MBOX_INVENTORY_ENFORCEMENT_MODE: 'audit_only',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('fails closed when workers are enabled without an explicit identity', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_START_WORKERS: 'true',
    })).toThrowError(NormalizedRuntimeConfigurationError)

    try {
      loadNormalizedRuntimeConfig({ ...base, MBOX_START_WORKERS: 'true' })
    } catch (error) {
      expect((error as NormalizedRuntimeConfigurationError).fields).toEqual(expect.arrayContaining([
        'MBOX_WORKER_ID',
      ]))
    }
  })

  it('accepts an explicit worker runtime and rejects relative adapter modules', () => {
    const enabled = loadNormalizedRuntimeConfig({
      ...base,
      MBOX_START_WORKERS: 'true',
      MBOX_WORKER_ID: 'mbox-worker-01',
      MBOX_WORKER_INTERVAL_MS: '750',
      MBOX_WORKER_ADAPTER_MODULE: '/opt/mbox/worker-adapters.mjs',
    })
    expect(enabled).toMatchObject({
      startWorkers: true,
      workerId: 'mbox-worker-01',
      workerIntervalMs: 750,
      workerAdapterModule: '/opt/mbox/worker-adapters.mjs',
    })

    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      MBOX_START_WORKERS: 'true',
      MBOX_WORKER_ID: 'mbox-worker-01',
      MBOX_WORKER_ADAPTER_MODULE: './worker-adapters.mjs',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('allows database-only workers without claiming external delivery jobs', () => {
    expect(loadNormalizedRuntimeConfig({
      ...base,
      MBOX_START_WORKERS: 'true',
      MBOX_WORKER_ID: 'mbox-worker-core-01',
    })).toMatchObject({
      startWorkers: true,
      workerId: 'mbox-worker-core-01',
      workerAdapterModule: null,
    })
  })

  it('rejects a production runtime that would silently omit external delivery workers', () => {
    expect(() => loadNormalizedRuntimeConfig({
      ...base,
      NODE_ENV: 'production',
      MBOX_DEPLOYMENT_TIER: 'production',
      MBOX_METRICS_TOKEN: 'production-metrics-token-0123456789abcdef',
      MBOX_PAYMENT_PROVIDER: 'postar',
      POSTAR_AGENCY_ID: 'agency-1',
      POSTAR_MERCHANT_ID: 'merchant-1',
      POSTAR_PUBLIC_KEY: '-----BEGIN PUBLIC KEY-----\nZmFrZQ==\n-----END PUBLIC KEY-----',
      MBOX_GUEST_PAYMENT_MODE: 'wechat_native_qr',
      MBOX_START_WORKERS: 'true',
      MBOX_WORKER_ID: 'mbox-worker-production-01',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })

  it('keeps group voucher verification off until a complete platform group is configured', () => {
    expect(loadNormalizedRuntimeConfig(base).voucher).toMatchObject({
      mode: 'disabled',
      platforms: { dianping: null, meituan: null, douyin: null, kuaishou: null },
    })
    expect(loadNormalizedRuntimeConfig({
      ...base, MBOX_VOUCHER_MODE: 'test',
    }).voucher?.mode).toBe('test')
    expect(() => loadNormalizedRuntimeConfig({
      ...base, MBOX_VOUCHER_MODE: 'test', MBOX_MEITUAN_APP_KEY: 'leftover-key',
    })).toThrowError(/MBOX_MEITUAN_APP_KEY/)
    expect(() => loadNormalizedRuntimeConfig({
      ...base, MBOX_VOUCHER_MODE: 'production',
    })).toThrowError(/MBOX_VOUCHER_MODE/)
    const uat = loadNormalizedRuntimeConfig({
      ...base,
      MBOX_VOUCHER_MODE: 'uat',
      MBOX_MEITUAN_APP_KEY: 'mt-key',
      MBOX_MEITUAN_APP_SECRET: 'mt-secret-value',
      MBOX_MEITUAN_SHOP_ID: 'shop-1',
      MBOX_MEITUAN_ACCESS_TOKEN: 'mt-access-token',
    })
    expect(uat.voucher?.platforms.meituan).toMatchObject({
      appKey: 'mt-key', shopId: 'shop-1', apiBase: 'https://api-open-cater.meituan.com',
    })
    expect(uat.voucher?.platforms.dianping).toBeNull()
    expect(() => loadNormalizedRuntimeConfig({
      ...base, MBOX_VOUCHER_MODE: 'uat', MBOX_MEITUAN_APP_KEY: 'mt-key',
    })).toThrowError(NormalizedRuntimeConfigurationError)
  })
})

it('preserves explicitly configured subscribe templates without enabling absent configuration',()=>{
 expect(loadNormalizedRuntimeConfig(base).wechatServiceAccountSubscribe).toBeNull();
 const env={...base,MBOX_WECHAT_SERVICE_ACCOUNT_APP_ID:'wxServiceTest1',MBOX_WECHAT_SERVICE_ACCOUNT_APP_SECRET:'test-secret-value-123',MBOX_WECHAT_SERVICE_ACCOUNT_CALLBACK_TOKEN:'callbackToken',MBOX_WECHAT_SERVICE_ACCOUNT_ENCODING_AES_KEY:Buffer.alloc(32,7).toString('base64').slice(0,-1),MBOX_WECHAT_SERVICE_ACCOUNT_ACTIVITY_SUBSCRIBE_TEMPLATE_ID:'activity-template',MBOX_WECHAT_SERVICE_ACCOUNT_COUPON_SUBSCRIBE_TEMPLATE_ID:'coupon-template',MBOX_WECHAT_SERVICE_ACCOUNT_CODE_SUBSCRIBE_TEMPLATE_ID:'code-template',MBOX_WECHAT_SERVICE_ACCOUNT_REMINDER_SUBSCRIBE_TEMPLATE_ID:'reminder-template',MBOX_WECHAT_SERVICE_ACCOUNT_MINI_PROGRAM_APP_ID:'wxMiniTest1',MBOX_PUBLIC_ORIGIN:'https://mbox.example.test',MBOX_WECHAT_OFFICIAL_ACCOUNT_APP_ID:'wxOfficialTest1'};
 expect(loadNormalizedRuntimeConfig(env).wechatServiceAccountSubscribe).toMatchObject({activityTemplateId:'activity-template',codeTemplateId:'code-template',reminderTemplateId:'reminder-template',publicOrigin:'https://mbox.example.test'});
 expect(loadNormalizedRuntimeConfig(env).wechatServiceAccountCallback?.officialAccountAppId).toBe('wxOfficialTest1');
 expect(()=>loadNormalizedRuntimeConfig({...env,MBOX_WECHAT_SERVICE_ACCOUNT_APP_SECRET:''})).toThrow();
})
