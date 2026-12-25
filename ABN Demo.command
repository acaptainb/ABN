#!/bin/bash
# Double-click this file to start the DEMO (fake data only) and open it.
cd "$(dirname "$0")"
./scripts/mac/abn.sh start || { echo "ABN did not start. Read the lines above. Press Return to close."; read -r _; exit 1; }
./scripts/mac/abn.sh demo start || { echo "The demo did not start. Press Return to close."; read -r _; exit 1; }
URL="http://localhost:3001"
echo "Getting the demo pages ready..."
for _ in $(seq 60); do curl -fsS -o /dev/null --max-time 5 "$URL/login" 2>/dev/null && break; sleep 1; done
open "$URL"
echo
echo "The demo is open. The login is in: private/demo-login.txt"
echo "Press Return to close this window."
read -r _
