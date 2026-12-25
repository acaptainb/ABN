#!/usr/bin/env bash
# Build the DEMO database (fake data, separate from your real data) and run it on http://localhost:3001
#   ./scripts/demo.sh            12 trucks, 90 days
#   ./scripts/demo.sh 50 1095    load test: 50 trucks, 3 years
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/postgresql@18/bin:$PATH"
TRUCKS="${1:-12}"; DAYS="${2:-90}"

ABN_DB=abn_demo ABN_SKIP_LOCAL=1 ./db/setup.sh --reset >/dev/null
PW="$(openssl rand -base64 18 | tr -d '/+=')"
mkdir -p private
printf "DEMO login (fake data only)\nurl: http://localhost:3001\nemail: owner@demo.abn.test\npassword: %s\n" "$PW" > private/demo-login.txt
chmod 600 private/demo-login.txt

DEMO_ADMIN_URL="postgres://$(whoami)@localhost:5432/abn_demo" \
DEMO_APP_URL="postgres://abn_app:abn_app_local@localhost:5432/abn_demo" \
  ingest/.venv/bin/python -I ingest/cli_demo.py --trucks "$TRUCKS" --days "$DAYS" --password "$PW"

# alerts for the last three months
for m in $(python3 -c "import datetime as d; m=d.date.today().replace(day=1); out=[]
for _ in range(3): out.append(m.strftime('%Y-%m')); m=(m-d.timedelta(days=1)).replace(day=1)
print(' '.join(out))"); do
  DATABASE_URL="postgres://abn_app:abn_app_local@localhost:5432/abn_demo" ABN_USER_ID=1 ingest/.venv/bin/python -I ingest/cli.py rules --month "$m" >/dev/null || true
done
# truck roads for the open loads, when the local road map is running
(cd web && node --experimental-strip-types --no-warnings ../scripts/demo-routes.mts) || echo "No truck roads added (is ABN running?)"
echo "DEMO database ready. Login saved in private/demo-login.txt"
echo "Start it with:  ./scripts/demo-server.sh"
