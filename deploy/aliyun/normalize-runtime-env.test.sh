#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
env_file=$(mktemp)
trap 'rm -f "${env_file}"' EXIT
cat > "${env_file}" <<'ENV'
NODE_ENV=production
DATABASE_URL=postgresql://private:secret@database/mbox
MBOX_TENANT_ID=11111111-1111-4111-8111-111111111111
MBOX_STORE_ID=22222222-2222-4222-8222-222222222222
MBOX_NORMALIZED_SECRET=0123456789abcdef0123456789abcdef
MBOX_CONTACT_ACTIVE_KEY_ID=contact-key-2026-01
MBOX_CONTACT_ACTIVE_KEY_BASE64=CwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCws=
MBOX_CONTACT_LOOKUP_KEY_BASE64=DAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAw=
MBOX_CONTACT_LEGACY_PHONE_LOOKUP_KEY_BASE64=DQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0=
MBOX_CONTACT_PREVIOUS_KEYS=normalized-contact-v1=Dg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4=;normalized-phone-v1=Dw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8=
MBOX_METRICS_TOKEN=0123456789abcdef0123456789abcdef
MBOX_OWNER_GIFT_PASSWORD_HASH=scrypt$16384$8$1$example$verifier
MBOX_OWNER_GIFT_PASSWORD=discard-this-field
MBOX_SPONSOR_AUTHORIZE=1
MBOX_SPONSOR_PAY=1
MBOX_SPONSOR_BATCH=0
MBOX_OWNER_CASHIER_REVIEW=1
MBOX_POSTAR_ENABLED=false
MBOX_POSTAR_MERCHANT_ID=inactive
MBOX_ASSISTANT_PROVIDER=disabled
MBOX_QWEN_API_KEY=old-unused-key
MBOX_GUEST_PAYMENT_MODE=simulation
MBOX_TRUST_PROXY_HOPS=0
MBOX_WECHAT_ENABLED=false
MBOX_INVENTORY_ENFORCEMENT_MODE=audit_only
MBOX_START_WORKERS=false
MBOX_STORE_DAILY_CREDENTIAL=MBOX521
MBOX_EMPLOYEE_PIN_LIYAN=5210
MBOX_EMPLOYEE_PIN_TOM=5211
MBOX_EMPLOYEE_PIN_bad=9999
MBOX_UNRELATED_LEGACY_FIELD=remove-me
ENV
chmod 0600 "${env_file}"
"${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" validation
for flag in MBOX_SPONSOR_AUTHORIZE MBOX_SPONSOR_PAY MBOX_OWNER_CASHIER_REVIEW; do grep -qx "$flag=1" "$env_file"; done
for flag in MBOX_SPONSOR_BATCH MBOX_OWNER_POINTS_PILOT; do grep -qx "$flag=0" "$env_file"; done
grep -qx 'MBOX_RUNTIME_CONFIG_VERSION=normalized-runtime-config/v1' "${env_file}"
grep -qx 'MBOX_NATIVE_UPDATES_DIR=/run/mbox-native-updates' "${env_file}"
grep -Fqx 'MBOX_OWNER_GIFT_PASSWORD_HASH=scrypt$16384$8$1$example$verifier' "${env_file}"
if grep -q '^MBOX_OWNER_GIFT_PASSWORD=' "${env_file}"; then
  echo 'unexpected owner gift plaintext field' >&2
  exit 1
fi
grep -qx 'MBOX_TRUST_PROXY_HOPS=1' "${env_file}"
grep -qx 'MBOX_PAYMENT_MODE=disabled' "${env_file}"
grep -qx 'MBOX_AI_MODE=disabled' "${env_file}"
grep -qx 'MBOX_WECHAT_ENABLED=false' "${env_file}"
grep -qx 'DATABASE_URL=postgresql://private:secret@database/mbox' "${env_file}"
grep -qx 'MBOX_CONTACT_ACTIVE_KEY_ID=contact-key-2026-01' "${env_file}"
grep -qx 'MBOX_CONTACT_PREVIOUS_KEYS=normalized-contact-v1=Dg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4=;normalized-phone-v1=Dw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8=' "${env_file}"
grep -qx 'MBOX_STORE_DAILY_CREDENTIAL=MBOX521' "${env_file}"
grep -qx 'MBOX_EMPLOYEE_PIN_LIYAN=5210' "${env_file}"
grep -qx 'MBOX_EMPLOYEE_PIN_TOM=5211' "${env_file}"
if grep -Eq 'MBOX_POSTAR_|MBOX_QWEN_|MBOX_UNRELATED_' "${env_file}"; then
  echo 'legacy field survived canonicalization' >&2
  exit 1
fi
if grep -q 'MBOX_EMPLOYEE_PIN_bad=' "${env_file}"; then
  echo 'invalid dynamic provisioning field survived canonicalization' >&2
  exit 1
fi

postar_env_file=$(mktemp)
trap 'rm -f "${env_file}" "${postar_env_file}"' EXIT
cat > "${postar_env_file}" <<'ENV'
NODE_ENV=production
DATABASE_URL=postgresql://private:secret@database/mbox
MBOX_TENANT_ID=11111111-1111-4111-8111-111111111111
MBOX_STORE_ID=22222222-2222-4222-8222-222222222222
MBOX_NORMALIZED_SECRET=0123456789abcdef0123456789abcdef
MBOX_CONTACT_ACTIVE_KEY_ID=contact-key-2026-01
MBOX_CONTACT_ACTIVE_KEY_BASE64=CwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCwsLCws=
MBOX_CONTACT_LOOKUP_KEY_BASE64=DAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAw=
MBOX_CONTACT_LEGACY_PHONE_LOOKUP_KEY_BASE64=DQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0=
MBOX_CONTACT_PREVIOUS_KEYS=normalized-contact-v1=Dg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4ODg4=;normalized-phone-v1=Dw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8=
MBOX_METRICS_TOKEN=0123456789abcdef0123456789abcdef
MBOX_PAYMENT_MODE=test
MBOX_PAYMENT_PROVIDER=postar
POSTAR_AGENCY_ID=agency
POSTAR_MERCHANT_ID=merchant
POSTAR_PUBLIC_KEY=public-key
POSTAR_CALLBACK_URL=https://example.test/api/payments/providers/postar/callback
MBOX_GUEST_PAYMENT_MODE=wechat_native_qr
MBOX_TRUST_PROXY_HOPS=0
MBOX_WECHAT_ENABLED=true
MBOX_WECHAT_APP_ID=wxMboxCommercial01
MBOX_WECHAT_APP_SECRET=wechat-secret-value
MBOX_WECHAT_STATE_SECRET=wechat-state-secret-0123456789abcdef
MBOX_WECHAT_ENCRYPTION_KEY_VERSION=1
MBOX_WECHAT_ENCRYPTION_KEY_BASE64=BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=
MBOX_WECHAT_SERVICE_TEMPLATE_ID=wechat-template-001
MBOX_WECHAT_NOTIFICATION_POLICY_VERSION=service-notice-v1
MBOX_WECHAT_SERVICE_ACCOUNT_APP_ID=wxMboxService01
MBOX_WECHAT_SERVICE_ACCOUNT_CALLBACK_TOKEN=MBoxCallbackToken2026
MBOX_WECHAT_SERVICE_ACCOUNT_ENCODING_AES_KEY=BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc
MBOX_ALIPAY_APP_ID=2021006196615276
MBOX_ALIPAY_AES_KEY=alipay-aes-key-16
MBOX_VOUCHER_MODE=test
MBOX_MEITUAN_SHOP_ID=demo-shop
MBOX_AI_MODE=disabled
MBOX_PRINT_MODE=disabled
MBOX_HEADSET_MODE=disabled
MBOX_START_WORKERS=false
ENV
chmod 0600 "${postar_env_file}"
"${root}/deploy/aliyun/normalize-runtime-env.sh" "${postar_env_file}" validation
grep -qx 'MBOX_PAYMENT_MODE=test' "${postar_env_file}"
grep -qx 'MBOX_PAYMENT_PROVIDER=postar' "${postar_env_file}"
grep -qx 'MBOX_GUEST_PAYMENT_MODE=wechat_native_qr' "${postar_env_file}"
grep -qx 'MBOX_TRUST_PROXY_HOPS=1' "${postar_env_file}"
grep -qx 'POSTAR_MERCHANT_ID=merchant' "${postar_env_file}"
grep -qx 'MBOX_WECHAT_ENABLED=true' "${postar_env_file}"
grep -qx 'MBOX_WECHAT_APP_ID=wxMboxCommercial01' "${postar_env_file}"
grep -qx 'MBOX_WECHAT_APP_SECRET=wechat-secret-value' "${postar_env_file}"
grep -qx 'MBOX_WECHAT_SERVICE_TEMPLATE_ID=wechat-template-001' "${postar_env_file}"
grep -qx 'MBOX_WECHAT_SERVICE_ACCOUNT_APP_ID=wxMboxService01' "${postar_env_file}"
grep -qx 'MBOX_WECHAT_SERVICE_ACCOUNT_CALLBACK_TOKEN=MBoxCallbackToken2026' "${postar_env_file}"
grep -qx 'MBOX_WECHAT_SERVICE_ACCOUNT_ENCODING_AES_KEY=BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc' "${postar_env_file}"
grep -qx 'MBOX_ALIPAY_APP_ID=2021006196615276' "${postar_env_file}"
grep -qx 'MBOX_ALIPAY_AES_KEY=alipay-aes-key-16' "${postar_env_file}"
grep -qx 'MBOX_VOUCHER_MODE=test' "${postar_env_file}"
grep -qx 'MBOX_MEITUAN_SHOP_ID=demo-shop' "${postar_env_file}"

# Release normalization must preserve the explicit aftersales rollout decision.
# Missing means the runtime default, and invalid values must reach the runtime
# validator instead of being silently erased into a disabled feature.
for feature_key in MBOX_QUANTITY_AFTER_SALES_ENABLED MBOX_KITCHEN_BATCH_BOARD_ENABLED MBOX_RESERVATION_RECEPTION_CREATE_ENABLED MBOX_RESERVATION_STAFF_CREATE_ENABLED; do
for tier in validation production; do
  for value in missing true false typo; do
    cp "${postar_env_file}" "${env_file}"
    if [ "${value}" != missing ]; then
      printf '%s=%s\n' "${feature_key}" "${value}" >> "${env_file}"
    fi
    for pass in 1 2; do
      "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" "${tier}"
      if [ "${value}" = missing ]; then
        ! grep -q "^${feature_key}=" "${env_file}"
      else
        grep -qx "${feature_key}=${value}" "${env_file}"
        test "$(grep -c "^${feature_key}=" "${env_file}")" = 1
      fi
      grep -qx 'POSTAR_MERCHANT_ID=merchant' "${env_file}"
      grep -qx 'MBOX_GUEST_PAYMENT_MODE=wechat_native_qr' "${env_file}"
    done
  done
done
done

# The recovery case is private and opt-in. Preserve both row IDs in their original order.
review_key=MBOX_DUPLICATE_MEMBERSHIP_REVIEW_PAIR
review_pair=11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222
for tier in validation production; do
  cp "${postar_env_file}" "${env_file}"
  "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" "${tier}"
  if grep -q "^${review_key}=" "${env_file}"; then exit 1; fi
  printf '%s=%s\n' "${review_key}" "${review_pair}" >> "${env_file}"
  for pass in 1 2; do
    "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" "${tier}"
    test "$(grep -Fxc "${review_key}=${review_pair}" "${env_file}")" = 1
  done
done

# Preserve the already deployed service-account subscribe configuration.
for tier in validation production; do
  cp "${postar_env_file}" "${env_file}"
  for key in MBOX_WECHAT_SERVICE_ACCOUNT_APP_SECRET MBOX_WECHAT_SERVICE_ACCOUNT_ACTIVITY_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_COUPON_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_CODE_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_REMINDER_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_MINI_PROGRAM_APP_ID MBOX_PUBLIC_ORIGIN MBOX_WECHAT_OFFICIAL_ACCOUNT_APP_ID; do
    printf '%s=preserved-test-value\n' "${key}" >> "${env_file}"
  done
  "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" "${tier}"
  for key in MBOX_WECHAT_SERVICE_ACCOUNT_APP_SECRET MBOX_WECHAT_SERVICE_ACCOUNT_ACTIVITY_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_COUPON_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_CODE_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_REMINDER_SUBSCRIBE_TEMPLATE_ID MBOX_WECHAT_SERVICE_ACCOUNT_MINI_PROGRAM_APP_ID MBOX_PUBLIC_ORIGIN MBOX_WECHAT_OFFICIAL_ACCOUNT_APP_ID; do
    grep -qx "${key}=preserved-test-value" "${env_file}"
  done
done

# Native push remains disabled without any key file; enabled mode retains the exact
# operator values and canonicalizes only the immutable in-container file path.
# The reusable payment fixture was normalized above and already contains the
# default push flag. Replace that setting instead of appending a duplicate key.
copy_push_fixture() {
  awk -F= '$1 != "MBOX_NATIVE_PUSH_ENABLED" && $1 != "MBOX_APNS_PRIVATE_KEY_FILE" {print}' "${postar_env_file}" > "${env_file}"
}
copy_push_fixture
"${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" validation
grep -qx 'MBOX_NATIVE_PUSH_ENABLED=false' "${env_file}"
! grep -q '^MBOX_APNS_PRIVATE_KEY_FILE=' "${env_file}"
for tier in validation production; do
  copy_push_fixture
  printf '%s\n' 'MBOX_NATIVE_PUSH_ENABLED=true' 'MBOX_APNS_PRIVATE_KEY_FILE=/untrusted/operator/path.p8' >> "${env_file}"
  for key in MBOX_APNS_ENVIRONMENT MBOX_APNS_TOPIC MBOX_APNS_TEAM_ID MBOX_APNS_KEY_ID MBOX_NATIVE_PUSH_TOKEN_KEY_BASE64 MBOX_NATIVE_PUSH_TOKEN_KEY_ID MBOX_NATIVE_PUSH_EVENT_TTL_SECONDS; do
    printf '%s=preserved-push-value\n' "${key}" >> "${env_file}"
  done
  for pass in 1 2; do
    "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" "${tier}"
    grep -qx 'MBOX_NATIVE_PUSH_ENABLED=true' "${env_file}"
    test "$(grep -c '^MBOX_NATIVE_PUSH_ENABLED=' "${env_file}")" = 1
    grep -qx 'MBOX_APNS_PRIVATE_KEY_FILE=/run/mbox-native-push/apns.p8' "${env_file}"
    for key in MBOX_APNS_ENVIRONMENT MBOX_APNS_TOPIC MBOX_APNS_TEAM_ID MBOX_APNS_KEY_ID MBOX_NATIVE_PUSH_TOKEN_KEY_BASE64 MBOX_NATIVE_PUSH_TOKEN_KEY_ID MBOX_NATIVE_PUSH_EVENT_TTL_SECONDS; do
      grep -qx "${key}=preserved-push-value" "${env_file}"
    done
  done
done
copy_push_fixture
printf '%s\n' 'MBOX_NATIVE_PUSH_ENABLED=yes' >> "${env_file}"
if "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" validation >/dev/null 2>&1; then
  echo 'invalid native push flag unexpectedly accepted' >&2; exit 1
fi


for flag in MBOX_SPONSOR_PAY MBOX_SPONSOR_AUTHORIZE MBOX_SPONSOR_BATCH MBOX_OWNER_CASHIER_REVIEW MBOX_OWNER_POINTS_PILOT; do
  copy_push_fixture
  printf '%s=1\n' "$flag" >> "$env_file"
  if "$root/deploy/aliyun/normalize-runtime-env.sh" "$env_file" production >/dev/null 2>&1; then
    echo "duplicate opt-in unexpectedly accepted for $flag" >&2; exit 1
  fi
  awk -F= -v key="$flag" '$1 != key {print}' "$postar_env_file" > "$env_file"
  printf '%s=yes\n' "$flag" >> "$env_file"
  if "$root/deploy/aliyun/normalize-runtime-env.sh" "$env_file" production >/dev/null 2>&1; then
    echo "invalid opt-in unexpectedly accepted for $flag" >&2; exit 1
  fi
done

# Android-only works without APNs; re-normalization retains configured application identity and
# strips inline secrets/endpoint overrides rather than passing them to containers.
copy_getui_fixture() {
  awk -F= '$1 !~ /^MBOX_GETUI_/ && $1 != "MBOX_NATIVE_PUSH_ENABLED" && $1 != "MBOX_APNS_PRIVATE_KEY_FILE" {print}' "${postar_env_file}" > "${env_file}"
}
copy_getui_fixture
"${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" validation
grep -qx 'MBOX_GETUI_ENABLED=false' "${env_file}"
! grep -q '^MBOX_GETUI_MASTER_SECRET_FILE=' "${env_file}"
for tier in validation production; do
  copy_getui_fixture
  printf '%s\n' 'MBOX_GETUI_ENABLED=true' 'MBOX_GETUI_MASTER_SECRET_FILE=/untrusted/getui-secret' 'MBOX_GETUI_MASTER_SECRET=do-not-forward' 'MBOX_GETUI_ENDPOINT=https://untrusted.invalid' >> "${env_file}"
  for key in MBOX_GETUI_APP_ID MBOX_GETUI_APP_KEY; do
    printf '%s=preserved-getui-value\n' "${key}" >> "${env_file}"
  done
  for pass in 1 2; do
    "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" "${tier}"
    grep -qx 'MBOX_GETUI_ENABLED=true' "${env_file}"
    grep -qx 'MBOX_NATIVE_PUSH_ENABLED=false' "${env_file}"
    grep -qx 'MBOX_GETUI_MASTER_SECRET_FILE=/run/mbox-native-push/getui-master-secret' "${env_file}"
    ! grep -q '^MBOX_GETUI_MASTER_SECRET=' "${env_file}"
    ! grep -q '^MBOX_GETUI_ENDPOINT=' "${env_file}"
    ! grep -q '^MBOX_APNS_PRIVATE_KEY_FILE=' "${env_file}"
    for key in MBOX_GETUI_APP_ID MBOX_GETUI_APP_KEY; do
      grep -qx "${key}=preserved-getui-value" "${env_file}"
    done
  done
done
copy_getui_fixture
printf '%s\n' 'MBOX_GETUI_ENABLED=yes' >> "${env_file}"
if "${root}/deploy/aliyun/normalize-runtime-env.sh" "${env_file}" validation >/dev/null 2>&1; then
  echo 'invalid Android push flag unexpectedly accepted' >&2; exit 1
fi
