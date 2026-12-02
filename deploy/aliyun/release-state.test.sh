#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# shellcheck source=release-state.sh
source "${root}/deploy/aliyun/release-state.sh"

state_file=$(mktemp)
contract_state_file=$(mktemp)
contract_dir=$(mktemp -d)
rm -f "${state_file}"
rm -f "${contract_state_file}"
trap 'rm -f "${state_file}" "${contract_state_file}"; rm -rf "${contract_dir}"' EXIT

release_state_init "${state_file}" "$(printf 'a%.0s' {1..40})" "sha256:$(printf 'b%.0s' {1..64})"
release_state_transition "${state_file}" frozen artifact_verified
if release_state_transition "${state_file}" artifact_verified migration_compatible 2>/dev/null; then
  echo 'state machine allowed config preflight bypass' >&2
  exit 1
fi
release_state_require "${state_file}" artifact_verified
release_state_transition "${state_file}" artifact_verified config_preflight_passed
release_state_transition "${state_file}" config_preflight_passed external_preflight_passed
release_state_transition "${state_file}" external_preflight_passed migration_compatible
release_state_require "${state_file}" migration_compatible
test "$(jq '.history | length' "${state_file}")" = 5

release_state_init "${contract_state_file}" "$(printf 'c%.0s' {1..40})" "sha256:$(printf 'd%.0s' {1..64})"
release_state_transition "${contract_state_file}" frozen artifact_verified
release_state_transition "${contract_state_file}" artifact_verified config_preflight_passed
release_state_transition "${contract_state_file}" config_preflight_passed external_preflight_passed
release_state_transition "${contract_state_file}" external_preflight_passed migration_compatible
release_state_transition "${contract_state_file}" migration_compatible writer_drained
release_state_transition "${contract_state_file}" writer_drained post_drain_backup_verified
release_state_transition "${contract_state_file}" post_drain_backup_verified migrated
release_state_transition "${contract_state_file}" migrated database_restored
release_state_transition "${contract_state_file}" database_restored rolled_back
release_state_require "${contract_state_file}" rolled_back

# Cross-day debt changes closed-invoice payment semantics, including rollback.
test "$(release_contract_boundary_between 299 300)" = 300
test "$(release_contract_boundary_between 299 301)" = 301
test "$(release_contract_boundary_between 300 301)" = 301
test "$(release_contract_boundary_between 298 299)" = 0

test "$(release_contract_boundary_between 300 304)" = 304
test "$(release_contract_boundary_between 303 304)" = 304
test "$(release_contract_boundary_between 304 304)" = 0
test "$(release_contract_boundary_between 304 305)" = 305
test "$(release_contract_boundary_between 305 305)" = 0

# Channel zero-price/gift accounting and party caps require a compatible writer.
test "$(release_contract_boundary_between 305 313)" = 313
test "$(release_contract_boundary_between 312 313)" = 313
test "$(release_contract_boundary_between 313 313)" = 0
test "$(release_contract_boundary_between 313 314)" = 314
test "$(release_contract_boundary_between 305 314)" = 314

# On-use claims require compatible gift writers even though schema320 is additive.
test "$(release_contract_boundary_between 319 320)" = 320
test "$(release_contract_boundary_between 314 320)" = 320
test "$(release_contract_boundary_between 320 320)" = 0
test "$(release_contract_boundary_between 314 319)" = 0

# Existing production tickets must be claimed exclusively by payment-aware writers.
test "$(release_contract_boundary_between 320 321)" = 321
test "$(release_contract_boundary_between 319 321)" = 321
test "$(release_contract_boundary_between 321 321)" = 0
echo '{"migration":{"count":321}}' > "${contract_dir}/release-manifest.json"
if release_assert_application_rollback_safe "${contract_dir}" 320; then exit 1; fi
jq -e '.contractBoundary==321 and .targetSchema==320 and .status=="blocked"' \
  "${contract_dir}/application-contract-rollback-guard.json" >/dev/null

# A confirmed recollection on an order earning one point per 20 yuan must
# never run on a worker that restores one point per 10 yuan.
test "$(release_contract_boundary_between 367 371)" = 0
test "$(release_contract_boundary_between 367 372)" = 372
test "$(release_contract_boundary_between 372 373)" = 0
echo '{"migration":{"count":372}}' > "${contract_dir}/release-manifest.json"
if release_assert_application_rollback_safe "${contract_dir}" 367; then exit 1; fi
jq -e '.contractBoundary==372 and .targetSchema==367 and .writerDrainVerified and .status=="blocked"' \
  "${contract_dir}/application-contract-rollback-guard.json" >/dev/null

# Reopening a previous entry must also resolve its lazy chunks. Stable names
# are owned by the current image and old private files never join its assets.
previous="${contract_dir}/previous-assets"
current="${contract_dir}/current-assets"
mkdir "${previous}" "${current}"
printf 'current' > "${current}/index-NEW12345.js"
printf 'previous' > "${previous}/index-OLD12345.js"
printf 'lazy' > "${previous}/Cashier-OLD12345.js"
printf 'css' > "${previous}/Cashier-SAME1234.css"
cp "${previous}/Cashier-SAME1234.css" "${current}/"
printf 'private' > "${previous}/index.html"
ln -s index.html "${previous}/linked-OLD12345.js"
release_include_previous_assets "${previous}" "${current}"
cmp "${previous}/index-OLD12345.js" "${current}/index-OLD12345.js"
cmp "${previous}/Cashier-OLD12345.js" "${current}/Cashier-OLD12345.js"
test ! -e "${current}/index.html"
test ! -e "${current}/linked-OLD12345.js"
printf 'collision' > "${previous}/Cashier-SAME1234.css"
if release_include_previous_assets "${previous}" "${current}"; then exit 1; fi
test "$(cat "${current}/Cashier-SAME1234.css")" = css
mkdir "${contract_dir}/empty"
if release_include_previous_assets "${contract_dir}/empty" "${current}"; then exit 1; fi
