#!/bin/sh
# Runs the Obsidian CLI against the test Obsidian only. Never call obsidian-cli
# directly during development: with your normal HOME it reaches your real vault.
#   scripts/test-cli.sh vault=test-vault eval code='app.vault.adapter.basePath'
set -eu
. "$(dirname "$0")/test-env.sh"
HOME="$test_home" exec "$app/obsidian-cli" "$@"
