#!/usr/bin/env bash
# Builds a release tarball for one platform: dist/release/geumul-<target>.tar.gz
#
#   scripts/package.sh <target> <version>      target: linux-x64 | linux-arm64 | darwin-arm64
#
# It holds a pinned official Node (checked against the SHA-256 below), the CLI
# and server bundled into one file, playwright-core, the built web app, the
# agent skill and a launcher:
#
#   geumul/bin/geumul  lib/node  lib/app/geumul.mjs  lib/app/node_modules/playwright-core/
#          web/  skills/geumul/SKILL.md  VERSION  LICENSE  lib/NODE-LICENSE
#
# Then, when the target is this machine, it unpacks the tarball and tries it:
# --version, doctor --json, and a render (which needs a Chromium; SKIP_RENDER=1
# leaves that out).
#
# SKIP_NPM_CI=1 builds from the node_modules already here. OUT_DIR moves the output.

set -euo pipefail

TARGET="${1:-}"
VERSION="${2:-}"
[ -n "$TARGET" ] && [ -n "$VERSION" ] || { echo "usage: scripts/package.sh <linux-x64|linux-arm64|darwin-arm64> <version>" >&2; exit 2; }
VERSION="${VERSION#v}"

# Node, pinned: the LTS line, with each platform's SHA-256 from nodejs.org's SHASUMS256.txt.
NODE_VERSION=26.14.0
case "$TARGET" in
  linux-x64)    NODE_SHA=a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c ;;
  linux-arm64)  NODE_SHA=206121672327663b8b41d73a3a72bd412f4e5d336aad55cbdb3abe4af06787c7 ;;
  darwin-arm64) NODE_SHA=1c65aaa7d4f1a86e3448f09c536ea45f6e23e2ef472390eee080e9a8deb9a1fe ;;
  *) echo "unknown target $TARGET (linux-x64, linux-arm64 or darwin-arm64)" >&2; exit 2 ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${OUT_DIR:-$ROOT/dist/release}"
CACHE="$ROOT/.cache/node"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
say() { echo "[package] $*" >&2; }

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# ── Node ──────────────────────────────────────────────────────────────────────
NODE_TGZ="node-v$NODE_VERSION-$TARGET.tar.gz"
mkdir -p "$CACHE"
if [ ! -f "$CACHE/$NODE_TGZ" ] || [ "$(sha256_of "$CACHE/$NODE_TGZ")" != "$NODE_SHA" ]; then
  say "downloading Node $NODE_VERSION for $TARGET"
  curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$NODE_TGZ" -o "$CACHE/$NODE_TGZ.part"
  mv "$CACHE/$NODE_TGZ.part" "$CACHE/$NODE_TGZ"
fi
actual="$(sha256_of "$CACHE/$NODE_TGZ")"
[ "$actual" = "$NODE_SHA" ] || { echo "Node $NODE_TGZ: SHA-256 $actual, expected $NODE_SHA; not packaging it" >&2; exit 1; }
tar -xzf "$CACHE/$NODE_TGZ" -C "$WORK"

# ── The app ───────────────────────────────────────────────────────────────────
cd "$ROOT"
if [ -z "${SKIP_NPM_CI:-}" ]; then
  say "npm ci"
  npm ci --no-audit --no-fund >&2
fi
say "building the web app"
npm run build >&2

STAGE="$WORK/stage/geumul"
mkdir -p "$STAGE/bin" "$STAGE/lib/app/node_modules" "$STAGE/skills"
cp "$WORK/node-v$NODE_VERSION-$TARGET/bin/node" "$STAGE/lib/node"
cp "$WORK/node-v$NODE_VERSION-$TARGET/LICENSE" "$STAGE/lib/NODE-LICENSE"
say "bundling the CLI and server"
node scripts/bundle.mjs "$STAGE/lib/app"
cp -R node_modules/playwright-core "$STAGE/lib/app/node_modules/playwright-core"
cp -R dist/web "$STAGE/web"
cp -R skills/geumul "$STAGE/skills/geumul"
cp LICENSE "$STAGE/LICENSE"
echo "$VERSION" > "$STAGE/VERSION"

cat > "$STAGE/bin/geumul" <<'LAUNCHER'
#!/bin/sh
# geumul's launcher: the Node beside it runs the bundled app.
self="$0"
# Through any links to this file (one on PATH), to the release folder.
while [ -h "$self" ]; do
  link=$(readlink "$self")
  case "$link" in
    /*) self="$link" ;;
    *) self="$(dirname "$self")/$link" ;;
  esac
done
root="$(cd "$(dirname "$self")/.." && pwd)"
exec "$root/lib/node" "$root/lib/app/geumul.mjs" "$@"
LAUNCHER
chmod +x "$STAGE/bin/geumul" "$STAGE/lib/node"

mkdir -p "$OUT_DIR"
TARBALL="$OUT_DIR/geumul-$TARGET.tar.gz"
tar -C "$WORK/stage" -czf "$TARBALL" geumul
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
G="$TRY/geumul/bin/geumul"
export GEUMUL_HOME="$WORK/home"
unset GEUMUL_WEB_DIR

got="$("$G" --version)"
[ "$got" = "$VERSION" ] || { echo "the tarball says it is $got, not $VERSION" >&2; exit 1; }
say "--version: $got"

"$G" doctor --json > "$WORK/doctor.json" || true
node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.error("[package] doctor --json: " + d.checks.map((c) => c.name + " " + (c.ok ? "ok" : "FAIL")).join(", "))' "$WORK/doctor.json"

if [ -z "${SKIP_RENDER:-}" ]; then
  PROJ="$WORK/project"
  mkdir -p "$PROJ/models"
  git -C "$PROJ" init -q
  cp "$ROOT/assets/logo/geumul-logo.glb" "$PROJ/models/logo.glb"
  # A port of its own, so it never meets a geumul someone has running.
  export GEUMUL_PORT=$(( 20000 + RANDOM % 20000 ))
  png="$(cd "$PROJ" && "$G" render models/logo.glb --size 320x240)"
  curl -fsS -X POST -H 'content-type: application/json' -d '{}' "http://127.0.0.1:$GEUMUL_PORT/api/stop" >/dev/null 2>&1 || true
  [ -s "$png" ] || { echo "the render made no picture" >&2; exit 1; }
  head -c 8 "$png" | od -An -c | grep -q 'P   N   G' || { echo "$png isn't a PNG" >&2; exit 1; }
  say "render: $(basename "$png"), $(wc -c < "$png") bytes"
fi

echo "$TARBALL"
