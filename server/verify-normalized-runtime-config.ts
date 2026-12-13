import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { readFile } from 'node:fs/promises'
import { connect } from 'node:tls'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import {Pool} from 'pg'
import { checkReleaseStoreActivity } from './normalized/release-store-activity.js'
import {buildRuntimeDatabaseContainerProbe} from './normalized/runtime-database-container-probe.js'
import {assertRuntimeDatabasePool} from './normalized/runtime-database-identity.js'
import { loadNormalizedRuntimeConfig } from './normalized/normalized-runtime-config.js'
import {
  parseStoreProvisionConfig,
  validateStoreProvisionEnvironment,
  type StoreProvisionConfig,
} from './provision-normalized-store.js'

export interface RuntimePreflightReport {
  schemaVersion: 1
  checkedAt: string
  status: 'pass'
  configVersion: string
  deploymentTier: string
  releaseSha: string
  imageDigest: string | null
  modes: Record<string, string>
  externalHosts: string[]
  reservationReception: { creationEnabled: boolean; legacyNativeTableBoundCreate: boolean }
  nativePush: { enabled:boolean; provider:'apns'|'getui'|null; environment:'sandbox'|'production'|null; android?: {enabled:boolean;provider:'getui'|null} }
  provisioning: { employeePinCount: number; dailyCredentialConfigured: boolean } | null
  databaseIdentity?: {status:'restricted';login:string}
}

export async function verifyNormalizedRuntimeConfig(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  checkExternal = false,
  storeConfig?: StoreProvisionConfig,
): Promise<RuntimePreflightReport> {
  const config = loadNormalizedRuntimeConfig(environment)
  const expectedSha = environment.MBOX_EXPECTED_RELEASE_SHA?.trim()
  const expectedDigest = environment.MBOX_EXPECTED_IMAGE_DIGEST?.trim()
  if (expectedSha && config.commitSha !== expectedSha) throw new Error('发布提交身份与配置不一致')
  if (expectedDigest && config.releaseImageDigest !== expectedDigest) throw new Error('镜像摘要身份与配置不一致')

  const externalUrls = [
    environment.MBOX_PUBLIC_URL,
    config.payment?.callbackUrl,
    config.integrations.ai?.endpoint,
    config.integrations.printingEndpoint,
    config.integrations.headsetEndpoint,
    config.nativePush ? (config.nativePush.environment==='sandbox'?'https://api.sandbox.push.apple.com':'https://api.push.apple.com') : null,
    config.getuiPush ? 'https://restapi.getui.com' : null,
  ].filter((value): value is string => Boolean(value?.trim()))
  const hosts = [...new Set(externalUrls.map((value) => new URL(value).hostname))].toSorted()
  if (checkExternal) {
    for (const hostname of hosts) await verifyDnsAndTls(hostname)
  }
  const provisioning = storeConfig
    ? validateStoreProvisionEnvironment(storeConfig, environment)
    : null

  return {
    schemaVersion: 1,
    checkedAt: new Date().toISOString(),
    status: 'pass',
    configVersion: config.configVersion,
    deploymentTier: config.deploymentTier,
    releaseSha: config.commitSha,
    imageDigest: config.releaseImageDigest,
    modes: { ...config.integrations.modes },
    externalHosts: hosts,
    reservationReception:{creationEnabled:config.reservationReceptionCreateEnabled===true,legacyNativeTableBoundCreate:config.reservationReceptionCreateEnabled!==true},
    nativePush:{enabled:!!(config.nativePush||config.getuiPush),provider:config.nativePush?'apns':config.getuiPush?'getui':null,environment:config.nativePush?.environment??config.getuiPush?.environment??null,...(config.getuiPush?{android:{enabled:true,provider:'getui' as const}}:{})},
    provisioning: provisioning
      ? {
          employeePinCount: provisioning.employeePins.size,
          dailyCredentialConfigured: provisioning.dailyCredential !== null,
        }
      : null,
  }
}

export function tlsServernameForHost(hostname: string): string | undefined {
  return isIP(hostname) ? undefined : hostname
}

async function verifyDnsAndTls(hostname: string) {
  await lookup(hostname)
  await new Promise<void>((resolvePromise, reject) => {
    const socket = connect({ host: hostname, port: 443, servername: tlsServernameForHost(hostname), timeout: 8_000 }, () => {
      if (!socket.authorized) {
        const reason = socket.authorizationError
        socket.destroy()
        reject(new Error(`TLS校验失败：${hostname} (${reason})`))
        return
      }
      socket.end()
      resolvePromise()
    })
    socket.once('timeout', () => socket.destroy(new Error(`TLS连接超时：${hostname}`)))
    socket.once('error', reject)
  })
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isDirectRun && process.argv.includes('--emit-container-probe')) {
  const compiledGuard=await readFile(new URL('./normalized/runtime-database-identity.js',import.meta.url),'utf8')
  process.stdout.write(buildRuntimeDatabaseContainerProbe(compiledGuard))
} else if (isDirectRun && process.argv[2] === '--store-activity') {
  try {
    const report = await checkReleaseStoreActivity(process.argv[3] ?? '')
    process.stdout.write(JSON.stringify(report) + '\n')
  } catch {
    process.stderr.write('Store activity could not be verified with the restricted login.\n')
    process.exitCode = 1
  }
} else if (isDirectRun) {
  const storeArgument = process.argv.find((argument) => argument.startsWith('--store='))
  const storeConfig = storeArgument
    ? parseStoreProvisionConfig(JSON.parse(await readFile(storeArgument.slice('--store='.length), 'utf8')))
    : undefined
  const report = await verifyNormalizedRuntimeConfig(process.env, process.argv.includes('--external'), storeConfig)
  if (process.argv.includes('--database')) {
    const config=loadNormalizedRuntimeConfig()
    const pool=new Pool({connectionString:config.databaseUrl,max:1,connectionTimeoutMillis:5000})
    try {
      const identity=await assertRuntimeDatabasePool(pool,config.databaseUrl)
      report.databaseIdentity={status:'restricted',login:identity.session_user}
    } finally {await pool.end()}
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
}
