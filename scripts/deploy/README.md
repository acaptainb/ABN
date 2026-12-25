# ABN Home-Server Deployment Templates

## Linux (Ryzen 9 + RTX 4070 Ti Super server — `systemd`)
1. Copy the repo to `/opt/abn`, run `./db/setup.sh`, `./ingest/setup.sh`, and `cd web && npm ci && npx next build --webpack`.
2. Ensure `/opt/abn/web/.env.local` includes `DATABASE_URL`, `SESSION_SECRET`, `ABN_BACKUP_DATABASE_URL`, `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE` (and optional `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_CHAT_ID`).
3. Install units:
   ```bash
   sudo cp scripts/deploy/abn-*.service scripts/deploy/abn-*.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now abn-web.service abn-worker.service abn-backup.timer abn-restore-drill.timer abn-watchdog.timer
   ```
4. Point **Cloudflare Tunnel** (`cloudflared`) to `http://127.0.0.1:3000`, exposing only `/portal`, `/track/*`, `/customer/*`, `/site/*`, and `/api/site/*` publicly; put `/`, `/admin/*`, `/dispatch/*`, `/finance/*`, `/settlements/*`, and `/api/*` behind **Cloudflare Access** or **Tailscale**.

## macOS
Use the Mac scripts, not launchd plists in this folder. From the ABN folder on the external disk:

```bash
./scripts/mac/abn.sh install    # start at login
./scripts/mac/abn.sh start      # or double-click ABN.command
```

See the Mac section in the main README.

## Phone alerts
Nothing to set up: the key is made on first use and kept in `data/push-keys.json`. They need the HTTPS address, and on an iPhone ABN must be added to the Home Screen first.
