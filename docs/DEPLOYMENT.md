# Deploying OpenDeck privately

OpenDeck ships as one application container plus a private nginx reverse proxy.
The same Fastify process serves the REST API, the `/ws` WebSocket and the built
React SPA, so browsers only ever talk to one origin. SQLite and content packs
are persisted outside the container.

```
browser → HTTPS terminator (host nginx or Cloudflare Tunnel)
        → 127.0.0.1:8080 (bundled nginx, loopback only)
        → server:3001 (Fastify + SPA + WebSocket) → /app/data SQLite + /app/packs
```

The compose stack deliberately publishes only `127.0.0.1:${OPENDECK_HTTP_PORT}`.
It does not open the game server directly and it never chooses `0.0.0.0`.

## Requirements

- Docker Engine with Compose v2 (`docker compose version`).
- A hostname and TLS certificate for a real deployment. This repository does
  not create DNS records or certificates.
- Node.js is **not** required on the host. The image uses the Node 24 major line
  and repository-pinned pnpm 10.32.1 (`package.json` `packageManager`); the exact
  Node patch follows the upstream `node:24-bookworm-slim` tag.
- The host nginx examples avoid `http2 on`, so they load on older distribution
  builds (tested with nginx 1.22 and 1.30). HTTP/2 is optional on nginx ≥ 1.25.1.

## Local smoke test

Use the explicit loopback-only plain-HTTP profile. Its `COOKIE_SECURE=false` is
deliberate and must never be copied to a public host.

```bash
cp deploy/local-smoke.env.example deploy/local-smoke.env
# Replace both change-me values.
docker compose --env-file deploy/local-smoke.env up -d --build
curl --fail http://127.0.0.1:8080/health
```

Then open `http://127.0.0.1:8080` and sign in with `ADMIN_USERNAME` and
`ADMIN_PASSWORD`. The first boot creates the administrator. Registration is by
invite **or** administrator approval: a sign-up without a code creates a pending
account that cannot sign in until approved.

Useful checks:

```bash
docker compose --env-file deploy/local-smoke.env ps
docker compose --env-file deploy/local-smoke.env logs -f server
docker compose --env-file deploy/local-smoke.env exec server id   # uid=1000(node)
docker compose --env-file deploy/local-smoke.env down             # keeps the volume
```

The server container runs as the unprivileged `node` user with all Linux
capabilities dropped. The nginx image is the unprivileged nginx build.

## Production configuration

1. Copy and edit the environment file **on the server**:

   ```bash
   cp deploy/production.env.example deploy/production.env
   openssl rand -hex 32    # SESSION_SECRET
   openssl rand -base64 24 # ADMIN_PASSWORD (12+ characters)
   chmod 600 deploy/production.env
   ```

2. Set at minimum:

   ```dotenv
   SESSION_SECRET=<unique 32+ character value>
   ADMIN_PASSWORD=<unique 12+ character value>
   APP_ORIGIN=https://opendeck.stellarchon.com
   COOKIE_SECURE=true
   OPENDECK_HTTP_PORT=8080
   ```

   Production mode refuses to start with the example placeholders or values
   shorter than the minimum. `COOKIE_SECURE` now defaults to `true` in compose;
   only the loopback smoke profile may explicitly set it to `false`.

   `ADMIN_PASSWORD` is the permanent password of the initial administrator until
   a password-change route exists. Changing the environment variable later does
   **not** rotate an existing account, so store the value in a password manager
   and protect `deploy/production.env` with mode `600`. Changing
   `SESSION_SECRET` invalidates every current session.

3. Pull/build and start:

   ```bash
   docker compose --env-file deploy/production.env up -d --build
   docker compose --env-file deploy/production.env ps
   curl --fail http://127.0.0.1:8080/health
   ```

4. Keep the loopback port closed in the host firewall. Only 80/443 for the TLS
   terminator should be public.

## Client IPs and the trusted proxy

The compose stack creates a dedicated internal network (default
`172.30.0.0/24`) and gives nginx the fixed address `172.30.0.10`. The server is
started with `TRUST_PROXY=172.30.0.10`, so Fastify accepts `X-Forwarded-For`
only from that one proxy address. Rate limiting and request identity are then
per client instead of one shared bucket containing every visitor.

`TRUST_PROXY` is a client-identity setting only. It does not authenticate the
proxy, bypass session cookies or API keys, or grant any route access. Keep it
scoped to the single compose nginx address, never the whole Docker subnet and
never the public network. Direct runs (`pnpm start` or `pnpm dev`) leave
`TRUST_PROXY` unset, which means forwarded headers are ignored; this includes a
direct local server, even on localhost. `TRUST_PROXY=true` is rejected: it would
trust spoofable headers from any connection. If the default Docker subnet
conflicts with the host, change all three values together:

```dotenv
OPENDECK_NETWORK_SUBNET=172.30.0.0/24
OPENDECK_NGINX_IP=172.30.0.10
TRUST_PROXY=172.30.0.10
```

The host nginx examples overwrite `X-Forwarded-For` with `$remote_addr` before
forwarding to the compose proxy. Do not switch them to
`$proxy_add_x_forwarded_for`: appending a client-supplied header would let a
remote caller choose its own rate-limit identity.

## Cloudflare DNS-only hostname

The documented production hostname is **`opendeck.stellarchon.com`**. Create an
`A` (and optionally `AAAA`) record pointing at the server and set **Proxy
status to “DNS only” (grey cloud)**. This keeps certificate validation and the
host nginx listener in direct control. With the proxy enabled, Cloudflare
terminates TLS itself and the host nginx/certbot setup below does not apply.

Set `APP_ORIGIN=https://opendeck.stellarchon.com` (exact scheme and host, no
trailing slash) and `COOKIE_SECURE=true`. The CORS allowlist and session cookie
secure flag are derived from these values.

Do not publish port 8080 to `0.0.0.0`; the compose file intentionally binds it
to `127.0.0.1` only.

## HTTPS with host nginx (first issuance)

The certificate must be issued before a `listen 443 ssl` block can load. Use the
two-stage pair in `deploy/nginx/`; do not enable the TLS file first.

1. Enable only the certificate-free ACME site:

   ```bash
   sudo cp deploy/nginx/opendeck-acme.conf.example \
     /etc/nginx/sites-available/opendeck-acme
   sudo ln -s /etc/nginx/sites-available/opendeck-acme \
     /etc/nginx/sites-enabled/opendeck-acme
   sudo mkdir -p /var/www/certbot
   sudo nginx -t && sudo systemctl reload nginx
   ```

   This file listens on port 80, serves
   `/.well-known/acme-challenge/` from `/var/www/certbot`, and redirects other
   requests to HTTPS. It has no certificate dependency.

2. Issue the certificate with the webroot challenge:

   ```bash
   sudo certbot certonly --webroot -w /var/www/certbot \
     -d opendeck.stellarchon.com
   ```

3. Enable the TLS site, which contains only the 443 listener:

   ```bash
   sudo cp deploy/nginx/opendeck.https.conf.example \
     /etc/nginx/sites-available/opendeck
   sudo ln -s /etc/nginx/sites-available/opendeck \
     /etc/nginx/sites-enabled/opendeck
   sudo nginx -t && sudo systemctl reload nginx
   ```

Keep both sites enabled. Certbot renewals continue to use the port-80 ACME
site, and the TLS site proxies to the loopback compose proxy on
`127.0.0.1:8080`. Both examples forward `/ws` with `Upgrade`/`Connection`
headers and a one-hour read timeout. Reload nginx after renewal if your certbot
package does not do it automatically.

The TLS example deliberately does **not** enable HSTS. After confirming HTTPS
works for every client you care about, uncomment the `add_header
Strict-Transport-Security` line and reload nginx.

## Optional: Cloudflare Tunnel

If the server should not expose inbound ports, run `cloudflared` as a separate
service and point it at the loopback proxy. See
`deploy/cloudflared/config.yml.example`.

```bash
cloudflared tunnel login
cloudflared tunnel create opendeck
cloudflared tunnel route dns opendeck opendeck.stellarchon.com
cloudflared tunnel --config /etc/cloudflared/config.yml run opendeck
```

With a tunnel, Cloudflare proxies the hostname (orange cloud). Keep
`APP_ORIGIN=https://opendeck.stellarchon.com` and `COOKIE_SECURE=true`. Do not
run the host nginx TLS server for the same hostname at the same time. Cloudflare
may drop an idle WebSocket sooner than nginx's one-hour timeout; the web client
reconnects automatically.

## Access logs and query tokens

Both nginx examples use a custom access-log format that records
`$request_method $uri $server_protocol` instead of the full `$request` line, so
`?token=` credentials never enter the access log. The Fastify request logger
uses a matching serializer: it keeps method, path without the query string,
status and client address, and drops the query before writing a line. Prefer
`Authorization: Bearer` for API/Bot clients; query-token authentication remains
supported only for compatibility.

If you replace the bundled proxy, do not log `$request` or `$args` on
`/api/v1/assets/` or `/ws`.

## Persistence, packs and backups

- `opendeck-data` is a named Docker volume mounted at `/app/data` and stores
  `opendeck.db` plus WAL files. The compose project name defaults to
  `opendeck`, so the volume is normally `opendeck_opendeck-data`. It survives
  `docker compose down` and container recreation.
- `./packs` is bind-mounted read-only at `/app/packs` by default. Edit pack
  JSON/Lua/assets on the host, then use the administrator pack reload in the
  solo sandbox (or restart the container). Change `OPENDECK_PACKS_PATH` to use
  another directory.
- For a consistent backup, stop only the server first. This avoids a torn WAL
  and needs only a few seconds of downtime:

  ```bash
  mkdir -p backups
  docker compose --env-file deploy/production.env stop server
  docker compose --env-file deploy/production.env run --rm --no-deps \
    --user "$(id -u):$(id -g)" \
    -v "$PWD/backups:/backup" server \
    sh -c 'tar czf "/backup/opendeck-data-$(date +%Y%m%d-%H%M%S).tgz" -C /app/data .'
  docker compose --env-file deploy/production.env start server
  ```

  The archive is written as your host user, not root. Confirm it exists under
  `backups/` before removing any older copy.

- Restore into a fresh volume. This is destructive: only run it after verifying
  the archive, and keep the archive until the restored instance passes
  `/health` and a sign-in check.

  ```bash
  ARCHIVE="$PWD/backups/opendeck-data-YYYYMMDD-HHMMSS.tgz"
  ARCHIVE_NAME="$(basename "$ARCHIVE")"
  VOLUME="${OPENDECK_COMPOSE_PROJECT:-opendeck}_opendeck-data"

  docker compose --env-file deploy/production.env down
  docker volume rm "$VOLUME"
  docker compose --env-file deploy/production.env run --rm --no-deps \
    -v "$PWD/backups:/backup:ro" server \
    sh -c "tar xzf '/backup/$ARCHIVE_NAME' -C /app/data"
  docker compose --env-file deploy/production.env up -d
  curl --fail http://127.0.0.1:8080/health
  ```

  `docker compose run` recreates the named volume with the image's `node:node`
  ownership before extracting as the unprivileged image user.

- The same SQLite volume also holds the durable episode dataset (migrations
  003+): content snapshots, episodes, seats, accepted steps and events. Back it
  up with the database as above; there is no separate dataset directory. An
  abandoned or interrupted game is still a valid labelled row, so restoring the
  database restores the audit trail too.
- Set `OPENDECK_BUILD_ID` to the git SHA or CI build id in production. It is
  exported with each episode alongside `rulesVersion`; `/health` returns
  `contentHash`, which is the authoritative content-fingerprint check after a
  pack reload. Episode replay uses the stored snapshot, so later `./packs`
  edits do not invalidate old episodes.
- Dataset exports are administrator-only NDJSON downloads (`/api/v1/admin/dataset/export`).
  They contain pseudonymous player ids but no usernames, credentials, session
  tokens or content-pack asset bytes. Keep them out of public static hosting and
  apply the same private-backup handling as the database.

## Updating and rollback

```bash
git pull
docker compose --env-file deploy/production.env build --pull
docker compose --env-file deploy/production.env up -d
docker compose --env-file deploy/production.env ps
```

The data volume and packs are not touched by an image rebuild. For rollback,
check out the previous commit, rebuild, and `up -d` again; migrations are
forward-only, so restore the database backup if a release changed the schema.

## Security checklist

- Unique `SESSION_SECRET` and `ADMIN_PASSWORD`; file mode `600`.
- `COOKIE_SECURE=true` behind HTTPS; only the loopback smoke profile opts out.
- `APP_ORIGIN` is the exact public HTTPS origin.
- Only 80/443 are exposed publicly; 8080 stays on loopback.
- `TRUST_PROXY` names only the compose nginx address; direct mode leaves it unset.
- Access logs omit query strings; API clients prefer Bearer tokens.
- `robots.txt` and `X-Robots-Tag: noindex, nofollow, noarchive` remain enabled.
- Pack assets require an authenticated session or Bot API key.
- Registration stays invite-or-approval; disable unused invites.
- Keep the Docker daemon and host nginx patched.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `Set SESSION_SECRET ...` on `docker compose up` | Export the variable or pass `--env-file deploy/production.env`. |
| Server exits with `Unsafe production configuration` | Replace both placeholders; secret 32+ chars, admin password 12+ chars. |
| `nginx -t` complains about a missing certificate | Enable `opendeck-acme.conf.example` first, issue the certificate, then enable `opendeck.https.conf.example`. |
| `curl http://127.0.0.1:8080/health` fails | `docker compose ps`; wait for server health; `docker compose logs server`. |
| Login appears to succeed but the browser is not signed in | HTTPS needs `COOKIE_SECURE=true`; only loopback HTTP uses the explicit smoke override. |
| Every client shares one rate-limit bucket | Confirm `TRUST_PROXY` matches `OPENDECK_NGINX_IP` and the host proxy overwrites `X-Forwarded-For`. |
| WebSocket disconnects immediately | Proxy `/ws` with `Upgrade` and `Connection` headers (see the nginx examples). |
| Data disappears after `down` | Use `down` without `-v`; the named volume holds SQLite. |
| Pack changes do not appear | Reload packs as an administrator in the sandbox or restart the server; confirm `OPENDECK_PACKS_PATH`. |
| Port 8080 reachable from another machine | The port binding was changed; restore `127.0.0.1:` in `docker-compose.yml`. |
