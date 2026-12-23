# Security policy

OpenDeck is a self-hosted game server with accounts, sessions and an admin panel. Treat a deployment like any small internet-facing service.

## Reporting a vulnerability

Do not open a public issue. Use GitHub's private reporting: **Security → Report a vulnerability** on the repository page. Include the version or commit, steps to reproduce and the impact. Expect a first reply within a week.

## For operators

- Set a unique `SESSION_SECRET` (32+ characters) and `ADMIN_PASSWORD` (12+ characters). Production mode refuses the example values.
- Serve over HTTPS and set `COOKIE_SECURE=true` and `APP_ORIGIN` to your public URL. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- Set `TRUST_PROXY` only to the addresses of your own reverse proxy.
- Never commit `.env`, `deploy/*.env` or the `data/` directory (SQLite database).
- Content packs run Lua on your server. The sandbox strips `os`, `io`, `package`, `debug` and bounds time and memory, but only load packs you trust or have read.
