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

Real data never goes in git: `data/`, `private/`, `.env*` and `db/seed/local.sql` are ignored.
