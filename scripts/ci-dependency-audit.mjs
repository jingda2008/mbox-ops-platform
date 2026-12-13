import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const transient = /\b(?:EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EPIPE|E429|E50[0234]|429|50[0234])\b/i
const levels = ['moderate', 'high', 'critical']

export function assessAudit({ status, stdout, stderr, error }) {
  let report
  try { report = JSON.parse(stdout) } catch { /* some registry outages only produce stderr */ }
  const totals = report?.metadata?.vulnerabilities
  if (totals && levels.every(key => Number.isSafeInteger(totals[key]) && totals[key] >= 0)) {
    if (levels.some(key => totals[key] > 0)) return 'blocked'
    if (status === 0 && !error && !report.error) return 'pass'
  }
  if (status !== 0 && transient.test([error?.code, report?.error?.code, report?.error?.summary, stderr].join(' '))) {
    return 'retry'
  }
  return 'invalid'
}

export async function audit(run, sleep = delay) {
  const pauses = [5000, 15000]
  for (let i = 0; ; i++) {
    const response = run()
    const result = assessAudit(response)
    if (result === 'pass') return
    if (result === 'blocked') {
      const issues = JSON.parse(response.stdout).vulnerabilities ?? {}
      const names = Object.entries(issues).filter(([, issue]) => levels.includes(issue?.severity))
        .map(([name]) => name.replace(/[^a-z0-9@._/-]/gi, '')).slice(0, 20)
      throw new Error('依赖检查发现中等或更高等级问题。请运行 npm audit --audit-level=moderate 核对并修复。' + names.join('、'))
    }
    if (result !== 'retry' || i === pauses.length) {
      throw new Error('无法确认依赖检查结果，暂停发布。请检查网络、源配置和安装状态后重跑失败任务。')
    }
    console.warn('依赖检查网络异常，' + pauses[i] / 1000 + ' 秒后重试。')
    await sleep(pauses[i])
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await audit(() => spawnSync('npm', ['audit', '--audit-level=moderate', '--json', '--fetch-retries=0', '--fetch-timeout=30000'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 45000 }))
  console.log('生产与开发依赖检查通过。')
}
