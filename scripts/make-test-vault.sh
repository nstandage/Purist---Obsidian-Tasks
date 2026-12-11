#!/bin/sh
# Makes ./test-vault as a throwaway copy of a vault, with sync and backup off.
# The source is only read. LiveSync is never copied, so its credentials stay put.
#   scripts/make-test-vault.sh "/path/to/vault"
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
src=${1:?usage: make-test-vault.sh <source-vault>}
dest="$root/test-vault"
[ -d "$src/.obsidian" ] || { echo "Not a vault: $src" >&2; exit 1; }
[ ! -e "$dest" ] || { echo "$dest already exists. Remove it first." >&2; exit 1; }

# --no-links: a symlink must never lead writes back to the real vault.
rsync -a --no-links \
  --exclude '.obsidian/plugins/obsidian-livesync/' \
  --exclude '.obsidian/plugins/obsidian-git/' \
  --exclude '.obsidian/plugins/remotely-save/' \
  --exclude '.trash/' --exclude '.git/' --exclude '.obsidian/workspace*.json' \
  "$src/" "$dest/"

node - "$dest/.obsidian" <<'JS'
const fs = require('node:fs');
const dir = process.argv[2];
const edit = (name, fn) => {
	const path = `${dir}/${name}`;
	if (fs.existsSync(path)) fs.writeFileSync(path, JSON.stringify(fn(JSON.parse(fs.readFileSync(path))), null, 2));
};
const unsafe = ['obsidian-livesync', 'obsidian-git', 'remotely-save'];
edit('community-plugins.json', (list) => list.filter((id) => !unsafe.includes(id)));
edit('core-plugins.json', (core) => ({ ...core, sync: false, publish: false }));
JS
echo "Created $dest"
