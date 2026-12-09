#!/usr/bin/env bash
# Tries the whole install story on release tarballs, in a scratch HOME, as a
# user would: install.sh, `geumul install --yes`, doctor, config --sources, an update
# to a second version, a rollback, and uninstall. It stops at the first thing
# that isn't so. Nothing outside the scratch HOME is touched.
#
#   scripts/try-release.sh <tarball> [<second tarball>]
#
# Each tarball is package.sh's (dist/release/geumul-<target>.tar.gz). With one,
# the second version is the same tarball with its VERSION one patch higher.
# Releases are served on 127.0.0.1 the way GitHub serves them
# (scripts/serve_release.py). KEEP=1 leaves the scratch folder to look at.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ $# -ge 1 ] || { echo "usage: scripts/try-release.sh <tarball> [<second tarball>]" >&2; exit 2; }
T1="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
T2="${2:+$(cd "$(dirname "$2")" && pwd)/$(basename "$2")}"
ASSET="$(basename "$T1")"

WORK="$(mktemp -d)"
SERVER_PID=""
cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  if [ -n "${KEEP:-}" ]; then echo "[try] kept $WORK" >&2; else rm -rf "$WORK"; fi
}
trap cleanup EXIT
say() { echo; echo "[try] $*"; }
fail() { echo "[try] FAILED: $*" >&2; exit 1; }
sha() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

version_of() { tar -xzOf "$1" geumul/VERSION; }
V1="$(version_of "$T1")"
publish() { # <tarball> <version>
  mkdir -p "$WORK/releases/v$2"
  cp "$1" "$WORK/releases/v$2/$ASSET"
  echo "$(sha "$WORK/releases/v$2/$ASSET")  $ASSET" > "$WORK/releases/v$2/checksums.txt"
}
publish "$T1" "$V1"
if [ -n "$T2" ]; then
  V2="$(version_of "$T2")"
  publish "$T2" "$V2"
else
  # The same build, one patch higher.
  IFS=. read -r a b c <<< "${V1%%-*}"
  V2="$a.$b.$((c + 1))"
  mkdir -p "$WORK/repack"
  tar -xzf "$T1" -C "$WORK/repack"
  echo "$V2" > "$WORK/repack/geumul/VERSION"
  tar -czf "$WORK/second.tar.gz" -C "$WORK/repack" geumul
  publish "$WORK/second.tar.gz" "$V2"
fi
echo "[try] $V1 → $V2, $ASSET"

python3 "$ROOT/scripts/serve_release.py" "$WORK/releases" 0 > "$WORK/url" 2> "$WORK/serve.log" &
SERVER_PID=$!
for _ in $(seq 50); do [ -s "$WORK/url" ] && break; sleep 0.1; done
BASE="$(cat "$WORK/url")"
[ -n "$BASE" ] || fail "the release server didn't start: $(cat "$WORK/serve.log")"

H="$WORK/home"
mkdir -p "$H/.claude" "$H/project"
git -C "$H/project" init -q
# A project's own geumul data, which uninstall must leave alone.
mkdir -p "$H/project/.geumul"
echo '{"op":"add"}' > "$H/project/.geumul/assets.jsonl"
PORT=$(( 20000 + RANDOM % 20000 ))
# A clean environment: only the scratch HOME, and the machine's browser cache (so no 100 MB download).
run() {
  (cd "$H/project" && env -i HOME="$H" PATH="$H/.geumul/bin:/usr/local/bin:/usr/bin:/bin" SHELL=/bin/bash TERM=dumb \
    PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$( [ "$(uname -s)" = Darwin ] && echo "$HOME/Library/Caches/ms-playwright" || echo "$HOME/.cache/ms-playwright")}" \
    GEUMUL_PORT="$PORT" GEUMUL_DOWNLOAD_BASE="$BASE" "$@")
}
stop_server() { curl -fsS -X POST -H 'content-type: application/json' -d '{}' "http://127.0.0.1:$PORT/api/stop" >/dev/null 2>&1 || true; }
trap 'stop_server; cleanup' EXIT

say "install.sh --version $V1 --yes"
run bash "$ROOT/install.sh" --version "$V1" --yes
[ "$(run geumul --version)" = "$V1" ] || fail "geumul --version isn't $V1"
[ "$(readlink "$H/.geumul/current")" = "versions/$V1" ] || fail "current isn't versions/$V1"
[ "$(grep -c '# geumul$' "$H/.bashrc")" = 1 ] || fail "~/.bashrc should have one PATH line"
[ -L "$H/.claude/skills/geumul" ] || fail "the skill isn't linked"

say "doctor"
run geumul doctor

say "config --sources"
run geumul config --sources
[ "$(run geumul config get user.name --sources | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"].get("value") or "")')" != "" ] || fail "config get user.name said nothing"

say "install.sh again (the same version): nothing changes"
run bash "$ROOT/install.sh" --version "$V1" --no-setup > /dev/null
[ "$(grep -c '# geumul$' "$H/.bashrc")" = 1 ] || fail "a second run added another PATH line"

say "update --check, then update to $V2"
if run geumul update --check; then fail "update --check should exit 1 when $V2 is out"; fi
run geumul update
[ "$(run geumul --version)" = "$V2" ] || fail "geumul --version isn't $V2 after update"
run geumul doctor --json > /dev/null || fail "doctor on $V2 failed"

say "update --rollback"
run geumul update --rollback
[ "$(run geumul --version)" = "$V1" ] || fail "geumul --version isn't $V1 after rollback"
[ "$(cat "$H/.claude/skills/geumul/SKILL.md" | head -c 3)" = "---" ] || fail "the skill link doesn't lead to a SKILL.md"
[ "$(readlink "$H/.geumul/current")" = "versions/$V1" ] || fail "current isn't versions/$V1"

say "uninstall --yes"
run geumul uninstall --yes
[ ! -e "$H/.geumul/current" ] && [ ! -e "$H/.geumul/versions" ] || fail "uninstall left the install"
[ -f "$H/.geumul/config.toml" ] || fail "uninstall should keep config.toml"
! grep -q '# geumul$' "$H/.bashrc" || fail "uninstall left the PATH line"
[ ! -L "$H/.claude/skills/geumul" ] || fail "uninstall left the skill link"
[ -s "$H/project/.geumul/assets.jsonl" ] || fail "uninstall should keep the project's .geumul"

say "all good: install, doctor, config, update $V1 → $V2, rollback, uninstall"
