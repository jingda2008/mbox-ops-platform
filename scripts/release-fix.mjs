import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { classifyChangedPaths, isDocumentationPath } from './ci-change-scope.mjs'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
const labels = { full: '全量', ui: '页面展示', frontend: '网页入口', docs: '文档', miniprogram: '微信展示' }

export function fixPlan(cwd, reference = 'origin/main') {
  const target = git(cwd, 'rev-parse', '--verify', '--end-of-options', reference + '^{commit}').trim()
  const base = git(cwd, 'merge-base', target, 'HEAD').trim()
  const files = (...args) => git(cwd, ...args).split('\0').filter(Boolean)
  const diff = (...args) => files('diff', '--name-only', '--no-renames', '-z', ...args, '--')
  // Include staged changes even when a later unstaged edit undoes them.
  const committed = diff(base, 'HEAD')
  const pending = [...diff('--cached'), ...diff(), ...files('ls-files', '--others', '--exclude-standard', '-z')]
  const risk = classifyChangedPaths([...committed, ...pending])
  const code = risk.paths.filter(path => !isDocumentationPath(path))
  const touches = pattern => code.some(path => pattern.test(path))
  const checks = []
  if (touches(/^miniprogram\//)) checks.push('check:miniprogram', 'test:miniprogram:layout')
  if (touches(/^alipay-miniprogram\//)) checks.push('check:alipay-miniprogram')
  if (touches(/^(src|public|tests\/e2e)\//)) checks.push('typecheck:web')
  if (touches(/^(server|database|src\/shared)\//)) checks.push('typecheck:server')
  if (touches(/^(\.github|deploy|scripts)\/|^package(-lock)?\.json$/)) checks.push('ci:classifier:test')
  return { base, behind: target !== base, risk, checks, committed: committed.length,
    pending: new Set(pending).size, unrelated: committed.length > 0 && pending.length > 0 }
}

export function describeFix(plan, version, used) {
  const { risk } = plan
  const lines = [
    '本地预查 · 比较起点 ' + plan.base.slice(0, 12) + ' · 已提交涉及 ' + plan.committed + ' 个文件，未提交涉及 ' + plan.pending + ' 个文件。',
    risk.paths.length ? '预计合并前检查范围为' + labels[risk.scope] + '。正式标签仍需全量检查。' : '未发现改动。请核对比较起点。',
  ]
  if (plan.behind) lines.push('比较分支已有新提交。合并前请更新基线并复测。')
  if (plan.unrelated) lines.push('分支已有改动。单独修复时请从已核对的主线或线上版本新建分支，只带入目标修复。')
  if (risk.migrationChanged) lines.push('涉及数据库变更，需确认备份、兼容性和恢复方案。')
  if (used && risk.paths.length) lines.push('本地已有同名标签 v' + version + '。如需发布新后台版本，请更新版本号和发布记录。')
  if (risk.paths.some(path => /^(alipay-)?miniprogram\//.test(path))) lines.push('小程序的上传、提审和正式发布分开确认。')
  if (risk.paths.length) lines.push('本地先跑快速检查' + plan.checks.map(name => '、' + name).join('') + '。')
  lines.push('本地结果仅用于排查。还需复现原问题、验证修复并核对云端检查。')
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  const baseFlag = argv.indexOf('--base')
  const reference = baseFlag === -1 ? 'origin/main' : argv.splice(baseFlag, 2)[1]
  if (!reference || argv.some(arg => arg !== '--plan')) throw new Error('用法 npm run release:fix -- [--plan] [--base 提交或标签]')
  const cwd = process.cwd()
  const plan = fixPlan(cwd, reference)
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  console.log(describeFix(plan, version, Boolean(git(cwd, 'tag', '--list', 'v' + version).trim())))
  if (argv.includes('--plan') || !plan.risk.paths.length) {
    if (plan.risk.paths.length) console.log(plan.risk.paths.map(path => '  ' + JSON.stringify(path)).join('\n'))
    if (!plan.risk.paths.length && !argv.includes('--plan')) process.exitCode = 1
  } else {
    const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' })
    run(process.execPath, 'scripts/ci-preflight.mjs')
    for (const args of [[plan.base, 'HEAD'], ['--cached'], []]) run('git', 'diff', '--check', ...args, '--')
    for (const check of plan.checks) run('npm', 'run', check)
    console.log('本地预查通过。没有提交、推送或部署。')
  }
}
