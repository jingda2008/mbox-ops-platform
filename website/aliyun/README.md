# Alibaba public website runtime

This runtime is separate from the staff/backend application. Prepare an empty release directory with `node website/aliyun/prepare-runtime.mjs /absolute/empty/release`, install the locked dependencies with `npm ci --omit=dev`, then run `node --test server.test.mjs`. Run `PUBLIC_ORIGIN=https://www.shmbox.com node server.mjs` behind the existing host-scoped Caddy proxy. No staff secrets or database configuration belong here.

The SSR menu reads the public backend endpoint with a five-minute cache. It uses the same gateway as the legacy website; no employee credentials are forwarded. Static overrides retain the old-origin reservation recovery link in seven languages. Legacy Sites uses its own source and redirects marketing routes only.

Production 2026-10-14: `mbox-public-site-www-v14`, release `/opt/mbox-public-site/releases/20261014-www-canonical-v14`, loopback 8795. Caddy changed only its www public-site upstream. Original public container and `/opt/mbox-public-site/Caddyfile.before-www-v14` remain for rollback. Staff application was not restarted or redeployed.

The 2026-11-30 release used `mbox-public-site-www-v29` from `/opt/mbox-public-site/releases/20261130-navigation-v29`. Its previous website container was `mbox-public-site-www-v28`. The www ingress configuration immediately before the switch is saved in `/opt/mbox-public-site/menu-release-20261130-v29/Caddyfile.before`.

On www, Caddy rewrites the exact path `/cooperation/style.css` to the website asset `/cooperation-header.css`. That stylesheet imports `/cooperation/base-style.css`, which Caddy proxies to the partner service's original `/cooperation/style.css`. The partner service continues to serve the login HTML, JavaScript and API directly.

The 2026-12-05 release runs `mbox-public-site-www-v30` from `/opt/mbox-public-site/releases/20261205-reservation-email-v30`. Guests can enter an email address alongside a phone number or WeChat ID, or use the email address alone. The previous container is `mbox-public-site-www-v29`. The pre-release ingress configuration is in `/opt/mbox-public-site/reservation-email-20261205-v30/Caddyfile.before`.
