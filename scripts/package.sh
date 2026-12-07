#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# The build follows Mycelium's release.yml (build-binaries: a venv with the CLI
# and PyInstaller, then `pyinstaller --collect-all`). geumul's: --onedir rather
# than --onefile (a one-file build unpacks itself, Python and Playwright's
# driver included, into a temporary folder on every run), the built web app and
# the skill as package data, and a tarball with a VERSION file.
#
# Builds a release tarball for one platform: dist/release/geumul-<target>.tar.gz
#
#   scripts/package.sh <target> <version>      target: linux-x64 | linux-arm64 | darwin-arm64
#
#   geumul/geumul            the program (PyInstaller, --onedir)
#   geumul/_internal/        Python, geumul, Playwright (and its driver), the web app
#   geumul/skills/geumul/    the agent skill (what ~/.claude/skills/geumul links to)
#   geumul/VERSION  LICENSE  NOTICE
#
# Then, when the target is this machine, it unpacks the tarball and tries it:
# --version and doctor --json.
#
# SKIP_WEB_BUILD=1 uses the dist/web already built. OUT_DIR moves the output.
# WITH_USD=1 bundles Pixar's usd-core, for USD scenes (GEUMUL_USD=1, the 0.1.4 spike).

set -euo pipefail

TARGET="${1:-}"
VERSION="${2:-}"
[ -n "$TARGET" ] && [ -n "$VERSION" ] || { echo "usage: scripts/package.sh <linux-x64|linux-arm64|darwin-arm64> <version>" >&2; exit 2; }
VERSION="${VERSION#v}"
case "$TARGET" in
  linux-x64|linux-arm64|darwin-arm64) ;;
  *) echo "unknown target $TARGET (linux-x64, linux-arm64 or darwin-arm64)" >&2; exit 2 ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLI="$ROOT/geumul-cli"
OUT_DIR="${OUT_DIR:-$ROOT/dist/release}"
WORK="$(mktemp -d)"
# The package's copies of the web app and the skill go when this ends, however
# it ends: left in geumul-cli/src/geumul, they'd be what a checkout's geumul
# serves (setup/layout.py prefers them), shadowing every later `npm run build`.
trap 'rm -rf "$WORK" "$CLI/src/geumul/web" "$CLI/src/geumul/skills"' EXIT
say() { echo "[package] $*" >&2; }

# ── Package data: the built web app and the skill ─────────────────────────────
cd "$ROOT"
if [ -z "${SKIP_WEB_BUILD:-}" ]; then
  say "building the web app"
  npm ci --no-audit --no-fund >&2
  npm run build >&2
fi
[ -f dist/web/index.html ] || { echo "dist/web isn't built (npm run build)" >&2; exit 1; }
rm -rf "$CLI/src/geumul/web" "$CLI/src/geumul/skills"
cp -R dist/web "$CLI/src/geumul/web"
mkdir -p "$CLI/src/geumul/skills"
cp -R skills/geumul "$CLI/src/geumul/skills/geumul"

# ── The program ───────────────────────────────────────────────────────────────
cd "$CLI"
say "PyInstaller (onedir)"
EXTRA=(); COLLECT=()
if [ -n "${WITH_USD:-}" ]; then EXTRA=(--extra usd); COLLECT=(--collect-all pxr); fi
uv sync --quiet --frozen ${EXTRA[@]+"${EXTRA[@]}"} 2>/dev/null || uv sync --quiet ${EXTRA[@]+"${EXTRA[@]}"}
printf 'from geumul.cli import run\n\nrun()\n' > "$WORK/geumul_entry.py"
uv run --quiet pyinstaller \
  --noconfirm --clean --log-level WARN \
  --onedir \
  --name geumul \
  --collect-all geumul \
  --collect-all playwright \
  ${COLLECT[@]+"${COLLECT[@]}"} \
  --copy-metadata geumul \
  --distpath "$WORK/dist" \
  --workpath "$WORK/build" \
  --specpath "$WORK" \
  -p src \
  "$WORK/geumul_entry.py" >&2

G="$WORK/dist/geumul"
echo "$VERSION" > "$G/VERSION"
mkdir -p "$G/skills"
cp -R "$ROOT/skills/geumul" "$G/skills/geumul"
cp "$ROOT/LICENSE" "$ROOT/NOTICE" "$G/"

mkdir -p "$OUT_DIR"
TARBALL="$OUT_DIR/geumul-$TARGET.tar.gz"
tar -C "$WORK/dist" -czf "$TARBALL" geumul
say "wrote $TARBALL ($(du -h "$TARBALL" | cut -f1))"

# ── Try it, when it's for this machine ───────────────────────────────────────
host_os=$(uname -s | tr '[:upper:]' '[:lower:]')
case "$(uname -m)" in
  x86_64|amd64) host_arch=x64 ;;
  arm64|aarch64) host_arch=arm64 ;;
  *) host_arch=$(uname -m) ;;
esac
if [ "$host_os-$host_arch" != "$TARGET" ]; then
  say "not trying it: built for $TARGET on $host_os-$host_arch"
  echo "$TARBALL"
  exit 0
fi

TRY="$WORK/try"
mkdir -p "$TRY"
tar -xzf "$TARBALL" -C "$TRY"
export GEUMUL_HOME="$WORK/home"
unset GEUMUL_WEB_DIR
got="$("$TRY/geumul/geumul" --version)"
[ "$got" = "$VERSION" ] || { echo "the tarball says it is $got, not $VERSION" >&2; exit 1; }
say "--version: $got"
"$TRY/geumul/geumul" doctor --json > "$WORK/doctor.json" || true
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("[package] doctor --json: " + ", ".join(c["name"] + (" ok" if c["ok"] else " FAIL") for c in d["checks"]), file=sys.stderr); sys.exit(0 if all(c["ok"] for c in d["checks"] if c["name"] in ("web app", "python")) else 1)' "$WORK/doctor.json" \
  || { echo "the tarball's doctor says its web app or Python is missing" >&2; exit 1; }

if [ -n "${WITH_USD:-}" ]; then
  # A USD scene, written and read back by the frozen program: usd-core's plugins load.
  mkdir -p "$WORK/usd/scenes" && cp "$ROOT/scenes/example.scene.json" "$WORK/usd/scenes/"
  (cd "$WORK/usd" && git init -q && GEUMUL_USD=1 GEUMUL_WRITER=local "$TRY/geumul/geumul" convert example >&2 \
    && GEUMUL_USD=1 GEUMUL_WRITER=local "$TRY/geumul/geumul" set example lights.key.intensity=4 >&2) \
    || { echo "the tarball can't write a USD scene" >&2; exit 1; }
  say "USD: convert and set work"
fi

echo "$TARBALL"
