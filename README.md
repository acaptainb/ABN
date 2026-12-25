# ABN

An internal fleet ledger for small trucking companies. It shows true profit per truck per month, flags fuel and payment anomalies, and builds driver settlements from the same data.

- **Dashboard:** gross → net bridge, profit by truck, owner-cost recovery, alerts
- **Imports:** Amazon Relay, TCS, Mudflap, bank/card CSVs and ELD mileage, with preview, duplicate detection and match queues
- **Alerts:** 16 rules (fuel, miles, loads, deductions, bank). Each one is a flag to review, not a verdict
- **Settlements:** pay engine with a required human review, approval and a printable statement
- **Map:** real, zoomable 2D map (OpenStreetMap). GPS feed endpoint ready to connect
- **Admin panel:** trucks, people, assignments, cards, costs, tiers, rules, users. Everything is dated and audited

**Stack:** Postgres (row-level security) · Next.js + TypeScript · Python importers and rules. Money is stored as integer cents.

## Run locally

```bash
brew install node postgresql@18 && brew services start postgresql@18
./db/setup.sh              # create database, apply migrations and seeds
./ingest/setup.sh          # Python environment for imports and rules
cp .env.example web/.env.local   # then fill in SESSION_SECRET
cd web && npm install && npm run dev
```

Open http://localhost:3000 and create the first admin account.

Tests: `ingest/.venv/bin/python -m pytest ingest/tests`

## Mac

ABN lives on the external disk. Plug that disk in before you start.

**Start once:** double-click `ABN.command`. It starts ABN and opens http://localhost:3000 in Chrome. Use Chrome: Safari will not keep you signed in on a plain http address.

**Start at login:** in Terminal, from the ABN folder:

```bash
./scripts/mac/abn.sh install
```

After that, ABN starts by itself when you log in. If macOS asks to use the external disk, click **Allow**. If the disk is not plugged in yet, ABN waits for it.

**Stop:** `./scripts/mac/abn.sh stop`  
**Demo (fake data):** `./scripts/mac/abn.sh demo start` then open http://localhost:3001

The database is already a Homebrew service. ABN checks it; it does not start or stop it.

## Windows

Install PostgreSQL 18, Python 3.13, and Node 22. Add `C:\Program Files\PostgreSQL\18\bin` to PATH so `psql` is available. The PostgreSQL service has to be running.

`db/setup.sh` is bash and expects `psql` on PATH. Git Bash can run it. The Python setup script looks for `python3`, so on Windows create the environment with the launcher instead:

```powershell
py -3.13 -m venv ingest\.venv
ingest\.venv\Scripts\python.exe -m pip install -r ingest\requirements.txt
copy .env.example web\.env.local
```

In `web\.env.local`, point `DATABASE_URL` at database `abn` with the local `abn_app` role. That role and its local password are created in `db/migrations/0002_rls.sql`. Fill in `SESSION_SECRET`. Set `ABN_PYTHON` to `../ingest/.venv/Scripts/python.exe`.

```powershell
cd web
npm ci
npx next dev -H 127.0.0.1 -p 3000
```

Tests, from the repo root. `ABN_TEST_DB` is a superuser URL of a scratch database whose name contains `test`, such as a copy of `abn_test`. Leave the real `abn` database out of it.

```powershell
$env:PYTHONUTF8 = "1"
$env:ABN_TEST_DB = "postgresql://postgres@127.0.0.1:5432/abn_test"
ingest\.venv\Scripts\python.exe -m pytest ingest/tests
cd web
npm test
```

Real data never goes in git: `data/`, `private/`, `.env*` and `db/seed/local.sql` are ignored.
