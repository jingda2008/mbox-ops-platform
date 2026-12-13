import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { audit, assessAudit } from './ci-dependency-audit.mjs'
import { describeFix, fixPlan } from './release-fix.mjs'
import { verifyHandoff, verifyLedger } from './verify-release-handoff.mjs'

const read = path => readFileSync(path, 'utf8')
const ci = read('.github/workflows/ci.yml')
const release = read('.github/workflows/release.yml')
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-flow-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('release is downstream of successful tag verification only and cannot overwrite published packages', () => {
  const job = ci.split('\n  package_release:\n')[1]
  assert.match(job, /needs: \[classify, image, verify\]/)
  for (const expression of ["github.event_name == 'push'", "startsWith(github.ref, 'refs/tags/v')", "needs.classify.outputs.scope == 'full'",
    "needs.classify.result == 'success'", "needs.image.result == 'success'", "needs.verify.result == 'success'", '!cancelled()']) {
    assert.ok(job.includes(expression))
  }
  assert.match(job, /uses: \.\/.github\/workflows\/release\.yml/)
  assert.match(release, /on:\n  workflow_call:/)
  assert.doesNotMatch(release, /gh run list|sleep 10|\n  push:/)
  assert.match(release, /name: production/)
  assert.match(release, /VERIFIED_RUN_ID: \$\{\{ github.run_id \}\}/)
  for (const key of ['manifest_sha', 'quality_sha', 'runtime_sha']) {
    assert.ok(ci.includes('echo "' + key + '='))
    assert.ok(job.includes('.outputs.' + key))
    assert.ok(release.includes('inputs.' + key))
  }
  assert.equal(ci.match(/--json isDraft/g)?.length, 2)
  assert.ok(release.indexOf('node scripts/verify-release-handoff.mjs\n') > 0)
  assert.ok(release.indexOf('node scripts/verify-release-handoff.mjs\n') < release.indexOf('tar -xzf'))
  assert.ok(release.indexOf('node scripts/verify-release-handoff.mjs --ledger') < release.indexOf('gh release edit'))
})

test('network errors get bounded retries; confirmed findings and unknown output stop immediately', async () => {
  const reply = high => ({ status: high ? 1 : 0, stdout: JSON.stringify({ metadata: { vulnerabilities: {
    critical: 0, high, moderate: 0, low: 2 } } }) })
  const network = { status: 1, stderr: 'npm error code ECONNRESET' }
  const waits = []
  const replies = [network, {status: 1, stdout: '{"error":{"code":"E503"}}'}, reply(0)]
  await audit(() => replies.shift(), ms => waits.push(ms))
  assert.deepEqual(waits, [5000,15000])
  assert.equal(replies.length, 0)
  let count = 0
  await assert.rejects(audit(() => { count++; return network }, () => {}), /暂停发布/)
  assert.equal(count, 3)
  for (const response of [reply(1), { ...reply(1), stderr: 'ECONNRESET' }, { status: 1, stdout: '{}' },
    { status: 0, stdout: '' }, { status: 1, stderr: 'E401' }]) {
    let calls = 0
    await assert.rejects(audit(() => { calls++; return response }, () => assert.fail()))
    assert.equal(calls, 1)
  }
  assert.equal(assessAudit({ ...reply(1), status: 0 }), 'blocked')
})

test('fix preview sees committed, staged, reversed, deleted and untracked paths without modifying the branch', t => {
  const cwd = scratch(t)
  const git = (...args) => execFileSync('git', ['-c','user.email=local@example.invalid','-c','user.name=Local',
    '-c','commit.gpgsign=false', ...args], {cwd,encoding:'utf8'}).trim()
  git('init','-q')
  mkdirSync(join(cwd,'src'))
  const put = (path, text) => writeFileSync(join(cwd,path), text)
  put('src/payments.ts','old')
  git('add','.')
  git('commit','-qm','first')
  const base = git('rev-parse','HEAD')
  assert.equal(fixPlan(cwd,base).risk.paths.length,0)
  put('src/App.css','body {}')
  git('add','.')
  git('commit','-qm','css')
  assert.equal(fixPlan(cwd,base).risk.scope,'ui')
  for (const event of ['workflow_dispatch', 'push']) {
    const classification = JSON.parse(execFileSync(process.execPath, [join(process.cwd(),'scripts/classify-ci-scope.mjs'),
      '--base',base,'--head','HEAD','--event',event,'--ref','refs/tags/'+tag], {cwd,env:{PATH:process.env.PATH}}))
    assert.equal(classification.scope,'full')
    assert.equal(classification.releaseArtifactRequired,event==='push')
  }
  assert.match(ci,/Stage checksummed tag evidence[^\n]*\n +id: seal\n +if: success\(\) && github.event_name == 'push'/)
  put('src/payments.ts','new')
  git('add','.')
  put('src/payments.ts','old')
  put('untracked.txt','extra')
  const status = git('status','--porcelain')
  const plan = fixPlan(cwd,base)
  assert.equal(plan.risk.scope,'full')
  assert.deepEqual(plan.risk.paths,['src/App.css','src/payments.ts','untracked.txt'])
  assert.match(describeFix(plan,'1.2.3',true),/同名标签/)
  assert.equal(git('status','--porcelain'),status)
  rmSync(join(cwd,'src/payments.ts'))
  git('add','-u')
  assert.ok(fixPlan(cwd,base).risk.paths.includes('src/payments.ts'))
})

const sha = 'b'.repeat(40)
const hash = data => createHash('sha256').update(data).digest('hex')
const tag = 'v1.0.0-rc.1'
const runId = '123'
const repo = 'example/app'
const manifest = { releaseSha: sha, sourceBranch:'main', releaseVersion: tag.slice(1), archive:'mbox-normalized-1.0.0-rc.1-bbbbbbb.tar.gz',
  archiveSha256:hash('image'), ci:{runId, repository:repo, runAttempt:'1'}, migration:{ count:1 } }
function fixture(dir) {
  const put = (name,data) => writeFileSync(join(dir,name), typeof data === 'string' ? data : JSON.stringify(data))
  put('release-manifest.json',manifest)
  put('migration-manifest.json',manifest.migration)
  put(manifest.archive,'image')
  put('quality-evidence-'+sha+'.tar.gz','quality')
  put('runtime-quality-'+sha+'.tar.gz','runtime')
  return put
}

test('handoff accepts reuse within the same run but rejects stale, missing or mixed artifacts', async t => {
  const dir = scratch(t)
  const put = fixture(dir)
  const env = { GITHUB_SHA:sha, GITHUB_REPOSITORY:repo, GITHUB_REF:'refs/tags/'+tag, GITHUB_RUN_ID:runId, GITHUB_RUN_ATTEMPT:'2',
    MANIFEST_SHA:hash(JSON.stringify(manifest)), QUALITY_SHA:hash('quality'), RUNTIME_SHA:hash('runtime') }
  await verifyHandoff(dir,env)
  for (const key of Object.keys(env).filter(key => key !== 'GITHUB_RUN_ATTEMPT')) {
    await assert.rejects(verifyHandoff(dir,{...env,[key]:''}))
  }
  await assert.rejects(verifyHandoff(dir,{...env,GITHUB_RUN_ID:'999'}))
  await assert.rejects(verifyHandoff(dir,{...env,GITHUB_REF:'refs/heads/main'}))
  await assert.rejects(verifyHandoff(dir,{...env,QUALITY_SHA:env.RUNTIME_SHA}))
  put('migration-manifest.json',{count:2})
  await assert.rejects(verifyHandoff(dir,env),/数据库/)
  put('migration-manifest.json',manifest.migration)
  put(manifest.archive,'replaced')
  await assert.rejects(verifyHandoff(dir,env),/不一致/)
})

test('deployment rejects incomplete, stale or reduced checks even under the right version number', async t => {
  const dir = scratch(t)
  const put = fixture(dir)
  const ledger = {source:{commitSha:sha,ref:'refs/tags/'+tag,dirty:false},environment:{scope:'full'},ci:{runId},
    version:tag.slice(1), project:repo,decision:'ALLOW',testRuns:['quality','normalized_database','normalized_browser','performance','image']
      .map(id=>({id,required:true,status:'pass'}))}
  const runtime = mode => ({run:{sourceCommitSha:sha,evidenceEligible:true,mode},gate:{passed:true}})
  put('client-observed-load.json',runtime('http_isolated_postgres'))
  put('normalized-browser-startup.json',runtime('real_browser_isolated_postgres'))
  const check = changes => {
    put('ledger.json',{...ledger,...changes})
    return verifyLedger(dir,join(dir,'ledger.json'),tag,dir)
  }
  await check({})
  for (const change of [{ci:{runId:'888'}},{decision:'DENY'},{testRuns:ledger.testRuns.slice(0,-1)},
    {environment:{scope:'docs'}},{source:{...ledger.source,dirty:true}},{source:{...ledger.source,ref:'refs/heads/main'}}]) {
    await assert.rejects(check(change))
  }
  put('client-observed-load.json',{ ...runtime('http_isolated_postgres'),gate:{passed:false} })
  await assert.rejects(check({}),/client-observed-load/)
})

test('unknown dry-run flags stop before any remote tool and local validation never fetches missing files', t => {
  const dir = scratch(t)
  for (const name of ['gh','ssh','rsync','scp','node']) {
    writeFileSync(join(dir,name),'#!/bin/sh\ntouch "$TOUCHED"\nexit 1\n',{mode:0o700})
  }
  const touched = join(dir,'called')
  const run = mode => spawnSync('bash',['deploy/aliyun/deploy-release.sh'],{encoding:'utf8',
    env:{PATH:dir+':'+process.env.PATH,HOME:dir,TOUCHED:touched,MBOX_RELEASE_TAG:tag,
      MBOX_RELEASE_BUNDLE_DIR:join(dir,'absent'),MBOX_DEPLOY_DRY_RUN:mode}})
  for (const mode of ['','yes','true','false','01',' 1','Local']) {
    assert.equal(run(mode).status,2)
    assert.equal(existsSync(touched),false)
  }
  rmSync(join(dir,'node'))
  const missing = run('local')
  assert.equal(missing.status,1)
  assert.match(missing.stderr,/本地缺少/)
  assert.equal(existsSync(touched),false)
})

test('a full local package check cannot use stale extracted data, touch deployment services or modify the package', async t => {
  const { qualityPolicyDigest } = await import('./verify-quality-evidence.mjs')
  const policy = JSON.parse(read('docs/quality-policy-mbox-v1.json'))
  const profile = 'mbox-full-release-v1'
  const dir = scratch(t)
  const put = fixture(dir)
  const scripts = ['deploy-release.sh','activate-release.sh','rollback-activated-release.sh','verify-public-app.sh',
    'stage-release-evidence.sh','upload-oss-verified.sh','send-sls-events.sh','prune-oss-images.sh','release-state.sh',
    'normalize-runtime-env.sh','backup-postgres.sh','restore-postgres.sh','maintenance-bootstrap.sh','maintenance-bootstrap.py',
    'maintenance-ingress.mjs','publish-native-update.py','commercial-worker-adapters.mjs']
  const entry = (file, data) => { put(file,data); return {file,sha256:hash(data)} }
  put('release-manifest.json', {
    ...manifest, imageTag:'fixture',imageDigest:'sha256:'+hash('fixture'), platformImageDigest:'sha256:'+hash('platform'),
    deploymentScope:{kind:'normalized-staff-service-database',includes:['normalized-web','normalized-server','normalized-database'],excludes:['wechat-miniprogram']},
    configuration:{store:entry('store.json','{}'),catalog:entry('catalog.json','{}')},
    deploymentScripts:Object.fromEntries(scripts.map(file=>[file.replace(/\.sh$/,'').replaceAll('-','_'),entry(file,read('deploy/aliyun/'+file))])),
  })
  const environment = {id:'github-actions:123',name:'github-actions',scope:'full'}
  const gate = {required:true,status:'pass',artifactStatus:'available',validityStatus:'valid',evidence:['artifact:test-123']}
  const testRuns = ['quality','normalized_database','normalized_browser','performance','image'].map(id =>
    ({...gate,id,kind:id,total:1,passed:1,failed:0,blocked:0,notRun:0}))
  const performance = Object.entries(policy.profiles[profile].performance).map(([id,limits])=>({
    ...gate,id,limits,environmentRef:environment.id,conclusionLevel:'regression',samples:300,successful:300,failures:0,
    p50Ms:1,p95Ms:2,p99Ms:3,maxMs:4,workload:{profile:'test',model:'open-arrival-rate',targetRps:1,
      achievedLaunchRps:1,maxConcurrency:1,schedulingDelayP95Ms:1},
  }))
  function archive(prefix, files) {
    const folder = join(dir,prefix)
    mkdirSync(folder)
    const sums = []
    for (const [file, object] of Object.entries(files)) {
      const bytes = JSON.stringify(object)
      writeFileSync(join(folder,file),bytes)
      sums.push(hash(bytes)+'  '+file)
    }
    writeFileSync(join(folder,'SHA256SUMS'),sums.join('\n')+'\n')
    const name = prefix+'-'+sha+'.tar.gz'
    execFileSync('tar',['-czf',join(dir,name),'-C',folder,'.'])
    put(name+'.sha256',hash(readFileSync(join(dir,name)))+'  '+name+'\n')
  }
  archive('quality-evidence', {'ci-quality-evidence.json':{
    schemaVersion:2,project:repo,version:tag.slice(1),qualityProfile:{id:profile,policyRef:policy.id+'@sha256:'+qualityPolicyDigest(policy)},
    generatedAt:new Date().toISOString(),decision:'ALLOW',source:{commitSha:sha,dirty:false,ref:'refs/tags/'+tag},
    environment,ci:{provider:'github-actions',runId},testRuns,performance,requiredGateIds:[...testRuns,...performance].map(x=>x.id),
  }})
  const runtime = mode => ({run:{mode,sourceCommitSha:sha,evidenceEligible:true},gate:{passed:true}})
  archive('runtime-quality',{'client-observed-load.json':runtime('http_isolated_postgres'),
    'normalized-browser-startup.json':runtime('real_browser_isolated_postgres')})
  const bin = join(dir,'bin')
  mkdirSync(bin)
  const touched = join(bin,'called')
  for (const name of ['gh','ssh','scp','rsync','docker','curl']) {
    writeFileSync(join(bin,name),'#!/bin/sh\ntouch "$TOUCHED"\nexit 1\n',{mode:0o700})
  }
  const check = (extra={}) => spawnSync('bash',['deploy/aliyun/deploy-release.sh'],{encoding:'utf8',
    env:{PATH:bin+':'+process.env.PATH,HOME:dir,TOUCHED:touched,MBOX_RELEASE_TAG:tag,
      MBOX_RELEASE_BUNDLE_DIR:dir,MBOX_DEPLOY_DRY_RUN:'local',...extra}})
  const ok = check()
  assert.equal(ok.status,0,ok.stdout+ok.stderr)
  assert.match(ok.stdout,/dry_run=local_bundle_verified/)
  assert.equal(existsSync(join(dir,'verified-ci-evidence')),false)
  assert.equal(existsSync(join(dir,'release-metadata')),false)
  assert.notEqual(check({MBOX_CI_RUN_ID:'777'}).status,0)
  mkdirSync(join(dir,'verified-ci-evidence/runtime'),{recursive:true})
  put('verified-ci-evidence/runtime/SHA256SUMS','')
  rmSync(join(dir,'runtime-quality-'+sha+'.tar.gz'))
  assert.notEqual(check().status,0)
  assert.equal(existsSync(touched),false)
})

test('a supplied run number cannot bypass the published tag and successful CI checks', () => {
  const deploy = read('deploy/aliyun/deploy-release.sh')
  const gate = deploy.slice(deploy.indexOf('manifest_run_id=$(read_manifest'), deploy.indexOf('# Re-extract into a fresh'))
  const valid = {databaseId:Number(runId),headBranch:tag,headSha:sha,status:'completed',conclusion:'success'}
  const run = (rows, draft='false') => spawnSync('bash',['-ec',`
    set -uo pipefail
    read_manifest() { echo "$MBOX_CI_RUN_ID"; }
    gh() {
      case "$1" in
        release) printf '%s' "$DRAFT" ;;
        run) printf '%s' "$ROWS" ;;
        *) exit 3 ;;
      esac
    }
    ${gate}
    echo verified
  `], {encoding:'utf8',env:{PATH:process.env.PATH, MBOX_CI_RUN_ID:runId, MBOX_RELEASE_TAG:tag,
    release_sha:sha,dry_run:'0',DRAFT:draft,ROWS:JSON.stringify(rows)}})
  const accepted = run([valid])
  assert.equal(accepted.status,0,accepted.stderr)
  assert.notEqual(run([valid],'true').status,0)
  for (const patch of [{databaseId:777},{headBranch:'main'},{headSha:'a'.repeat(40)},{status:'in_progress'},
    {conclusion:'failure'},{conclusion:'cancelled'}]) assert.notEqual(run([{...valid,...patch}]).status,0)
  assert.notEqual(run([]).status,0)
})

test('public and candidate verification require one coherent ready response before proceeding', () => {
  const activate = read('deploy/aliyun/activate-release.sh')
  const check = activate.slice(activate.indexOf('printf \'%s\' "${candidate_ready}" |'), activate.indexOf('\ncandidate_ip=$(docker inspect "${candidate}"', activate.indexOf('printf \'%s\' "${candidate_ready}" |')))
  const publicScript = read('deploy/aliyun/verify-public-app.sh')
  const start = publicScript.indexOf('target_route_failures=0')
  assert.ok(start > 0)
  const shell = publicScript.slice(start)
  const ok = JSON.stringify({status:'ready',commitSha:sha,releaseImageDigest:'digest',schemaFlavor:'normalized-core-v1',
    schemaVersion:'034',deploymentTier:'production',runtimeRole:'normal',writeEnabled:true})
  for (const script of [check,shell]) {
    assert.match(script,/jq -se/)
    const run = result => spawnSync('bash',['-ec',`
      set -uo pipefail
      expected_sha="$release_sha" expected_tier=production deployment_tier=production public_url=test
      attempts=1 contract_migration=0 require_extended_identity=1 expected_schema_version=34
      curl() { printf '%s' "$candidate_ready"; }
      sleep() { :; }
      verify_all_app_shells() { return 0; }
      ${script}
    `],{encoding:'utf8',env:{PATH:process.env.PATH,candidate_ready:result,release_sha:sha,expected_digest:'digest'}})
    const good = run(ok)
    assert.equal(good.status,0,good.stderr)
    for (const bad of ['','{',ok+'\n'+ok,'{}\n'+ok,ok.replace('"034"','null'),ok.replace('"034"','34.5')]) {
      assert.notEqual(run(bad).status,0)
    }
  }
})
