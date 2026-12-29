#!/bin/sh
# Opens ./test-vault in a separate Obsidian instance with its own profile and HOME,
# so your normal Obsidian, vault list and CLI socket are untouched. Port 9333 is for e2e.mjs.
set -eu
. "$(dirname "$0")/test-env.sh"
# One instance per profile, and with the CLI on, a second launch only prints CLI help.
if pgrep -f "MacOS/Obsidian --user-data-dir=$profile " >/dev/null; then
	die "The test Obsidian is already running. Switch to it, or quit it first."
fi
# Another instance with the same HOME would have its socket deleted.
if [ -S "$socket" ] && /usr/sbin/lsof "$socket" >/dev/null 2>&1; then
	die "Another test Obsidian is using $socket. Quit it first."
fi
# The test HOME has no login keychain, so without the mock one macOS shows "Keychain Not Found"
# and Obsidian hangs until it is answered. Never answer it with "Reset To Defaults".
HOME="$test_home" exec "$app/Obsidian" --user-data-dir="$profile" --remote-debugging-port=9333 --use-mock-keychain
