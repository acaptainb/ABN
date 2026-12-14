# ABN Desktop Shell (Tauri v2)

Lightweight (~15 MB installer, ~50 MB RAM) native shell replacing Electron. Connects directly to the home server Next.js app over LAN, Tailscale, or Cloudflare Access.

## Features
- **System Tray:** Quick jump to Dashboard, Dispatch Board, Live Fleet Map, and AI Inbox.
- **Global Command Shortcut:** `Cmd+Shift+K` (macOS) / `Ctrl+Shift+K` (Windows/Linux) focuses ABN and opens the `⌘K` Command Bar.
- **OS Notifications & Single Instance:** Prevents duplicate windows and supports native desktop notifications.
- **Configurable Server URL:** Defaults to `http://127.0.0.1:3000` (override via `ABN_DESKTOP_URL` env var or the fallback connection screen).

## Prerequisites
1. Install Rust toolchain (`rustup`): https://rustup.rs/
2. On Linux/Windows follow Tauri v2 OS prerequisites: https://v2.tauri.app/start/prerequisites/
3. Install JS CLI dependencies:
   ```bash
   cd desktop
   npm install
   ```

## Run & Package
```bash
# Development
ABN_DESKTOP_URL=http://127.0.0.1:3000 npm run dev

# Build native installer (.dmg / .msi / .AppImage)
npm run build
```
