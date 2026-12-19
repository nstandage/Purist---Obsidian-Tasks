#!/bin/sh
# Opens ./test-vault in a separate Obsidian instance with its own profile, so
# your normal Obsidian and vault list are untouched. Port 9333 is for e2e.mjs.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
profile="$root/.obsidian-test-profile"
[ -d "$root/test-vault" ] || { echo "No test-vault. Run scripts/make-test-vault.sh first." >&2; exit 1; }
mkdir -p "$profile"
[ -f "$profile/obsidian.json" ] || printf '{"vaults":{"purist0test0vault":{"path":"%s","ts":0,"open":true}},"updateDisabled":true}' "$root/test-vault" > "$profile/obsidian.json"
# One instance per profile, and with the CLI on, a second launch only prints CLI help.
if pgrep -f "MacOS/Obsidian --user-data-dir=$profile" >/dev/null; then
	echo "The test Obsidian is already running. Switch to it, or quit it first." >&2
	exit 1
fi
exec /Applications/Obsidian.app/Contents/MacOS/Obsidian --user-data-dir="$profile" --remote-debugging-port=9333
