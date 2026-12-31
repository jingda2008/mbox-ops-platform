#!/usr/bin/env bash
set -Eeuo pipefail

release_dir=${1:?release directory is required}
deployment_tier=${2:?deployment tier is required}
public_url=${3:?public URL is required}
backup_max_age_minutes=${4:?backup age is required}
reconcile_previous_runtime=${5:-0}
activation_attempt=${6:-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')}
[[ "${activation_attempt}" =~ ^[0-9a-f]{32}$ ]]
[[ "${reconcile_previous_runtime}" =~ ^[01]$ ]]

install_root=/opt/mbox
network=mbox-net
caddy_container=mbox-caddy
active_container=mbox-app
manifest=${release_dir}/release-manifest.json
secrets_env=${install_root}/secrets/app.env
current_link=${install_root}/current
env_link=${install_root}/.env
uploader=${release_dir}/upload-oss-verified.sh
audit_sender=${release_dir}/send-sls-events.sh
public_verifier=${release_dir}/verify-public-app.sh
audit_queue=${install_root}/observability/pending-release-events.jsonl
audit_queue_lock=${install_root}/observability/pending-events.lock
state_helper=${release_dir}/release-state.sh
env_normalizer=${release_dir}/normalize-runtime-env.sh
database_backupper=${release_dir}/backup-postgres.sh
database_restorer=${release_dir}/restore-postgres.sh
state_file=${release_dir}/release-state.json
database_maintenance_env=${install_root}/secrets/database-maintenance.env
external_evidence_relay=0
evidence_relay_wait_seconds=${MBOX_EVIDENCE_RELAY_WAIT_SECONDS:-300}

case "${release_dir}" in
  /opt/mbox/releases/*) ;;
  *) echo "release directory is outside /opt/mbox/releases" >&2; exit 1 ;;
esac
case "${deployment_tier}" in
  validation|production) ;;
  *) echo "unsupported deployment tier" >&2; exit 1 ;;
esac
[[ "${backup_max_age_minutes}" =~ ^[0-9]+$ ]]
[[ "${evidence_relay_wait_seconds}" =~ ^[0-9]+$ ]]
test "${evidence_relay_wait_seconds}" -gt 0
test -f "${manifest}"
test -f "${secrets_env}"
test -x "${uploader}"
test -x "${audit_sender}"
test -x "${public_verifier}"
test -x "${state_helper}"
test -x "${env_normalizer}"
test -x "${database_backupper}"
test -x "${database_restorer}"
if [ -f "${release_dir}/preverified-backup-upload.json" ]; then
  external_evidence_relay=1
fi
jq -e '
  .deploymentScope == {
    kind: "normalized-staff-service-database",
    includes: ["normalized-web", "normalized-server", "normalized-database"],
    excludes: ["wechat-miniprogram"]
  }
' "${manifest}" >/dev/null
# shellcheck source=release-state.sh
source "${state_helper}"
release_lock_acquire "${install_root}" 0

verify_deployment_scripts() {
  local count=0
  local script_name
  local expected_sha
  while IFS=$'\t' read -r script_name expected_sha; do
    [[ "${script_name}" =~ ^[a-z0-9-]+\.(sh|py|mjs)$ ]]
    [[ "${expected_sha}" =~ ^[0-9a-f]{64}$ ]]
    test -f "${release_dir}/${script_name}"
    test "$(sha256sum "${release_dir}/${script_name}" | awk '{print $1}')" = "${expected_sha}"
    count=$((count + 1))
  done < <(jq -er '.deploymentScripts | to_entries[] | [.value.file,.value.sha256] | @tsv' "${manifest}")
  test "${count}" = 17
}
verify_deployment_scripts
command -v flock >/dev/null
docker network inspect "${network}" >/dev/null
docker inspect "${caddy_container}" >/dev/null
if [ ! -f "${release_dir}/maintenance-plan.json" ]; then
  docker inspect "${active_container}" >/dev/null
fi

release_sha=$(jq -er '.releaseSha' "${manifest}")
release_version=$(jq -er '.releaseVersion' "${manifest}")
source_branch=$(jq -er '.sourceBranch' "${manifest}")
runtime_config_version=$(jq -er '.runtimeConfigVersion' "${manifest}")
image_tag=$(jq -er '.imageTag' "${manifest}")
expected_digest=$(jq -er '.imageDigest' "${manifest}")
expected_platform_image_digest=$(jq -er '.platformImageDigest' "${manifest}")
archive_name=$(jq -er '.archive' "${manifest}")
expected_archive_sha=$(jq -er '.archiveSha256' "${manifest}")
migration_digest=$(jq -er '.migration.digest' "${manifest}")
expected_schema_version=$(jq -er '.migration.count' "${manifest}")
store_config_name=$(jq -er '.configuration.store.file' "${manifest}")
store_config_sha=$(jq -er '.configuration.store.sha256' "${manifest}")
catalog_config_name=$(jq -er '.configuration.catalog.file' "${manifest}")
catalog_config_sha=$(jq -er '.configuration.catalog.sha256' "${manifest}")
short_sha=${release_sha:0:7}
archive=${release_dir}/${archive_name}
store_config=${release_dir}/${store_config_name}
catalog_config=${release_dir}/${catalog_config_name}

emit_release_audit() {
  local event_type=$1
  local severity=$2
  local outcome=$3
  local event_file
  event_file=$(mktemp)
  jq -nc \
    --arg timestamp "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg eventType "${event_type}" \
    --arg severity "${severity}" \
    --arg outcome "${outcome}" \
    --arg releaseSha "${release_sha}" \
    --arg imageDigest "${expected_digest}" \
    '{timestamp:$timestamp,eventType:$eventType,severity:$severity,outcome:$outcome,releaseSha:$releaseSha,imageDigest:$imageDigest,logstore:"release-audit"}' \
    > "${event_file}"
  if ! "${audit_sender}" "${event_file}" >/dev/null 2>&1; then
    install -d -m 0700 "$(dirname "${audit_queue}")"
    (
      flock -x 9
      cat "${event_file}" >> "${audit_queue}"
      chmod 0600 "${audit_queue}"
    ) 9>"${audit_queue_lock}"
  fi
  rm -f "${event_file}"
}

[[ "${release_sha}" =~ ^[0-9a-f]{40}$ ]]
[[ "${expected_digest}" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "${expected_platform_image_digest}" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "${expected_schema_version}" =~ ^[0-9]+$ ]]
[[ "${archive_name}" != */* ]]
[[ "${store_config_name}" != */* ]]
[[ "${catalog_config_name}" != */* ]]
test -f "${archive}"
test -f "${store_config}"
test -f "${catalog_config}"
test "$(sha256sum "${archive}" | awk '{print $1}')" = "${expected_archive_sha}"
test "$(sha256sum "${store_config}" | awk '{print $1}')" = "${store_config_sha}"
test "$(sha256sum "${catalog_config}" | awk '{print $1}')" = "${catalog_config_sha}"

archive_reference_digest=$(tar -xOf "${archive}" index.json \
  | jq -er '.manifests[] | select(.annotations["org.opencontainers.image.ref.name"] != null) | .digest' \
  | head -n 1)
archive_reference_hash=${archive_reference_digest#sha256:}
archive_reference_blob="blobs/sha256/${archive_reference_hash}"
test "$(tar -xOf "${archive}" "${archive_reference_blob}" | sha256sum | awk '{print $1}')" = "${archive_reference_hash}"
archive_reference_media_type=$(tar -xOf "${archive}" "${archive_reference_blob}" | jq -er '.mediaType')

case "${archive_reference_media_type}" in
  application/vnd.oci.image.index.v1+json|application/vnd.docker.distribution.manifest.list.v2+json)
    # Buildx may preserve the image ID as the tagged OCI index digest.
    test "${archive_reference_digest}" = "${expected_digest}"
    platform_manifest_digest=$(tar -xOf "${archive}" "${archive_reference_blob}" \
      | jq -er '.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64") | .digest' \
      | head -n 1)
    ;;
  application/vnd.oci.image.manifest.v1+json|application/vnd.docker.distribution.manifest.v2+json)
    # Docker save may flatten a single-platform index into a directly tagged manifest.
    platform_manifest_digest=${archive_reference_digest}
    ;;
  *)
    echo "unsupported OCI reference media type: ${archive_reference_media_type}" >&2
    exit 1
    ;;
esac
test "${archive_reference_digest}" = "${expected_digest}"
platform_manifest_hash=${platform_manifest_digest#sha256:}
platform_manifest_blob="blobs/sha256/${platform_manifest_hash}"
test "$(tar -xOf "${archive}" "${platform_manifest_blob}" | sha256sum | awk '{print $1}')" = "${platform_manifest_hash}"

archive_config_digest=$(tar -xOf "${archive}" "${platform_manifest_blob}" | jq -er '.config.digest')
test "${archive_config_digest}" = "${expected_platform_image_digest}"
archive_config_hash=${archive_config_digest#sha256:}
archive_config_blob="blobs/sha256/${archive_config_hash}"
test "$(tar -xOf "${archive}" "${archive_config_blob}" | sha256sum | awk '{print $1}')" = "${archive_config_hash}"
tar -xOf "${archive}" "${archive_config_blob}" \
  | jq -e '.os == "linux" and .architecture == "amd64"' >/dev/null

docker load --input "${archive}" >/dev/null
actual_image_digest=$(docker image inspect "${image_tag}" --format '{{.Id}}')
actual_sha=$(docker image inspect "${image_tag}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
actual_version=$(docker image inspect "${image_tag}" --format '{{index .Config.Labels "org.opencontainers.image.version"}}')
test "${actual_image_digest}" = "${expected_platform_image_digest}"
test "${actual_sha}" = "${release_sha}"
test "${actual_version}" = "${release_version}"
test "${source_branch}" = main
test "${runtime_config_version}" = normalized-runtime-config/v1

# Verify bind-mounted public configuration as the immutable image's real USER,
# without credentials, network access or database writes, before either path.
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges \
  --mount "type=bind,src=${store_config},dst=/run/mbox-config/store.json,readonly" \
  --mount "type=bind,src=${catalog_config},dst=/run/mbox-config/catalog.json,readonly" \
  "${image_tag}" node --input-type=module -e \
  'import {readFileSync} from "node:fs"; for (const name of ["store","catalog"]) JSON.parse(readFileSync(`/run/mbox-config/${name}.json`,"utf8"));'
# Planned maintenance has its own persistent journal outside the application
# database. sourceLive is an audit identity, never an eligible rollback target.
if [ -f "${release_dir}/maintenance-plan.json" ]; then
  MBOX_VERIFIED_MAINTENANCE_ENTRY=1 "${release_dir}/maintenance-bootstrap.sh" \
    "${release_dir}" "${deployment_tier}" "${public_url}"
  exit $?
fi
# An unfinished maintenance transition cannot be bypassed through ordinary
# activation (including a different release directory).
while IFS= read -r journal; do
  if ! jq -se 'length>0 and (all(.[];has("event"))) and ((any(.[];.event=="drain-intent")|not) or .[-1].event=="completed")' "${journal}" >/dev/null; then
    # Revalidate retained withdrawal evidence through the exact completed
    # maintenance plan of the currently running release. Never clear journals.
    completed_sha=$(find "${install_root}/maintenance" -mindepth 2 -maxdepth 2 -name journal.jsonl -type f -exec \
      jq -ser 'if .[-1].event=="completed" then [.[-1].at,(map(select(.event=="bound" or .event=="forward-target"))|last).data.forwardRecoveryTarget.releaseSha]|@tsv else empty end' {} \; | sort -n | tail -1 | cut -f2)
    [[ "${completed_sha}" =~ ^[0-9a-f]{40}$ ]]
    completed_release=${install_root}/releases/${completed_sha:0:7}
    completed_plan=${completed_release}/maintenance-plan.json
    test -f "${completed_plan}" && test ! -L "${completed_plan}"
    test "$(stat -c '%u:%a' "${completed_plan}")" = 0:600
    controller_python=$(jq -er '.controllerPython' "${completed_plan}")
    [[ "${controller_python}" =~ ^/[A-Za-z0-9_./-]+$ ]]
    controller_python=$(readlink -f "${controller_python}")
    test -f "${controller_python}" && test -x "${controller_python}"
    check_path=${controller_python}
    while :; do
      test "$(stat -c %u "${check_path}")" = 0
      mode=$(stat -c %a "${check_path}")
      (( (8#${mode} & 8#022) == 0 ))
      test "${check_path}" != / || break
      check_path=$(dirname "${check_path}")
    done
    "${controller_python}" "${release_dir}/maintenance-bootstrap.py" \
      "${completed_release}" "${deployment_tier}" "${public_url}" --verify-completed-withdrawals --ordinary-release "${release_dir}"
    break
  fi
done < <(find "${install_root}/maintenance" -mindepth 2 -maxdepth 2 -name journal.jsonl -type f 2>/dev/null || true)
rm -f "${state_file}"
release_state_init "${state_file}" "${release_sha}" "${expected_digest}"
release_state_transition "${state_file}" frozen artifact_verified
emit_release_audit deployment_started info candidate-preparation

# Public traffic may traverse a separate edge address from the deployment
# host. Treat a short edge handshake timeout as transient, but keep a bounded
# fail-closed window before any database write or writer drain begins.
fetch_public_ready_response() {
  local expected_status=$1 output_file=$2 attempts=${3:-12}
  local attempt status temporary
  [[ "${expected_status}" =~ ^[0-9]{3}$ ]]
  [[ "${attempts}" =~ ^[0-9]+$ ]]
  [ "${attempts}" -ge 1 ] && [ "${attempts}" -le 30 ]
  temporary=$(mktemp "${release_dir}/.public-ready.XXXXXX")
  for attempt in $(seq 1 "${attempts}"); do
    status=$(curl -sS --connect-timeout 3 --max-time 8 \
      -H 'Accept: application/json' -H 'User-Agent: mbox-release-preflight/1.0' \
      -o "${temporary}" -w '%{http_code}' "${public_url}/api/ready" 2>/dev/null || true)
    if [ "${status}" = "${expected_status}" ]; then
      mv "${temporary}" "${output_file}"
      return 0
    fi
    sleep 2
  done
  rm -f "${temporary}"
  return 1
}

# Before any database write, verify the currently active release directly
# inside its container. The deployment host is not required to hairpin through
# the public edge, whose DNS/routing path can differ from a real external
# client even while the active release is healthy.
fetch_active_ready_response() {
  local expected_sha=$1 expected_digest=$2 expected_schema=$3 expected_tier=$4
  local output_file=$5 attempts=${6:-12}
  local attempt response temporary
  [[ "${expected_sha}" =~ ^[0-9a-f]{40}$ ]]
  [[ "${expected_digest}" =~ ^sha256:[0-9a-f]{64}$ ]]
  if [ -n "${expected_schema}" ]; then
    [[ "${expected_schema}" =~ ^[0-9]+$ ]]
  fi
  case "${expected_tier}" in validation|production) ;; *) return 1 ;; esac
  [[ "${attempts}" =~ ^[0-9]+$ ]]
  [ "${attempts}" -ge 1 ] && [ "${attempts}" -le 30 ]
  temporary=$(mktemp "${release_dir}/.active-ready.XXXXXX")
  for attempt in $(seq 1 "${attempts}"); do
    response=$(docker exec "${active_container}" \
      wget -q -O - http://127.0.0.1:8787/api/ready 2>/dev/null) || response=
    if printf '%s' "${response}" | jq -se \
      --arg sha "${expected_sha}" \
      --arg digest "${expected_digest}" \
      --arg schema "${expected_schema}" \
      --arg tier "${expected_tier}" \
      'length == 1 and (.[0] | .status == "ready"
        and .commitSha == $sha
        and .releaseImageDigest == $digest
        and ((.schemaVersion | tostring) | test("^[0-9]+$"))
        and (if $schema == "" then true
          else (.schemaVersion | tonumber) == ($schema | tonumber) end)
        and .deploymentTier == $tier
        and .runtimeRole == "normal"
        and .writeEnabled == true
        and .workers.status == "healthy")' >/dev/null 2>&1; then
      printf '%s' "${response}" > "${temporary}"
      mv "${temporary}" "${output_file}"
      return 0
    fi
    sleep 2
  done
  rm -f "${temporary}"
  return 1
}

# A release manifest records the schema available when its immutable archive
# was built. A previously interrupted deployment can legitimately leave the
# live database ahead of that record. Do not trust that newer runtime schema
# by itself: accept it only after the candidate's read-only compatibility
# preflight has verified every applied migration filename and checksum.
reconcile_previous_runtime_schema() {
  local manifest_schema=$1 ready_file=$2 migration_preflight_file=$3
  local runtime_schema applied_count
  [[ "${manifest_schema}" =~ ^[0-9]+$ ]]
  runtime_schema=$(jq -er '
    if ((.schemaVersion | tostring) | test("^[0-9]+$"))
      then (.schemaVersion | tonumber)
      else error("active ready response has no numeric schemaVersion")
    end' "${ready_file}")
  applied_count=$(jq -er '
    if (.status == "pass" and (.appliedCount | tostring | test("^[0-9]+$")))
      then (.appliedCount | tonumber)
      else error("migration compatibility preflight has no numeric appliedCount")
    end' "${migration_preflight_file}")
  [[ "${runtime_schema}" =~ ^[0-9]+$ ]]
  [[ "${applied_count}" =~ ^[0-9]+$ ]]
  [ "${runtime_schema}" -ge "${manifest_schema}" ]
  [ "${applied_count}" -eq "${runtime_schema}" ]
  printf '%s\n' "${runtime_schema}"
}

write_release_failure() {
  local exit_code=$1 recovery=$2
  local stage active_healthy=false database_write_started=false cutover_started=false
  stage=$(jq -r '.current // "unknown"' "${state_file}" 2>/dev/null || printf unknown)
  [ -f "${release_dir}/.database-write-started" ] && database_write_started=true
  [ -f "${release_dir}/.cutover-started" ] && cutover_started=true
  if curl -fsS --max-time 5 -H 'Accept: application/json' "${public_url}/api/ready" \
    | jq -e '.status == "ready"' >/dev/null 2>&1; then
    active_healthy=true
  fi
  jq -n \
    --arg failedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg releaseSha "${release_sha}" \
    --arg imageDigest "${expected_digest}" \
    --arg stage "${stage}" \
    --arg recovery "${recovery}" \
    --argjson exitCode "${exit_code}" \
    --argjson databaseWriteStarted "${database_write_started}" \
    --argjson cutoverStarted "${cutover_started}" \
    --argjson activeHealthy "${active_healthy}" \
    '{schemaVersion:1,failedAt:$failedAt,releaseSha:$releaseSha,imageDigest:$imageDigest,stage:$stage,exitCode:$exitCode,databaseWriteStarted:$databaseWriteStarted,cutoverStarted:$cutoverStarted,recovery:$recovery,activeReleaseHealthy:$activeHealthy}' \
    > "${release_dir}/release-failure.json"
  chmod 0600 "${release_dir}/release-failure.json"
  install -d -m 0700 "${install_root}/release-failures"
  install -m 0600 "${release_dir}/release-failure.json" \
    "${install_root}/release-failures/${release_sha}.json"
}

record_preflight_failure() {
  local exit_code=${1:-$?}
  trap - ERR INT TERM
  set +e
  write_release_failure "${exit_code}" active-release-untouched
  emit_release_audit deployment_failed error preflight-rejected
  exit "${exit_code}"
}
trap 'record_preflight_failure $?' ERR
trap 'record_preflight_failure 130' INT
trap 'record_preflight_failure 143' TERM

release_env=${release_dir}/app.env
cp "${secrets_env}" "${release_env}"
chmod 0600 "${release_env}"

set_env() {
  local key=$1
  local value=$2
  local temporary
  temporary=$(mktemp "${release_dir}/.app.env.XXXXXX")
  awk -F= -v key="${key}" '$1 != key { print }' "${release_env}" > "${temporary}"
  printf '%s=%s\n' "${key}" "${value}" >> "${temporary}"
  chmod 0600 "${temporary}"
  mv "${temporary}" "${release_env}"
}

set_env MBOX_RELEASE_SHA "${release_sha}"
set_env MBOX_RELEASE_IMAGE_DIGEST "${expected_digest}"
set_env APP_COMMIT_SHA "${release_sha}"
set_env MBOX_DEPLOYMENT_TIER "${deployment_tier}"
set_env MBOX_PUBLIC_URL "${public_url}"
set_env MBOX_EXPECTED_RELEASE_SHA "${release_sha}"
set_env MBOX_EXPECTED_IMAGE_DIGEST "${expected_digest}"
"${env_normalizer}" "${release_env}" "${deployment_tier}"
# Compare privately before starting any candidate or changing the active runtime.
if ! cmp -s <(awk '/^MBOX_DUPLICATE_MEMBERSHIP_REVIEW_PAIR=/' "${secrets_env}") \
            <(awk '/^MBOX_DUPLICATE_MEMBERSHIP_REVIEW_PAIR=/' "${release_env}"); then
  echo "membership review configuration changed during normalization" >&2
  exit 1
fi

# BEGIN NATIVE PUSH SECRET GUARD (also executed by the isolated shell contract tests)
prepare_native_push_mount() {
  native_push_mount_args=()
  local apns_enabled getui_enabled filename configured source ancestor mode owner group runtime_identity runtime_uid runtime_gid size limit
  local files=()
  apns_enabled=$(sed -n 's/^MBOX_NATIVE_PUSH_ENABLED=//p' "${release_env}")
  getui_enabled=$(sed -n 's/^MBOX_GETUI_ENABLED=//p' "${release_env}")
  case "${apns_enabled}" in ''|false) ;; true) files+=(apns.p8) ;; *) echo "native push enabled flag is invalid" >&2; return 1 ;; esac
  case "${getui_enabled}" in ''|false) ;; true) files+=(getui-master-secret) ;; *) echo "Android push enabled flag is invalid" >&2; return 1 ;; esac
  [ "${#files[@]}" -gt 0 ] || return 0
  # Query the verified image's configured USER without secrets or network access.
  runtime_identity=$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges "${image_tag}" node -e 'process.stdout.write(`${process.getuid()}:${process.getgid()}`)') || return 1
  [[ "${runtime_identity}" =~ ^[0-9]+:[0-9]+$ ]] || return 1
  runtime_uid=${runtime_identity%%:*}; runtime_gid=${runtime_identity##*:}
  test "${runtime_uid}" -gt 0 && test "${runtime_gid}" -gt 0 || { echo "native push requires the non-root runtime USER" >&2; return 1; }
  for filename in "${files[@]}"; do
    case "${filename}" in
      apns.p8) configured=$(sed -n 's/^MBOX_APNS_PRIVATE_KEY_FILE=//p' "${release_env}"); limit=16384 ;;
      getui-master-secret) configured=$(sed -n 's/^MBOX_GETUI_MASTER_SECRET_FILE=//p' "${release_env}"); limit=1024 ;;
    esac
    test "${configured}" = "/run/mbox-native-push/${filename}" || { echo "native push secret path is invalid" >&2; return 1; }
    source=${install_root}/secrets/native-push/${filename}
    test -f "${source}" && test ! -L "${source}" || { echo "native push secret file is missing or unsafe" >&2; return 1; }
    ancestor=$(dirname "${source}")
    while :; do
      test -d "${ancestor}" && test ! -L "${ancestor}" || return 1
      owner=$(stat -c '%u' "${ancestor}")
      mode=$(stat -c '%a' "${ancestor}")
      test "${owner}" = 0 && (( (8#${mode} & 8#022) == 0 )) || { echo "native push secret parent is not protected" >&2; return 1; }
      [ "${ancestor}" != / ] || break
      ancestor=$(dirname "${ancestor}")
    done
    owner=$(stat -c '%u' "${source}"); group=$(stat -c '%g' "${source}"); mode=$(stat -c '%a' "${source}"); size=$(stat -c '%s' "${source}")
    # Fixed single-file read-only binds; no provider secret enters a command or env value.
    test "${owner}" = 0 && test "${group}" = "${runtime_gid}" && test "${mode}" = 440 && test "${size}" -gt 0 && test "${size}" -le "${limit}" || { echo "native push secret owner, group, mode or size is invalid" >&2; return 1; }
    native_push_mount_args+=(--mount "type=bind,src=${source},dst=/run/mbox-native-push/${filename},readonly")
  done
}
# END NATIVE PUSH SECRET GUARD
prepare_native_push_mount

docker run --rm \
  --env-file "${release_env}" \
  "${native_push_mount_args[@]}" \
  --network "${network}" \
  --mount "type=bind,src=${store_config},dst=/run/mbox-config/store.json,readonly" \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --security-opt no-new-privileges \
  --cap-drop ALL \
  "${image_tag}" \
  node dist-normalized/server/verify-normalized-runtime-config.js --database --store=/run/mbox-config/store.json \
  > "${release_dir}/config-preflight.json"
release_state_transition "${state_file}" artifact_verified config_preflight_passed

docker run --rm \
  --env-file "${release_env}" \
  "${native_push_mount_args[@]}" \
  --network "${network}" \
  --mount "type=bind,src=${store_config},dst=/run/mbox-config/store.json,readonly" \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --security-opt no-new-privileges \
  --cap-drop ALL \
  "${image_tag}" \
  node dist-normalized/server/verify-normalized-runtime-config.js --external --store=/run/mbox-config/store.json \
  > "${release_dir}/external-preflight.json"
release_state_transition "${state_file}" config_preflight_passed external_preflight_passed

previous_release_dir=$(readlink -f "${current_link}" 2>/dev/null || true)
test -n "${previous_release_dir}"
test -f "${previous_release_dir}/release-manifest.json"
previous_release_sha=$(jq -er '.releaseSha' "${previous_release_dir}/release-manifest.json")
previous_release_digest=$(jq -er '.imageDigest' "${previous_release_dir}/release-manifest.json")
previous_platform_image_digest=$(jq -r '.platformImageDigest // empty' "${previous_release_dir}/release-manifest.json")
previous_manifest_schema_version=$(jq -er '.migration.count' "${previous_release_dir}/release-manifest.json")
previous_schema_version=${previous_manifest_schema_version}
previous_deployment_tier=$(jq -r '.tier // empty' "${previous_release_dir}/deployment-manifest.json" 2>/dev/null || true)
if [ -z "${previous_deployment_tier}" ]; then
  previous_deployment_tier=$(docker inspect "${active_container}" --format '{{range .Config.Env}}{{println .}}{{end}}' \
    | sed -n 's/^MBOX_DEPLOYMENT_TIER=//p' | head -n 1)
fi
previous_deployment_tier=${previous_deployment_tier:-validation}
[[ "${previous_release_sha}" =~ ^[0-9a-f]{40}$ ]]
[[ "${previous_release_digest}" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "${previous_manifest_schema_version}" =~ ^[0-9]+$ ]]
case "${previous_deployment_tier}" in validation|production) ;; *) exit 1 ;; esac
test "$(docker inspect "${active_container}" \
  --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "${previous_release_sha}"
active_platform_image_digest=$(docker inspect "${active_container}" --format '{{.Image}}')
active_container_id=$(docker inspect "${active_container}" --format '{{.Id}}')
previous_environment_sha=$(docker inspect "${active_container}" --format '{{json .Config.Env}}' | sha256sum | awk '{print $1}')
previous_archived_platform_image_digest=${previous_platform_image_digest}
if [ -z "${previous_platform_image_digest}" ]; then
  # Releases before manifest schema 6 did not freeze the loaded platform image
  # ID. The running container is accepted only together with its immutable
  # revision label and the ready response's archived OCI digest below.
  previous_platform_image_digest=${active_platform_image_digest}
fi
[[ "${previous_platform_image_digest}" =~ ^sha256:[0-9a-f]{64}$ ]]
# BEGIN explicit previous-runtime reconciliation gate
previous_runtime_attestation=null
if [ "${reconcile_previous_runtime}" = 1 ]; then
  jq -e \
    --arg target "${release_sha}" --arg previous "${previous_release_sha}" \
    --arg archived "${previous_archived_platform_image_digest}" \
    --arg runtime "${active_platform_image_digest}" --arg container "${active_container_id}" \
    '.schemaVersion == 1 and .operatorDecision == "user-authorized-hotfix-replacement"
      and .targetReleaseSha == $target and .previousReleaseSha == $previous
      and .archivedPlatformImageDigest == $archived and .runtimePlatformImageDigest == $runtime
      and .containerId == $container
      and ($archived | test("^sha256:[0-9a-f]{64}$"))
      and ($runtime | test("^sha256:[0-9a-f]{64}$"))
      and ($container | test("^[0-9a-f]{64}$"))
      and (.observedAt | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))' \
    "${release_dir}/previous-runtime-attestation.json" >/dev/null
  previous_runtime_attestation=$(cat "${release_dir}/previous-runtime-attestation.json")
  # Rollback preserves this exact existing container, including its writable layer.
  previous_platform_image_digest=${active_platform_image_digest}
fi
test "${active_platform_image_digest}" = "${previous_platform_image_digest}"
# END explicit previous-runtime reconciliation gate
previous_ready_file=$(mktemp "${release_dir}/.previous-ready.XXXXXX")
fetch_active_ready_response "${previous_release_sha}" "${previous_release_digest}" \
  "" "${previous_deployment_tier}" "${previous_ready_file}" 12
previous_public_extended_identity=1
web_assets=$(release_prepare_web_assets "${release_dir}" "${previous_platform_image_digest}" "${expected_platform_image_digest}")
web_assets_mount="type=bind,src=${web_assets},dst=/app/dist/assets,readonly"

current_migration_digest=
if [ -f "${current_link}/release-manifest.json" ]; then
  current_migration_digest=$(jq -r '.migration.digest // empty' "${current_link}/release-manifest.json")
fi
migration_changed=0
if [ "${current_migration_digest}" != "${migration_digest}" ]; then
  migration_changed=1
fi
contract_migration=0
contract_boundary=0
candidate="mbox-candidate-${short_sha}"
candidate_volume="mbox-data-${short_sha}-candidate"
maintenance_container="mbox-maintenance-${short_sha}"
maintenance_current_caddy="${release_dir}/.Caddyfile.contract-current"
maintenance_candidate_caddy="${release_dir}/.Caddyfile.contract-maintenance"
rollback_container=
complete=0
selected_backup=
contract_database_url=
contract_database_identity=
contract_admin_database_url=
backup_database_url=
application_database_service=
backup_database_service=
admin_database_service=
database_pgservice_file=
database_pgpass_file=
runtime_database_identity=
candidate_database_identity=
database_maintenance_loaded=0
contract_restore_evidence=${release_dir}/contract-restore-source.json
contract_restore_report=${release_dir}/contract-restore-report.json
worker_adapter_module=
worker_adapter_source=
worker_adapter_directory=
worker_adapter_sha=
worker_adapter_tree_sha=
worker_adapter_mount_args=()

load_database_maintenance_secrets() {
  [ "${database_maintenance_loaded}" = 0 ] || return 0
  test -f "${database_maintenance_env}"
  test "$(stat -c '%u:%a' "${database_maintenance_env}")" = 0:600
  for key in APPLICATION_DATABASE_SERVICE BACKUP_DATABASE_SERVICE ADMIN_DATABASE_SERVICE \
    PGSERVICEFILE PGPASSFILE; do
    test "$(awk -F= -v expected="${key}" '$1 == expected { count += 1 } END { print count + 0 }' \
      "${database_maintenance_env}")" = 1
  done
  invalid_maintenance_keys=$(awk -F= '
    /^[[:space:]]*($|#)/ { next }
    {
      if ($1 != "APPLICATION_DATABASE_SERVICE" && $1 != "BACKUP_DATABASE_SERVICE" &&
          $1 != "ADMIN_DATABASE_SERVICE" && $1 != "PGSERVICEFILE" && $1 != "PGPASSFILE") print NR
    }
  ' "${database_maintenance_env}")
  test -z "${invalid_maintenance_keys}"
  application_database_service=$(sed -n 's/^APPLICATION_DATABASE_SERVICE=//p' "${database_maintenance_env}")
  backup_database_service=$(sed -n 's/^BACKUP_DATABASE_SERVICE=//p' "${database_maintenance_env}")
  admin_database_service=$(sed -n 's/^ADMIN_DATABASE_SERVICE=//p' "${database_maintenance_env}")
  database_pgservice_file=$(sed -n 's/^PGSERVICEFILE=//p' "${database_maintenance_env}")
  database_pgpass_file=$(sed -n 's/^PGPASSFILE=//p' "${database_maintenance_env}")
  for service in "${application_database_service}" "${backup_database_service}" \
    "${admin_database_service}"; do
    [[ "${service}" =~ ^[a-zA-Z0-9_.-]{1,63}$ ]]
  done
  for secret_file in "${database_pgservice_file}" "${database_pgpass_file}"; do
    case "${secret_file}" in /opt/mbox/secrets/*) ;; *) exit 1 ;; esac
    test -f "${secret_file}"
    test ! -L "${secret_file}"
    test "$(stat -c '%u:%a' "${secret_file}")" = 0:600
  done
  ! grep -Eiq '^[[:space:]]*(password|passfile)[[:space:]]*=' "${database_pgservice_file}"
  contract_database_url="service=${application_database_service}"
  backup_database_url="service=${backup_database_service}"
  contract_admin_database_url="service=${admin_database_service}"
  database_maintenance_loaded=1
}

# Privileged credentials are mounted only into these short-lived maintenance
# commands. They are never copied into app.env or supplied to the API/worker.
run_database_maintenance_container() {
  load_database_maintenance_secrets
  local rootcert
  local certificate_mount=()
  rootcert=$(awk -F= -v target="${admin_database_service}" '
    /^\[/ { section=$0; sub(/^\[/,"",section); sub(/\][[:space:]]*$/,"",section); next }
    section==target && $1 ~ /^[[:space:]]*sslrootcert[[:space:]]*$/ {
      sub(/^[^=]*=[[:space:]]*/,""); sub(/[[:space:]]*$/,""); print
    }' "${database_pgservice_file}")
  if [ -n "${rootcert}" ]; then
    case "${rootcert}" in "${install_root}"/secrets/*) ;; *) return 1 ;; esac
    test -f "${rootcert}"
    test ! -L "${rootcert}"
    test "$(stat -c '%u' "${rootcert}")" = 0
    certificate_mount+=(--mount "type=bind,src=${rootcert},dst=${rootcert},readonly")
  fi
  docker run --rm --user 0:0 \
    --env-file "${release_env}" \
  "${native_push_mount_args[@]}" \
    --env "PGSERVICEFILE=${database_pgservice_file}" \
    --env "PGPASSFILE=${database_pgpass_file}" \
    --env "APP_COMMIT_SHA=${release_sha}" \
    --network "${network}" --read-only \
    --tmpfs /tmp:rw,noexec,nosuid,size=32m \
    --security-opt no-new-privileges --cap-drop ALL \
    --mount "type=bind,src=${database_pgservice_file},dst=${database_pgservice_file},readonly" \
    --mount "type=bind,src=${database_pgpass_file},dst=${database_pgpass_file},readonly" \
    --mount "type=bind,src=${store_config},dst=/run/mbox-config/store.json,readonly" \
    --mount "type=bind,src=${catalog_config},dst=/run/mbox-config/catalog.json,readonly" \
    "${certificate_mount[@]}" "${image_tag}" node "$@" \
    "--maintenance-service=${admin_database_service}"
}

hash_worker_adapter_tree() {
  local directory=${1:?worker adapter directory is required} relative mode content_sha
  test -d "${directory}"
  (
    cd "${directory}"
    while IFS= read -r -d '' entry; do
      relative=${entry#./}
      mode=$(stat -c '%a' "${entry}")
      if [ -d "${entry}" ]; then
        printf 'directory\0%s\0%s\0' "${relative}" "${mode}"
      elif [ -f "${entry}" ]; then
        content_sha=$(sha256sum "${entry}" | awk '{print $1}')
        printf 'file\0%s\0%s\0%s\0' "${relative}" "${mode}" "${content_sha}"
      else
        echo "unsupported worker adapter entry: ${relative}" >&2
        return 1
      fi
    done < <(find . -mindepth 1 -print0 | LC_ALL=C sort -z)
  ) | sha256sum | awk '{print $1}'
}

prepare_worker_adapter_mount() {
  local active_mount_source relative_module resolved_module source_module
  worker_adapter_module=$(sed -n 's/^MBOX_WORKER_ADAPTER_MODULE=//p' "${release_env}")
  if [ -z "${worker_adapter_module}" ]; then
    return 0
  fi
  case "${worker_adapter_module}" in
    /app/worker-adapters/*) ;;
    *) echo "worker adapter module must be mounted below /app/worker-adapters" >&2; return 1 ;;
  esac
  relative_module=${worker_adapter_module#/app/worker-adapters/}
  [[ "${relative_module}" =~ ^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$ ]]
  active_mount_source=$(docker inspect "${active_container}" | jq -er '
    [.[0].Mounts[] | select(.Type == "bind" and .Destination == "/app/worker-adapters" and .RW == false) | .Source]
    | if length == 1 then .[0] else error("exactly one read-only worker adapter mount is required") end')
  case "${active_mount_source}" in
    /opt/mbox/releases/*/worker-adapters) ;;
    *) echo "active worker adapter source is outside the immutable release tree" >&2; return 1 ;;
  esac
  test -d "${active_mount_source}"
  test -z "$(find "${active_mount_source}" -type l -print -quit)"
  source_module=${active_mount_source}/${relative_module}
  resolved_module=$(realpath "${source_module}")
  case "${resolved_module}" in
    "${active_mount_source}"/*) ;;
    *) echo "worker adapter module resolves outside its release directory" >&2; return 1 ;;
  esac
  test -f "${resolved_module}"
  test "$(stat -c '%U:%G' "${resolved_module}")" = root:root
  test $(( 8#$(stat -c '%a' "${resolved_module}") & 8#022 )) = 0

  worker_adapter_directory=${release_dir}/worker-adapters
  rm -rf "${worker_adapter_directory}"
  install -d -m 0700 "${worker_adapter_directory}"
  # Replace the inherited placeholder with this immutable release's reviewed module.
  # The old directory is only read to preserve the rollback identity.
  test "${relative_module}" = commercial.mjs
  test -f "${release_dir}/commercial-worker-adapters.mjs"
  install -m 0444 "${release_dir}/commercial-worker-adapters.mjs" "${worker_adapter_directory}/commercial.mjs"
  test -z "$(find "${worker_adapter_directory}" -type l -print -quit)"
  # The application runs as a non-root user. Adapter code is not secret, but
  # only root may change it; every runtime user needs read/traverse access.
  chmod -R a+rX,go-w "${worker_adapter_directory}"
  test -f "${worker_adapter_directory}/${relative_module}"
  test $(( 8#$(stat -c '%a' "${worker_adapter_directory}/${relative_module}") & 8#444 )) = $(( 8#444 ))
  test $(( 8#$(stat -c '%a' "${worker_adapter_directory}/${relative_module}") & 8#022 )) = 0
  worker_adapter_source=${release_dir}/commercial-worker-adapters.mjs
  worker_adapter_sha=$(sha256sum "${worker_adapter_directory}/${relative_module}" | awk '{print $1}')
  worker_adapter_tree_sha=$(hash_worker_adapter_tree "${worker_adapter_directory}")
  [[ "${worker_adapter_sha}" =~ ^[0-9a-f]{64}$ ]]
  [[ "${worker_adapter_tree_sha}" =~ ^[0-9a-f]{64}$ ]]
  worker_adapter_mount_args+=(
    --mount "type=bind,src=${worker_adapter_directory},dst=/app/worker-adapters,readonly"
  )
}

prepare_worker_adapter_mount

# Public APKs survive application cutover and rollback. The application can only
# read this mount; publication is performed by the separately verified script.
native_update_directory="${install_root}/native-updates/staff"
for directory in "${install_root}/native-updates" "${native_update_directory}"; do
  test ! -L "${directory}"
  install -d -m 0755 "${directory}"
done
native_update_mount_args=(
  --mount "type=bind,src=${native_update_directory},dst=/run/mbox-native-updates,readonly"
)

assert_backup_targets_application_database() {
  local application_database_identity backup_database_identity running
  local candidate_login backup_login admin_login
  running=$(docker inspect "${active_container}" --format '{{.State.Running}}')
  if [ "${running}" = true ]; then
    runtime_database_identity=$(docker exec -i "${active_container}" node <<'NODE'
const {Client}=require('pg')
const client=new Client({connectionString:process.env.DATABASE_URL})
client.connect()
  .then(()=>client.query(`SELECT current_database() || '|' ||
    COALESCE(inet_server_addr()::text,'local') || '|' || current_setting('port') AS identity`))
  .then((result)=>{process.stdout.write(result.rows[0].identity);return client.end()})
  .catch((error)=>{console.error(error.message);process.exit(1)})
NODE
    )
  fi
  test -n "${runtime_database_identity}"
  application_database_identity=$(PGSERVICEFILE="${database_pgservice_file}" \
    PGPASSFILE="${database_pgpass_file}" psql -XAt --dbname="${contract_database_url}" \
    --command="SELECT current_database() || '|' || COALESCE(inet_server_addr()::text,'local') || '|' || current_setting('port')")
  backup_database_identity=$(PGSERVICEFILE="${database_pgservice_file}" \
    PGPASSFILE="${database_pgpass_file}" PGOPTIONS='-c default_transaction_read_only=on' \
    psql -XAt --dbname="${backup_database_url}" \
    --command="SELECT current_database() || '|' || COALESCE(inet_server_addr()::text,'local') || '|' || current_setting('port')")
  test -n "${application_database_identity}"
  test "${application_database_identity}" = "${runtime_database_identity}"
  test -n "${candidate_database_identity}"
  test "${application_database_identity}" = "${candidate_database_identity}"
  test "${backup_database_identity}" = "${application_database_identity}"
  candidate_login=$(jq -er '.databaseIdentity.login' "${release_dir}/config-preflight.json")
  backup_login=$(PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
    PGOPTIONS='-c default_transaction_read_only=on' psql -XAt --dbname="${backup_database_url}" \
    --command="SELECT session_user WHERE session_user=current_user")
  admin_login=$(PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
    PGOPTIONS='-c default_transaction_read_only=on' psql -XAt --dbname="${contract_admin_database_url}" \
    --command="SELECT session_user WHERE session_user=current_user")
  test -n "${candidate_login}" && test -n "${backup_login}" && test -n "${admin_login}"
  test "${candidate_login}" != "${backup_login}"
  test "${candidate_login}" != "${admin_login}"
  test "${backup_login}" != "${admin_login}"
}

restore_contract_database_and_previous_app() {
  local exit_code=$1
  local rollback_ok=1
  local current_state
  local failed_container="mbox-failed-${short_sha}-$(date +%Y%m%d-%H%M%S)"
  trap - ERR INT TERM
  set +e

  if [ -f "${release_dir}/.contract-write-resumed" ]; then
    current_state=$(jq -r '.current // "unknown"' "${state_file}" 2>/dev/null)
    # Writes may have resumed before routing, or the candidate may already have
    # been renamed after cutover_verified. Hold both identity-bound locations;
    # never infer that only the transient cutover_started state needs draining.
    docker exec "${caddy_container}" caddy reload \
      --config /tmp/Caddyfile.contract-maintenance --adapter caddyfile >/dev/null 2>&1
    if [ "$(docker inspect "${active_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${release_sha}" ]; then
      docker update --restart=no "${active_container}" >/dev/null 2>&1
      docker stop -t 20 "${active_container}" >/dev/null 2>&1
    fi
    if [ "$(docker inspect "${candidate}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${release_sha}" ]; then
      docker update --restart=no "${candidate}" >/dev/null 2>&1
      docker stop -t 20 "${candidate}" >/dev/null 2>&1
    fi
    emit_release_audit rollback_failed error contract-cutover-forward-recovery-required
    write_release_failure "${exit_code}" forward-recovery-required
    exit "${exit_code}"
  fi
  if docker inspect "${candidate}" >/dev/null 2>&1; then
    docker update --restart=no "${candidate}" >/dev/null 2>&1
    docker stop -t 10 "${candidate}" >/dev/null 2>&1
  fi
  if [ "$(docker inspect "${active_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${release_sha}" ]; then
    docker update --restart=no "${active_container}" >/dev/null 2>&1
    docker stop -t 20 "${active_container}" >/dev/null 2>&1
    docker rename "${active_container}" "${failed_container}" >/dev/null 2>&1 || rollback_ok=0
  else
    docker update --restart=no "${active_container}" >/dev/null 2>&1
    docker stop -t 20 "${active_container}" >/dev/null 2>&1
  fi

  if [ -f "${release_dir}/.database-write-started" ]; then
    test -n "${contract_database_url}" || rollback_ok=0
    test -n "${contract_database_identity}" || rollback_ok=0
    if [ "${rollback_ok}" = 1 ]; then
      DATABASE_SERVICE="${application_database_service}" \
        ADMIN_DATABASE_SERVICE="${admin_database_service}" \
        PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
        MBOX_EXPECTED_RESTORE_DATABASE="${contract_database_identity}" \
        MBOX_EXPECTED_RESTORE_SCHEMA_VERSION="$(printf '%03d' "${previous_schema_version}")" \
        MBOX_EXPECTED_RESTORE_MANIFEST="${previous_release_dir}/release-manifest.json" \
        MBOX_EXPECTED_RESTORE_EVIDENCE="${contract_restore_evidence}" \
        MBOX_RESTORE_REPORT="${contract_restore_report}" \
        MBOX_CONFIRM_RESTORE=RESTORE \
        "${database_restorer}" restore "${selected_backup}" >/dev/null 2>&1 || rollback_ok=0
    fi
    if [ "${rollback_ok}" = 1 ]; then
      test "$(PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
        psql -XAt --dbname="${contract_database_url}" \
        --command='SELECT schema_version FROM mbox.normalized_schema_metadata WHERE singleton=true' \
        2>/dev/null)" = "$(printf '%03d' "${previous_schema_version}")" || rollback_ok=0
    fi
    if [ "${rollback_ok}" = 1 ]; then
      current_state=$(jq -r '.current' "${state_file}")
      release_state_transition "${state_file}" "${current_state}" database_restored >/dev/null 2>&1 \
        || rollback_ok=0
    fi
  fi

  if ! docker inspect "${active_container}" >/dev/null 2>&1 \
    && [ -n "${rollback_container}" ] \
    && [ "$(docker inspect "${rollback_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${previous_release_sha}" ]; then
    docker rename "${rollback_container}" "${active_container}" >/dev/null 2>&1 || rollback_ok=0
  fi
  test "$(docker inspect "${active_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${previous_release_sha}" || rollback_ok=0
  if [ "${rollback_ok}" = 1 ]; then
    docker start "${active_container}" >/dev/null 2>&1 || rollback_ok=0
    docker update --restart=unless-stopped "${active_container}" >/dev/null 2>&1 || rollback_ok=0
  fi
  if [ "${rollback_ok}" = 1 ]; then
    verify_previous_runtime_database_identity > "${release_dir}/rollback-database-identity-restored.json" 2>/dev/null || rollback_ok=0
  fi
  if [ "${rollback_ok}" = 1 ]; then
    previous_private_ready=$(docker exec "${active_container}" \
      wget -q -O - http://127.0.0.1:8787/api/ready 2>/dev/null) || rollback_ok=0
  fi
  if [ "${rollback_ok}" = 1 ]; then
    printf '%s' "${previous_private_ready}" | jq -se \
      --arg sha "${previous_release_sha}" --argjson schema "${previous_schema_version}" \
      'length == 1 and (.[0] | .status=="ready" and .commitSha==$sha and (.schemaVersion|tonumber)==$schema)' \
      >/dev/null 2>&1 || rollback_ok=0
  fi
  if [ "${rollback_ok}" = 1 ]; then
    docker exec "${caddy_container}" caddy reload --config /etc/caddy/Caddyfile \
      --adapter caddyfile >/dev/null 2>&1 || rollback_ok=0
  fi
  if [ "${rollback_ok}" = 1 ]; then
    "${public_verifier}" "${public_url}" "${previous_release_sha}" \
      "${previous_release_digest}" "${previous_schema_version}" \
      "${previous_deployment_tier}" 10 "${previous_public_extended_identity}" >/dev/null 2>&1 \
      || rollback_ok=0
  fi
  if [ "${rollback_ok}" = 1 ]; then
    if docker inspect "${maintenance_container}" >/dev/null 2>&1; then
      docker update --restart=no "${maintenance_container}" >/dev/null 2>&1
      docker stop -t 5 "${maintenance_container}" >/dev/null 2>&1
      docker rm "${maintenance_container}" >/dev/null 2>&1
    fi
  else
    docker exec "${caddy_container}" caddy reload \
      --config /tmp/Caddyfile.contract-maintenance --adapter caddyfile >/dev/null 2>&1 || true
    if [ "$(docker inspect "${active_container}" --format '{{.State.Running}}' 2>/dev/null)" = true ]; then
      docker update --restart=no "${active_container}" >/dev/null 2>&1
      docker stop -t 20 "${active_container}" >/dev/null 2>&1
    fi
  fi
  if [ "${rollback_ok}" = 1 ]; then
    current_state=$(jq -r '.current' "${state_file}")
    if [ "${current_state}" != rolled_back ]; then
      release_state_transition "${state_file}" "${current_state}" rolled_back >/dev/null 2>&1 \
        || rollback_ok=0
    fi
  fi
  if [ "${rollback_ok}" = 1 ]; then
    emit_release_audit rollback_succeeded warning contract-database-and-previous-release-restored
    write_release_failure "${exit_code}" contract-database-and-previous-release-restored
  else
    emit_release_audit rollback_failed error contract-database-restore-unverified-writes-remain-drained
    write_release_failure "${exit_code}" contract-database-restore-unverified-writes-remain-drained
  fi
  exit "${exit_code}"
}

rollback_contract_on_error() {
  restore_contract_database_and_previous_app "${1:-$?}"
}

# Execute the candidate's identity guard inside the previous container. Its
# own runtime credentials stay there. Legacy images without the isolation
# contract cannot become the rollback baseline, even if their URL was edited.
assert_previous_runtime_container_binding() {
  test "$(docker inspect "${active_container}" --format '{{.Id}}')" = "${active_container_id}" || return 1
  test "$(docker inspect "${active_container}" --format '{{.Image}}')" = "${previous_platform_image_digest}" || return 1
  test "$(docker inspect "${active_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "${previous_release_sha}" || return 1
  test "$(docker inspect "${active_container}" --format '{{json .Config.Env}}' | sha256sum | awk '{print $1}')" = "${previous_environment_sha}" || return 1
}

verify_previous_runtime_database_identity() {
  assert_previous_runtime_container_binding || return 1
  docker run --rm --read-only --network none --cap-drop ALL --security-opt no-new-privileges \
    "${image_tag}" node dist-normalized/server/verify-normalized-runtime-config.js --emit-container-probe \
    | docker exec -i "${active_container}" node --input-type=module \
    | jq --arg containerId "${active_container_id}" --arg releaseSha "${previous_release_sha}" \
      --arg imageDigest "${previous_platform_image_digest}" --arg environmentSha "${previous_environment_sha}" \
      '. + {containerId:$containerId,releaseSha:$releaseSha,imageDigest:$imageDigest,environmentSha:$environmentSha}'
}

# A single read-only snapshot per stage. Never consume a previous attempt's file.
verify_release_store_activity() {
  local stage=$1 mode=$2 file tmp
  file="${release_dir}/store-activity-${stage}.json"
  rm -f "${file}" || return 1
  tmp=$(mktemp "${release_dir}/.activity.XXXXXX") || return 1
  if ! docker run --rm --env-file "${release_env}" --network "${network}" \
    --read-only --security-opt no-new-privileges --cap-drop ALL --env MBOX_START_WORKERS=false \
    "${image_tag}" node dist-normalized/server/verify-normalized-runtime-config.js --store-activity "${mode}" > "${tmp}"; then
    rm -f "${tmp}"
    echo "暂停上线：${stage} 无法读取门店交易状态，请核对数据库连接及运行账号。" >&2
    return 1
  fi
  if ! jq -se --arg sha "${release_sha}" --arg digest "${expected_digest}" --arg mode "${mode}" '
      length == 1 and (.[0] |
        .releaseSha == $sha and .imageDigest == $digest and .mode == $mode and
        (.checkedAt | sub("[.][0-9]+Z$";"Z") | fromdateiso8601 | now - . | . >= -1 and . <= 15) and
        (.status == "pass" or .status == "hold") and (.blockers | type == "array") and
        (.snapshot | .stores == 1 and .readOnly == true and .releasedFollowups <= .olderPayments and
          ([.activeTables,.newOrders,.recentPayments,.olderPayments,.releasedFollowups,.processingRefunds] |
            all(type == "number" and . >= 0 and . == floor)))
      )' "${tmp}" >/dev/null; then
    rm -f "${tmp}"
    echo "暂停上线：${stage} 门店状态记录缺失、过期或版本不符。" >&2
    return 1
  fi
  mv "${tmp}" "${file}" || return 1
  jq -r --arg stage "${stage}" '"门店核对 \($stage) · 在用桌 \(.snapshot.activeTables) · 近5分钟新单 \(.snapshot.newOrders) · 近期或仍有效待付 \(.snapshot.recentPayments) · 历史待付 \(.snapshot.olderPayments) · 其中已释放待对账 \(.snapshot.releasedFollowups) · 退款处理中 \(.snapshot.processingRefunds)"' "${file}" >&2
  if ! jq -e '.status == "pass" and .blockers == [] and
    .snapshot.recentPayments == 0 and .snapshot.processingRefunds == 0 and
    (.mode == "rolling" or .snapshot.olderPayments == 0 or
      ((.mode == "analytics" or .mode == "scan-points-397" or .mode == "sponsor-399") and .snapshot.olderPayments == .snapshot.releasedFollowups)) and
    (.mode != "sponsor-399" or (.snapshot |
      .followupDigest == "51fe0c9c14fb9b735366418cc61a2cb916332a839de565284c0f12cc55bc2025" and
      .pointsConflicts == 0 and .appliedTabs == 0 and .unmappedBatches == 0)) and
    (.mode != "maintenance" or .snapshot.activeTables == 0)' "${file}" >/dev/null; then
    echo "暂停上线：请核对未完成交易。维护升级需等待在用桌次自然结束，再重新验证。" >&2
    return 1
  fi
}

archive_release_evidence() {
  local evidence_directory=$1
  local object_prefix=$2
  local verification_report=$3
  local relay_marker=$4
  local expected_count=0
  local relay_verification_report="${verification_report}.${activation_attempt}"
  local expected_sha relative_path expected_key expected_bytes ledger_sha ledger_key ledger_bytes

  if [ "${external_evidence_relay}" = 0 ]; then
    MBOX_OSS_VERIFICATION_REPORT="${verification_report}" \
      "${uploader}" "${evidence_directory}" "${object_prefix}"
    return
  fi

  # This runs under the release lock. Keep a failed attempt's marker for audit,
  # and use an attempt-specific receipt so a late prior uploader cannot satisfy
  # or overwrite this attempt's wait.
  if [ -f "${relay_marker}" ]; then
    cp -p "${relay_marker}" "${relay_marker}.previous-${activation_attempt}"
  fi
  rm -f "${relay_verification_report}"
  jq -n --arg releaseSha "${release_sha}" --arg prefix "${object_prefix}" \
    --arg activationAttempt "${activation_attempt}" \
    --arg evidenceDirectory "${evidence_directory}" --arg report "${relay_verification_report}" \
    '{schemaVersion:1,releaseSha:$releaseSha,activationAttempt:$activationAttempt,prefix:$prefix,evidenceDirectory:$evidenceDirectory,report:$report}' \
    > "${relay_marker}.next"
  chmod 0600 "${relay_marker}.next"
  mv "${relay_marker}.next" "${relay_marker}"

  for _ in $(seq 1 "${evidence_relay_wait_seconds}"); do
    [ -f "${relay_verification_report}" ] && break
    sleep 1
  done
  test -f "${relay_verification_report}"
  jq -e --arg prefix "${object_prefix}" \
    '.verified == true and .authMode == "EcsRamRole" and .prefix == $prefix
      and .completionMarker == ($prefix + "/_COMPLETE.json")
      and .objectsManifest == ($prefix + "/_OBJECTS.json")
      and (.objectsManifestSha256 | type == "string" and test("^[0-9a-f]{64}$"))' \
    "${relay_verification_report}" >/dev/null

  ledger_key="${object_prefix}/SHA256SUMS"
  ledger_sha=$(sha256sum "${evidence_directory}/SHA256SUMS" | awk '{print $1}')
  ledger_bytes=$(stat -c '%s' "${evidence_directory}/SHA256SUMS")
  jq -e --arg key "${ledger_key}" --arg sha "${ledger_sha}" \
    --argjson bytes "${ledger_bytes}" \
    'any(.objects[]; .key == $key and .sha256 == $sha and .bytes == $bytes and .verified == true)' \
    "${relay_verification_report}" >/dev/null
  expected_count=$((expected_count + 1))

  while read -r expected_sha relative_path; do
    relative_path=${relative_path#\*}
    relative_path=${relative_path#./}
    test -n "${relative_path}"
    expected_key="${object_prefix}/${relative_path}"
    expected_bytes=$(stat -c '%s' "${evidence_directory}/${relative_path}")
    jq -e --arg key "${expected_key}" --arg sha "${expected_sha}" \
      --argjson bytes "${expected_bytes}" \
      'any(.objects[]; .key == $key and .sha256 == $sha and .bytes == $bytes and .verified == true)' \
      "${relay_verification_report}" >/dev/null
    expected_count=$((expected_count + 1))
  done < "${evidence_directory}/SHA256SUMS"
  test "$(jq '.objects | length' "${relay_verification_report}")" = "${expected_count}"
  mv -f "${relay_verification_report}" "${verification_report}"
  rm -f "${relay_marker}"
}


release_state_require "${state_file}" external_preflight_passed
if ! verify_previous_runtime_database_identity > "${release_dir}/rollback-database-identity-preflight.json"; then
  echo "release blocked: prepare and validate a restricted rollback baseline; existing application is unchanged" >&2
  exit 1
fi
# Older schemas may not yet grant runtime metadata reads. Compatibility is an
# administrative read-only check, using the same isolated maintenance service.
run_database_maintenance_container dist-normalized/server/verify-normalized-migration-compatibility.js \
  > "${release_dir}/migration-preflight.json"
previous_schema_version=$(reconcile_previous_runtime_schema \
  "${previous_manifest_schema_version}" "${previous_ready_file}" \
  "${release_dir}/migration-preflight.json")
rm -f "${previous_ready_file}"
# The image's frozen contract, not a newer DB version exposed by that image,
# decides compatibility. An already migrated DB behind an incompatible old
# image requires the existing planned-maintenance forward-recovery procedure.
if [ "$(release_contract_boundary_between "${previous_manifest_schema_version}" "${previous_schema_version}")" != 0 ]; then
  echo "release blocked: active image predates a live application contract; use planned-maintenance forward recovery, never treat it as a rollback baseline" >&2
  exit 2
fi
contract_boundary=$(release_contract_boundary_between "${previous_manifest_schema_version}" "${expected_schema_version}")
if [ "${contract_boundary}" != 0 ]; then
  contract_migration=1
fi
candidate_database_identity=$(jq -er \
  '.databaseIdentity | [.database,.serverAddress,.serverPort] | join("|")' \
  "${release_dir}/migration-preflight.json")
test -n "${candidate_database_identity}"
release_state_transition "${state_file}" external_preflight_passed migration_compatible

# Verify independent restricted runtime and maintenance logins on the same
# database before recording any database write or changing the active service.
run_database_maintenance_container dist-normalized/server/migrate-normalized.js --verify-only \
  > "${release_dir}/database-maintenance-preflight.json"

backup_path=
relay_backup_verified=0
relay_backup_stage=${release_dir}/relay-backup-ready
relay_backup_preparation=${relay_backup_stage}/backup-preparation.json
relay_backup_report=${release_dir}/preverified-backup-upload.json
release_state_require "${state_file}" migration_compatible
# No environment override. Require the unchanged previous lineage plus only the
# reviewed addition. All other changes retain the strict schema gate.
activity_mode=rolling
if [ "${migration_changed}" = 1 ]; then
  activity_mode=schema
  if jq -se --slurpfile prior "${previous_release_dir}/release-manifest.json" '
    length == 1 and ($prior|length) == 1 and
    $prior[0].migration.count == 395 and ($prior[0].migration.files|length) == 395 and
    .[0].migration.count == 396 and .[0].migration.files == ($prior[0].migration.files + [
      {filename:"396_wechat_menu_insights.sql",sha256:"973723a7677eeab85f5cc7c52a6d27d39aa0b34a3be3625afa67832fab9f44d5"}
    ])' "${manifest}" >/dev/null; then
    activity_mode=analytics
  elif jq -se --slurpfile prior "${previous_release_dir}/release-manifest.json" '
    length == 1 and ($prior|length) == 1 and
    $prior[0].releaseSha == "1ecba9d7aa7b838341228437eff5f267f50f7e16" and
    $prior[0].releaseVersion == "1.0.0-rc.351" and .[0].releaseVersion == "1.0.0-rc.352" and
    $prior[0].migration.digest == "sha256:44ffc319b75fb39dcb5f4c6d436bcd7d8c474d3a9ac8a911aa231dd00d8b33ff" and
    $prior[0].migration.count == 396 and ($prior[0].migration.files|length) == 396 and
    .[0].migration.count == 397 and .[0].migration.files == ($prior[0].migration.files + [
      {filename:"397_scan_points.sql",sha256:"ba5bd363a89308f675dc5973f2cea483097c5679b4bcd459261914027ee6683e"}
    ])' "${manifest}" >/dev/null; then
    activity_mode=scan-points-397
  elif jq -se --slurpfile prior "${previous_release_dir}/release-manifest.json" '
    length == 1 and ($prior|length) == 1 and
    $prior[0].releaseSha == "3710bd3ca90c311c3bcd7580332b233c23a15d8e" and
    $prior[0].imageDigest == "sha256:b8fa94ad9b97d816c1d5ec2c17ec46c233f9eadb00c8c7c21310313c430c96ea" and
    $prior[0].releaseVersion == "1.0.0-rc.354" and .[0].releaseVersion == "1.0.0-rc.356" and
    $prior[0].configuration.store.sha256 == "ecb03226f44f1170bf09a4e70038715216ef6e6198c80020515350423516f161" and
    .[0].configuration.store.sha256 == "b8a6e9f587b9dab534e26ef1ea5d215bd73177058a18f3f514ea6f7f83ab55eb" and
    .[0].configuration.catalog == $prior[0].configuration.catalog and
    $prior[0].migration.digest == "sha256:5a7798a9b573fec05f5f117a050679e52e003bba396972630260f6ecd8fe0aaf" and
    .[0].migration.digest == "sha256:4ced93eef1d419a88781f42bededf3565fb4f7a9348757f9e8a3549aa54506b3" and
    $prior[0].migration.count == 397 and ($prior[0].migration.files|length) == 397 and
    .[0].migration.count == 399 and .[0].migration.files == ($prior[0].migration.files + [
      {filename:"398_sponsored_order_points.sql",sha256:"d2444b98f71a1a437ac2851bdc3023c53417814c33152454663c528dd9e18bfc"},
      {filename:"399_sponsor_receipts_and_returns.sql",sha256:"61369dd2fe61493954adce9ebb36aa0e22f6761d5c262bda2291f028d3a855f5"}
    ])' "${manifest}" >/dev/null; then
    activity_mode=sponsor-399
  fi
fi
if [ "${contract_migration}" = 1 ]; then activity_mode=maintenance; fi
verify_release_store_activity preflight "${activity_mode}"
recent_backup=
if [ "${contract_migration}" = 1 ]; then
  verify_previous_runtime_database_identity > "${release_dir}/rollback-database-identity-drain.json"
  command -v pg_restore >/dev/null
  command -v psql >/dev/null
  load_database_maintenance_secrets
  contract_database_identity=$(PGSERVICEFILE="${database_pgservice_file}" \
    PGPASSFILE="${database_pgpass_file}" psql -XAt --dbname="${contract_database_url}" \
    --command='SELECT current_database()')
  test -n "${contract_database_identity}"
  assert_backup_targets_application_database
  trap 'rollback_contract_on_error $?' ERR
  trap 'rollback_contract_on_error 130' INT
  trap 'rollback_contract_on_error 143' TERM
  if docker inspect "${maintenance_container}" >/dev/null 2>&1; then
    docker update --restart=no "${maintenance_container}" >/dev/null
    docker stop -t 5 "${maintenance_container}" >/dev/null 2>&1 || true
    docker rm "${maintenance_container}" >/dev/null
  fi
  docker run -d --name "${maintenance_container}" --restart=no --network "${network}" \
    --read-only --tmpfs /tmp:rw,noexec,nosuid,size=8m --security-opt no-new-privileges \
    --cap-drop ALL "${image_tag}" node -e \
    'require("node:http").createServer((_,response)=>{response.writeHead(503,{"content-type":"application/json","cache-control":"no-store"});response.end(JSON.stringify({status:"maintenance",reason:"schema_contract_cutover"}))}).listen(8787,"0.0.0.0")' \
    >/dev/null
  maintenance_ip=$(docker inspect "${maintenance_container}" \
    --format "{{with index .NetworkSettings.Networks \"${network}\"}}{{.IPAddress}}{{end}}")
  [[ "${maintenance_ip}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]
  docker exec "${caddy_container}" cat /etc/caddy/Caddyfile > "${maintenance_current_caddy}"
  grep -q 'mbox-app:8787' "${maintenance_current_caddy}"
  sed "s/mbox-app:8787/${maintenance_ip}:8787/g" "${maintenance_current_caddy}" \
    > "${maintenance_candidate_caddy}"
  docker cp "${maintenance_candidate_caddy}" "${caddy_container}:/tmp/Caddyfile.contract-maintenance"
  docker exec "${caddy_container}" caddy validate \
    --config /tmp/Caddyfile.contract-maintenance --adapter caddyfile >/dev/null
  if ! verify_release_store_activity before-maintenance maintenance; then
    # Ingress is still unchanged. Do not let the restore handler restart the serving app.
    docker stop -t 5 "${maintenance_container}" >/dev/null || echo "请检查未启用的维护容器。" >&2
    record_preflight_failure 2
  fi
  docker exec "${caddy_container}" caddy reload \
    --config /tmp/Caddyfile.contract-maintenance --adapter caddyfile >/dev/null
  maintenance_response="${release_dir}/maintenance-response.json"
  fetch_public_ready_response 503 "${maintenance_response}" 12
  jq -e '.status=="maintenance" and .reason=="schema_contract_cutover"' \
    "${maintenance_response}" >/dev/null
  docker update --restart=no "${active_container}" >/dev/null
  docker stop -t 30 "${active_container}" >/dev/null
  test "$(docker inspect "${active_container}" --format '{{.State.Running}}')" = false
  test -z "$(docker ps --filter \
    "label=org.opencontainers.image.revision=${previous_release_sha}" --format '{{.ID}}')"
  test "$(PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
    psql -XAt --dbname="${contract_database_url}" \
    --command="SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")" = 0
  : > "${release_dir}/.writer-drained"
  # No more external writes. Catch requests accepted during the switch to maintenance.
  verify_release_store_activity drained maintenance
  release_state_transition "${state_file}" migration_compatible writer_drained
  assert_backup_targets_application_database
  DATABASE_SERVICE="${backup_database_service}" \
    PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
    MBOX_EXPECTED_RESTORE_DATABASE="${contract_database_identity}" \
    "${database_restorer}" capture "${contract_restore_evidence}"
  backup_path=$(DATABASE_SERVICE="${backup_database_service}" \
    PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
    BACKUP_DIR="${install_root}/backups" \
    "${database_backupper}")
  test "$(PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
    psql -XAt --dbname="${contract_database_url}" \
    --command="SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")" = 0
else
  recent_backup=$(find "${install_root}/backups" -type f -name 'mbox-*.dump' \
    -mmin "-${backup_max_age_minutes}" -print -quit)
fi

if [ "${contract_migration}" != 1 ] \
  && [ -f "${relay_backup_preparation}" ] \
  && [ -f "${relay_backup_report}" ]; then
  load_database_maintenance_secrets
  assert_backup_targets_application_database
  relay_generated_epoch=$(jq -er --arg sha "${release_sha}" \
    'select(.schemaVersion == 1 and .releaseSha == $sha) | .generatedAtEpoch' \
    "${relay_backup_preparation}")
  [[ "${relay_generated_epoch}" =~ ^[0-9]+$ ]]
  relay_age_seconds=$(( $(date -u +%s) - relay_generated_epoch ))
  test "${relay_age_seconds}" -ge 0
  test "${relay_age_seconds}" -le $(( backup_max_age_minutes * 60 ))
  test "$(jq -er '.databaseIdentity' "${relay_backup_preparation}")" = \
    "${candidate_database_identity}"
  relay_backup_name=$(jq -er '.backupName' "${relay_backup_preparation}")
  [[ "${relay_backup_name}" =~ ^mbox-[A-Za-z0-9._-]+\.dump$ ]]
  relay_backup_prefix=$(jq -er --arg sha "${release_sha}" \
    '.objectPrefix | select(startswith("mbox/backups/") and endswith("/" + $sha))' \
    "${relay_backup_preparation}")
  backup_path=${install_root}/backups/${relay_backup_name}
  test -f "${backup_path}"
  test -f "${backup_path}.sha256"
  test "$(sha256sum "${backup_path}" | awk '{print $1}')" = \
    "$(jq -er '.backupSha256' "${relay_backup_preparation}")"
  (
    cd "${relay_backup_stage}"
    sha256sum --check SHA256SUMS >/dev/null
  )
  jq -e --arg prefix "${relay_backup_prefix}" \
    '.verified == true and .authMode == "EcsRamRole" and .prefix == $prefix and
      (.objects | length) == 4 and .completionMarker == ($prefix + "/_COMPLETE.json")' \
    "${relay_backup_report}" >/dev/null
  while IFS= read -r -d '' relay_file; do
    relay_relative=${relay_file#${relay_backup_stage}/}
    relay_sha=$(sha256sum "${relay_file}" | awk '{print $1}')
    relay_bytes=$(wc -c < "${relay_file}" | tr -d ' ')
    jq -e --arg key "${relay_backup_prefix}/${relay_relative}" \
      --arg sha "${relay_sha}" --argjson bytes "${relay_bytes}" \
      '.objects | any(.key == $key and .sha256 == $sha and .bytes == $bytes and .verified == true)' \
      "${relay_backup_report}" >/dev/null
  done < <(find "${relay_backup_stage}" -maxdepth 1 -type f -print0 | sort -z)
  relay_backup_verified=1
fi
if [ "${contract_migration}" != 1 ] \
  && [ "${relay_backup_verified}" != 1 ] \
  && { [ "${deployment_tier}" = production ] || [ "${migration_changed}" = 1 ] \
    || [ -z "${recent_backup}" ]; }; then
  load_database_maintenance_secrets
  assert_backup_targets_application_database
  backup_path=$(DATABASE_SERVICE="${backup_database_service}" \
    PGSERVICEFILE="${database_pgservice_file}" PGPASSFILE="${database_pgpass_file}" \
    BACKUP_DIR="${install_root}/backups" \
    "${database_backupper}")
fi
selected_backup=${backup_path:-${recent_backup}}
test -n "${selected_backup}"
test -f "${selected_backup}"
test -f "${selected_backup}.sha256"
if [ "${relay_backup_verified}" = 1 ]; then
  install -m 0600 "${relay_backup_report}" "${release_dir}/oss-backup-verification.json"
else
  backup_stage=${release_dir}/oss-backup
  rm -rf "${backup_stage}"
  install -d -m 0700 "${backup_stage}"
  backup_name=$(basename "${selected_backup}")
  ln "${selected_backup}" "${backup_stage}/${backup_name}" 2>/dev/null \
    || cp "${selected_backup}" "${backup_stage}/${backup_name}"
  if [ "${contract_migration}" = 1 ]; then
    install -m 0600 "${contract_restore_evidence}" \
      "${backup_stage}/contract-restore-source.json"
    install -m 0600 "${previous_release_dir}/release-manifest.json" \
      "${backup_stage}/previous-release-manifest.json"
  fi
  (
    cd "${backup_stage}"
    if [ "${contract_migration}" = 1 ]; then
      sha256sum "${backup_name}" contract-restore-source.json previous-release-manifest.json \
        > SHA256SUMS
    else
      sha256sum "${backup_name}" > SHA256SUMS
    fi
    sha256sum --check SHA256SUMS >/dev/null
  )
  backup_prefix="mbox/backups/$(date -u +%Y-%m-%d)/${release_sha}"
  if [ "${contract_migration}" = 1 ]; then
    # This is the frozen, post-drain backup. A pre-activation relay receipt must
    # never authorize it; use a separate prefix and this exact stage's hashes.
    backup_prefix="${backup_prefix}/post-drain/${activation_attempt}"
  fi
  archive_release_evidence \
    "${backup_stage}" "${backup_prefix}" \
    "${release_dir}/oss-backup-verification.json" \
    "${release_dir}/.contract-backup-evidence-relay-ready.json"
fi
if [ "${contract_migration}" = 1 ]; then
  release_state_transition "${state_file}" writer_drained post_drain_backup_verified
else
  release_state_transition "${state_file}" migration_compatible backup_verified
fi

if [ "${migration_changed}" = 1 ]; then
  if [ "${contract_migration}" = 1 ]; then
    release_state_require "${state_file}" post_drain_backup_verified
  else
    release_state_require "${state_file}" backup_verified
  fi
  : > "${release_dir}/.database-write-started"
  run_database_maintenance_container dist-normalized/server/migrate-normalized.js
fi
if [ "${contract_migration}" = 1 ]; then
  release_state_transition "${state_file}" post_drain_backup_verified migrated
else
  release_state_transition "${state_file}" backup_verified migrated
fi

release_state_require "${state_file}" migrated
: > "${release_dir}/.database-write-started"
run_database_maintenance_container dist-normalized/server/provision-normalized-release.js \
    --store=/run/mbox-config/store.json \
    --catalog=/run/mbox-config/catalog.json
release_state_transition "${state_file}" migrated provisioned

rollback_on_error() {
  local exit_code=${1:-$?}
  local rollback_ok=1
  local active_sha=
  local active_digest=
  local failed_container="mbox-failed-${short_sha}-$(date +%Y%m%d-%H%M%S)"
  [ "${complete}" = 1 ] && return
  trap - ERR INT TERM
  set +e
  if [ "${contract_migration}" = 1 ]; then
    restore_contract_database_and_previous_app "${exit_code}"
  fi
  echo "deployment failed; restoring previous application" >&2
  emit_release_audit deployment_failed error automatic-rollback
  emit_release_audit rollback_started warning previous-release-restore-started

  # Recover from the actual Docker state. Signals can arrive between a Docker
  # mutation and a shell flag assignment, so flags alone are not authoritative.
  if docker inspect "${active_container}" >/dev/null 2>&1; then
    active_sha=$(docker inspect "${active_container}" \
      --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)
    active_digest=$(docker inspect "${active_container}" --format '{{.Image}}' 2>/dev/null)
  fi
  if [ "${active_sha}" = "${release_sha}" ] && [ "${active_digest}" = "${expected_platform_image_digest}" ]; then
    docker update --restart=no "${active_container}" >/dev/null 2>&1
    docker stop -t 20 "${active_container}" >/dev/null 2>&1
    docker rename "${active_container}" "${failed_container}" >/dev/null 2>&1
  elif [ -n "${active_sha}" ] \
    && { [ "${active_sha}" != "${previous_release_sha}" ] \
      || [ "${active_digest}" != "${previous_platform_image_digest}" ]; }; then
    rollback_ok=0
  fi

  # The candidate can already have served policy edits before a cutover error.
  # Stop it before checking, and never start old workers on an unverified cutoff.
  if ! release_assert_print_rollback_safe "${release_dir}" "${expected_platform_image_digest}" \
    "${previous_manifest_schema_version}" "${candidate}" "${active_container}"; then
    emit_release_audit rollback_failed error print-policy-compatibility-blocked
    write_release_failure "${exit_code}" print-policy-compatibility-blocked-writers-stopped
    echo "automatic rollback blocked; writers stopped; use a compatible forward release; inspect ${release_dir}/application-contract-rollback-guard.json and print-policy-rollback-guard.json" >&2
    exit "${exit_code}"
  fi

  if ! docker inspect "${active_container}" >/dev/null 2>&1; then
    if [ -n "${rollback_container}" ] \
      && [ "$(docker inspect "${rollback_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${previous_release_sha}" ] \
      && [ "$(docker inspect "${rollback_container}" --format '{{.Image}}' 2>/dev/null)" = "${previous_platform_image_digest}" ]; then
      docker rename "${rollback_container}" "${active_container}" >/dev/null 2>&1
    else
      rollback_ok=0
    fi
  fi

  if [ "$(docker inspect "${active_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${previous_release_sha}" ] \
    && [ "$(docker inspect "${active_container}" --format '{{.Image}}' 2>/dev/null)" = "${previous_platform_image_digest}" ]; then
    docker start "${active_container}" >/dev/null 2>&1
    docker update --restart=unless-stopped "${active_container}" >/dev/null 2>&1
  else
    rollback_ok=0
  fi

  if [ "${rollback_ok}" = 1 ]; then
    verify_previous_runtime_database_identity > "${release_dir}/rollback-database-identity-restored.json" 2>/dev/null || rollback_ok=0
  fi
  if [ "${rollback_ok}" != 1 ]; then
    docker update --restart=no "${active_container}" >/dev/null 2>&1
    docker stop -t 20 "${active_container}" >/dev/null 2>&1
  fi

  # Reload the canonical upstream unconditionally. This is harmless before
  # cutover and closes the signal window immediately after candidate-IP reload.
  docker exec "${caddy_container}" \
    caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1
  if docker inspect "${candidate}" >/dev/null 2>&1; then
    docker update --restart=no "${candidate}" >/dev/null 2>&1
    docker stop -t 10 "${candidate}" >/dev/null 2>&1
  fi
  test "$(docker inspect "${active_container}" --format '{{.State.Running}}' 2>/dev/null)" = true || rollback_ok=0
  test "$(docker inspect "${active_container}" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" = "${previous_release_sha}" || rollback_ok=0
  test "$(docker inspect "${active_container}" --format '{{.Image}}' 2>/dev/null)" = "${previous_platform_image_digest}" || rollback_ok=0
  "${public_verifier}" "${public_url}" "${previous_release_sha}" \
    "${previous_release_digest}" "${previous_schema_version}" \
    "${previous_deployment_tier}" 5 "${previous_public_extended_identity}" >/dev/null 2>&1 || rollback_ok=0
  if [ "${rollback_ok}" = 1 ]; then
    current_release_state=$(jq -r '.current // empty' "${state_file}" 2>/dev/null || true)
    if [ -n "${current_release_state}" ] && [ "${current_release_state}" != rolled_back ]; then
      release_state_transition "${state_file}" "${current_release_state}" rolled_back >/dev/null 2>&1 || true
    fi
    emit_release_audit rollback_succeeded warning previous-release-restored
    write_release_failure "${exit_code}" previous-release-restored
  else
    emit_release_audit rollback_failed error previous-release-restore-unverified
    write_release_failure "${exit_code}" previous-release-restore-unverified
  fi
  exit "${exit_code}"
}
trap 'rollback_on_error $?' ERR
trap 'rollback_on_error 130' INT
trap 'rollback_on_error 143' TERM

if docker inspect "${candidate}" >/dev/null 2>&1; then
  docker update --restart=no "${candidate}" >/dev/null
  docker stop -t 10 "${candidate}" >/dev/null 2>&1 || true
  docker rm "${candidate}" >/dev/null
fi

release_state_require "${state_file}" provisioned
candidate_docker_args=(
  run -d
  --name "${candidate}"
  --restart=no
  --env-file "${release_env}"
)
if [ "${contract_migration}" = 1 ]; then
  candidate_docker_args+=(
    --env MBOX_RUNTIME_ROLE=contract_candidate
    --env MBOX_START_WORKERS=false
    --env 'PGOPTIONS=-c default_transaction_read_only=on'
  )
fi
if [ "${#worker_adapter_mount_args[@]}" -gt 0 ]; then
  candidate_docker_args+=("${worker_adapter_mount_args[@]}")
fi
candidate_docker_args+=(
  --mount "${web_assets_mount}"
  "${native_update_mount_args[@]}"
  "${native_push_mount_args[@]}"
  --network "${network}"
  --volume "${candidate_volume}:/data"
  "${image_tag}"
)
docker "${candidate_docker_args[@]}" >/dev/null

for _ in $(seq 1 60); do
  health=$(docker inspect "${candidate}" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}')
  [ "${health}" = healthy ] && break
  [ "${health}" = unhealthy ] && {
    docker logs --tail 100 "${candidate}" >&2
    candidate_health_failed=1
    break
  }
  sleep 2
done
test "${candidate_health_failed:-0}" = 0
test "$(docker inspect "${candidate}" --format '{{.State.Health.Status}}')" = healthy
release_state_transition "${state_file}" provisioned candidate_healthy

candidate_ready=$(docker exec "${candidate}" \
  wget -q -O - http://127.0.0.1:8787/api/ready)
printf '%s' "${candidate_ready}" | jq -se \
  --arg sha "${release_sha}" \
  --arg digest "${expected_digest}" \
  --arg schemaFlavor "normalized-core-v1" \
  --arg deploymentTier "${deployment_tier}" \
  --argjson contractMigration "${contract_migration}" \
  --argjson schemaVersion "${expected_schema_version}" \
  'length == 1 and (.[0] | .status == "ready"
    and .schemaFlavor == $schemaFlavor
    and (.schemaVersion | tostring | test("^[0-9]+$"))
    and (.schemaVersion | tonumber) >= $schemaVersion
    and .commitSha == $sha
    and .releaseImageDigest == $digest
    and .deploymentTier == $deploymentTier
    and (if $contractMigration == 1
      then .runtimeRole == "contract_candidate" and .writeEnabled == false
      else .runtimeRole == "normal" and .writeEnabled == true end))' >/dev/null

candidate_ip=$(docker inspect "${candidate}" --format "{{with index .NetworkSettings.Networks \"${network}\"}}{{.IPAddress}}{{end}}")
[[ "${candidate_ip}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]
verify_release_at() {
  local target_url=$1
  "${public_verifier}" "${target_url}" "${release_sha}" "${expected_digest}" \
    "${expected_schema_version}" "${deployment_tier}" "${2:-12}"
}

# The host reaches the candidate through the private Docker bridge. No public
# request is routed to it before every deep route and asset has passed.
"${public_verifier}" "http://${candidate_ip}:8787" "${release_sha}" "${expected_digest}" \
  "${expected_schema_version}" "${deployment_tier}" 15
release_state_transition "${state_file}" candidate_healthy candidate_deep_verified

if [ "${contract_migration}" = 1 ]; then
  docker update --restart=no "${candidate}" >/dev/null
  docker stop -t 20 "${candidate}" >/dev/null
  docker rm "${candidate}" >/dev/null
  verify_release_store_activity before-resume maintenance
  : > "${release_dir}/.contract-write-resumed"
  full_candidate_docker_args=(
    run -d
    --name "${candidate}"
    --restart=no
    --env-file "${release_env}"
  )
  if [ "${#worker_adapter_mount_args[@]}" -gt 0 ]; then
    full_candidate_docker_args+=("${worker_adapter_mount_args[@]}")
  fi
  full_candidate_docker_args+=(
    --mount "${web_assets_mount}"
    "${native_update_mount_args[@]}"
  "${native_push_mount_args[@]}"
    --network "${network}"
    --volume "${candidate_volume}:/data"
    "${image_tag}"
  )
  docker "${full_candidate_docker_args[@]}" >/dev/null
  for _ in $(seq 1 60); do
    health=$(docker inspect "${candidate}" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}')
    [ "${health}" = healthy ] && break
    [ "${health}" = unhealthy ] && {
      docker logs --tail 100 "${candidate}" >&2
      full_candidate_health_failed=1
      break
    }
    sleep 2
  done
  test "${full_candidate_health_failed:-0}" = 0
  test "$(docker inspect "${candidate}" --format '{{.State.Health.Status}}')" = healthy
  full_candidate_ready=$(docker exec "${candidate}" wget -q -O - http://127.0.0.1:8787/api/ready)
  printf '%s' "${full_candidate_ready}" | jq -se \
    --arg sha "${release_sha}" --arg digest "${expected_digest}" \
    'length == 1 and (.[0] | .status=="ready" and .commitSha==$sha and .releaseImageDigest==$digest
      and .runtimeRole=="normal" and .writeEnabled==true)' >/dev/null
fi

candidate_ip=$(docker inspect "${candidate}" \
  --format "{{with index .NetworkSettings.Networks \"${network}\"}}{{.IPAddress}}{{end}}")
[[ "${candidate_ip}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]
cutover_current_caddy=$(mktemp "${release_dir}/.Caddyfile.cutover-current.XXXXXX")
cutover_candidate_caddy=$(mktemp "${release_dir}/.Caddyfile.cutover-candidate.XXXXXX")
docker exec "${caddy_container}" cat /etc/caddy/Caddyfile > "${cutover_current_caddy}"
grep -q 'mbox-app:8787' "${cutover_current_caddy}"
sed "s/mbox-app:8787/${candidate_ip}:8787/g" "${cutover_current_caddy}" \
  > "${cutover_candidate_caddy}"
docker cp "${cutover_candidate_caddy}" "${caddy_container}:/tmp/Caddyfile.cutover-candidate"
docker exec "${caddy_container}" caddy validate \
  --config /tmp/Caddyfile.cutover-candidate --adapter caddyfile >/dev/null

# Recheck after migration/provisioning and before any public cutover; a changed
# container or privilege drift cannot silently invalidate the retained baseline.
if [ "${contract_migration}" = 1 ]; then
  # Writers stay stopped; bind the pre-drain proof to the unchanged container.
  assert_previous_runtime_container_binding
  test "$(docker inspect "${active_container}" --format '{{.State.Running}}')" = false
  jq '. + {verificationStage:"before-writer-drain",unchangedContainerStopped:true}' \
    "${release_dir}/rollback-database-identity-drain.json" > "${release_dir}/rollback-database-identity-cutover.json"
else
  verify_previous_runtime_database_identity > "${release_dir}/rollback-database-identity-cutover.json"
  # Old traffic is still routed to the original service. A business hold
  # must not restart, stop or reconfigure that service.
  if ! verify_release_store_activity cutover "${activity_mode}"; then
    trap - ERR INT TERM
    if ! docker stop -t 20 "${candidate}" >/dev/null; then
      write_release_failure 2 store-activity-hold-candidate-stop-failed
      emit_release_audit deployment_failed error store-activity-hold-candidate-stop-failed
      exit 2
    fi
    write_release_failure 2 store-activity-hold-before-cutover
    emit_release_audit deployment_failed warning store-activity-hold-before-cutover
    exit 2
  fi
fi
release_state_transition "${state_file}" candidate_deep_verified cutover_started
: > "${release_dir}/.cutover-started"
rollback_container="mbox-app-rollback-${short_sha}-$(date +%Y%m%d-%H%M%S)"
# Keep the previous container recoverable while Caddy begins serving the
# already deep-verified candidate through its immutable bridge address. This
# avoids the stop/rename and Docker-DNS refresh window splitting HTML and assets.
docker exec "${caddy_container}" caddy reload \
  --config /tmp/Caddyfile.cutover-candidate --adapter caddyfile >/dev/null
verify_release_at "${public_url}" 15
docker update --restart=no "${active_container}" >/dev/null
docker stop -t 30 "${active_container}" >/dev/null
docker rename "${active_container}" "${rollback_container}"

docker rename "${candidate}" "${active_container}"
docker update --restart=unless-stopped "${active_container}" >/dev/null
docker exec "${caddy_container}" \
  caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
verify_release_at "${public_url}" 15
rm -f "${cutover_current_caddy}" "${cutover_candidate_caddy}"
release_state_transition "${state_file}" cutover_started cutover_verified
if [ "${contract_migration}" = 1 ] && docker inspect "${maintenance_container}" >/dev/null 2>&1; then
  docker update --restart=no "${maintenance_container}" >/dev/null
  docker stop -t 5 "${maintenance_container}" >/dev/null
  docker rm "${maintenance_container}" >/dev/null
fi
emit_release_audit cutover_succeeded info public-readiness-verified

deployed_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
jq -n \
  --arg deployedAt "${deployed_at}" \
  --arg tier "${deployment_tier}" \
  --arg publicUrl "${public_url}" \
  --arg releaseSha "${release_sha}" \
  --arg releaseVersion "${release_version}" \
  --arg imageTag "${image_tag}" \
  --arg imageDigest "${expected_digest}" \
  --arg platformImageDigest "${expected_platform_image_digest}" \
  --arg migrationDigest "${migration_digest}" \
  --argjson migrationChanged "${migration_changed}" \
  --arg backupPath "${backup_path}" \
  --arg rollbackContainer "${rollback_container}" \
  --arg previousReleaseDir "${previous_release_dir}" \
  --arg previousReleaseSha "${previous_release_sha}" \
  --arg previousPlatformImageDigest "${previous_platform_image_digest}" \
  --arg previousArchivedPlatformImageDigest "${previous_archived_platform_image_digest}" \
  --argjson previousRuntimeAttestation "${previous_runtime_attestation}" \
  --arg previousDeploymentTier "${previous_deployment_tier}" \
  --arg storeConfigSha256 "${store_config_sha}" \
  --arg catalogConfigSha256 "${catalog_config_sha}" \
  --argjson previousIdentityComplete "${previous_public_extended_identity}" \
  --argjson previousManifestSchemaVersion "${previous_manifest_schema_version}" \
  --argjson previousRuntimeSchemaVersion "${previous_schema_version}" \
  --argjson previousSchemaVersion "${previous_schema_version}" \
  --argjson targetSchemaVersion "${expected_schema_version}" \
  --argjson contractMigration "${contract_migration}" \
  --argjson contractBoundary "${contract_boundary}" \
  --arg workerAdapterModule "${worker_adapter_module}" \
  --arg workerAdapterSource "${worker_adapter_source}" \
  --arg workerAdapterSha256 "${worker_adapter_sha}" \
  --arg workerAdapterTreeSha256 "${worker_adapter_tree_sha}" \
  '{
    schemaVersion: 1,
    deployedAt: $deployedAt,
    tier: $tier,
    publicUrl: $publicUrl,
    releaseSha: $releaseSha,
    releaseVersion: $releaseVersion,
    imageTag: $imageTag,
    imageDigest: $imageDigest,
    platformImageDigest: $platformImageDigest,
    migrationDigest: $migrationDigest,
    migrationChanged: ($migrationChanged == 1),
    backupPath: (if $backupPath == "" then null else $backupPath end),
    rollbackContainer: $rollbackContainer,
    previousReleaseDir: (if $previousReleaseDir == "" then null else $previousReleaseDir end),
    previousReleaseSha: (if $previousReleaseSha == "" then null else $previousReleaseSha end),
    previousPlatformImageDigest: $previousPlatformImageDigest,
    previousArchivedPlatformImageDigest: $previousArchivedPlatformImageDigest,
    previousRuntimeAttestation: $previousRuntimeAttestation,
    previousDeploymentTier: $previousDeploymentTier,
    previousManifestSchemaVersion: $previousManifestSchemaVersion,
    previousRuntimeSchemaVersion: $previousRuntimeSchemaVersion,
    previousSchemaVersion: $previousSchemaVersion,
    targetSchemaVersion: $targetSchemaVersion,
    contractBoundary: (if $contractBoundary == 0 then null else $contractBoundary end),
    rollbackMode: (if $contractMigration == 1
      then "forward_only_after_contract_cutover" else "application_image" end),
    previousIdentityComplete: ($previousIdentityComplete == 1),
    configuration: {storeSha256:$storeConfigSha256,catalogSha256:$catalogConfigSha256},
    workerAdapter: (if $workerAdapterModule == "" then null else {
      module:$workerAdapterModule,
      source:$workerAdapterSource,
      sha256:$workerAdapterSha256,
      treeSha256:$workerAdapterTreeSha256,
      mount:"/app/worker-adapters",
      readOnly:true
    } end)
  }' \
  > "${release_dir}/deployment-manifest.json"

deployment_evidence=${release_dir}/oss-deployment
rm -rf "${deployment_evidence}"
install -d -m 0700 "${deployment_evidence}"
cp "${release_dir}/deployment-manifest.json" "${deployment_evidence}/"
cp "${release_dir}/predeployment-oss-verification.json" "${deployment_evidence}/"
cp "${release_dir}/oss-backup-verification.json" "${deployment_evidence}/"
activity_stages=(preflight cutover)
if [ "${contract_migration}" = 1 ]; then
  activity_stages=(preflight before-maintenance drained before-resume)
fi
for activity_stage in "${activity_stages[@]}"; do
  cp "${release_dir}/store-activity-${activity_stage}.json" "${deployment_evidence}/"
done
cp "${release_dir}/config-preflight.json" "${deployment_evidence}/"
cp "${release_dir}/database-maintenance-preflight.json" "${deployment_evidence}/"
cp "${release_dir}/rollback-database-identity-preflight.json" "${deployment_evidence}/"
cp "${release_dir}/rollback-database-identity-cutover.json" "${deployment_evidence}/"
cp "${release_dir}/external-preflight.json" "${deployment_evidence}/"
cp "${release_dir}/migration-preflight.json" "${deployment_evidence}/"
cp "${state_file}" "${deployment_evidence}/release-state-before-evidence.json"
(
  cd "${deployment_evidence}"
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
  sha256sum --check SHA256SUMS >/dev/null
)

archive_release_evidence \
  "${deployment_evidence}" \
  "mbox/evidence/rc/v${release_version}/${release_sha}/deployment" \
  "${release_dir}/oss-deployment-verification.json" \
  "${release_dir}/.deployment-evidence-relay-ready.json"
release_state_transition "${state_file}" cutover_verified evidence_archived
completion_evidence=${release_dir}/oss-completion
rm -rf "${completion_evidence}"
install -d -m 0700 "${completion_evidence}"
cp "${state_file}" "${completion_evidence}/release-state.json"
cp "${release_dir}/deployment-manifest.json" "${completion_evidence}/"
(
  cd "${completion_evidence}"
  sha256sum release-state.json deployment-manifest.json > SHA256SUMS
  sha256sum --check SHA256SUMS >/dev/null
)
archive_release_evidence \
  "${completion_evidence}" \
  "mbox/evidence/rc/v${release_version}/${release_sha}/completion" \
  "${release_dir}/oss-completion-verification.json" \
  "${release_dir}/.completion-evidence-relay-ready.json"

ln -sfn "${release_dir}" "${current_link}"
ln -sfn "${release_env}" "${env_link}"
# Only a fully verified candidate becomes the canonical source for the next release.
install -m 0600 "${release_env}" "${secrets_env}.next"
mv "${secrets_env}.next" "${secrets_env}"
emit_release_audit deployment_succeeded info immutable-release-active

if ! MBOX_OSS_PRUNE_APPLY=1 "${release_dir}/prune-oss-images.sh" >/dev/null; then
  emit_release_audit critical_audit warning rollback-image-prune-deferred
fi
release_state_transition "${state_file}" evidence_archived completed
complete=1
trap - ERR INT TERM
printf 'release=%s\nsha=%s\nimage_digest=%s\nrollback=%s\nbackup=%s\n' \
  "${release_version}" "${release_sha}" "${expected_digest}" \
  "${rollback_container}" "${backup_path:-reused-recent-backup}"
