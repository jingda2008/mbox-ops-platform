import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const checks = {
  classify: '快速检查和变更分类', docs: '文档', quality: '项目与发布规则', fast_quality: '项目构建及小程序',
  normalized_database: '交易、库存、积分和新旧客户端', normalized_browser: '浏览器场景完整性',
  performance: '接口负载', image: '正式镜像',
}
const scopes = { full: '完整验证', ui: '页面展示', frontend: '页面入口', docs: '文档', miniprogram: '小程序展示' }
const states = { success: '通过', failure: '失败', cancelled: '已取消', skipped: '未运行' }

export function verificationSummary(scope, results, status, tag) {
  const required = ['classify']
  if (scope === 'full') required.push('quality', 'normalized_database', 'normalized_browser', 'performance')
  else if (scope === 'docs') required.push('docs')
  else if (scope === 'miniprogram') required.push('fast_quality')
  else required.push('fast_quality', 'normalized_browser')
  if (tag) required.push('image')
  const valid = Object.hasOwn(scopes, scope) && status === 'success' && (!tag || scope === 'full')
    && required.every(key => results[key] === 'success')
    && Object.keys(checks).every(key => required.includes(key) || results[key] === 'skipped')
  const lines = [
    '## ' + (valid ? (tag ? '版本验证通过，待核验发布包，部署前仍需核对营业状态' : '代码验证通过，尚未部署') : '验证未通过，暂停发布'),
    '', '本次范围为' + (scopes[scope] ?? '未确定') + '。', '',
    '| 项目 | 结果 |', '| --- | --- |',
  ]
  for (const [key, title] of Object.entries(checks)) {
    if (results[key] === 'skipped' && !required.includes(key)) continue
    lines.push('| ' + title + ' | ' + (states[results[key]] ?? '缺少结果') + ' |')
  }
  if (!valid) {
    const failed = required.filter(key => ['failure','cancelled'].includes(results[key]))
    lines.push('', failed.length ? '请先查看失败任务的日志，包括' + failed.map(key => checks[key]).join('、') + '。'
      : '请检查缺失任务、版本标识和验证记录是否一致。')
  }
  return lines.join('\n') + '\n'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  const results = Object.fromEntries(Object.keys(checks).map(key => [key, env[key.toUpperCase() + '_RESULT']]))
  appendFileSync(env.GITHUB_STEP_SUMMARY, verificationSummary(env.SCOPE, results, env.VERIFY_STATUS, env.GITHUB_REF_TYPE === 'tag' && env.GITHUB_EVENT_NAME === 'push'))
}
