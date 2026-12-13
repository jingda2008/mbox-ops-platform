import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { reconcileBrowserCoverage, reportCases } from './normalized-browser-coverage.mjs'

const groups = ['first', 'second', 'startup', 'fixtures']
const report = path => JSON.parse(readFileSync(path, 'utf8'))
const keys = cases => cases.map(row => JSON.stringify([row.file, row.title])).sort()
const compact = rows => ({
  specs: rows.map(({ file, title, status }) => ({ file, title, tests: [{ status }] })),
})

// Only exchange case identities and outcomes, never the fixture, cookies or request data.
export function encodeGroup(name, sha, data) {
  assert.ok(groups.includes(name) && /^[a-f0-9]{40}$/.test(sha))
  const cases = name === 'fixtures' ? data.flatMap(group => group.cases) : data
  // Fail the originating worker so a failed-jobs retry reruns that worker.
  assert.ok(cases.length && cases.every(row => ['expected', 'skipped'].includes(row.status)),
    'Failed, flaky or missing browser results: ' + name)
  return gzipSync(JSON.stringify({ name, sha, data })).toString('base64')
}

export function verifyGroups(encoded, sha, listed) {
  assert.match(sha, /^[a-f0-9]{40}$/)
  const [first, second, startup, fixtures] = groups.map(name => {
    const row = JSON.parse(gunzipSync(Buffer.from(encoded[name], 'base64')))
    assert.equal(row.name, name)
    assert.equal(row.sha, sha)
    assert.ok(row.data.length > 0, 'Empty browser group: ' + name)
    return row.data
  })
  assert.ok(startup.every(row => row.file === 'normalized-startup-performance.spec.ts' && row.status === 'expected'))
  const baseline = [...first, ...second, ...startup]
  const inventory = keys(reportCases(listed))
  assert.equal(new Set(inventory).size, inventory.length, 'Ambiguous browser case identity')
  assert.deepEqual(keys(baseline), inventory, 'Browser groups must cover every baseline case exactly once')
  return reconcileBrowserCoverage(compact(baseline), fixtures.map(({ name, cases }) => ({ name, report: compact(cases) })))
}

function collect(name) {
  if (name !== 'fixtures') return reportCases(report('artifacts/normalized-browser/report.json'))
  const extended = report('artifacts/normalized-browser-extended/groups.json')
  return [
    ...['three-screen', 'member', 'service'].map(group => ({
      name: group, cases: reportCases(report('artifacts/normalized-browser-' + group + '/report.json')),
    })),
    ...extended,
  ]
}

if (import.meta.main) {
  const name = process.argv[2]
  if (name === 'verify') {
    const encoded = Object.fromEntries(groups.map(group => [group, process.env[group.toUpperCase()]]))
    const result = verifyGroups(encoded, process.env.GITHUB_SHA, report('artifacts/browser-inventory.json'))
    mkdirSync('artifacts/normalized-browser-extended', { recursive: true })
    writeFileSync('artifacts/normalized-browser-extended/skip-coverage.json', JSON.stringify(result, null, 2) + '\n')
    assert.ok(result.passed, JSON.stringify(result.uncovered.concat(result.failed, result.invalidReports)))
    console.log('Verified complete browser inventory. Dedicated fixtures covered %d skipped cases.', result.covered)
  } else {
    const payload = encodeGroup(name, process.env.GITHUB_SHA, collect(name))
    appendFileSync(process.env.GITHUB_OUTPUT, 'cases=' + payload + '\n')
  }
}
