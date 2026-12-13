# Home Server Exposure, Cloudflare Access & Tailscale Lockdown

ABN follows a strict split-surface security model (`PLAN.md §2`):

1. **Public Internet (Cloudflare Tunnel):**
   Expose **only** the driver phone PWA (`/portal`, `/api/portal/*`, `/login`, `/manifest.webmanifest`, `/icon*`, `/_next/static/*`) and zero-login broker tracking pages (`/track/*`).
2. **Office & Admin Surfaces (Cloudflare Access or Tailscale ONLY):**
   Lock `/`, `/dispatch`, `/finance`, `/inbox`, `/alerts`, `/insights`, `/maintenance`, `/trucks`, `/people`, `/reports`, `/settlements`, `/admin`, `/ai`, and `/api/*` (other than `/api/portal/*`) behind **Tailscale** (`100.x.y.z`) or **Cloudflare Access** email/OTP policy.
   Never expose Valhalla (`127.0.0.1:8002`), PostgreSQL (`127.0.0.1:5432`), or Ollama (`127.0.0.1:11434`) outside loopback.

## Cloudflare Tunnel Setup

Copy `cloudflared-config.example.yml` to `/etc/cloudflared/config.yml`, fill in your `<TUNNEL_UUID>` and domain, and add Cloudflare Access rules in the Zero Trust dashboard:
- **Application 1 (Public):** `abn.yourdomain.com/portal*`, `/track/*`, `/api/portal/*`, `/login*`, `/manifest.webmanifest`, `/icon*`, `/_next/static/*` → Bypass / Login handled by ABN session + driver RLS.
- **Application 2 (Protected):** `abn.yourdomain.com/*` (all remaining paths) → Require Cloudflare Access Identity (Owner / Dispatcher / Accountant emails only).

## Tailscale Alternative (Zero Public Exposure for Office)

If drivers use Tailscale or only `/portal` is on Cloudflare Tunnel:
- Bind Next.js to `127.0.0.1:3000`
- Use `tailscale serve https / http://127.0.0.1:3000` for office laptops & the Tauri v2 desktop shell (`ABN_DESKTOP_URL=https://abn-server.tailnet-xxxx.ts.net`).
- Route only `/portal`, `/track/*`, `/api/portal/*`, `/login*`, `/_next/static/*`, `/manifest.webmanifest`, `/icon*` through `cloudflared` (returning `404` for everything else via the catch-all rule in `cloudflared-config.example.yml`).

## Nightly `restic` Backups & Weekly Restore Drill

Run `scripts/backup-restic.sh` nightly (e.g. `02:30` local) and `scripts/restore-drill.sh` weekly (e.g. Sunday `04:00` local) via `cron` or `systemd` timer, with `/etc/abn/backup.env` (`chmod 600`) containing:

```bash
RESTIC_REPOSITORY="s3:https://<account_id>.r2.cloudflarestorage.com/abn-backups"
RESTIC_PASSWORD_FILE="/etc/abn/restic.pass"
AWS_ACCESS_KEY_ID="..."
AWS_SECRET_ACCESS_KEY="..."
DATABASE_URL="postgres://abn_backup@127.0.0.1:5432/abn"
PGADMIN_URL="postgres://postgres@127.0.0.1:5432/postgres"
TELEGRAM_BOT_TOKEN="..."
TELEGRAM_OWNER_CHAT_ID="..."
```
