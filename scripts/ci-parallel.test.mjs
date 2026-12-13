import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import test from 'node:test'
import { checkManifest } from './ci-preflight.mjs'
import { verificationSummary } from './ci-verification-summary.mjs'
import { verifyPreviousClient, discoverPostgresTests, partitionPostgres, postgresGroups, selectPostgresGroup } from './ci-postgres-groups.mjs'
import { encodeGroup, verifyGroups } from './ci-browser-coverage.mjs'

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8')
const browser = readFileSync('.github/workflows/browser-checks.yml', 'utf8')

test('the PostgreSQL matrix covers the original Vitest inventory exactly once, with separate critical fixtures', () => {
  const matrix = workflow.match(/normalized_database:[\s\S]*?group: \[([^\]]+)\]/)[1].split(', ')
  assert.deepEqual(matrix, postgresGroups)
  const files = discoverPostgresTests()
  const groups = partitionPostgres(files)
  assert.deepEqual(groups, partitionPostgres([...files].reverse()))
  assert.deepEqual(Object.values(groups).flat().sort(), files.sort())
  assert.ok(groups.recovery.includes('server/normalized/database-maintenance-restore.integration.test.ts'))
  assert.ok(groups.recovery.includes('server/normalized/item-quantity-repository.test.ts'))
  assert.match(workflow, /npm run test:normalized:postgres -- --ci-group "\$\{\{ matrix.group \}\}"/)
  assert.match(workflow, /Run real normalized HTTP workflows[^\n]+\n +if: matrix.group == 'recovery'\n +env:\n +DURATION_SECONDS: 60/)
  // Also check what Vitest actually selects, since its positional arguments are filters.
  for (const selected of Object.values(groups)) {
    const output = execFileSync(process.execPath, [
      './node_modules/vitest/vitest.mjs', 'list', ...selected, '--filesOnly', '--json',
    ], { encoding: 'utf8' })
    const actual = JSON.parse(output).map(({ file }) => relative(process.cwd(), file).replaceAll('\\', '/'))
    assert.deepEqual(actual.sort(), [...selected].sort())
  }
  assert.throws(() => partitionPostgres([...files, files[0]]), /Duplicate/)
  assert.throws(() => partitionPostgres([...files, 'other.test.ts']), /Unsupported/)
  assert.throws(() => selectPostgresGroup('bad'), /Unknown/)
})

const sha = 'a'.repeat(40)
const first = [{ file: 'a.spec.ts', title: 'regular', status: 'expected' }]
const second = [{ file: 'b.spec.ts', title: 'special', status: 'skipped' }]
const startup = [{ file: 'normalized-startup-performance.spec.ts', title: 'startup', status: 'expected' }]
const fixtures = [{ name: 'member', cases: [{ ...second[0], status: 'expected' }] }]
const listed = { specs: [...first, ...second, ...startup].map(row => ({ ...row, tests: [{}] })) }
const inputs = Object.fromEntries(Object.entries({ first, second, startup, fixtures })
  .map(([name, data]) => [name, encodeGroup(name, sha, data)]))

test('browser summary rejects missing, repeated, corrupted, failed or unrelated test results', () => {
  const keys = ['first', 'second', 'startup', 'fixtures']
  for (const key of keys) {
    assert.ok(workflow.includes('needs.browser_' + key + '.outputs.cases'))
    assert.ok(workflow.includes('needs.browser_' + key + '.result'))
    assert.throws(() => verifyGroups({ ...inputs, [key]: '' }, sha, listed))
  }
  assert.match(browser, /--shard="\$\{PART\}\/2"/)
  assert.equal(verifyGroups(inputs, sha, listed).covered, 1)
  assert.throws(() => verifyGroups(inputs, 'b'.repeat(40), listed))
  assert.throws(() => verifyGroups({ ...inputs, first: inputs.second }, sha, listed))
  assert.throws(() => verifyGroups({ ...inputs, second: encodeGroup('second', sha, first) }, sha, listed))
  assert.throws(() => verifyGroups(inputs, sha, { specs: listed.specs.slice(1) }))
  for (const status of ['unexpected', 'flaky', 'unknown']) {
    assert.throws(() => encodeGroup('first', sha, [{ ...first[0], status }]))
  }
  const missing = encodeGroup('fixtures', sha, [{ name: 'member', cases: second }])
  assert.equal(verifyGroups({ ...inputs, fixtures: missing }, sha, listed).passed, false)
})

test('fast preflight rejects stale dependencies or missing commands before starting the workers', () => {
  const pkg = JSON.parse(readFileSync('package.json'))
  const lock = JSON.parse(readFileSync('package-lock.json'))
  checkManifest(pkg, lock)
  assert.throws(() => checkManifest(pkg, {}), /根记录/)
  assert.throws(() => checkManifest({ ...pkg, dependencies: {} }, lock), /dependencies/)
  assert.throws(() => checkManifest({ ...pkg, scripts: {} }, lock), /必要验证命令/)
  assert.match(workflow, /classify:[\s\S]*?node scripts\/ci-preflight.mjs\s+- id: scope/)
})

test('the concurrency group requires a separate previous client and the shared-table fixture', () => {
  const group = ['server/normalized/guest-scan-concurrency.integration.test.ts']
  assert.match(workflow, /if: matrix.group == 'concurrency'\s+uses: actions\/checkout@v6\s+with:\s+ref: [0-9a-f]{40}/)
  assert.match(workflow, /MBOX_COMPAT_MINIPROGRAM=.*GITHUB_ENV[\s\S]*?--ci-group/)
  assert.throws(() => verifyPreviousClient(group, {}), /Missing/)
  assert.throws(() => verifyPreviousClient(group, { MBOX_COMPAT_MINIPROGRAM: './miniprogram' }), /Missing/)
  const env = { MBOX_COMPAT_MINIPROGRAM: 'miniprogram', MBOX_RESCAN_TEST_PACKAGE: 'test-reference' }
  assert.throws(() => verifyPreviousClient([], env), /Missing/)
  verifyPreviousClient(group, env)
})

test('the Chinese verification summary cannot claim a deployment or hide a failed or missing check', () => {
  const full = { classify: 'success', docs: 'skipped', quality: 'success', fast_quality: 'skipped',
    normalized_database: 'success', normalized_browser: 'success', performance: 'success', image: 'skipped' }
  assert.match(verificationSummary('full', full, 'success', false), /尚未部署/)
  assert.match(verificationSummary('full', { ...full, image: 'success' }, 'success', true), /仍需核对营业状态/)
  assert.match(verificationSummary('full', full, 'success', true), /暂停发布/)
  for (const failure of ['cancelled', 'failure', undefined, 'skipped']) {
    assert.match(verificationSummary('full', { ...full, normalized_database: failure }, 'success', false), /暂停发布/)
  }
  assert.match(verificationSummary('full', full, 'failure', false), /暂停发布/)
  const fast = { ...full, quality: 'skipped', fast_quality: 'success', performance: 'skipped', normalized_database: 'skipped' }
  for (const scope of ['ui','frontend']) assert.match(verificationSummary(scope, fast, 'success', false), /尚未部署/)
  fast.normalized_browser = 'skipped'
  assert.match(verificationSummary('miniprogram', fast, 'success', false), /尚未部署/)
  assert.match(verificationSummary('docs', { ...fast, docs: 'success', fast_quality: 'skipped' }, 'success', false), /尚未部署/)
  assert.match(verificationSummary('other', fast, 'success', false), /暂停发布/)
})
