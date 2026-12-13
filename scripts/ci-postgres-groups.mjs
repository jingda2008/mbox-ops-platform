import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, relative, resolve } from 'node:path'

// Approximate seconds from the rc.348 development suite. Keep the two long
// concurrency fixtures apart. Weights affect scheduling only, never inclusion.
const weights = new Map([
  ['member-gift-campaign-repository.test.ts', 195],
  ['guest-scan-concurrency.integration.test.ts', 119],
  ['closure-owner-upgrade.integration.test.ts', 32],
  ['channel-distribution.integration.test.ts', 23],
  ['table-ticket.integration.test.ts', 11],
  ['shared-query-performance.integration.test.ts', 9],
  ['recollection-causal-order.integration.test.ts', 8],
])
const isolated = new Set([
  'database-maintenance-restore.integration.test.ts',
  'item-quantity-repository.test.ts',
])
export const postgresGroups = ['transactions', 'concurrency', 'operations', 'recovery']

export function partitionPostgres(files) {
  if (new Set(files).size !== files.length) throw new Error('Duplicate PostgreSQL test file')
  const groups = Object.fromEntries(postgresGroups.map(name => [name, []]))
  const workers = postgresGroups.slice(0, 3).map(name => ({ name, cost: 0 }))
  const cost = file => weights.get(basename(file)) ?? 1
  for (const file of [...files].sort().sort((a, b) => cost(b) - cost(a))) {
    if (!/^server\/(?:normalized\/)?[a-z0-9.-]+\.test\.ts$/.test(file)) {
      throw new Error('Unsupported PostgreSQL test path: ' + file)
    }
    if (isolated.has(basename(file))) {
      groups.recovery.push(file)
      continue
    }
    const worker = workers.reduce((a, b) => a.cost <= b.cost ? a : b)
    groups[worker.name].push(file)
    worker.cost += cost(file)
  }
  if (Object.values(groups).some(group => !group.length)) throw new Error('Empty PostgreSQL test group')
  return groups
}

export function discoverPostgresTests() {
  // Use the same Vitest include/exclude rules as the unpartitioned local run.
  const raw = execFileSync(process.execPath, [
    './node_modules/vitest/vitest.mjs', 'list', 'server/migrate-normalized.test.ts',
    'server/normalized', '--filesOnly', '--json',
  ], { encoding: 'utf8' })
  return JSON.parse(raw).map(({ file }) => relative(process.cwd(), file).replaceAll('\\', '/'))
}

export function selectPostgresGroup(name) {
  if (!postgresGroups.includes(name)) throw new Error('Unknown PostgreSQL test group: ' + name)
  const files = discoverPostgresTests()
  const group = partitionPostgres(files)[name]
  if (name === 'concurrency' && process.env.GITHUB_ACTIONS === 'true') verifyPreviousClient(group, process.env)
  console.log('PostgreSQL group %s: %d of %d files', name, group.length, files.length)
  return group
}

export function verifyPreviousClient(group, env) {
  const root = env.MBOX_COMPAT_MINIPROGRAM
  if (!root || resolve(root) === resolve(env.MBOX_RESCAN_TEST_PACKAGE || 'miniprogram') ||
      !existsSync(resolve(root, 'pages/order/index.js')) ||
      !group.includes('server/normalized/guest-scan-concurrency.integration.test.ts')) {
    throw new Error('Missing previous Mini Program or compatibility test in the concurrency group')
  }
}
