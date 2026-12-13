import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyChangedPaths, isDocumentationPath, isFrontendPath, isUiOnlyPath } from './ci-change-scope.mjs'

function expected(scope, paths, reason, migrationChanged = false) {
  return {
    scope,
    docsOnly: scope === 'docs',
    uiOnly: scope === 'ui',
    frontendOnly: scope === 'frontend',
    fast: scope === 'ui' || scope === 'frontend',
    full: scope === 'full',
    migrationChanged,
    paths: paths.toSorted(),
    reason,
  }
}

test('documentation paths stay on the fast lane', () => {
  assert.equal(isDocumentationPath('docs/release.md'), true)
  assert.equal(isDocumentationPath('README.md'), true)
  assert.deepEqual(
    classifyChangedPaths(['docs/release.md', 'CHANGELOG.md']),
    expected('docs', ['CHANGELOG.md', 'docs/release.md'], 'documentation-only change'),
  )
})

test('presentation-only files use the UI lane and can include documentation', () => {
  for (const path of ['src/App.css', 'src/presentation/guest-copy.ts', 'public/brand/logo.png']) {
    assert.equal(isUiOnlyPath(path), true, path)
    assert.equal(classifyChangedPaths([path]).scope, 'ui', path)
  }
  assert.equal(classifyChangedPaths(['src/App.css', 'docs/ui-note.md']).scope, 'ui')
})

test('only explicit frontend shells use the frontend lane', () => {
  for (const path of ['src/App.tsx']) {
    assert.equal(isFrontendPath(path), true, path)
    assert.equal(classifyChangedPaths([path]).scope, 'frontend', path)
  }
  assert.equal(classifyChangedPaths(['src/components/GuestPortal.tsx', 'docs/guest.md']).scope, 'full')
})

test('critical, configuration, workflow and unknown changes always receive full verification', () => {
  for (const path of [
    'src/api.ts',
    'src/shared/contracts.ts',
    'src/components/PaymentView.tsx',
    'src/components/InventoryView.css',
    'server/guest-api.ts',
    'config/seed.json',
    '.github/workflows/ci.yml',
    'docs/quality-policy-mbox-v1.json',
    'docs/templates/software-quality-evidence.template.json',
    'docs/templates/software-required-tc-baseline-template.txt',
    'docs/quality/mbox-kds-state-machine-v1.json',
    'Dockerfile',
    'unclassified/runtime.bin',
  ]) {
    const result = classifyChangedPaths([path])
    assert.equal(result.scope, 'full', path)
    assert.equal(result.full, true, path)
  }
  assert.equal(classifyChangedPaths(['src/App.css', 'server/guest-api.ts']).scope, 'full')
})

test('database migrations are explicitly identified', () => {
  const result = classifyChangedPaths(['database/migrations/020_example.sql'])
  assert.equal(result.scope, 'full')
  assert.equal(result.migrationChanged, true)

  const normalized = classifyChangedPaths([
    'database/normalized-migrations/011_pricing_authorizations.sql',
  ])
  assert.equal(normalized.scope, 'full')
  assert.equal(normalized.migrationChanged, true)
})

test('unknown diffs and release tags fail closed to full verification', () => {
  assert.equal(classifyChangedPaths([]).scope, 'full')
  assert.equal(classifyChangedPaths(['docs/release.md'], { forceFull: true }).scope, 'full')
  assert.equal(classifyChangedPaths(['src/App.css'], { forceFull: true }).scope, 'full')
})

test('manual CI is diagnostic while only version tags request a deployable artifact', async () => {
  const source = await import('node:fs/promises').then(({ readFile }) => readFile(
    new URL('./classify-ci-scope.mjs', import.meta.url),
    'utf8',
  ))
  assert.match(source, /const releaseArtifactRequired = ref\.startsWith\('refs\/tags\/v'\)/)
  assert.doesNotMatch(source, /releaseArtifactRequired[^\n]*workflow_dispatch/)
})

test('Mini Program display-only edits keep the package checks but never qualify for a release tag', () => {
  for (const file of ['miniprogram/app.wxss', 'miniprogram/pages/home/index.wxss', 'miniprogram/assets/drinks/a.webp']) {
    const selected = classifyChangedPaths([file, 'docs/change.md'])
    assert.equal(selected.scope, 'miniprogram')
    assert.equal(selected.fast, true)
    assert.equal(classifyChangedPaths([file], { forceFull: true }).scope, 'full')
  }
  for (const file of [
    'miniprogram/app.js', 'miniprogram/app.json', 'miniprogram/pages/order/index.wxss',
    'miniprogram/pages/home/index.wxml', 'miniprogram/assets/payment.png',
    'miniprogram/utils/submit.js', 'server/orders.ts', 'scripts/check-miniprogram.mjs',
    'miniprogram/pages/home/index.wxss ', 'src/App.css',
  ]) assert.equal(classifyChangedPaths(['miniprogram/app.wxss', file]).scope, 'full', file)
})

test('CI accounts for deletions and the source of renames in the actual git diff', async () => {
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const cwd = mkdtempSync(join(tmpdir(), 'mbox-ci-diff-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd })
  const inspect = ref => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('classify-ci-scope.mjs', import.meta.url)), '--base', 'HEAD^', '--head', 'HEAD',
    '--event', 'push', '--ref', ref,
  ], { cwd, env: { ...process.env, GITHUB_OUTPUT: '' } }))
  function commit() {
    git('add', '-A')
    git('commit', '-qm', 'fixture')
  }
  try {
    git('init', '-q')
    mkdirSync(join(cwd, 'server'))
    mkdirSync(join(cwd, 'miniprogram'))
    writeFileSync(join(cwd, 'server/order.ts'), 'orders')
    writeFileSync(join(cwd, 'server/pay.ts'), 'payments')
    commit()
    renameSync(join(cwd, 'server/order.ts'), join(cwd, 'miniprogram/app.wxss'))
    commit()
    assert.equal(inspect('refs/heads/main').scope, 'full')
    rmSync(join(cwd, 'server/pay.ts'))
    writeFileSync(join(cwd, 'miniprogram/app.wxss'), 'a{}')
    commit()
    assert.equal(inspect('refs/heads/main').scope, 'full')
    writeFileSync(join(cwd, 'miniprogram/app.wxss'), 'b{}')
    commit()
    assert.equal(inspect('refs/heads/main').scope, 'miniprogram')
    assert.equal(inspect('refs/tags/v1').scope, 'full')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
