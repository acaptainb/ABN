# ABN Home Server — Systemd Services (Linux)

Production unit files for running ABN 24/7 on the dedicated Ryzen 9 + RTX 4070 Ti Super server.

## Architecture
- `abn-web.service`: Next.js production server bound strictly to `127.0.0.1:3000` (`ABN_WORKER=external`)
- `abn-worker.service`: Persistent Python worker (`ingest` queue, `aiogram` Telegram bot, IMAP IDLE, rules, insights, detention)
- `docker/valhalla/docker-compose.yml`: Valhalla Lite (`127.0.0.1:8002`, `mem_limit: 3g`, `server_threads=1`)
- `abn-backup.service` + `abn-backup.timer`: Nightly `restic` backup (`scripts/backup-restic.sh`)
- `docker/cloudflare/`: Cloudflare Tunnel ingress (`/portal`, `/track/*` public; office routes behind Access/Tailscale)

## Setup
```bash
sudo cp docker/systemd/*.service docker/systemd/*.timer /etc/systemd/system/
# Edit User=, WorkingDirectory=, EnvironmentFile= paths if repo lives outside /opt/abn
sudo systemctl daemon-reload
sudo systemctl enable --now abn-web abn-worker abn-backup.timer
```

Verify health:
```bash
curl -s http://127.0.0.1:3000/api/health
```
