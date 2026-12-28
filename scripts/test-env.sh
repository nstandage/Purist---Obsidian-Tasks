# Sourced by test-obsidian.sh and test-cli.sh. Obsidian puts its CLI socket at
# $HOME/.obsidian-cli.sock, and deletes whatever is there when it starts and when
# it quits. So the test Obsidian and every CLI call to it need a HOME of their own,
# or they would take over, or reach, your normal Obsidian.
#   PURIST_TEST_HOME     that HOME (default ~/.purist-test-home)
#   PURIST_TEST_VAULT    default ./test-vault. Any other vault must hold a
#   PURIST_TEST_PROFILE  .purist-synthetic file, i.e. be generated, not real notes
die() { echo "$*" >&2; exit 1; }
root=$(cd "$(dirname "$0")/.." && pwd -P)
app=/Applications/Obsidian.app/Contents/MacOS
# From the user database, not $HOME, which may already have been changed.
real_home=$(eval echo "~$(id -un)")
real_home=$(cd "$real_home" && pwd -P)
test_home=${PURIST_TEST_HOME:-$real_home/.purist-test-home}
vault=${PURIST_TEST_VAULT:-$root/test-vault}
profile=${PURIST_TEST_PROFILE:-$root/.obsidian-test-profile}

case "$test_home" in /*) ;; *) die "PURIST_TEST_HOME must be an absolute path." ;; esac
[ -d "$vault/.obsidian" ] || die "No vault at $vault. Run scripts/make-test-vault.sh first."
vault=$(cd "$vault" && pwd -P)
[ "$vault" = "$root/test-vault" ] || [ -f "$vault/.purist-synthetic" ] || die "Refusing: $vault is not a test vault."
mkdir -p "$test_home" "$profile"
chmod 700 "$test_home"
test_home=$(cd "$test_home" && pwd -P)
profile=$(cd "$profile" && pwd -P)
[ ! "$test_home" -ef "$real_home" ] || die "Refusing: the test HOME is your real HOME."
case "$profile/" in "$real_home/Library/"*) die "Refusing: $profile is not a test profile." ;; esac
socket="$test_home/.obsidian-cli.sock"
# macOS limits socket paths to 104 bytes, including the ending NUL.
[ "$(printf %s "$socket" | wc -c)" -lt 104 ] || die "The test HOME path is too long for a socket: $socket"
[ -f "$profile/obsidian.json" ] || printf '{"vaults":{"purist0test0vault":{"path":"%s","ts":0,"open":true}},"updateDisabled":true,"cli":true}' "$vault" > "$profile/obsidian.json"
# The profile may know this one vault and no other, so nothing else can be opened or called.
/usr/bin/python3 - "$profile/obsidian.json" "$vault" <<'PY' || die "Refusing: $profile/obsidian.json lists a vault other than $vault."
import json, os, sys
paths = [os.path.realpath(v["path"]) for v in json.load(open(sys.argv[1]))["vaults"].values()]
sys.exit(paths != [sys.argv[2]])
PY
