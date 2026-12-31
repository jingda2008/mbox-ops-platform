import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { inspectEvidenceDirectory } from './verify-sensitive-artifacts.mjs'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

test('formal release freezes a main-reachable tag and builds exactly one deployable image', async () => {
  const ci = await read('../.github/workflows/ci.yml')
  const release = await read('../.github/workflows/release.yml')
  const manifest = await read('./write-release-bundle-manifest.mjs')
  assert.match(ci, /Build production image once/)
  assert.equal((ci.match(/docker\/build-push-action@/g) ?? []).length, 1)
  assert.match(ci, /Reject an off-main release tag before image construction[\s\S]{0,240}merge-base --is-ancestor "\$\{GITHUB_SHA\}" origin\/main/)
  assert.match(release, /merge-base --is-ancestor "\$\{GITHUB_SHA\}" origin\/main/)
  assert.match(manifest, /sourceBranch !== 'main'/)
  assert.match(manifest, /Date\.parse\(frozenAt\)/)
})

test('normalized HTTP acceptance uses the full duration on pull requests and tags', async () => {
  const ci = await read('../.github/workflows/ci.yml')
  assert.match(ci, /Run real normalized HTTP workflows against an isolated database[\s\S]*?DURATION_SECONDS:\s*60/)
  assert.doesNotMatch(ci, /DURATION_SECONDS:\s*\$\{\{\s*github\.event_name\s*==\s*'pull_request'/)
})

test('mini-program stages stay controlled while staff, service and database release is independent', async () => {
  const packageJson = JSON.parse(await read('../package.json'))
  const ci = await read('../.github/workflows/ci.yml')
  const release = await read('../.github/workflows/release.yml')
  const stages = await read('../.github/workflows/miniprogram-release-stage.yml')
  assert.match(packageJson.scripts.check, /release:miniprogram:test/)
  assert.match(packageJson.scripts.check, /check:miniprogram/)
  assert.match(packageJson.scripts['test:commercial'], /MBOX_MINIPROGRAM_RELEASE_STAGE=release npm run release:miniprogram:verify/)
  // npm run check already includes the upload and release semantics suite.
  for (const name of ['quality', 'fast_quality']) {
    const job = ci.split('\n  ' + name + ':\n')[1].split(/\n  \w+:/)[0]
    assert.match(job, /run: npm run check(?: |\n)/)
    assert.doesNotMatch(job, /run: npm run release:miniprogram:test/)
  }
  assert.doesNotMatch(ci, /MBOX_MINIPROGRAM_RELEASE_EVIDENCE_PATH/)
  assert.doesNotMatch(release, /MBOX_MINIPROGRAM_RELEASE_EVIDENCE_PATH/)
  assert.match(stages, /options: \[candidate, upload, release\]/)
  assert.match(stages, /gh release download/)
  assert.match(stages, /MBOX_MINIPROGRAM_RELEASE_STAGE: \$\{\{ inputs\.stage \}\}/)
  assert.match(release, /environment:[\s\S]{0,80}name: production/)
  assert.match(release, /normalized-staff-service-database/)
  assert.match(release, /wechat-miniprogram/)
  assert.doesNotMatch(release, /miniprogram-(?:candidate|upload|release)-evidence/)
  assert.doesNotMatch(release, /MBOX_MINIPROGRAM_RELEASE_(?:STAGE|EVIDENCE|TRUSTED)/)
  assert.match(stages, /environment:[\s\S]{0,80}miniprogram-\$\{\{ inputs\.stage \}\}/)
})

test('deployment manifest and both activation boundaries enforce the backend-only scope', async () => {
  const manifest = await read('./write-release-bundle-manifest.mjs')
  const deploy = await read('../deploy/aliyun/deploy-release.sh')
  const activate = await read('../deploy/aliyun/activate-release.sh')
  for (const source of [manifest, deploy, activate]) {
    assert.match(source, /normalized-staff-service-database/)
    assert.match(source, /normalized-web/)
    assert.match(source, /normalized-server/)
    assert.match(source, /normalized-database/)
    assert.match(source, /wechat-miniprogram/)
  }
})

test('old container credentials and isolation contract must pass before migration and cutover', async () => {
  const activate=await read('../deploy/aliyun/activate-release.sh')
  const preflight=activate.indexOf('if ! verify_previous_runtime_database_identity')
  const migration=activate.indexOf('run_database_maintenance_container dist-normalized/server/verify-normalized-migration-compatibility.js')
  const recheck=activate.indexOf('verify_previous_runtime_database_identity > "${release_dir}/rollback-database-identity-cutover.json"')
  const cutover=activate.indexOf('candidate_deep_verified cutover_started')
  assert.ok(preflight>0 && preflight<migration && recheck>migration && recheck<cutover)
  assert.match(activate,/--emit-container-probe[\s\S]*\| docker exec -i "\$\{active_container\}" node --input-type=module/)
  assert.match(activate,/test "\$\(docker inspect "\$\{active_container\}" --format '\{\{\.Id\}\}'\)" = "\$\{active_container_id\}"/)
  assert.match(activate,/release blocked: prepare and validate a restricted rollback baseline/)
})

test('configuration and migration checks precede every database write and application candidate', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  const deploy = await read('../deploy/aliyun/deploy-release.sh')
  const config = activate.indexOf('verify-normalized-runtime-config.js')
  const migrationCompatibility = activate.indexOf('verify-normalized-migration-compatibility.js')
  const runtimeSchemaReconciliation = activate.indexOf('reconcile_previous_runtime_schema', migrationCompatibility)
  const candidateDatabaseIdentity = activate.indexOf('candidate_database_identity=$(jq', migrationCompatibility)
  const databaseIdentityGate = activate.indexOf('assert_backup_targets_application_database', candidateDatabaseIdentity)
  const writerDrain = activate.indexOf('migration_compatible writer_drained')
  const backup = activate.indexOf('backup_path=$(DATABASE_SERVICE=', writerDrain)
  const maintenancePreflight = activate.indexOf('migrate-normalized.js --verify-only')
  const migrate = activate.indexOf('run_database_maintenance_container dist-normalized/server/migrate-normalized.js\n')
  const provision = activate.indexOf('provision-normalized-release.js')
  const candidate = activate.indexOf('docker "${candidate_docker_args[@]}"', provision)
  assert.ok(config > 0 && config < migrationCompatibility)
  assert.ok(maintenancePreflight > migrationCompatibility && maintenancePreflight < backup)
  assert.match(activate.slice(config,config+150),/--database/)
  assert.match(activate,/run_database_maintenance_container[\s\S]*--user 0:0/)
  assert.match(activate,/--mount "type=bind,src=\$\{database_pgpass_file\},dst=\$\{database_pgpass_file\},readonly"/)
  assert.match(activate,/run_database_maintenance_container dist-normalized\/server\/verify-normalized-migration-compatibility\.js/)
  assert.match(activate,/test "\$\{candidate_login\}" != "\$\{backup_login\}"/)
  assert.match(activate,/test "\$\{candidate_login\}" != "\$\{admin_login\}"/)
  assert.match(activate,/test "\$\{backup_login\}" != "\$\{admin_login\}"/)
  assert.ok(migrationCompatibility < runtimeSchemaReconciliation
    && runtimeSchemaReconciliation < candidateDatabaseIdentity
    && candidateDatabaseIdentity < databaseIdentityGate && databaseIdentityGate < writerDrain
    && writerDrain < backup
    && backup < migrate && migrate < provision && provision < candidate)
  assert.match(activate.slice(config - 500, config + 500), /store_config[^\n]*\/run\/mbox-config\/store\.json/)
  assert.match(activate.slice(config, config + 200), /--store=\/run\/mbox-config\/store\.json/)
  assert.match(activate, /release_state_require "\$\{state_file\}" migration_compatible/)
  assert.match(activate, /release_state_require "\$\{state_file\}" backup_verified/)
  assert.match(activate, /pg_stat_activity[\s\S]*backend_type='client backend'/)
  assert.match(activate, /MBOX_RUNTIME_ROLE=contract_candidate/)
  assert.match(activate, /default_transaction_read_only=on/)
  assert.match(activate, /CONTRACT_CANDIDATE_READ_ONLY|writeEnabled == false/)
  assert.match(activate, /contract-database-and-previous-release-restored/)
  assert.match(activate, /forward-recovery-required/)
  const activeRetry = activate.indexOf('fetch_active_ready_response()')
  const previousReady = activate.indexOf('fetch_active_ready_response "${previous_release_sha}"')
  const publicRetry = activate.indexOf('fetch_public_ready_response()')
  const maintenanceReady = activate.indexOf('fetch_public_ready_response 503')
  assert.ok(activeRetry > 0 && activeRetry < previousReady && previousReady < migrationCompatibility)
  assert.ok(publicRetry > 0 && publicRetry < maintenanceReady)
  assert.ok(maintenanceReady > migrationCompatibility && maintenanceReady < writerDrain)
  assert.match(activate.slice(activeRetry, previousReady), /docker exec "\$\{active_container\}"[\s\S]*127\.0\.0\.1:8787\/api\/ready[\s\S]*runtimeRole == "normal"[\s\S]*writeEnabled == true[\s\S]*workers\.status == "healthy"/)
  assert.doesNotMatch(activate.slice(previousReady, migrationCompatibility), /fetch_public_ready_response 200/)
  assert.match(activate.slice(previousReady, migrationCompatibility), /"" "\$\{previous_deployment_tier\}"/)
  assert.match(activate.slice(migrationCompatibility, candidateDatabaseIdentity), /previous_manifest_schema_version[\s\S]*previous_ready_file[\s\S]*migration-preflight\.json/)
  assert.match(activate.slice(publicRetry, maintenanceReady), /connect-timeout 3[\s\S]*max-time 8[\s\S]*sleep 2/)
  const externalPublicReady = deploy.indexOf('pre_activation_ready=')
  const remoteActivation = deploy.indexOf("'${remote_release_dir}/activate-release.sh'", externalPublicReady)
  assert.ok(externalPublicReady > 0 && externalPublicReady < remoteActivation)
  assert.match(deploy.slice(externalPublicReady, remoteActivation), /connect-timeout 3[\s\S]*max-time 8[\s\S]*\.status == "ready"[\s\S]*deploymentTier == \$tier/)
  const directOriginCheck = deploy.indexOf('public_origin_addresses=')
  const remoteReleaseWrite = deploy.indexOf('install -d -m 0700')
  assert.match(deploy, /MBOX_SSH_HOST is required for a production deployment/)
  assert.match(deploy, /MBOX_PUBLIC_URL is required for a production deployment/)
  assert.ok(directOriginCheck > 0 && directOriginCheck < remoteReleaseWrite)
  assert.match(deploy.slice(directOriginCheck, remoteReleaseWrite), /getent ahostsv4[\s\S]*deployment target mismatch/)
  const rollback=await read('../deploy/aliyun/rollback-activated-release.sh')
  assert.match(rollback,/forward_only_after_contract_cutover[\s\S]*application-only rollback is forbidden/)
  assert.match(rollback,/release\.lock[\s\S]*flock -n 8/)
  assert.ok(rollback.indexOf('flock -n 8') < rollback.indexOf('docker network inspect'))
})

test('database maintenance credentials stay root-only and the frozen backup preserves authority', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  const backup = await read('../deploy/aliyun/backup-postgres.sh')
  const migrationPreflight = await read('../server/verify-normalized-migration-compatibility.ts')
  const ci = await read('../.github/workflows/ci.yml')
  assert.match(activate, /database_maintenance_env=\$\{install_root\}\/secrets\/database-maintenance\.env/)
  assert.match(activate, /stat -c '%u:%a'[^\n]*database_maintenance_env/)
  assert.match(activate, /\)" = 0:600/)
  assert.match(activate, /APPLICATION_DATABASE_SERVICE/)
  assert.match(activate, /BACKUP_DATABASE_SERVICE/)
  assert.match(activate, /ADMIN_DATABASE_SERVICE/)
  assert.match(activate, /PGSERVICEFILE[\s\S]*PGPASSFILE/)
  assert.doesNotMatch(activate, /BACKUP_DATABASE_URL|ADMIN_DATABASE_URL/)
  assert.doesNotMatch(activate, /MBOX_RESTORE_ADMIN_DATABASE_URL=.*release_env/)
  assert.match(activate, /docker exec -i "\$\{active_container\}" node[\s\S]*process\.env\.DATABASE_URL/)
  assert.match(activate, /application_database_identity[\s\S]*runtime_database_identity/)
  assert.match(activate, /application_database_identity[\s\S]*candidate_database_identity/)
  assert.match(migrationPreflight, /databaseIdentity:[\s\S]*serverAddress[\s\S]*serverPort/)
  assert.match(activate, /current_database\(\).*inet_server_addr[\s\S]*backup_database_identity/)
  assert.match(activate, /contract-restore-source\.json[\s\S]*previous-release-manifest\.json[\s\S]*SHA256SUMS/)
  assert.match(backup, /NOT role\.rolsuper AND role\.rolbypassrls/)
  assert.match(backup, /pg_read_all_data/)
  assert.match(backup, /provider_role\.rolname='pg_rds_superuser'[\s\S]*pg_has_role\(role\.oid,provider_role\.oid,'member'\)/)
  assert.match(backup, /default_transaction_read_only=on/)
  assert.match(backup, /--dbname="\$\{database_connection\}"/)
  assert.doesNotMatch(backup, /--no-owner/)
  const restore = await read('../deploy/aliyun/restore-postgres.sh')
  assert.match(restore, /localeProvider[\s\S]*= c/)
  assert.match(restore, /role\.rolsuper OR \([\s\S]*role\.rolcreatedb[\s\S]*role\.rolcreaterole[\s\S]*role\.rolbypassrls/)
  assert.match(restore, /provider_role\.rolname='pg_rds_superuser'[\s\S]*pg_has_role\(role\.oid,provider_role\.oid,'member'\)/)
  assert.match(restore, /NOT role\.rolsuper AND role\.rolbypassrls[\s\S]*pg_read_all_data[\s\S]*provider_role\.rolname='pg_rds_superuser'/)
  assert.match(restore, /database_owner[\s\S]*pg_has_role\(current_user, :'database_owner', 'MEMBER'\)/)
  assert.doesNotMatch(`${backup}\n${restore}`, /--dbname="\$\{(?:DATABASE_URL|ADMIN_DATABASE_URL)\}"/)
  assert.doesNotMatch(`${backup}\n${restore}`, /passwordless DATABASE_URL|test-only/)
  assert.match(ci, /Run every normalized PostgreSQL transaction and RLS test\n\s+env:\n\s+TEST_POSTGRES_CONTAINER: \$\{\{ job\.services\.postgres\.id \}\}\n\s+run: npm run test:normalized:postgres/)
  const legacyBackup = await read('./backup-postgres.sh')
  const legacyRestore = await read('./restore-postgres.sh')
  const runbook = await read('../docs/operations-runbook.md')
  assert.match(legacyBackup, /retired[\s\S]*exit 64/)
  assert.match(legacyRestore, /retired[\s\S]*exit 64/)
  assert.doesNotMatch(`${legacyBackup}\n${legacyRestore}\n${runbook}`, /pg_dump[^\n]*--no-owner/)
  assert.doesNotMatch(`${legacyBackup}\n${legacyRestore}\n${runbook}`, /pg_restore[^\n]*--clean/)
})

test('production worker adapters come from the signed release bundle with immutable read-only evidence', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  const prepare = activate.indexOf('prepare_worker_adapter_mount()')
  const invoke = activate.indexOf('prepare_worker_adapter_mount', prepare + 1)
  const migrationPreflight = activate.indexOf('verify-normalized-migration-compatibility.js')
  const firstCandidate = activate.indexOf('docker run -d', migrationPreflight)
  assert.ok(prepare > 0 && invoke > prepare && invoke < migrationPreflight && migrationPreflight < firstCandidate)
  assert.match(activate, /Destination == "\/app\/worker-adapters" and \.RW == false/)
  assert.match(activate, /\/opt\/mbox\/releases\/\*\/worker-adapters/)
  assert.match(activate, /find "\$\{active_mount_source\}" -type l/)
  assert.match(activate, /stat -c '%U:%G'[\s\S]*root:root/)
  assert.match(activate, /chmod -R a\+rX,go-w/)
  assert.match(activate, /8#444[\s\S]*8#022/)
  assert.match(activate, /hash_worker_adapter_tree\(\)[\s\S]*find \. -mindepth 1 -print0[\s\S]*LC_ALL=C sort -z/)
  assert.match(activate, /printf 'file\\0%s\\0%s\\0%s\\0'/)
  assert.doesNotMatch(activate, /tar --sort=name/)
  assert.match(activate, /install -m 0444.*commercial-worker-adapters\.mjs/)
  assert.match(activate, /worker_adapter_mount_args\[@\]/)
  assert.match(activate, /workerAdapterTreeSha256[\s\S]*readOnly:true/)
  assert.doesNotMatch(activate, /\[ "\$\{health\}" = unhealthy \] && exit 1/)
  assert.match(activate, /invalid_maintenance_keys=\$\(awk[\s\S]*test -z "\$\{invalid_maintenance_keys\}"/)
})

test('database maintenance clients receive only password-free service references in argv', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbox-libpq-argv-'))
  const bin = join(root, 'bin')
  const backups = join(root, 'backups')
  const log = join(root, 'argv.log')
  const service = join(root, 'pg_service.conf')
  const pass = join(root, 'pgpass')
  const secret = 'do-not-leak-password-7b81'
  execFileSync('mkdir', ['-p', bin, backups])
  writeFileSync(service, '[backup]\nhost=127.0.0.1\nport=5432\ndbname=mbox\nuser=backup\n')
  writeFileSync(pass, `127.0.0.1:5432:mbox:backup:${secret}\n`)
  chmodSync(service, 0o600)
  chmodSync(pass, 0o600)
  writeFileSync(join(bin, 'psql'), `#!/bin/sh\nprintf 'psql %s\\n' "$*" >> "$ARGV_LOG"\ncat >/dev/null\nprintf 'authorized\\n'\n`)
  writeFileSync(join(bin, 'pg_dump'), `#!/bin/sh\nprintf 'pg_dump %s\\n' "$*" >> "$ARGV_LOG"\nfor argument in "$@"; do\n  case "$argument" in --file=*) : > "\${argument#--file=}" ;; esac\ndone\n`)
  chmodSync(join(bin, 'psql'), 0o700)
  chmodSync(join(bin, 'pg_dump'), 0o700)
  execFileSync(resolve('deploy/aliyun/backup-postgres.sh'), [], { env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, ARGV_LOG: log,
    DATABASE_SERVICE: 'backup', PGSERVICEFILE: service, PGPASSFILE: pass, BACKUP_DIR: backups,
  } })
  const argv = readFileSync(log, 'utf8')
  assert.match(argv, /--dbname=service=backup/)
  assert.doesNotMatch(argv, new RegExp(secret))
  assert.doesNotMatch(argv, /postgres(?:ql)?:\/\//)
  assert.throws(() => execFileSync(resolve('deploy/aliyun/backup-postgres.sh'), [], { env: {
    ...process.env, PATH: `${bin}:${process.env.PATH}`, ARGV_LOG: log,
    DATABASE_URL: `postgresql://backup:${secret}@127.0.0.1:5432/mbox`, BACKUP_DIR: backups,
  }, stdio: 'pipe' }))
})

test('a private application host prepares a release-bound backup for the OSS evidence relay', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbox-backup-relay-'))
  const installRoot = join(root, 'install')
  const release = join(installRoot, 'releases', 'abcdef0')
  const secrets = join(installRoot, 'secrets')
  const bin = join(root, 'bin')
  const service = join(secrets, 'database-services.conf')
  const pass = join(secrets, 'database.pgpass')
  const maintenance = join(secrets, 'database-maintenance.env')
  const releaseSha = 'a'.repeat(40)
  execFileSync('mkdir', ['-p', release, secrets, bin])
  writeFileSync(join(release, 'release-manifest.json'), JSON.stringify({ releaseSha }))
  writeFileSync(service, '[application]\nhost=db\n[backup]\nhost=db\n')
  writeFileSync(pass, 'db:5432:mbox:backup:secret\n')
  writeFileSync(maintenance, [
    'APPLICATION_DATABASE_SERVICE=application',
    'BACKUP_DATABASE_SERVICE=backup',
    'ADMIN_DATABASE_SERVICE=admin',
    `PGSERVICEFILE=${service}`,
    `PGPASSFILE=${pass}`,
    '',
  ].join('\n'))
  for (const file of [service, pass, maintenance]) chmodSync(file, 0o600)
  writeFileSync(join(bin, 'stat'), '#!/bin/sh\nprintf "0:600\\n"\n')
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
if [ "$1" = inspect ]; then exit 0; fi
if [ "$1" = exec ]; then cat >/dev/null; printf 'mbox|local|5432'; exit 0; fi
exit 64
`)
  writeFileSync(join(bin, 'psql'), `#!/bin/sh
case "$*" in *--command=*) printf 'mbox|local|5432\\n' ;; *) cat >/dev/null; printf 'authorized\\n' ;; esac
`)
  writeFileSync(join(bin, 'pg_dump'), `#!/bin/sh
for argument in "$@"; do case "$argument" in --file=*) printf 'verified-dump\\n' > "\${argument#--file=}" ;; esac; done
`)
  for (const command of ['stat', 'docker', 'psql', 'pg_dump']) chmodSync(join(bin, command), 0o700)
  try {
    execFileSync(resolve('deploy/aliyun/backup-postgres.sh'), ['prepare-relay', release, releaseSha], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        MBOX_INSTALL_ROOT: installRoot,
        MBOX_DATABASE_MAINTENANCE_ENV: maintenance,
      },
      stdio: 'pipe',
    })
    const stage = join(release, 'relay-backup-ready')
    assert.equal(existsSync(join(stage, 'SHA256SUMS')), true)
    assert.equal(readdirSync(stage).length, 4)
    const preparation = JSON.parse(readFileSync(join(stage, 'backup-preparation.json'), 'utf8'))
    assert.equal(preparation.releaseSha, releaseSha)
    assert.equal(preparation.databaseIdentity, 'mbox|local|5432')
    assert.match(preparation.backupName, /^mbox-.*\.dump$/)
    assert.equal(preparation.objectPrefix.endsWith(`/${releaseSha}`), true)
    execFileSync('sha256sum', ['--check', 'SHA256SUMS'], { cwd: stage, stdio: 'pipe' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('diagnostic GitHub artifacts cannot hide tests while formal OSS failures block release', async () => {
  const ci = await read('../.github/workflows/ci.yml')
  const release = await read('../.github/workflows/release.yml')
  const deploy = await read('../deploy/aliyun/deploy-release.sh')
  assert.match(ci, /continue-on-error: true[\s\S]{0,180}actions\/upload-artifact/)
  assert.match(release, /Upload short-lived OSS transfer bundle[\s\S]{0,180}continue-on-error: true/)
  assert.doesNotMatch(deploy, /stage-release-evidence\.sh[^\n]*\|\| true/)
  assert.match(deploy, /stage-release-evidence\.sh/)
})

test('public verification includes root, table QR, reservation and staff deep links', async () => {
  const smoke = await read('./verify-release-smoke.mjs')
  for (const route of ["'/'", "'/guest?table=W01'", "'/reserve'", "'/staff/live'"]) assert.ok(smoke.includes(route))
})

test('candidate deep routes are verified without routing public traffic before cutover', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  const privateVerification = activate.indexOf('http://${candidate_ip}:8787')
  const cutover = activate.indexOf('candidate_deep_verified cutover_started')
  assert.ok(privateVerification > 0 && privateVerification < cutover)
  assert.doesNotMatch(activate.slice(0, cutover), /Caddyfile\.candidate|caddy reload --config \/tmp/)
})

test('cutover routes by verified candidate IP before the previous release is stopped', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  const cutover = activate.indexOf('candidate_deep_verified cutover_started')
  const routedCutover = activate.indexOf('/tmp/Caddyfile.cutover-candidate --adapter caddyfile', cutover)
  const publicVerification = activate.indexOf('verify_release_at "${public_url}" 15', routedCutover)
  const stopPrevious = activate.indexOf('docker stop -t 30 "${active_container}"', publicVerification)
  assert.ok(cutover > 0 && cutover < routedCutover)
  assert.ok(routedCutover < publicVerification && publicVerification < stopPrevious)
  assert.match(activate.slice(0, cutover), /sed "s\/mbox-app:8787\/\$\{candidate_ip\}:8787\/g"/)

  const verifier = await read('../deploy/aliyun/verify-public-app.sh')
  assert.match(verifier, /target_route_failures[\s\S]*-ge "\$\{attempts\}"[\s\S]*sleep 2/)
  assert.doesNotMatch(verifier, /target_route_failures[\s\S]*-ge 2/)
})

test('candidate docker arguments remain non-empty on the production host Bash version', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  assert.doesNotMatch(activate, /candidate_runtime_args/)
  assert.match(activate, /candidate_docker_args=\([\s\S]*?run -d[\s\S]*?--env-file "\$\{release_env\}"/)
  assert.match(activate, /docker "\$\{candidate_docker_args\[@\]\}"/)
  assert.match(activate, /full_candidate_docker_args=\([\s\S]*?run -d[\s\S]*?--env-file "\$\{release_env\}"/)
  assert.match(activate, /docker "\$\{full_candidate_docker_args\[@\]\}"/)
})

test('post-cutover evidence uses the external relay before activation can complete', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  const deploy = await read('../deploy/aliyun/deploy-release.sh')
  for (const kind of ['deployment', 'completion']) {
    assert.match(activate, new RegExp(`\\.${kind}-evidence-relay-ready\\.json`))
    assert.match(deploy, new RegExp(`oss-${kind}-verification\\.json`))
  }
  assert.match(deploy, /post-cutover-\$\{evidence_kind\}/)
  assert.match(activate, /archive_release_evidence[\s\S]*authMode == "EcsRamRole"/)
  assert.match(activate, /ledger_key="\$\{object_prefix\}\/SHA256SUMS"/)
  assert.match(activate, /ledger_sha=\$\(sha256sum "\$\{evidence_directory\}\/SHA256SUMS"/)
  assert.match(activate, /ledger_bytes=\$\(stat -c '%s' "\$\{evidence_directory\}\/SHA256SUMS"/)
  assert.match(activate, /any\(\.objects\[\]; \.key == \$key and \.sha256 == \$sha and \.bytes == \$bytes[\s\S]*expected_count=\$\(\(expected_count \+ 1\)\)/)
  assert.match(activate, /any\(\.objects\[\]; \.key == \$key and \.sha256 == \$sha and \.bytes == \$bytes/)
  assert.match(deploy, /activate-release\.sh[\s\S]*> "\$\{activation_log\}" 2>&1[\s\S]*&/)
  assert.match(deploy, /relay_post_cutover_evidence[\s\S]*deployment[\s\S]*completion/)
  assert.match(deploy, /report_sha=\$\(shasum -a 256 "\$\{relay_local\}\/\$\{report_name\}"/)
  assert.match(deploy, /report_path="\$\{remote_release_dir\}\/\$\{report_name\}"/)
  assert.match(deploy, /report_path="\$\{report_path\}\.\$\{activation_attempt\}"/)
  assert.match(deploy, /staged_report="\$\{report_path\}\.next"/)
  assert.match(activate, /relay_verification_report="\$\{verification_report\}\.\$\{activation_attempt\}"/)
  assert.match(deploy, /scp "\$\{scp_options\[@\]\}" "\$\{relay_local\}\/\$\{report_name\}"[\s\S]*"\$\{ssh_target\}:\$\{staged_report\}"/)
  assert.match(deploy, /sha256sum '\$\{staged_report\}'[\s\S]*activationAttempt[\s\S]*mv -f '\$\{staged_report\}' '\$\{report_path\}'/)
  assert.match(activate, /mv -f "\$\{relay_verification_report\}" "\$\{verification_report\}"/)
  const atomicReportPublish = deploy.indexOf("mv -f '${staged_report}'")
  assert.ok(atomicReportPublish > 0)

  const completionArchive = activate.indexOf('"${completion_evidence}"')
  const canonicalRelease = activate.indexOf('ln -sfn "${release_dir}" "${current_link}"', completionArchive)
  const completedState = activate.indexOf('release_state_transition "${state_file}" evidence_archived completed', canonicalRelease)
  const completeFlag = activate.indexOf('complete=1', completedState)
  assert.ok(completionArchive > 0 && completionArchive < canonicalRelease)
  assert.ok(canonicalRelease < completedState && completedState < completeFlag)
  assert.match(activate, /evidence_relay_wait_seconds=\$\{MBOX_EVIDENCE_RELAY_WAIT_SECONDS:-300\}/)
  assert.ok(deploy.indexOf('wait "${activation_pid}"', atomicReportPublish) > atomicReportPublish)
  assert.ok(deploy.indexOf('relay_post_cutover_evidence \\\n+    completion') < deploy.indexOf('wait "${activation_pid}"'))
})

test('hotfix replacement requires explicit approval bound to both images, container and release', async () => {
  const activate = await read('../deploy/aliyun/activate-release.sh')
  const gate = activate.split('# BEGIN explicit previous-runtime reconciliation gate')[1]
    .split('# END explicit previous-runtime reconciliation gate')[0]
  const directory = mkdtempSync(join(tmpdir(), 'mbox-runtime-attestation-'))
  const digest = (value) => `sha256:${value.repeat(64)}`
  const approval = {
    schemaVersion: 1,
    operatorDecision: 'user-authorized-hotfix-replacement',
    targetReleaseSha: 'a'.repeat(40), previousReleaseSha: 'b'.repeat(40),
    archivedPlatformImageDigest: digest('c'), runtimePlatformImageDigest: digest('d'),
    containerId: 'e'.repeat(64), observedAt: '2026-09-17T00:00:00Z',
  }
  const env = {
    ...process.env, release_dir: directory, release_sha: approval.targetReleaseSha,
    previous_release_sha: approval.previousReleaseSha,
    previous_archived_platform_image_digest: approval.archivedPlatformImageDigest,
    previous_platform_image_digest: approval.archivedPlatformImageDigest,
    active_platform_image_digest: approval.runtimePlatformImageDigest,
    active_container_id: approval.containerId, reconcile_previous_runtime: '1',
  }
  const run = (overrides = {}) => execFileSync('bash', ['-ec', gate + '\nprintf "%s" "$previous_platform_image_digest"'],
    { env: { ...env, ...overrides }, stdio: ['ignore', 'pipe', 'pipe'] }).toString()
  const write = (value) => writeFileSync(join(directory, 'previous-runtime-attestation.json'), JSON.stringify(value))
  try {
    assert.throws(() => run())
    write(approval)
    assert.deepEqual(await inspectEvidenceDirectory(directory), [])
    assert.equal(run(), approval.runtimePlatformImageDigest)
    assert.throws(() => run({ reconcile_previous_runtime: '0' }))
    assert.equal(run({ reconcile_previous_runtime: '0', active_platform_image_digest: digest('c') }), digest('c'))
    for (const key of ['targetReleaseSha', 'previousReleaseSha', 'archivedPlatformImageDigest',
      'runtimePlatformImageDigest', 'containerId', 'operatorDecision', 'observedAt', 'schemaVersion']) {
      write({ ...approval, [key]: 'incorrect' })
      assert.throws(() => run(), key)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  const deploy = await read('../deploy/aliyun/deploy-release.sh')
  assert.equal((deploy.match(/'\$\{backup_max_age_minutes\}' '\$\{reconcile_previous_runtime\}'/g) ?? []).length, 2)
  assert.match(activate, /previousArchivedPlatformImageDigest: \$previousArchivedPlatformImageDigest/)
  assert.match(activate, /previousRuntimeAttestation: \$previousRuntimeAttestation/)
})

test('publisher UID/GID cannot cross release transfers and plan normalization precedes activation', async () => {
  const deploy = await read('../deploy/aliyun/deploy-release.sh')
  const transfers = deploy.split('\n').filter(line => /^\s*rsync -a /.test(line))
  assert.equal(transfers.length, 6)
  for (const line of transfers) assert.match(line, /rsync -a --no-owner --no-group --no-perms --rsync-path=/)
  assert.ok(deploy.indexOf('chown 0:0') < deploy.indexOf('uses_evidence_relay=0'))
  const bootstrap = await read('../deploy/aliyun/maintenance-bootstrap.sh')
  assert.match(bootstrap, /test "\$\(stat -c '%u:%a' "\$\{plan\}"\)" = 0:600/)
})

test('real rsync repairs a non-root publisher plan without accepting symlinks', {
  skip: process.platform !== 'linux' || (!process.env.CI && process.getuid() !== 0),
}, async () => {
  const deploy = await read('../deploy/aliyun/deploy-release.sh')
  const transfer = deploy.split('\n').find(line => /^rsync -a /.test(line)).replace(/\s*\\$/, '')
  const normalization = deploy.slice(deploy.indexOf('# Archive mode must not import'), deploy.indexOf('\nssh "${ssh_options[@]}"', deploy.indexOf('# Archive mode must not import')))
  const directoryGuard = deploy.slice(deploy.indexOf('verify_remote_release_directory() {'), deploy.indexOf('\nverify_remote_release_directory\n', deploy.indexOf('verify_remote_release_directory() {')))
    .replace('for path in / /opt /opt/mbox /opt/mbox/releases ', 'for path in ')
  const dir = mkdtempSync(join(tmpdir(), 'mbox-transfer-owner-'))
  const fixture = join(dir, 'verify.sh')
  writeFileSync(fixture, `#!/bin/bash
set -euo pipefail
umask 077
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir "$root/source" "$root/destination"
printf '{"synthetic":true}\\n' > "$root/source/maintenance-plan.json"
chmod 0600 "$root/source/maintenance-plan.json"
chown 12345:12346 "$root/source/maintenance-plan.json"
original=$(sha256sum "$root/source/maintenance-plan.json" | cut -d' ' -f1)
# Reproduce the original failure with genuine rsync and a root receiver.
rsync -a "$root/source/" "$root/destination/"
test "$(stat -c '%u:%g:%a' "$root/destination/maintenance-plan.json")" = 12345:12346:600
rsync_resume_option=--append
${transfer} "$root/source/" "$root/destination/"
remote_release_dir="$root/destination"
maintenance_mode=1
ssh_options=()
ssh_target=synthetic-local-host
ssh() { test "$1" = synthetic-local-host; bash -c "$2"; }
${directoryGuard}
verify_remote_release_directory
chmod 0775 "$root/destination"
if verify_remote_release_directory; then exit 1; fi
chmod 0700 "$root/destination"
chown 12345:12346 "$root/destination"
if verify_remote_release_directory; then exit 1; fi
chown 0:0 "$root/destination"
chmod 0775 "$root/source"
${transfer} "$root/source/" "$root/destination/"
test "$(stat -c %a "$root/destination")" = 700
verify_remote_release_directory
${normalization}
test "$(stat -c '%u:%g:%a' "$root/destination/maintenance-plan.json")" = 0:0:600
test "$(sha256sum "$root/destination/maintenance-plan.json" | cut -d' ' -f1)" = "$original"
test "$(stat -c '%u:%g:%a' "$root/source/maintenance-plan.json")" = 12345:12346:600
rm "$root/destination/maintenance-plan.json"
${transfer} "$root/source/" "$root/destination/"
test "$(stat -c '%u:%g:%a' "$root/destination/maintenance-plan.json")" = 0:0:600
# Existing symlinks must fail before ownership or mode mutation.
rm "$root/destination/maintenance-plan.json"
ln -s "$root/source/maintenance-plan.json" "$root/destination/maintenance-plan.json"
if ( ${normalization} ); then exit 1; fi
test "$(stat -c '%u:%g:%a' "$root/source/maintenance-plan.json")" = 12345:12346:600
printf 'real-rsync-owner-regression=passed\\n'
`)
  try {
    const command = process.getuid() === 0 ? 'bash' : 'sudo'
    const args = process.getuid() === 0 ? [fixture] : ['-n', 'bash', fixture]
    assert.match(execFileSync(command, args, {encoding: 'utf8', timeout: 30000}), /real-rsync-owner-regression=passed/)
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('release requires a fresh single store report, and a late hold stops only the candidate', async t => {
  const source = await read('../deploy/aliyun/activate-release.sh')
  const guard = source.slice(source.indexOf('verify_release_store_activity() {'), source.indexOf('archive_release_evidence() {'))
  const cutover = source.slice(source.indexOf('  if ! verify_release_store_activity cutover'), source.indexOf('\nfi\nrelease_state_transition "${state_file}" candidate_deep_verified cutover_started'))
  assert.match(cutover, /store-activity-hold-before-cutover/)
  const maintenance = source.slice(source.indexOf('  if ! verify_release_store_activity before-maintenance'), source.indexOf('  docker exec "${caddy_container}" caddy reload', source.indexOf('  if ! verify_release_store_activity before-maintenance')))
  const dir = mkdtempSync(join(tmpdir(), 'release-activity-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const snapshot = { stores: 1, readOnly: true, activeTables: 2, newOrders: 3, recentPayments: 0, olderPayments: 0, releasedFollowups: 0, processingRefunds: 0 }
  const report = { releaseSha: 'commit', imageDigest: 'digest', mode: 'rolling', status: 'pass', blockers: [],
    checkedAt: new Date().toISOString(), snapshot }
  const run = (data, mode = 'rolling', code = 0, stage = cutover, stopCode = 0) => spawnSync('bash', ['-ec', `
    set -Euo pipefail
    release_dir=. release_env=env network=local image_tag=image release_sha=commit expected_digest=digest candidate=new maintenance_container=maintenance
    trap 'echo unexpected-restart; exit 90' ERR
    record_preflight_failure() { echo untouched; exit "$1"; }
    docker() {
      if [ "$1" = run ]; then printf '%s' "$REPLY_JSON"; return "$RC"; fi
      echo "$*" >&2
      return "$STOP_CODE"
    }
    write_release_failure() { echo "failed $*"; }
    emit_release_audit() { :; }
    ${guard}
    ${stage}
    echo switched
  `], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, activity_mode: mode, RC: String(code), STOP_CODE: String(stopCode),
    REPLY_JSON: typeof data === 'string' ? data : JSON.stringify(data) } })
  const busy = run({ ...report, mode: 'maintenance', status: 'hold', blockers: ['active_tables'] }, 'maintenance', 0, maintenance)
  assert.equal(busy.status, 2)
  assert.equal(busy.stdout, 'untouched\n')
  assert.match(busy.stderr, /stop -t 5 maintenance/)
  const failedStop = run(report, 'rolling', 1, cutover, 1)
  assert.equal(failedStop.status, 2)
  assert.equal(failedStop.stdout, 'failed 2 store-activity-hold-candidate-stop-failed\n')
  const valid = run(report)
  assert.equal(valid.status, 0, valid.stderr)
  assert.equal(valid.stdout, 'switched\n')
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'store-activity-cutover.json'))), report)
  const reject = (...args) => {
    const result = run(...args)
    assert.equal(result.status, 2, result.stderr)
    assert.deepEqual(result.stderr.split('\n').filter(line => line.startsWith('stop ')), ['stop -t 20 new'])
    assert.equal(result.stdout, 'failed 2 store-activity-hold-before-cutover\n')
  }
  reject(report, 'rolling', 1)
  assert.equal(existsSync(join(dir, 'store-activity-cutover.json')), false)
  for (const data of ['', '{', JSON.stringify(report) + '\n' + JSON.stringify(report), { ...report, status: 'hold' },
    { ...report, blockers: ['payment_in_progress'] }, { ...report, checkedAt: new Date(0).toISOString() },
    { ...report, releaseSha: 'other' }, { ...report, imageDigest: 'other' }, { ...report, mode: 'schema' }]) reject(data)
  for (const change of [{ stores: 0 }, { readOnly: false }, { recentPayments: 1 }, { processingRefunds: 1 },
    { newOrders: -1 }, { activeTables: null }, { olderPayments: 0.5 }]) reject({ ...report, snapshot: { ...snapshot, ...change } })
  reject({ ...report, mode: 'analytics', snapshot: { ...snapshot, olderPayments: 2, releasedFollowups: 1 } }, 'analytics')
  assert.equal(run({ ...report, mode: 'analytics', snapshot: { ...snapshot, olderPayments: 2, releasedFollowups: 2 } }, 'analytics').status, 0)
  const mode = 'scan-points-397'
  const released = { ...snapshot, olderPayments: 515, releasedFollowups: 515 }
  assert.equal(run({ ...report, mode, snapshot: released }, mode).status, 0)
  for (const change of [{recentPayments:1},{processingRefunds:1},{releasedFollowups:514}]) {
    reject({ ...report, mode, snapshot: { ...released, ...change } }, mode)
  }
  reject({ ...report, mode: 'schema', snapshot: { ...snapshot, olderPayments: 1 } }, 'schema')
  const exact={...released,pointsConflicts:0,unmappedBatches:0,appliedTabs:0,followupDigest:'51fe0c9c14fb9b735366418cc61a2cb916332a839de565284c0f12cc55bc2025'}
  const special={...report,mode:'sponsor-399',snapshot:exact}
  assert.equal(run(special,special.mode).status,0)
  for(const change of [{followupDigest:'changed'},{followupDigest:null},{recentPayments:1},{processingRefunds:1},
    {releasedFollowups:1},{pointsConflicts:1},{appliedTabs:1},{unmappedBatches:1},{unmappedBatches:null}])
    reject({...special,snapshot:{...exact,...change}},special.mode)
  reject({ ...report, mode: 'maintenance' }, 'maintenance')
  assert.equal(run({ ...report, mode: 'maintenance', snapshot: { ...snapshot, activeTables: 0 } }, 'maintenance').status, 0)
})

test('maintenance rechecks before closing ingress, after draining writes and before resuming them', async () => {
  const source = await read('../deploy/aliyun/activate-release.sh')
  let position = -1
  for (const marker of ['verify_release_store_activity preflight', 'verify_release_store_activity before-maintenance',
    'caddy reload', '/.writer-drained"', 'verify_release_store_activity drained', 'assert_backup_targets_application_database',
    'verify_release_store_activity before-resume', '/.contract-write-resumed"']) {
    position = source.indexOf(marker, position + 1)
    assert.notEqual(position, -1, marker)
  }
})

test('the reviewed analytics migration cannot authorize other additions', t => {
  const source = readFileSync('deploy/aliyun/activate-release.sh','utf8')
  const gate = source.slice(source.indexOf('activity_mode=rolling'),source.indexOf('verify_release_store_activity preflight'))
  const dir = mkdtempSync(join(tmpdir(),'release-analytics-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const prior = Array.from({length:395},(_,i)=>({filename:String(i+1),sha256:'a'.repeat(64)}))
  const addition = {filename:'396_wechat_menu_insights.sql',sha256:'973723a7677eeab85f5cc7c52a6d27d39aa0b34a3be3625afa67832fab9f44d5'}
  const write = (path,files) => writeFileSync(join(dir,path),JSON.stringify({migration:{count:files.length,files}}))
  write('release-manifest.json',prior)
  const run = (changes,contract=0) => {
    write('next.json',changes)
    return execFileSync('bash',['-ec',gate+'\necho "$activity_mode"'],{cwd:dir,encoding:'utf8',env:{
      PATH:process.env.PATH,previous_release_dir:dir,manifest:'next.json',migration_changed:'1',contract_migration:String(contract)
    }}).trim()
  }
  assert.equal(run([...prior,addition]),'analytics')
  assert.equal(run([...prior,addition],1),'maintenance')
  assert.equal(run([...prior,{...addition,sha256:'b'.repeat(64)}]),'schema')
  assert.equal(run([...prior,addition,addition]),'schema')
  assert.equal(run([...prior].reverse().concat(addition)),'schema')
})

test('only rc.351 to rc.352 with the exact scan points migration can use the 397 review', t => {
  const source = readFileSync('deploy/aliyun/activate-release.sh','utf8')
  const gate = source.slice(source.indexOf('activity_mode=rolling'),source.indexOf('verify_release_store_activity preflight'))
  const dir = mkdtempSync(join(tmpdir(),'release-points-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files = Array.from({length:396},(_,i)=>({filename:String(i+1),sha256:'a'.repeat(64)}))
  const addition = {filename:'397_scan_points.sql',sha256:'ba5bd363a89308f675dc5973f2cea483097c5679b4bcd459261914027ee6683e'}
  const old = {releaseVersion:'1.0.0-rc.351',releaseSha:'1ecba9d7aa7b838341228437eff5f267f50f7e16',
    migration:{count:396,files,digest:'sha256:44ffc319b75fb39dcb5f4c6d436bcd7d8c474d3a9ac8a911aa231dd00d8b33ff'}}
  const run = (next,version='1.0.0-rc.352',previous=old,contract=0) => {
    writeFileSync(join(dir,'release-manifest.json'),JSON.stringify(previous))
    writeFileSync(join(dir,'next.json'),JSON.stringify({releaseVersion:version,migration:{count:next.length,files:next}}))
    return execFileSync('bash',['-ec',gate+'\necho "$activity_mode"'],{cwd:dir,encoding:'utf8',env:{
      PATH:process.env.PATH,previous_release_dir:dir,manifest:'next.json',migration_changed:'1',contract_migration:String(contract)
    }}).trim()
  }
  const next = [...files,addition]
  assert.equal(run(next),'scan-points-397')
  assert.equal(run(next,undefined,old,1),'maintenance')
  assert.equal(run(next,'1.0.0-rc.353'),'schema')
  assert.equal(run(next,undefined,{...old,releaseSha:'0'.repeat(40)}),'schema')
  assert.equal(run(next,undefined,{...old,migration:{...old.migration,digest:'other'}}),'schema')
  assert.equal(run([...files,{...addition,sha256:'b'.repeat(64)}]),'schema')
  assert.equal(run([...files,{...addition,filename:'397_other.sql'}]),'schema')
  assert.equal(run([...next,addition]),'schema')
  assert.equal(run([...files].reverse().concat(addition)),'schema')
})

test('only the exact rc.354 to rc.356 store upgrade is eligible for the sponsorship review', t => {
  const source=readFileSync('deploy/aliyun/activate-release.sh','utf8')
  const gate=source.slice(source.indexOf('activity_mode=rolling'),source.indexOf('verify_release_store_activity preflight'))
  const dir=mkdtempSync(join(tmpdir(),'release-sponsor-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const migration=JSON.parse(execFileSync(process.execPath,
    ['scripts/generate-migration-manifest.mjs','--directory','database/normalized-migrations'],{encoding:'utf8'}))
  const catalog={file:'catalog.json',sha256:'1'.repeat(64)}
  const old={releaseVersion:'1.0.0-rc.354',releaseSha:'3710bd3ca90c311c3bcd7580332b233c23a15d8e',
    imageDigest:'sha256:b8fa94ad9b97d816c1d5ec2c17ec46c233f9eadb00c8c7c21310313c430c96ea',
    configuration:{catalog,store:{sha256:'ecb03226f44f1170bf09a4e70038715216ef6e6198c80020515350423516f161'}},
    migration:{count:397,files:migration.files.slice(0,397),digest:'sha256:5a7798a9b573fec05f5f117a050679e52e003bba396972630260f6ecd8fe0aaf'}}
  const next={releaseVersion:'1.0.0-rc.356',configuration:{catalog,store:{sha256:'b8a6e9f587b9dab534e26ef1ea5d215bd73177058a18f3f514ea6f7f83ab55eb'}},
    migration:{count:399,files:migration.files.slice(0,399),digest:'sha256:4ced93eef1d419a88781f42bededf3565fb4f7a9348757f9e8a3549aa54506b3'}}
  const run=(candidate=next,prior=old,contract=0)=>{
    writeFileSync(join(dir,'release-manifest.json'),JSON.stringify(prior))
    writeFileSync(join(dir,'next.json'),JSON.stringify(candidate))
    return execFileSync('bash',['-ec',gate+'\necho "$activity_mode"'],{cwd:dir,encoding:'utf8',env:{
      PATH:process.env.PATH,previous_release_dir:dir,manifest:'next.json',migration_changed:'1',contract_migration:String(contract)
    }}).trim()
  }
  assert.equal(run(),'sponsor-399')
  assert.equal(run(next,old,1),'maintenance')
  for(const change of [{releaseVersion:'1.0.0-rc.355'},{releaseSha:'0'.repeat(40)},{imageDigest:'changed'},
    {migration:{...old.migration,digest:'other'}},{configuration:next.configuration}])
    assert.equal(run(next,{...old,...change}),'schema')
  for(const change of [{releaseVersion:'1.0.0-rc.357'},{configuration:old.configuration},
    {migration:{...next.migration,count:400}},{migration:{...next.migration,digest:'other'}}])
    assert.equal(run({...next,...change}),'schema')
  for(const index of [0,397,398,399]){
    const files=[...next.migration.files]
    files[index]={...files[index],sha256:'changed'}
    assert.equal(run({...next,migration:{...next.migration,files}}),'schema')
  }
})
