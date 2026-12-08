#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export MBOX_INSTALL_ROOT="$tmp" MBOX_PUBLIC_HEALTH_URL=https://example.invalid
source "$(dirname "$0")/health-watchdog.sh"
restarts="$tmp/restarts"
container_exists(){ return 0; }
container_running(){ return 0; }
ensure_restart_policy(){ :; }
release_in_progress(){ return 1; }
sleep(){ :; }
restart_container(){ printf '%s\n' "$1" >> "$restarts"; }
app_probe(){
  if [[ "$2" = "$LIVE_URL_PATH" ]]; then [[ "$live" = yes || -s "$restarts" && "$recover" = yes ]]; else [[ "$ready" = yes ]]; fi
}
# Exercise curl's exit-code classification as well as restart policy.
curl(){ return "$local_curl_status"; }
http_ok(){ [[ "$proxy" = yes || -s "$restarts" && "$recover" = yes ]]; }
proxy_admin_live(){ [[ "$admin" = yes ]]; }
check(){
  local name=$1 expected_rc=$2 expected_restart=$3 rc=0
  : > "$restarts"
  check_one_container "$name" > "$tmp/log" || rc=$?
  [[ "$rc" = "$expected_rc" && "$(cat "$restarts")" = "$expected_restart" ]]
}
local_curl_status=0; live=yes; ready=yes; proxy=yes; admin=yes; recover=yes
check "$APP_CONTAINER" 0 ''
ready=no
check "$APP_CONTAINER" 1 ''
grep -q 'alive but not ready' "$tmp/log"
check "$CADDY_CONTAINER" 0 ''
ready=yes; live=no; proxy=no; admin=no
check "$CADDY_CONTAINER" 1 ''
check "$APP_CONTAINER" 0 "$APP_CONTAINER"
live=yes
check "$CADDY_CONTAINER" 0 "$CADDY_CONTAINER"
admin=yes
check "$CADDY_CONTAINER" 1 ''
local_curl_status=60
check "$CADDY_CONTAINER" 1 ''
local_curl_status=7
check "$CADDY_CONTAINER" 0 "$CADDY_CONTAINER"
recover=no; live=no
check "$APP_CONTAINER" 1 "$APP_CONTAINER"
echo '9 watchdog scenarios passed'
