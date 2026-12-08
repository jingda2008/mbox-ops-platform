#!/usr/bin/env bash
# M-BOX runtime health watchdog.
# Checks process liveness separately from application readiness,
# and keeps Docker restart policies set for machine reboot recovery.
#
# Intended for both payment host (pay.shmbox.com) and mini-program host (mbox.shmbox.com).
# Existing timer installation and upgrades: deploy/aliyun/README.md.
set -euo pipefail

INSTALL_ROOT=${MBOX_INSTALL_ROOT:-/opt/mbox}
LOG_DIR=${MBOX_HEALTH_LOG_DIR:-${INSTALL_ROOT}/logs}
STATE_DIR=${MBOX_HEALTH_STATE_DIR:-${INSTALL_ROOT}/run/health-watchdog}
LOCK_DIR=${INSTALL_ROOT}/locks
CONFIG_ENV=${MBOX_HEALTH_ENV_FILE:-${INSTALL_ROOT}/config/health-watchdog.env}

APP_CONTAINER=${MBOX_APP_CONTAINER:-mbox-app}
CADDY_CONTAINER=${MBOX_CADDY_CONTAINER:-mbox-caddy}
REQUIRED_CONTAINERS=${MBOX_REQUIRED_CONTAINERS:-"${APP_CONTAINER} ${CADDY_CONTAINER}"}
HOST_SERVICES=${MBOX_HOST_SERVICES:-}
PUBLIC_URL=${MBOX_PUBLIC_HEALTH_URL:-}
READY_URL_PATH=${MBOX_READY_PATH:-/api/ready}
LIVE_URL_PATH=${MBOX_LIVE_PATH:-/api/live}
CURL_TIMEOUT_SEC=${MBOX_HEALTH_CURL_TIMEOUT_SEC:-5}
RESTART_COOLDOWN_SEC=${MBOX_HEALTH_RESTART_COOLDOWN_SEC:-120}
MAX_RESTARTS_PER_HOUR=${MBOX_HEALTH_MAX_RESTARTS_PER_HOUR:-6}
SKIP_WHEN_RELEASE_LOCKED=${MBOX_HEALTH_SKIP_WHEN_RELEASE_LOCKED:-1}
DRY_RUN=${MBOX_HEALTH_DRY_RUN:-0}

if [ -f "${CONFIG_ENV}" ]; then
  # Controlled file written by install-health-watchdog.sh only.
  set -a
  # shellcheck disable=SC1090
  source "${CONFIG_ENV}"
  set +a
  APP_CONTAINER=${MBOX_APP_CONTAINER:-${APP_CONTAINER}}
  CADDY_CONTAINER=${MBOX_CADDY_CONTAINER:-${CADDY_CONTAINER}}
  REQUIRED_CONTAINERS=${MBOX_REQUIRED_CONTAINERS:-"${APP_CONTAINER} ${CADDY_CONTAINER}"}
  HOST_SERVICES=${MBOX_HOST_SERVICES:-${HOST_SERVICES}}
  PUBLIC_URL=${MBOX_PUBLIC_HEALTH_URL:-${PUBLIC_URL}}
fi

mkdir -p "${LOG_DIR}" "${STATE_DIR}" "${LOCK_DIR}"
chmod 0700 "${STATE_DIR}" "${LOCK_DIR}" 2>/dev/null || true
LOG_FILE=${LOG_DIR}/health-watchdog.log
SELF_LOCK=${STATE_DIR}/watchdog.lock
RESTART_HISTORY=${STATE_DIR}/restarts.log

log() {
  local level=$1
  shift
  local line
  printf -v line '%s [%s] %s' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${level}" "$*"
  printf '%s\n' "${line}" | tee -a "${LOG_FILE}"
}

fail_soft() {
  log ERROR "$*"
  return 1
}

acquire_self_lock() {
  exec 9>"${SELF_LOCK}"
  if ! flock -n 9; then
    log INFO 'another health-watchdog run is active; exiting'
    exit 0
  fi
}

release_in_progress() {
  local lock_file=${LOCK_DIR}/release.lock
  [ "${SKIP_WHEN_RELEASE_LOCKED}" = 1 ] || return 1
  [ -e "${lock_file}" ] || return 1
  # Non-blocking: if someone holds the release flock, skip restarts.
  exec 8>"${lock_file}"
  if ! flock -n 8; then
    return 0
  fi
  flock -u 8 || true
  return 1
}

ensure_docker_boot() {
  if ! command -v systemctl >/dev/null 2>&1; then
    return 0
  fi
  if ! systemctl is-enabled docker >/dev/null 2>&1; then
    log WARN 'docker is not enabled on boot; enabling'
    if [ "${DRY_RUN}" = 1 ]; then
      log INFO 'dry-run: would systemctl enable docker'
    else
      systemctl enable docker >/dev/null 2>&1 || log ERROR 'failed to enable docker on boot'
    fi
  fi
  if ! systemctl is-active docker >/dev/null 2>&1; then
    log WARN 'docker.service is not active; starting'
    if [ "${DRY_RUN}" = 1 ]; then
      log INFO 'dry-run: would systemctl start docker'
    else
      systemctl start docker || fail_soft 'failed to start docker.service' || return 1
    fi
  fi
}

container_exists() {
  docker inspect "$1" >/dev/null 2>&1
}

container_running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || echo false)" = true ]
}

container_restart_policy() {
  docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$1" 2>/dev/null || echo missing
}

ensure_restart_policy() {
  local name=$1
  local policy
  policy=$(container_restart_policy "${name}")
  case "${policy}" in
    unless-stopped|always) return 0 ;;
  esac
  log WARN "container ${name} restart policy is '${policy}'; setting unless-stopped"
  if [ "${DRY_RUN}" = 1 ]; then
    log INFO "dry-run: would docker update --restart=unless-stopped ${name}"
    return 0
  fi
  docker update --restart=unless-stopped "${name}" >/dev/null
}

count_recent_restarts() {
  local now epoch cutoff count=0
  now=$(date +%s)
  cutoff=$((now - 3600))
  [ -f "${RESTART_HISTORY}" ] || { echo 0; return; }
  while IFS= read -r line; do
    epoch=${line%% *}
    case "${epoch}" in
      ''|*[!0-9]*) continue ;;
    esac
    if [ "${epoch}" -ge "${cutoff}" ]; then
      count=$((count + 1))
    fi
  done < "${RESTART_HISTORY}"
  echo "${count}"
}

record_restart() {
  printf '%s %s\n' "$(date +%s)" "$*" >> "${RESTART_HISTORY}"
  # Keep file small.
  if [ "$(wc -l < "${RESTART_HISTORY}" 2>/dev/null || echo 0)" -gt 200 ]; then
    tail -n 100 "${RESTART_HISTORY}" > "${RESTART_HISTORY}.tmp"
    mv "${RESTART_HISTORY}.tmp" "${RESTART_HISTORY}"
  fi
}

cooldown_ok() {
  local name=$1
  local stamp_file=${STATE_DIR}/last-restart-${name}
  local now last
  now=$(date +%s)
  if [ ! -f "${stamp_file}" ]; then
    return 0
  fi
  last=$(cat "${stamp_file}" 2>/dev/null || echo 0)
  case "${last}" in
    ''|*[!0-9]*) return 0 ;;
  esac
  [ $((now - last)) -ge "${RESTART_COOLDOWN_SEC}" ]
}

mark_restart() {
  local name=$1
  date +%s > "${STATE_DIR}/last-restart-${name}"
  record_restart "${name}"
}

restart_container() {
  local name=$1
  local reason=$2
  local recent
  recent=$(count_recent_restarts)
  if [ "${recent}" -ge "${MAX_RESTARTS_PER_HOUR}" ]; then
    log ERROR "restart budget exhausted (${recent}/${MAX_RESTARTS_PER_HOUR} in 1h); skip restart of ${name} (${reason})"
    return 1
  fi
  if ! cooldown_ok "${name}"; then
    log WARN "cooldown active for ${name}; skip restart (${reason})"
    return 1
  fi
  log WARN "restarting container ${name}: ${reason}"
  if [ "${DRY_RUN}" = 1 ]; then
    log INFO "dry-run: would docker restart ${name}"
    mark_restart "${name}"
    return 0
  fi
  if docker restart "${name}" >/dev/null; then
    mark_restart "${name}"
    sleep 8
    return 0
  fi
  log ERROR "docker restart failed for ${name}"
  return 1
}

http_ok() {
  local url=$1
  local expect_substr=${2:-}
  local body
  body=$(curl -fsS --max-time "${CURL_TIMEOUT_SEC}" \
    -H 'Accept: application/json' \
    -H 'User-Agent: mbox-health-watchdog/1.0' \
    "${url}" 2>/dev/null || true)
  [ -n "${body}" ] || return 1
  if [ -n "${expect_substr}" ]; then
    printf '%s' "${body}" | grep -Fq "${expect_substr}"
  else
    return 0
  fi
}

app_probe() {
  local name=$1 path=$2 expected=$3 body
  body=$(docker exec "${name}" wget -q -T "${CURL_TIMEOUT_SEC}" -O - \
    "http://127.0.0.1:8787${path}" 2>/dev/null) || return 1
  [[ "${body}" == *"${expected}"* ]]
}

app_live() {
  app_probe "$1" "${LIVE_URL_PATH}" '"status":"live"'
}

app_ready() {
  if app_probe "$1" "${READY_URL_PATH}" '"status":"ready"'; then return 0; fi
  log ERROR "application alive but not ready: $1; check database and worker alerts"
  return 1
}

proxy_live() {
  if [ -n "${PUBLIC_URL}" ]; then
    http_ok "${PUBLIC_URL%/}${LIVE_URL_PATH}" '"status":"live"'
  else
    http_ok "https://127.0.0.1${LIVE_URL_PATH}" '"status":"live"' \
      || http_ok "http://127.0.0.1${LIVE_URL_PATH}" '"status":"live"'
  fi
}

probe_twice() {
  "$@" && return 0
  sleep 2
  "$@"
}

proxy_admin_live() {
  docker exec "$1" wget -q -T "${CURL_TIMEOUT_SEC}" -O /dev/null \
    http://127.0.0.1:2019/config/ 2>/dev/null
}

# Contact the local data-plane listener using the configured hostname for TLS.
# Only a refused connection or a timeout supports restarting a live admin process.
local_proxy_listener_responds() {
  [ -n "${PUBLIC_URL}" ] || return 0
  local rc=0
  curl -sS --noproxy '*' --max-time "${CURL_TIMEOUT_SEC}" --connect-to '::127.0.0.1:' \
    -o /dev/null "${PUBLIC_URL%/}${LIVE_URL_PATH}" 2>/dev/null || rc=$?
  [ "${rc}" != 7 ] && [ "${rc}" != 28 ]
}

ensure_host_service_boot() {
  local svc=$1
  command -v systemctl >/dev/null 2>&1 || return 0
  systemctl list-unit-files "${svc}.service" >/dev/null 2>&1 || return 0
  if ! systemctl is-enabled "${svc}" >/dev/null 2>&1; then
    log WARN "host service ${svc} not enabled on boot; enabling"
    if [ "${DRY_RUN}" != 1 ]; then
      systemctl enable "${svc}" >/dev/null 2>&1 || true
    fi
  fi
}

check_host_service() {
  local svc=$1
  command -v systemctl >/dev/null 2>&1 || return 0
  systemctl list-unit-files "${svc}.service" >/dev/null 2>&1 || return 0
  ensure_host_service_boot "${svc}"
  if systemctl is-active "${svc}" >/dev/null 2>&1; then
    return 0
  fi
  log WARN "host service ${svc} is not active; restarting"
  local recent
  recent=$(count_recent_restarts)
  if [ "${recent}" -ge "${MAX_RESTARTS_PER_HOUR}" ]; then
    log ERROR "restart budget exhausted; skip host service ${svc}"
    return 1
  fi
  if ! cooldown_ok "host-${svc}"; then
    log WARN "cooldown active for host-${svc}"
    return 1
  fi
  if [ "${DRY_RUN}" = 1 ]; then
    log INFO "dry-run: would systemctl restart ${svc}"
    mark_restart "host-${svc}"
    return 0
  fi
  if systemctl restart "${svc}"; then
    mark_restart "host-${svc}"
    sleep 5
    systemctl is-active "${svc}" >/dev/null 2>&1
  else
    log ERROR "failed to restart host service ${svc}"
    return 1
  fi
}

auto_detect_host_services() {
  local detected=''
  command -v systemctl >/dev/null 2>&1 || { echo ''; return; }
  for svc in postgresql postgresql-16 postgresql@16-main; do
    if systemctl list-unit-files "${svc}.service" 2>/dev/null | grep -q "${svc}"; then
      if systemctl is-enabled "${svc}" >/dev/null 2>&1 \
        || systemctl is-active "${svc}" >/dev/null 2>&1; then
        detected="${detected} ${svc}"
      fi
    fi
  done
  # shellcheck disable=SC2086
  echo ${detected}
}

check_one_container() {
  local name=$1
  local unhealthy_reason=''

  if ! container_exists "${name}"; then
    log ERROR "required container missing: ${name}"
    return 1
  fi

  ensure_restart_policy "${name}" || true

  if ! container_running "${name}"; then
    unhealthy_reason='not running'
  elif [ "${name}" = "${APP_CONTAINER}" ]; then
    if probe_twice app_live "${name}"; then
      app_ready "${name}" || return 1
    else
      unhealthy_reason='application liveness failed twice'
    fi
  elif [ "${name}" = "${CADDY_CONTAINER}" ]; then
    if [ -z "${PUBLIC_URL}" ] && ! container_exists "${APP_CONTAINER}" && proxy_admin_live "${name}"; then
      return 0
    fi
    if ! probe_twice proxy_live; then
      if container_exists "${APP_CONTAINER}" && ! app_live "${APP_CONTAINER}"; then
        log ERROR 'upstream unavailable; proxy restart deferred'
        return 1
      fi
      if proxy_admin_live "${name}" && probe_twice local_proxy_listener_responds; then
        log ERROR 'proxy process responds but ingress probe failed; check routing and upstream'
        return 1
      fi
      unhealthy_reason='proxy route and local listener or process probe failed'
    fi
  fi

  if [ -z "${unhealthy_reason}" ]; then
    log INFO "ok ${name}"
    return 0
  fi

  if release_in_progress; then
    log WARN "release lock held; skip restart of ${name} (${unhealthy_reason})"
    return 1
  fi

  restart_container "${name}" "${unhealthy_reason}" || return 1

  # Re-verify after restart.
  if ! container_running "${name}"; then
    log ERROR "still not running after restart: ${name}"
    return 1
  fi
  if [ "${name}" = "${APP_CONTAINER}" ]; then
    if ! app_live "${name}"; then
      log ERROR "application still unavailable after restart: ${name}"
      return 1
    fi
    app_ready "${name}" || return 1
  fi
  if [ "${name}" = "${CADDY_CONTAINER}" ] && ! proxy_live; then
    log ERROR "proxy still unhealthy after restart: ${name}"
    return 1
  fi
  log INFO "recovered ${name}"
  return 0
}

main() {
  acquire_self_lock
  log INFO "health-watchdog start host=$(hostname) containers=${REQUIRED_CONTAINERS}"

  ensure_docker_boot || true

  local failed=0
  local name
  for name in ${REQUIRED_CONTAINERS}; do
    check_one_container "${name}" || failed=1
  done

  local services=${HOST_SERVICES}
  if [ -z "${services}" ]; then
    services=$(auto_detect_host_services)
  fi
  if [ -n "${services}" ]; then
    local svc
    for svc in ${services}; do
      check_host_service "${svc}" || failed=1
    done
  fi

  if [ "${failed}" = 0 ]; then
    log INFO 'health-watchdog all checks passed'
    exit 0
  fi
  log ERROR 'health-watchdog finished with failures'
  exit 1
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
