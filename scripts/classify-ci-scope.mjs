import { execFileSync } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { classifyChangedPaths } from './ci-change-scope.mjs'

function option(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

const event = option('event') ?? process.env.GITHUB_EVENT_NAME ?? 'local'
const ref = option('ref') ?? process.env.GITHUB_REF ?? ''
const head = option('head') ?? process.env.GITHUB_SHA ?? 'HEAD'
let base = option('base')
const forceFull = event === 'workflow_dispatch' || ref.startsWith('refs/tags/')

if (!base || /^0+$/.test(base)) {
  try {
    base = git('rev-parse', `${head}^`)
  } catch {
    base = undefined
  }
}

let paths = []
if (base) {
  // Include deletions and both sides of a rename. A deleted payment module
  // plus a stylesheet must never be classified as a presentation-only change.
  paths = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, head, '--'], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }).split('\0').filter(Boolean)
}

const result = classifyChangedPaths(paths, { forceFull })
const releaseArtifactRequired = ref.startsWith('refs/tags/v') && event === 'push'
const githubOutput = option('github-output') ?? process.env.GITHUB_OUTPUT
if (githubOutput) {
  await appendFile(githubOutput, [
    `scope=${result.scope}`,
    `docs_only=${String(result.docsOnly)}`,
    `ui_only=${String(result.uiOnly)}`,
    `frontend_only=${String(result.frontendOnly)}`,
    `fast=${String(result.fast)}`,
    `full=${String(result.full)}`,
    `migration_changed=${String(result.migrationChanged)}`,
    `release_artifact_required=${String(releaseArtifactRequired)}`,
    `reason=${result.reason}`,
    '',
  ].join('\n'))
}

process.stdout.write(`${JSON.stringify({ base: base ?? null, head, event, ref, releaseArtifactRequired, ...result }, null, 2)}\n`)
