#!/usr/bin/env bash
set -euo pipefail
umask 077

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "${repo_root}"

: "${MBOX_RELEASE_TAG:?MBOX_RELEASE_TAG is required, for example v1.0.0-rc.48}"

# A typo in a rehearsal flag must never turn into an activation.
dry_run=${MBOX_DEPLOY_DRY_RUN-0}
case "${dry_run}" in
  0|1|local) ;;
  *) echo 'MBOX_DEPLOY_DRY_RUN 仅接受 local（仅本地）、1（远程预检）或 0（正式执行）。已停止。' >&2; exit 2 ;;
esac
[[ "${MBOX_RELEASE_TAG}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]] || { echo '发布标签格式错误。' >&2; exit 2; }
if [ "${dry_run}" != local ]; then
  node scripts/verify-release-browser-prerequisites.mjs
fi

deployment_tier=${MBOX_DEPLOYMENT_TIER:-validation}
if [ "${deployment_tier}" = production ] && [ "${dry_run}" != local ]; then
  : "${MBOX_SSH_HOST:?MBOX_SSH_HOST is required for a production deployment}"
  : "${MBOX_PUBLIC_URL:?MBOX_PUBLIC_URL is required for a production deployment}"
fi

ssh_host=${MBOX_SSH_HOST:-139.224.254.60}
ssh_port=${MBOX_SSH_PORT:-6122}
ssh_user=${MBOX_SSH_USER:-root}
ssh_key=${MBOX_SSH_KEY_PATH:-${HOME}/.ssh/mbox_aliyun_ed25519}
evidence_ssh_host=${MBOX_EVIDENCE_SSH_HOST:-${ssh_host}}
evidence_ssh_port=${MBOX_EVIDENCE_SSH_PORT:-${ssh_port}}
evidence_ssh_user=${MBOX_EVIDENCE_SSH_USER:-${ssh_user}}
evidence_ssh_key=${MBOX_EVIDENCE_SSH_KEY_PATH:-${ssh_key}}
public_url=${MBOX_PUBLIC_URL:-https://139.224.254.60}
public_origin_ip=${MBOX_PUBLIC_ORIGIN_IP:-}
backup_max_age_minutes=${MBOX_BACKUP_MAX_AGE_MINUTES:-720}
bundle_dir=${MBOX_RELEASE_BUNDLE_DIR:-${repo_root}/.runtime/deploy/${MBOX_RELEASE_TAG}}
maintenance_mode=0
if [ -n "${MBOX_MAINTENANCE_PLAN:-}" ]; then
  maintenance_mode=1
  test -f "${MBOX_MAINTENANCE_PLAN}"
fi

case "${deployment_tier}" in
  validation|production) ;;
  *) echo "MBOX_DEPLOYMENT_TIER must be validation or production" >&2; exit 1 ;;
esac
[[ "${backup_max_age_minutes}" =~ ^[0-9]+$ ]]
[[ "${ssh_host}" =~ ^[A-Za-z0-9.-]+$ ]]
[[ "${evidence_ssh_host}" =~ ^[A-Za-z0-9.-]+$ ]]
[[ "${evidence_ssh_port}" =~ ^[0-9]{1,5}$ ]]
if [ "${dry_run}" != local ]; then
  test -f "${ssh_key}"
  test -f "${evidence_ssh_key}"
fi

public_host=$(node -e "
  const url = new URL(process.argv[1]);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('MBOX_PUBLIC_URL must be an HTTPS origin without credentials, path, query or fragment');
  }
  if (!/^[A-Za-z0-9.-]+$/.test(url.hostname)) throw new Error('MBOX_PUBLIC_URL host is invalid');
  process.stdout.write(url.hostname);
" "${public_url%/}/")

# A local proxy in Fake-IP mode can resolve the public hostname to its synthetic
# address. Operators may explicitly supply the verified public IPv4 for only
# this external health check; normal deployments continue to use DNS.
public_curl_resolve=()
if [ -n "${public_origin_ip}" ]; then
  node -e "
    const net = require('node:net');
    const value = process.argv[1];
    const octets = value.split('.').map(Number);
    const [a, b] = octets;
    const nonPublic = a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19));
    if (net.isIP(value) !== 4 || nonPublic) {
      throw new Error('MBOX_PUBLIC_ORIGIN_IP must be a public IPv4 address, not a private or Fake-IP address');
    }
  " "${public_origin_ip}"
  public_curl_resolve=(--resolve "${public_host}:443:${public_origin_ip}")
fi

if [ ! -f "${bundle_dir}/release-manifest.json" ]; then
  if [ "${dry_run}" = local ]; then
    echo '本地缺少发布清单，请指定已下载的完整发布包。没有访问远端。' >&2
    exit 1
  fi
  mkdir -p "${bundle_dir}"
  gh release download "${MBOX_RELEASE_TAG}" \
    --dir "${bundle_dir}" \
    --clobber
fi

manifest=${bundle_dir}/release-manifest.json
test -f "${manifest}"

node -e "
  const fs=require('node:fs');
  const manifest=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
  const expected={
    kind:'normalized-staff-service-database',
    includes:['normalized-web','normalized-server','normalized-database'],
    excludes:['wechat-miniprogram'],
  };
  if (JSON.stringify(manifest.deploymentScope) !== JSON.stringify(expected)) {
    throw new Error('release deployment scope mismatch');
  }
" "${manifest}"

read_manifest() {
  node -e "const fs=require('node:fs'); const m=JSON.parse(fs.readFileSync(process.argv[1], 'utf8')); const value=process.argv[2].split('.').reduce((x,k)=>x?.[k],m); if (value === undefined || value === null) process.exit(2); process.stdout.write(String(value))" \
    "${manifest}" "$1"
}

release_sha=$(read_manifest releaseSha)
release_version=$(read_manifest releaseVersion)
image_tag=$(read_manifest imageTag)
image_digest=$(read_manifest imageDigest)
platform_image_digest=$(read_manifest platformImageDigest)
archive_name=$(read_manifest archive)
archive_sha=$(read_manifest archiveSha256)
store_config_name=$(read_manifest configuration.store.file)
store_config_sha=$(read_manifest configuration.store.sha256)
catalog_config_name=$(read_manifest configuration.catalog.file)
catalog_config_sha=$(read_manifest configuration.catalog.sha256)

[[ "${release_sha}" =~ ^[0-9a-f]{40}$ ]]
[[ "${image_digest}" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "${platform_image_digest}" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "${archive_name}" != */* ]]
test "${MBOX_RELEASE_TAG}" = "v${release_version}"
test -f "${bundle_dir}/${archive_name}"
for config_name in "${store_config_name}" "${catalog_config_name}"; do
  [[ "${config_name}" != */* ]]
  [[ "${config_name}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.json$ ]]
  test -f "${bundle_dir}/${config_name}"
done
test "$(shasum -a 256 "${bundle_dir}/${store_config_name}" | awk '{print $1}')" = "${store_config_sha}"
test "$(shasum -a 256 "${bundle_dir}/${catalog_config_name}" | awk '{print $1}')" = "${catalog_config_sha}"

deployment_script_rows=$(node -e "
  const fs=require('node:fs');
  const manifest=JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const scripts=manifest.deploymentScripts;
  if (!scripts || Object.keys(scripts).length !== 17) throw new Error('deployment script manifest is incomplete');
  for (const entry of Object.values(scripts)) {
    if (!entry || !/^[a-z0-9-]+\\.(sh|py|mjs)$/.test(entry.file) || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new Error('deployment script identity is invalid');
    }
    process.stdout.write(entry.file + '\\t' + entry.sha256 + '\\n');
  }
" "${manifest}")
while IFS=$'\t' read -r script_name script_sha; do
  test -f "${bundle_dir}/${script_name}"
  test "$(shasum -a 256 "${bundle_dir}/${script_name}" | awk '{print $1}')" = "${script_sha}"
done <<< "${deployment_script_rows}"
# The choice is explicit on every invocation, including recovery. A stale
# plan copied by an earlier run must never silently change ordinary activation.
if [ "${maintenance_mode}" = 1 ]; then
  jq -e --arg sha "${release_sha}" --arg digest "${image_digest}" \
    '.mode == "planned-maintenance-forward-only" and .targetReleaseSha == $sha and .targetImageDigest == $digest' \
    "${MBOX_MAINTENANCE_PLAN}" >/dev/null
  if [ "${dry_run}" != local ] && [ "${MBOX_MAINTENANCE_PLAN}" != "${bundle_dir}/maintenance-plan.json" ]; then
    install -m 0600 "${MBOX_MAINTENANCE_PLAN}" "${bundle_dir}/maintenance-plan.json"
  fi
else
  test ! -f "${bundle_dir}/maintenance-plan.json"
fi

expected_deploy_sha=$(node -e "const fs=require('node:fs');const m=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));process.stdout.write(m.deploymentScripts.deploy_release.sha256)" "${manifest}")
test "$(shasum -a 256 "${BASH_SOURCE[0]}" | awk '{print $1}')" = "${expected_deploy_sha}"

actual_archive_sha=$(shasum -a 256 "${bundle_dir}/${archive_name}" | awk '{print $1}')
test "${actual_archive_sha}" = "${archive_sha}"

# A run number is a selector, never a substitute for a successful tag check.
manifest_run_id=$(read_manifest ci.runId)
[[ "${manifest_run_id}" =~ ^[1-9][0-9]*$ ]]
MBOX_CI_RUN_ID=${MBOX_CI_RUN_ID:-${manifest_run_id}}
test "${MBOX_CI_RUN_ID}" = "${manifest_run_id}" || { echo '检查批次与发布清单不一致。' >&2; exit 1; }
if [ "${dry_run}" != local ]; then
  test "$(gh release view "${MBOX_RELEASE_TAG}" --json isDraft --jq .isDraft)" = false || {
    echo '发布包尚未发布或无法验证，请先检查标签任务。' >&2; exit 1;
  }
  gh run list --workflow ci.yml --branch "${MBOX_RELEASE_TAG}" --commit "${release_sha}" --event push \
    --json databaseId,status,conclusion,headSha,headBranch | \
    jq -se --arg run "${MBOX_CI_RUN_ID}" --arg sha "${release_sha}" --arg tag "${MBOX_RELEASE_TAG}" \
    'length == 1 and (.[0] | type == "array" and any(.[]; (.databaseId | tostring) == $run and
      .headSha == $sha and .headBranch == $tag and .status == "completed" and .conclusion == "success"))' >/dev/null || {
      echo '未确认本标签及提交的检查和制包已成功。请核对检查批次。' >&2; exit 1;
    }
fi

# Re-extract into a fresh directory so a previous attempt cannot satisfy a missing check.
evidence_tmp=$(mktemp -d "${TMPDIR:-/tmp}/mbox-evidence.XXXXXXXX")
trap 'rm -rf "${evidence_tmp}"' EXIT
quality_dir=${evidence_tmp}/quality
runtime_dir=${evidence_tmp}/runtime
mkdir -p "${quality_dir}" "${runtime_dir}"
quality_archive="quality-evidence-${release_sha}.tar.gz"
runtime_archive="runtime-quality-${release_sha}.tar.gz"
if [ -f "${bundle_dir}/${quality_archive}" ] && [ -f "${bundle_dir}/${quality_archive}.sha256" ]; then
  (cd "${bundle_dir}" && shasum -a 256 -c "${quality_archive}.sha256" >/dev/null)
  tar -xzf "${bundle_dir}/${quality_archive}" -C "${quality_dir}"
elif [ "${dry_run}" != local ]; then
  gh run download "${MBOX_CI_RUN_ID}" --name "quality-evidence-${release_sha}" --dir "${quality_dir}"
else
  echo '缺少本批次质量检查压缩包或校验文件。' >&2; exit 1
fi
if [ -f "${bundle_dir}/${runtime_archive}" ] && [ -f "${bundle_dir}/${runtime_archive}.sha256" ]; then
  (cd "${bundle_dir}" && shasum -a 256 -c "${runtime_archive}.sha256" >/dev/null)
  tar -xzf "${bundle_dir}/${runtime_archive}" -C "${runtime_dir}"
elif [ "${dry_run}" != local ]; then
  gh run download "${MBOX_CI_RUN_ID}" --name "runtime-quality-${release_sha}" --dir "${runtime_dir}"
else
  echo '缺少本批次运行检查压缩包或校验文件。' >&2; exit 1
fi
for directory in "${quality_dir}" "${runtime_dir}"; do
  (cd "${directory}" && shasum -a 256 -c SHA256SUMS >/dev/null)
done
node scripts/verify-quality-evidence.mjs --input "${quality_dir}/ci-quality-evidence.json" \
  --policy docs/quality-policy-mbox-v1.json --require-immutable --require-release-pass
node scripts/verify-release-handoff.mjs --ledger "${bundle_dir}" "${quality_dir}/ci-quality-evidence.json" "${MBOX_RELEASE_TAG}" "${runtime_dir}"
if [ "${dry_run}" = local ]; then
  printf 'dry_run=local_bundle_verified\nrelease=%s\nsha=%s\n仅完成本地包核验，未访问云端、检查门店或部署。\n' "${release_version}" "${release_sha}"
  exit 0
fi

release_metadata=${bundle_dir}/release-metadata
rm -rf "${release_metadata}"
mkdir -p "${release_metadata}"
cp "${bundle_dir}/release-manifest.json" "${release_metadata}/"
cp "${bundle_dir}/migration-manifest.json" "${release_metadata}/"
cp "${bundle_dir}/${store_config_name}" "${release_metadata}/"
cp "${bundle_dir}/${catalog_config_name}" "${release_metadata}/"
while IFS=$'\t' read -r script_name _; do
  cp "${bundle_dir}/${script_name}" "${release_metadata}/"
done <<< "${deployment_script_rows}"
# Explicit, release-bound reconciliation of an operator-authorized hotfix.
# Never modify the previous immutable release manifest or reuse a stale approval.
reconcile_previous_runtime=0
attestation_output=${bundle_dir}/previous-runtime-attestation.json
if [ -n "${MBOX_PREVIOUS_RUNTIME_ATTESTATION:-}" ]; then
  test "${MBOX_PREVIOUS_RUNTIME_ATTESTATION}" != "${attestation_output}"
  jq -e --arg sha "${release_sha}" \
    '.targetReleaseSha == $sha and .operatorDecision == "user-authorized-hotfix-replacement"' \
    "${MBOX_PREVIOUS_RUNTIME_ATTESTATION}" >/dev/null
  reconcile_previous_runtime=1
  cp "${MBOX_PREVIOUS_RUNTIME_ATTESTATION}" "${attestation_output}"
  cp "${attestation_output}" "${release_metadata}/"
else
  rm -f "${attestation_output}"
fi
evidence_dir=${bundle_dir}/oss-ready-evidence
node scripts/build-aliyun-evidence-bundle.mjs \
  --output "${evidence_dir}" \
  --channel rc \
  --version "${release_version}" \
  --sha "${release_sha}" \
  --ci-run-id "${MBOX_CI_RUN_ID}" \
  --input "quality=${quality_dir}" \
  --input "runtime=${runtime_dir}" \
  --input "release=${release_metadata}" >/dev/null
node scripts/verify-sensitive-artifacts.mjs "${evidence_dir}"
(cd "${evidence_dir}" && shasum -a 256 -c SHA256SUMS >/dev/null)

rm -rf "${evidence_tmp}"
trap - EXIT
short_sha=${release_sha:0:7}
remote_release_dir="/opt/mbox/releases/${short_sha}"
ssh_target="${ssh_user}@${ssh_host}"
evidence_ssh_target="${evidence_ssh_user}@${evidence_ssh_host}"
ssh_options=(
  -i "${ssh_key}"
  -o BatchMode=yes
  -o StrictHostKeyChecking=accept-new
  -o ConnectTimeout=15
  -p "${ssh_port}"
)
scp_options=(
  -i "${ssh_key}"
  -o BatchMode=yes
  -o StrictHostKeyChecking=accept-new
  -o ConnectTimeout=15
  -P "${ssh_port}"
)
evidence_ssh_options=(
  -i "${evidence_ssh_key}"
  -o BatchMode=yes
  -o StrictHostKeyChecking=accept-new
  -o ConnectTimeout=15
  -p "${evidence_ssh_port}"
)
evidence_scp_options=(
  -i "${evidence_ssh_key}"
  -o BatchMode=yes
  -o StrictHostKeyChecking=accept-new
  -o ConnectTimeout=15
  -P "${evidence_ssh_port}"
)

# Only the dedicated Shanghai application + evidence pair supports private OSS pulls.
# A transport choice never changes activation, backup, rollback or cutover criteria.
transport=${MBOX_RELEASE_TRANSPORT:-auto}
deploy_route=${MBOX_DEPLOY_ROUTE:-auto}
case "${transport}" in auto|full|legacy) ;; *) echo 'invalid release transport' >&2; exit 2 ;; esac
case "${deploy_route}" in auto|physical|existing) ;; *) echo 'invalid deployment route' >&2; exit 2 ;; esac
transport_tools=
cleanup_transport() {
  if [ -n "${transport_tools}" ]; then rm -rf "${transport_tools}"; fi
}
if [ "${deployment_tier}" != production ] || [ "${ssh_host}" != mbox.shmbox.com ] ||
   [ "${ssh_host}" = "${evidence_ssh_host}" ] || [ "${maintenance_mode}" = 1 ] ||
   [ "${reconcile_previous_runtime}" = 1 ] || [[ "${release_version}" != *-rc.* ]]; then
  transport=legacy
fi
if [ "${transport}" != legacy ]; then
  export MBOX_SSH_HOST="${ssh_host}" MBOX_SSH_PORT="${ssh_port}" MBOX_SSH_USER="${ssh_user}" MBOX_SSH_KEY_PATH="${ssh_key}"
  export MBOX_EVIDENCE_SSH_HOST="${evidence_ssh_host}" MBOX_EVIDENCE_SSH_PORT="${evidence_ssh_port}"
  export MBOX_EVIDENCE_SSH_USER="${evidence_ssh_user}" MBOX_EVIDENCE_SSH_KEY_PATH="${evidence_ssh_key}"
  transport_tools=$(mktemp -d /tmp/mbox-transfer.XXXXXXXX)
  trap cleanup_transport EXIT
  # Read the controller only from the tag's verified source, even in a dirty operator checkout.
  git show "${release_sha}:scripts/release_transport.py" > "${transport_tools}/release_transport.py"
  python3 -B "${transport_tools}/release_transport.py" route "${bundle_dir}" "${transport_tools}" "${deploy_route}"
  export PATH="${transport_tools}:${PATH}"
fi

# A retired shared-database runtime is an ingress/evidence relay, never an app
# deployment target. Do not let a later default-host deployment resurrect it.
ssh "${ssh_options[@]}" "${ssh_target}" \
  "test ! -f /opt/mbox/observability/legacy-runtime-retired.json || { echo 'application deployment refused: target is a retired payment runtime; use the primary application host' >&2; exit 1; }"

# Fail before upload/backup if the selected remote shell cannot expand an empty
# array under nounset. Do not replace the host's shell or silently select one.
ssh "${ssh_options[@]}" "${ssh_target}" \
  'bash -uc '\''probe=(); set -- "${probe[@]}"; test "$#" -eq 0'\'' || { echo "release preflight: selected remote Bash does not support empty arrays under nounset" >&2; exit 1; }'
node scripts/verify-release-public-preflight.mjs \
  "${public_url}" "${public_origin_ip}" "${deployment_tier}" "${maintenance_mode}"

# This deployment script only owns a direct public origin. Refuse to touch a
# database when the public hostname resolves to another server: an unmanaged
# external edge cannot be switched atomically by this release transaction.
public_origin_addresses=$(ssh "${ssh_options[@]}" "${ssh_target}" \
  "getent ahostsv4 '${public_host}' | awk '{print \$1}' | sort -u")
deployment_target_addresses=$(ssh "${ssh_options[@]}" "${ssh_target}" \
  "getent ahostsv4 '${ssh_host}' | awk '{print \$1}' | sort -u")
test -n "${public_origin_addresses}"
test -n "${deployment_target_addresses}"
if ! comm -12 \
  <(printf '%s\n' "${public_origin_addresses}" | sort -u) \
  <(printf '%s\n' "${deployment_target_addresses}" | sort -u) \
  | grep -q .; then
  printf 'deployment target mismatch: public host %s resolves to [%s], but SSH target %s resolves to [%s]\n' \
    "${public_host}" "$(printf '%s' "${public_origin_addresses}" | tr '\n' ',')" \
    "${ssh_host}" "$(printf '%s' "${deployment_target_addresses}" | tr '\n' ',')" >&2
  exit 1
fi

printf 'release=%s\nsha=%s\nimage=%s\nimage_digest=%s\nplatform_image_digest=%s\ntier=%s\nbundle=%s\n' \
  "${release_version}" "${release_sha}" "${image_tag}" "${image_digest}" "${platform_image_digest}" \
  "${deployment_tier}" "${bundle_dir}"

if [ "${dry_run}" = 1 ]; then
  printf 'dry_run=verified\n'
  exit 0
fi

# Refuse an unsafe existing target before rsync can enter it. Ownership flags
# preserve receiver ownership; they do not repair an old untrusted directory.
verify_remote_release_directory() {
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "set -eu; for path in / /opt /opt/mbox /opt/mbox/releases '${remote_release_dir}'; do if [ \"\$path\" = '${remote_release_dir}' ] && [ ! -e \"\$path\" ] && [ ! -L \"\$path\" ]; then continue; fi; test -d \"\$path\" && test ! -L \"\$path\" && test \"\$(stat -c %u \"\$path\")\" = 0 && mode=\$(stat -c %a \"\$path\") && (( (8#\$mode & 8#022) == 0 )) || { echo 'unsafe release directory ownership or permissions' >&2; exit 1; }; done"
}
verify_remote_release_directory
ssh "${ssh_options[@]}" "${ssh_target}" \
  "test ! -L '${remote_release_dir}' && install -d -m 0700 '${remote_release_dir}'"
verify_remote_release_directory
rsync_resume_option=--append
if rsync --help 2>&1 | grep -q -- '--append-verify'; then
  rsync_resume_option=--append-verify
fi
if [ "${transport}" != legacy ]; then
  transport_previous=$(ssh "${ssh_options[@]}" "${ssh_target}" \
    "jq -er .releaseSha /opt/mbox/current/release-manifest.json")
  [[ "${transport_previous}" =~ ^[0-9a-f]{40}$ ]]
  python3 -B "${transport_tools}/release_transport.py" send "${bundle_dir}" "${transport_previous}" "${transport}"
else
rsync -a --no-owner --no-group --no-perms --rsync-path='umask 077 && rsync' --partial "${rsync_resume_option}" \
  -e "ssh -i '${ssh_key}' -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p '${ssh_port}'" \
  "${bundle_dir}/" "${ssh_target}:${remote_release_dir}/"
fi

ssh "${ssh_options[@]}" "${ssh_target}" "chmod 0700 '${remote_release_dir}'"
verify_remote_release_directory

# Archive mode must not import publisher UID/GID into the privileged host.
# Also repair the exact plan on retries after an older publisher copied it.
if [ "${maintenance_mode}" = 1 ]; then
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "test -f '${remote_release_dir}/maintenance-plan.json' && test ! -L '${remote_release_dir}/maintenance-plan.json' && chown 0:0 '${remote_release_dir}/maintenance-plan.json' && chmod 0600 '${remote_release_dir}/maintenance-plan.json' && test \"\$(stat -c '%u:%a' '${remote_release_dir}/maintenance-plan.json')\" = 0:600"
fi

ssh "${ssh_options[@]}" "${ssh_target}" \
  "cd '${remote_release_dir}' && test \"\$(jq -r '.deploymentScripts | length' release-manifest.json)\" = 17 && jq -er '.deploymentScripts | to_entries[] | [.value.file,.value.sha256] | @tsv' release-manifest.json | while IFS=\$'\\t' read -r file sha; do test \"\$(sha256sum \"\$file\" | awk '{print \$1}')\" = \"\$sha\" || exit 1; done && chmod 0700 ./*.sh"

# Only the two manifest-bound public JSON files are readable by the image's
# node group. Plans, credentials and release evidence retain their 0600 mode.
for public_config in "${store_config_name}:${store_config_sha}" "${catalog_config_name}:${catalog_config_sha}"; do
  config_file=${public_config%:*}
  config_hash=${public_config##*:}
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "file='${remote_release_dir}/${config_file}'; test -f \"\$file\" && test ! -L \"\$file\" && test \"\$(sha256sum \"\$file\" | awk '{print \$1}')\" = '${config_hash}' && chown 0:1000 \"\$file\" && chmod 0440 \"\$file\" && test \"\$(stat -c '%u:%g:%a' \"\$file\")\" = 0:1000:440"
done

uses_evidence_relay=0
if [ "${evidence_ssh_host}:${evidence_ssh_port}:${evidence_ssh_user}:${evidence_ssh_key}" \
  = "${ssh_host}:${ssh_port}:${ssh_user}:${ssh_key}" ]; then
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "'${remote_release_dir}/stage-release-evidence.sh' '${remote_release_dir}' '${remote_release_dir}/oss-ready-evidence' '${MBOX_RELEASE_TAG}'"
else
  uses_evidence_relay=1
  evidence_release_dir="/opt/mbox/releases/${short_sha}-evidence-relay"
  if [ "${transport}" = legacy ]; then
  ssh "${evidence_ssh_options[@]}" "${evidence_ssh_target}" \
    "install -d -m 0700 '${evidence_release_dir}'"
  rsync -a --no-owner --no-group --no-perms --rsync-path='umask 077 && rsync' --partial "${rsync_resume_option}" \
    -e "ssh -i '${evidence_ssh_key}' -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p '${evidence_ssh_port}'" \
    "${bundle_dir}/" "${evidence_ssh_target}:${evidence_release_dir}/"
  ssh "${evidence_ssh_options[@]}" "${evidence_ssh_target}" \
    "cd '${evidence_release_dir}' && test \"\$(jq -r '.releaseSha' release-manifest.json)\" = '${release_sha}' && chmod 0700 ./*.sh && './stage-release-evidence.sh' '${evidence_release_dir}' '${evidence_release_dir}/oss-ready-evidence' '${MBOX_RELEASE_TAG}'"
  fi
  relay_reports=$(mktemp -d "${bundle_dir}/.evidence-relay.XXXXXX")
  for report in predeployment-oss-verification.json oss-evidence-verification.json oss-image-verification.json; do
    scp "${evidence_scp_options[@]}" \
      "${evidence_ssh_target}:${evidence_release_dir}/${report}" "${relay_reports}/${report}"
  done
  jq -e --arg sha "${release_sha}" --arg version "${release_version}" \
    '.verified == true and .releaseSha == $sha and .releaseVersion == $version' \
    "${relay_reports}/predeployment-oss-verification.json" >/dev/null
  scp "${scp_options[@]}" "${relay_reports}"/*.json \
    "${ssh_target}:${remote_release_dir}/"
  rm -f "${relay_reports}"/*.json
  rmdir "${relay_reports}"
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "cd '${remote_release_dir}' && test \"\$(jq -r '.releaseSha' predeployment-oss-verification.json)\" = '${release_sha}' && test \"\$(jq -r '.verified' predeployment-oss-verification.json)\" = true"
fi

# This check runs from the release operator, outside the production host, so it
# proves that the current public edge is serving a healthy release without
# relying on origin-server hairpin routing. Exact previous-release identity is
# checked separately inside activate-release.sh before any database write.
pre_activation_ready=${bundle_dir}/pre-activation-public-ready.json
pre_activation_temporary=$(mktemp "${bundle_dir}/.pre-activation-ready.XXXXXX")
pre_activation_verified=0
for _ in $(seq 1 12); do
  pre_activation_status=$(curl "${public_curl_resolve[@]}" -sS --connect-timeout 3 --max-time 8 \
    -H 'Accept: application/json' -H 'User-Agent: mbox-release-operator/1.0' \
    -o "${pre_activation_temporary}" -w '%{http_code}' \
    "${public_url}/api/ready" 2>/dev/null) || pre_activation_status=
  if [ "${maintenance_mode}" = 1 ] && [ "${pre_activation_status}" = 503 ] \
    && jq -se 'length == 1 and .[0].reason == "planned_maintenance_upgrade"' "${pre_activation_temporary}" >/dev/null 2>&1; then
    # The host controller must still bind the persistent journal/source identity.
    mv "${pre_activation_temporary}" "${pre_activation_ready}"
    pre_activation_verified=1
    break
  fi
  if [ "${pre_activation_status}" = 200 ] \
    && jq -se --arg tier "${deployment_tier}" \
      'length == 1 and (.[0] | .status == "ready" and .deploymentTier == $tier)' \
      "${pre_activation_temporary}" >/dev/null 2>&1; then
    mv "${pre_activation_temporary}" "${pre_activation_ready}"
    pre_activation_verified=1
    break
  fi
  sleep 2
done
rm -f "${pre_activation_temporary}"
test "${pre_activation_verified}" = 1

# The private application host intentionally has no OSS role. It creates the
# read-only database snapshot, while the separately authenticated evidence host
# uploads and reads it back from OSS. Activation accepts only the resulting
# release-bound verification report and rechecks the database identity itself.
if [ "${uses_evidence_relay}" = 1 ] && [ "${maintenance_mode}" != 1 ]; then
  relay_backup_local=$(mktemp -d "${bundle_dir}/.backup-relay.XXXXXX")
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "'${remote_release_dir}/backup-postgres.sh' prepare-relay '${remote_release_dir}' '${release_sha}'"
  rsync -a --no-owner --no-group --no-perms --rsync-path='umask 077 && rsync' --partial "${rsync_resume_option}" \
    -e "ssh -i '${ssh_key}' -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p '${ssh_port}'" \
    "${ssh_target}:${remote_release_dir}/relay-backup-ready/" "${relay_backup_local}/"
  relay_backup_preparation=${relay_backup_local}/backup-preparation.json
  test -f "${relay_backup_preparation}"
  relay_backup_prefix=$(jq -er --arg sha "${release_sha}" '
    select(.schemaVersion == 1 and .releaseSha == $sha)
    | .objectPrefix
    | select(startswith("mbox/backups/") and endswith("/" + $sha))
  ' "${relay_backup_preparation}")
  (cd "${relay_backup_local}" && shasum -a 256 -c SHA256SUMS >/dev/null)
  ssh "${evidence_ssh_options[@]}" "${evidence_ssh_target}" \
    "rm -rf '${evidence_release_dir}/relay-backup-ready' && install -d -m 0700 '${evidence_release_dir}/relay-backup-ready'"
  rsync -a --no-owner --no-group --no-perms --rsync-path='umask 077 && rsync' --partial "${rsync_resume_option}" \
    -e "ssh -i '${evidence_ssh_key}' -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p '${evidence_ssh_port}'" \
    "${relay_backup_local}/" "${evidence_ssh_target}:${evidence_release_dir}/relay-backup-ready/"
  ssh "${evidence_ssh_options[@]}" "${evidence_ssh_target}" \
    "MBOX_OSS_VERIFICATION_REPORT='${evidence_release_dir}/preverified-backup-upload.json' '${evidence_release_dir}/upload-oss-verified.sh' '${evidence_release_dir}/relay-backup-ready' '${relay_backup_prefix}'"
  scp "${evidence_scp_options[@]}" \
    "${evidence_ssh_target}:${evidence_release_dir}/preverified-backup-upload.json" \
    "${relay_backup_local}/preverified-backup-upload.json"
  jq -e --arg prefix "${relay_backup_prefix}" \
    '.verified == true and .authMode == "EcsRamRole" and .prefix == $prefix and (.objects | length) == 4' \
    "${relay_backup_local}/preverified-backup-upload.json" >/dev/null
  scp "${scp_options[@]}" "${relay_backup_local}/preverified-backup-upload.json" \
    "${ssh_target}:${remote_release_dir}/preverified-backup-upload.json"
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "chmod 0600 '${remote_release_dir}/preverified-backup-upload.json' && jq -e --arg prefix '${relay_backup_prefix}' '.verified == true and .prefix == \$prefix' '${remote_release_dir}/preverified-backup-upload.json' >/dev/null"
  rm -rf "${relay_backup_local}"
fi

if [ "${uses_evidence_relay}" = 1 ]; then
  activation_attempt=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  [[ "${activation_attempt}" =~ ^[0-9a-f]{32}$ ]]
  activation_log=$(mktemp "${bundle_dir}/.activation-log.XXXXXX")
  if [ "${maintenance_mode}" = 1 ]; then
    ssh "${ssh_options[@]}" "${ssh_target}" "install -m 0600 /dev/null '${remote_release_dir}/.maintenance-evidence-relay'"
  fi
  activation_status=$(mktemp "${bundle_dir}/.activation-status.XXXXXX")
  rm -f "${activation_status}"
  (
    set +e
    ssh "${ssh_options[@]}" "${ssh_target}" \
      "'${remote_release_dir}/activate-release.sh' '${remote_release_dir}' '${deployment_tier}' '${public_url}' '${backup_max_age_minutes}' '${reconcile_previous_runtime}' '${activation_attempt}'" \
      > "${activation_log}" 2>&1
    printf '%s\n' "$?" > "${activation_status}"
  ) &
  activation_pid=$!
  relay_activation_cleanup() {
    if kill -0 "${activation_pid}" >/dev/null 2>&1; then
      wait "${activation_pid}" || true
    fi
    if [ -f "${activation_status}" ] && [ "$(cat "${activation_status}")" != 0 ]; then
      cat "${activation_log}" >&2
    fi
    rm -f "${activation_log}" "${activation_status}"
  }
  trap relay_activation_cleanup INT TERM
  trap 'relay_activation_cleanup; cleanup_transport' EXIT

  relay_post_cutover_evidence() {
    local evidence_kind=$1
    local marker_name=$2
    local source_directory=$3
    local object_prefix=$4
    local report_name=$5
    local relay_local relay_remote report_sha staged_report
    local requires_attempt=1 report_path relay_report_path
    # Planned-maintenance bootstrap uses its existing receipt contract. The
    # normal activation publishes nonce-bound backup/deployment/completion.
    [ "${maintenance_mode}" != 1 ] || requires_attempt=0
    report_path="${remote_release_dir}/${report_name}"
    relay_report_path="${evidence_release_dir}/${report_name}"
    if [ "${requires_attempt}" = 1 ]; then
      report_path="${report_path}.${activation_attempt}"
      relay_report_path="${relay_report_path}.${activation_attempt}"
    fi

    for _ in $(seq 1 120); do
      if ssh "${ssh_options[@]}" "${ssh_target}" \
        "test -f '${remote_release_dir}/${marker_name}' && jq -e --arg attempt '${activation_attempt}' --argjson required '${requires_attempt}' '(\$required == 0) or .activationAttempt == \$attempt' '${remote_release_dir}/${marker_name}' >/dev/null"; then
        break
      fi
      if [ -f "${activation_status}" ]; then
        cat "${activation_log}" >&2
        return 1
      fi
      sleep 2
    done
    ssh "${ssh_options[@]}" "${ssh_target}" \
      "test -f '${remote_release_dir}/${marker_name}' && jq -e --arg sha '${release_sha}' --arg prefix '${object_prefix}' --arg directory '${source_directory}' --arg report '${report_path}' --arg attempt '${activation_attempt}' --argjson required '${requires_attempt}' '.releaseSha == \$sha and .prefix == \$prefix and .evidenceDirectory == \$directory and .report == \$report and ((\$required == 0) or .activationAttempt == \$attempt)' '${remote_release_dir}/${marker_name}' >/dev/null"

    relay_local=$(mktemp -d "${bundle_dir}/.${evidence_kind}-relay.XXXXXX")
    rsync -a --no-owner --no-group --no-perms --rsync-path='umask 077 && rsync' --partial "${rsync_resume_option}" \
      -e "ssh -i '${ssh_key}' -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p '${ssh_port}'" \
      "${ssh_target}:${source_directory}/" "${relay_local}/"
    (cd "${relay_local}" && shasum -a 256 -c SHA256SUMS >/dev/null)

    relay_remote="${evidence_release_dir}/post-cutover-${evidence_kind}"
    [ "${requires_attempt}" = 0 ] || relay_remote="${relay_remote}-${activation_attempt}"
    ssh "${evidence_ssh_options[@]}" "${evidence_ssh_target}" \
      "rm -rf '${relay_remote}' && install -d -m 0700 '${relay_remote}'"
    rsync -a --no-owner --no-group --no-perms --rsync-path='umask 077 && rsync' --partial "${rsync_resume_option}" \
      -e "ssh -i '${evidence_ssh_key}' -o BatchMode=yes -o StrictHostKeyChecking=accept-new -p '${evidence_ssh_port}'" \
      "${relay_local}/" "${evidence_ssh_target}:${relay_remote}/"
    ssh "${evidence_ssh_options[@]}" "${evidence_ssh_target}" \
      "MBOX_OSS_VERIFICATION_REPORT='${relay_report_path}' '${evidence_release_dir}/upload-oss-verified.sh' '${relay_remote}' '${object_prefix}'"
    scp "${evidence_scp_options[@]}" \
      "${evidence_ssh_target}:${relay_report_path}" \
      "${relay_local}/${report_name}"
    jq -e --arg prefix "${object_prefix}" \
      '.verified == true and .authMode == "EcsRamRole" and .prefix == $prefix' \
      "${relay_local}/${report_name}" >/dev/null
    report_sha=$(shasum -a 256 "${relay_local}/${report_name}" | awk '{print $1}')
    [[ "${report_sha}" =~ ^[0-9a-f]{64}$ ]]
    staged_report="${report_path}.next"
    ssh "${ssh_options[@]}" "${ssh_target}" \
      "rm -f '${staged_report}'"
    scp "${scp_options[@]}" "${relay_local}/${report_name}" \
      "${ssh_target}:${staged_report}"
    ssh "${ssh_options[@]}" "${ssh_target}" \
      "chmod 0600 '${staged_report}' && test \"\$(sha256sum '${staged_report}' | awk '{print \$1}')\" = '${report_sha}' && jq -e --arg attempt '${activation_attempt}' --argjson required '${requires_attempt}' --arg report '${report_path}' '((\$required == 0) or .activationAttempt == \$attempt) and .report == \$report' '${remote_release_dir}/${marker_name}' >/dev/null && mv -f '${staged_report}' '${report_path}'"
    rm -rf "${relay_local}"
  }

  relay_contract_backup_if_present() {
    local ready_kind contract_backup_prefix
    # Activation decides the contract from the frozen previous image plus live
    # DB identity. Wait for its first stage, not a locally guessed schema. An
    # ordinary release advances directly to deployment evidence without ever
    # creating a contract-backup marker.
    for _ in $(seq 1 120); do
      ready_kind=$(ssh "${ssh_options[@]}" "${ssh_target}" \
        "if test -f '${remote_release_dir}/.contract-backup-evidence-relay-ready.json' && jq -e --arg attempt '${activation_attempt}' '.activationAttempt == \$attempt' '${remote_release_dir}/.contract-backup-evidence-relay-ready.json' >/dev/null; then printf contract; elif test -f '${remote_release_dir}/.deployment-evidence-relay-ready.json' && jq -e --arg attempt '${activation_attempt}' '.activationAttempt == \$attempt' '${remote_release_dir}/.deployment-evidence-relay-ready.json' >/dev/null; then printf deployment; fi")
      if [ "${ready_kind}" = contract ]; then
        contract_backup_prefix=$(ssh "${ssh_options[@]}" "${ssh_target}" \
          "jq -er --arg sha '${release_sha}' --arg attempt '${activation_attempt}' 'select(.schemaVersion == 1 and .releaseSha == \$sha and .activationAttempt == \$attempt) | .prefix | select(test(\"^mbox/backups/[0-9]{4}-[0-9]{2}-[0-9]{2}/\" + \$sha + \"/post-drain/\" + \$attempt + \"\$\"))' '${remote_release_dir}/.contract-backup-evidence-relay-ready.json'")
        relay_post_cutover_evidence \
          contract-backup .contract-backup-evidence-relay-ready.json \
          "${remote_release_dir}/oss-backup" "${contract_backup_prefix}" \
          oss-backup-verification.json
        return
      fi
      [ "${ready_kind}" != deployment ] || return 0
      if [ -f "${activation_status}" ]; then
        cat "${activation_log}" >&2
        return 1
      fi
      sleep 2
    done
    echo 'activation did not publish contract-backup or deployment evidence; no migration/backup gate was bypassed' >&2
    return 1
  }

  if [ "${maintenance_mode}" = 1 ]; then
    relay_post_cutover_evidence \
      maintenance-backup .maintenance-backup-evidence-relay-ready.json \
      "${remote_release_dir}/oss-maintenance-backup" \
      "mbox/evidence/rc/v${release_version}/${release_sha}/maintenance-backup" \
      oss-maintenance-backup-verification.json
    relay_post_cutover_evidence \
      maintenance-epoch .maintenance-epoch-evidence-relay-ready.json \
      "${remote_release_dir}/oss-maintenance-epoch" \
      "mbox/evidence/rc/v${release_version}/${release_sha}/maintenance-epoch" \
      oss-maintenance-epoch-verification.json
  else
    relay_contract_backup_if_present
  fi
  relay_post_cutover_evidence \
    deployment .deployment-evidence-relay-ready.json \
    "${remote_release_dir}/oss-deployment" \
    "mbox/evidence/rc/v${release_version}/${release_sha}/deployment" \
    oss-deployment-verification.json
  relay_post_cutover_evidence \
    completion .completion-evidence-relay-ready.json \
    "${remote_release_dir}/oss-completion" \
    "mbox/evidence/rc/v${release_version}/${release_sha}/completion" \
    oss-completion-verification.json

  wait "${activation_pid}"
  activation_exit=$(cat "${activation_status}")
  cat "${activation_log}"
  rm -f "${activation_log}" "${activation_status}"
  test "${activation_exit}" = 0
  trap - EXIT INT TERM
  trap cleanup_transport EXIT
else
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "'${remote_release_dir}/activate-release.sh' '${remote_release_dir}' '${deployment_tier}' '${public_url}' '${backup_max_age_minutes}' '${reconcile_previous_runtime}'"
fi

if ! MBOX_RELEASE_SMOKE_URL="${public_url}" \
  MBOX_RELEASE_EXPECTED_SHA="${release_sha}" \
  MBOX_RELEASE_EXPECTED_DIGEST="${image_digest}" \
  MBOX_RELEASE_EXPECTED_TIER="${deployment_tier}" \
  MBOX_RELEASE_EXPECTED_SCHEMA_VERSION="$(read_manifest migration.count)" \
    npm run release:verify; then
  ssh "${ssh_options[@]}" "${ssh_target}" \
    "'${remote_release_dir}/rollback-activated-release.sh' '${remote_release_dir}' '${public_url}'"
  exit 1
fi

mkdir -p "${bundle_dir}/deployment"
scp "${scp_options[@]}" \
  "${ssh_target}:${remote_release_dir}/deployment-manifest.json" \
  "${bundle_dir}/deployment/deployment-manifest.json"
scp "${scp_options[@]}" \
  "${ssh_target}:${remote_release_dir}/predeployment-oss-verification.json" \
  "${bundle_dir}/deployment/predeployment-oss-verification.json"

printf 'deployment=complete\nmanifest=%s\n' \
  "${bundle_dir}/deployment/deployment-manifest.json"
