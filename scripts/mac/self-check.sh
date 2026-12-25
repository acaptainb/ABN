#!/bin/bash
# Tiny check that the Mac scripts parse and that install writes a plist without loading it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
bash -n "$HERE/abn.sh" "$HERE/settings.sh" "$HERE/login-start.sh" "$HERE/../../ABN.command"
"$HERE/abn.sh" --help >/dev/null
TMP="$(mktemp -d /tmp/abn-mac-check.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
HOME="$TMP" ABN_MAC_SKIP_LAUNCHCTL=1 "$HERE/abn.sh" install >/dev/null
test -f "$TMP/Library/LaunchAgents/com.abn.mac.plist"
grep -q login-start.sh "$TMP/Library/LaunchAgents/com.abn.mac.plist"
grep -q 'OLLAMA_MAX_LOADED_MODELS=1' "$HERE/settings.sh"
grep -q 'OLLAMA_KEEP_ALIVE' "$HERE/settings.sh"
HOME="$TMP" ABN_MAC_SKIP_LAUNCHCTL=1 "$HERE/abn.sh" uninstall >/dev/null
test ! -f "$TMP/Library/LaunchAgents/com.abn.mac.plist"
echo "mac scripts ok"
