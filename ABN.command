#!/bin/bash
# Double-click this file to start ABN and open it in Chrome.
cd "$(dirname "$0")"
./scripts/mac/abn.sh start || { echo; echo "ABN did not start. Read the lines above."; echo "Press Return to close."; read -r _; exit 1; }

URL="http://localhost:3000"
if [[ -d "/Applications/Google Chrome.app" ]]; then
  open -a "Google Chrome" "$URL"
else
  echo "Chrome is not installed. Safari will not keep you signed in on http, so install Chrome or open $URL in Chrome."
  open "$URL"
fi

echo
echo "ABN is running. You can close this window."
echo "Press Return to close."
read -r _
