import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// These hashes come from successful jobs, independently of the downloaded draft.
// A failed-job rerun can reuse successful jobs from an earlier attempt in this run.
export async function verifyHandoff(directory, env) {
  const { GITHUB_SHA: sha, GITHUB_RUN_ID: runId, GITHUB_REF: ref, GITHUB_REPOSITORY: repo } = env
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^[1-9]\d*$/.test(runId) || !repo || !ref?.startsWith('refs/tags/v')) {
    throw new Error('缺少有效的标签、提交或检查记录')
  }
  async function match(name, expected) {
    if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('缺少检查任务提供的文件摘要 ' + name)
    const hash = createHash('sha256')
    for await (const data of createReadStream(join(directory, name))) hash.update(data)
    if (hash.digest('hex') !== expected) throw new Error('下载内容与本次检查不一致 ' + name)
  }
  await match('release-manifest.json', env.MANIFEST_SHA)
  const manifest = JSON.parse(await readFile(join(directory, 'release-manifest.json'), 'utf8'))
  if (manifest.releaseSha !== sha || manifest.ci?.runId !== runId || manifest.ci.repository !== repo ||
      manifest.sourceBranch !== 'main' || ref !== 'refs/tags/v' + manifest.releaseVersion ||
      !/^[0-9A-Za-z.-]+$/.test(manifest.releaseVersion) ||
      manifest.archive !== 'mbox-normalized-' + manifest.releaseVersion + '-' + sha.slice(0, 7) + '.tar.gz') {
    throw new Error('发布包与标签、仓库、提交或检查批次不一致')
  }
  await match('quality-evidence-' + sha + '.tar.gz', env.QUALITY_SHA)
  await match('runtime-quality-' + sha + '.tar.gz', env.RUNTIME_SHA)
  await match(manifest.archive, manifest.archiveSha256)
  const migration = JSON.parse(await readFile(join(directory, 'migration-manifest.json'), 'utf8'))
  if (JSON.stringify(migration) !== JSON.stringify(manifest.migration)) throw new Error('数据库变更清单不一致')
}

export async function verifyLedger(directory, ledgerPath, tag, runtimeDir) {
  const read = async path => JSON.parse(await readFile(path, 'utf8'))
  const manifest = await read(join(directory, 'release-manifest.json'))
  const ledger = await read(ledgerPath)
  const migration = await read(join(directory, 'migration-manifest.json'))
  if (JSON.stringify(migration) !== JSON.stringify(manifest.migration)) throw new Error('数据库变更清单不一致')
  if (!/^v[0-9]/.test(tag) || tag !== 'v' + manifest.releaseVersion || manifest.sourceBranch !== 'main' ||
      ledger.source?.ref !== 'refs/tags/' + tag || ledger.source.commitSha !== manifest.releaseSha ||
      ledger.source.dirty !== false || ledger.version !== manifest.releaseVersion ||
      !/^[1-9]\d*$/.test(manifest.ci?.runId) || ledger.ci?.runId !== manifest.ci.runId ||
      !manifest.ci.repository || ledger.project !== manifest.ci.repository ||
      ledger.environment?.scope !== 'full' || ledger.decision !== 'ALLOW' ||
      !['quality','normalized_database','normalized_browser','performance','image'].every(id =>
        ledger.testRuns?.some(gate => gate.id === id && gate.required === true && gate.status === 'pass'))) {
    throw new Error('需要同仓库、同标签、同提交、同批次的完整成功记录')
  }
  for (const [file, mode] of [['client-observed-load', 'http_isolated_postgres'],
    ['normalized-browser-startup', 'real_browser_isolated_postgres']]) {
    const report = await read(join(runtimeDir, file + '.json'))
    if (report.run?.sourceCommitSha !== manifest.releaseSha || report.run?.evidenceEligible !== true ||
        report.run?.mode !== mode || report.gate?.passed !== true) throw new Error(file + ' 结果不属于本提交或未通过')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--ledger') {
    await verifyLedger(...process.argv.slice(3))
  } else {
    await verifyHandoff('release-artifact', process.env)
  }
  console.log('所选发布资料与本次标签检查一致。')
}
