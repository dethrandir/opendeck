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
- Node.js is **not** required on the host; the image pins Node 24 LTS and
  pnpm 10.32.1 (matching `package.json` `packageManager`).

## Local smoke test

The defaults are loopback-only and suitable for a local check:

```bash
cp deploy/production.env.example deploy/production.env
# Replace SESSION_SECRET and ADMIN_PASSWORD. For a plain-HTTP local test use:
#   APP_ORIGIN=http://127.0.0.1:8080
#   COOKIE_SECURE=false
docker compose --env-file deploy/production.env up -d --build
curl --fail http://127.0.0.1:8080/health
```

Then open `http://127.0.0.1:8080` and sign in with `ADMIN_USERNAME` and
`ADMIN_PASSWORD`. The first boot creates the administrator. Registration is
invite-only: create an invite from the admin API or admin tooling, then register
in the web form.

Useful checks:

```bash
docker compose --env-file deploy/production.env ps
docker compose --env-file deploy/production.env logs -f server
docker compose --env-file deploy/production.env exec server id   # uid=1000(node)
docker compose --env-file deploy/production.env down             # keeps the volume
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
   shorter than the minimum. Cookies are `Secure` when `COOKIE_SECURE=true`.

3. Pull/build and start:

   ```bash
   docker compose --env-file deploy/production.env up -d --build
   docker compose --env-file deploy/production.env ps
   curl --fail http://127.0.0.1:8080/health
   ```

4. Keep the loopback port closed in the host firewall. Only 80/443 for the TLS
   terminator should be public.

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

## HTTPS with host nginx

Install nginx and certbot on the host, then copy the example:

```bash
sudo cp deploy/nginx/opendeck.https.conf.example /etc/nginx/sites-available/opendeck
sudo ln -s /etc/nginx/sites-available/opendeck /etc/nginx/sites-enabled/opendeck
sudo mkdir -p /var/www/certbot
sudo certbot certonly --webroot -w /var/www/certbot -d opendeck.stellarchon.com
sudo nginx -t && sudo systemctl reload nginx
```

The example proxies HTTP to the loopback compose proxy on `127.0.0.1:8080`,
redirects HTTP to HTTPS, and forwards `/ws` with the `Upgrade`/`Connection`
headers and a one-hour read timeout so idle tables stay connected. Renewal is
handled by certbot's timer; reload nginx after renewal if your certbot package
does not do it automatically.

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
run the host nginx TLS server for the same hostname at the same time.

## Persistence, packs and backups

- `opendeck-data` is a named Docker volume mounted at `/app/data` and stores
  `opendeck.db` plus WAL files. It survives `docker compose down` and container
  recreation. Removing it requires `docker compose down -v`.
- `./packs` is bind-mounted read-only at `/app/packs` by default. Edit pack
  JSON/Lua/assets on the host, then use the administrator pack reload in the
  solo sandbox (or restart the container). Change `OPENDECK_PACKS_PATH` to use
  another directory.
- Back up SQLite with a checkpointed copy rather than copying a live WAL:

  ```bash
  docker compose --env-file deploy/production.env exec -T server \
    node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/app/data/opendeck.db');db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close()"
  docker run --rm -v opendeck_opendeck-data:/data -v "$PWD":/backup \
    alpine tar czf /backup/opendeck-data-$(date +%F).tgz -C /data .
  ```

  The volume name is `<compose project>_opendeck-data`; confirm it with
  `docker volume ls`.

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
- `APP_ORIGIN` is the exact public HTTPS origin and `COOKIE_SECURE=true`.
- Only 80/443 are exposed publicly; 8080 stays on loopback.
- `robots.txt` and `X-Robots-Tag: noindex, nofollow, noarchive` remain enabled.
- Pack assets require an authenticated session or Bot API key.
- Registration stays invite-only; disable unused invites.
- Keep the Docker daemon and host nginx patched.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `Set SESSION_SECRET ...` on `docker compose up` | Export the variable or pass `--env-file deploy/production.env`. |
| Server exits with `Unsafe production configuration` | Replace both placeholders; secret 32+ chars, admin password 12+ chars. |
| `curl http://127.0.0.1:8080/health` fails | `docker compose ps`; wait for server health; `docker compose logs server`. |
| Login appears to succeed but the browser is not signed in | HTTPS pages need `COOKIE_SECURE=true`; plain HTTP needs `false`. |
| WebSocket disconnects immediately | Proxy `/ws` with `Upgrade` and `Connection` headers (see the nginx examples). |
| Data disappears after `down` | Use `down` without `-v`; the named volume holds SQLite. |
| Pack changes do not appear | Reload packs as an administrator in the sandbox or restart the server; confirm `OPENDECK_PACKS_PATH`. |
| Port 8080 reachable from another machine | The port binding was changed; restore `127.0.0.1:` in `docker-compose.yml`. |
