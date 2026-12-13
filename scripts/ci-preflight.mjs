import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function checkManifest(manifest, lock) {
  const pinned = lock.packages?.['']
  if (!pinned) throw new Error('缺少依赖锁文件根记录')
  for (const key of ['name', 'version', 'engines', 'dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    if (!isDeepStrictEqual(manifest[key], pinned[key])) throw new Error('依赖锁文件与项目配置不一致，检查 ' + key)
  }
  for (const key of ['check', 'build:normalized', 'test:normalized:postgres', 'test:e2e:normalized', 'release:miniprogram:test']) {
    if (!manifest.scripts?.[key]?.trim()) throw new Error('缺少必要验证命令 ' + key)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = path => JSON.parse(readFileSync(path, 'utf8'))
  checkManifest(read('package.json'), read('package-lock.json'))
  const run = (tool, ...args) => execFileSync(tool, args, { stdio: 'inherit' })
  if (process.env.GITHUB_REF_TYPE === 'tag') {
    run('git', 'merge-base', '--is-ancestor', 'HEAD', 'origin/main')
  }
  for (const check of ['verify-release-metadata', 'verify-commercialization-checklist', 'verify-release-incident-register']) {
    run(process.execPath, 'scripts/' + check + '.mjs')
  }
  for (const script of ['activate-release', 'deploy-release', 'release-state', 'rollback-activated-release', 'backup-postgres', 'restore-postgres']) {
    run('bash', '-n', 'deploy/aliyun/' + script + '.sh')
  }
  console.log('快速检查通过。已核对依赖声明、版本与门店配置、历史故障检查项及部署脚本语法。')
}
