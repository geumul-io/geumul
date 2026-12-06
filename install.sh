#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From Mycelium's install.sh (https://github.com/mycelium-io/mycelium): the curl
# and tar checks, the Rosetta check, the version from /releases/latest (or a
# pinned one), the mandatory checksums.txt check, mktemp and its trap, the rc
# file PATH line, and "running it again is the upgrade". geumul's: one release
# tarball (a PyInstaller build) unpacked into ~/.geumul/versions/<v>, tried, then
# made current by one rename; and `geumul install` to finish.
#
# Installs geumul, or upgrades it: running this again is the upgrade.
#
#   curl -fsSL https://raw.githubusercontent.com/geumul-io/geumul/main/install.sh | bash
#   … | bash -s -- --version 0.2.0      a given version (or GEUMUL_VERSION=0.2.0)
#   … | bash -s -- --yes                answer geumul install's questions with yes (for an agent)
#   … | bash -s -- --no-setup           install only; skip `geumul install`
#
# It puts everything in one folder, ~/.geumul (GEUMUL_HOME moves it):
#   versions/<v>/   the release, unpacked (geumul, _internal/, VERSION, skills/)   current -> versions/<v>
#   bin/geumul      a shim that runs current; this folder goes on PATH (one line in ~/.bashrc / ~/.zshrc)
#
# The release's tarball is checked against its checksums.txt before anything
# is unpacked; a missing or wrong checksum stops it with nothing changed.
# GEUMUL_DOWNLOAD_BASE points it at another copy of the releases (a test's).
# `geumul uninstall` takes it all away again, keeping your settings and projects.

set -euo pipefail
ORIGINAL_PATH="$PATH"

BASE="${GEUMUL_DOWNLOAD_BASE:-https://github.com/geumul-io/geumul/releases}"
BASE="${BASE%/}"
GHOME="${GEUMUL_HOME:-$HOME/.geumul}"
VERSION="${GEUMUL_VERSION:-}"
YES=""
SETUP=1

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="${2:-}"; shift 2 ;;
    --version=*) VERSION="${1#*=}"; shift ;;
    --yes|-y) YES=1; shift ;;
    --no-setup) SETUP=""; shift ;;
    -h|--help) sed -n '13,27p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unknown option $1 (--version X, --yes, --no-setup)" >&2; exit 2 ;;
  esac
done
VERSION="${VERSION#v}"

if [ -t 1 ]; then BOLD=$'\033[1m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RED=$'\033[31m'; NC=$'\033[0m'; else BOLD=""; GREEN=""; YELLOW=""; RED=""; NC=""; fi
step() { echo "${BOLD}→${NC} $*"; }
ok()   { echo "${GREEN}✓${NC} $*"; }
warn() { echo "${YELLOW}⚠${NC}  $*"; }
die()  { echo "${RED}✗${NC} $*" >&2; exit 1; }

# ── What this machine needs ───────────────────────────────────────────────────
for tool in curl tar; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is needed to install geumul"
done
if command -v sha256sum >/dev/null 2>&1; then sha256_of() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then sha256_of() { shasum -a 256 "$1" | cut -d' ' -f1; }
else die "sha256sum or shasum is needed to check the download"; fi

OS=$(uname -s)
case "$OS" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) die "geumul has no release for $OS yet (Linux and macOS)" ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) die "geumul has no release for $(uname -m) yet" ;;
esac
# uname -m says x86_64 under Rosetta, so ask the hardware.
if [ "$os" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then arch=arm64; fi
TARGET="$os-$arch"
case "$TARGET" in
  linux-x64|linux-arm64|darwin-arm64) ;;
  *) die "geumul has no release for $TARGET yet (linux-x64, linux-arm64, darwin-arm64)" ;;
esac

# ── Which version ─────────────────────────────────────────────────────────────
if [ -n "$VERSION" ]; then
  TAG="v$VERSION"
  step "Installing geumul $VERSION (pinned)"
else
  step "Finding the latest release"
  # /releases/latest redirects to /releases/tag/vX.Y.Z: no API token needed.
  TAG=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$BASE/latest" 2>/dev/null | grep -oE 'tag/[^/?#]+$' | cut -d/ -f2 || true)
  [ -n "$TAG" ] || die "couldn't find the latest release at $BASE/latest"
  VERSION="${TAG#v}"
  ok "Latest: $VERSION"
fi
case "$VERSION" in
  [0-9]*) ;;
  *) die "\"$VERSION\" isn't a version" ;;
esac

# ── Download and check ────────────────────────────────────────────────────────
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ASSET="geumul-$TARGET.tar.gz"

step "Downloading $ASSET"
curl -fsSL "$BASE/download/$TAG/checksums.txt" -o "$WORK/checksums.txt" \
  || die "couldn't download checksums.txt for $TAG, so the download can't be checked. Nothing was installed."
curl -fSL --progress-bar "$BASE/download/$TAG/$ASSET" -o "$WORK/$ASSET" \
  || die "couldn't download $BASE/download/$TAG/$ASSET. Nothing was installed."
expected=$(awk -v f="$ASSET" '{ p = $2; sub(/^\*/, "", p) } p == f || substr(p, length(p) - length(f)) == "/" f { print $1; exit }' "$WORK/checksums.txt")
[ -n "$expected" ] || die "checksums.txt for $TAG has no entry for $ASSET. Nothing was installed."
actual=$(sha256_of "$WORK/$ASSET")
[ "$actual" = "$expected" ] || die "checksum mismatch for $ASSET (expected $expected, got $actual). Nothing was installed."
ok "Checksum verified"

# ── Unpack beside what's there, try it, then switch ───────────────────────────
mkdir -p "$GHOME/versions"
STAGE="$(mktemp -d "$GHOME/versions/.staging-XXXXXX")"
trap 'rm -rf "$WORK" "$STAGE"' EXIT
tar -xzf "$WORK/$ASSET" -C "$STAGE"
[ -f "$STAGE/geumul/VERSION" ] || die "$ASSET isn't a geumul release (no geumul/VERSION)"
real=$(cat "$STAGE/geumul/VERSION")
[ "$real" = "$VERSION" ] || die "$ASSET says it is $real, not $VERSION"
got=$("$STAGE/geumul/geumul" --version 2>/dev/null || true)
[ "$got" = "$VERSION" ] || die "geumul $VERSION didn't start here (it said \"$got\"). Nothing was changed."

previous=""
if [ -L "$GHOME/current" ]; then previous=$(basename "$(readlink "$GHOME/current")"); fi
DEST="$GHOME/versions/$VERSION"
if [ -e "$DEST" ]; then
  # The same version again: the fresh copy goes in, then the old one goes.
  mv "$DEST" "$STAGE/old"
fi
mv "$STAGE/geumul" "$DEST"

# One rename, so `current` is never missing (GNU mv -T; elsewhere ln -sfn, nearly as quick).
ln -s "versions/$VERSION" "$GHOME/current.$$.tmp"
if mv -T "$GHOME/current.$$.tmp" "$GHOME/current" 2>/dev/null; then :; else
  rm -f "$GHOME/current.$$.tmp"
  ln -sfn "versions/$VERSION" "$GHOME/current"
fi

mkdir -p "$GHOME/bin"
SHIM="$GHOME/bin/geumul"
printf '#!/bin/sh\n# geumul: runs the version %s points at (see geumul update).\nexec "%s/geumul" "$@"\n' "$GHOME/current" "$GHOME/current" > "$SHIM.$$.tmp"
chmod 755 "$SHIM.$$.tmp"
mv -f "$SHIM.$$.tmp" "$SHIM"

[ "$previous" = "$VERSION" ] && previous=$(sed -n 's/.*"previous": *"\([^"]*\)".*/\1/p' "$GHOME/install.json" 2>/dev/null || true)
{
  printf '{\n  "method": "standalone",\n  "version": "%s",\n' "$VERSION"
  [ -n "$previous" ] && printf '  "previous": "%s",\n' "$previous"
  printf '  "channel": "stable"\n}\n'
} > "$GHOME/install.json.$$.tmp"
mv -f "$GHOME/install.json.$$.tmp" "$GHOME/install.json"

# Keep this version and the one before it (for `geumul update --rollback`).
for d in "$GHOME/versions"/*; do
  [ -d "$d" ] || continue
  v=$(basename "$d")
  [ "$v" = "$VERSION" ] || [ "$v" = "$previous" ] || rm -rf "$d"
done
if [ -n "$previous" ] && [ "$previous" != "$VERSION" ]; then ok "geumul $previous → $VERSION"; else ok "geumul $VERSION installed in $GHOME"; fi

# ── PATH ──────────────────────────────────────────────────────────────────────
BIN="$GHOME/bin"
LINE="export PATH=\"$BIN:\$PATH\" # geumul"
shell_name=$(basename "${SHELL:-bash}")
added=""
for rc in "$HOME/.bashrc" "$HOME/.zshrc"; do
  # The shell's own file is made if it's missing; the other only if it's there.
  if [ ! -f "$rc" ]; then
    case "$shell_name:$(basename "$rc")" in
      bash:.bashrc|zsh:.zshrc) ;;
      *) continue ;;
    esac
  fi
  if ! grep -qF "$LINE" "$rc" 2>/dev/null; then
    printf '\n%s\n' "$LINE" >> "$rc"
    added="$added $rc"
  fi
done
[ -n "$added" ] && ok "Added $BIN to PATH in$added"
if [ "$shell_name" = fish ]; then
  warn "For fish: fish_add_path $BIN"
fi
export PATH="$BIN:$PATH"

# ── Setup ─────────────────────────────────────────────────────────────────────
if [ -n "$SETUP" ]; then
  echo
  step "geumul install"
  args=()
  [ -n "$YES" ] && args+=(--yes)
  # Piped from curl, this script's stdin isn't the terminal; geumul's questions are asked there.
  if [ -z "$YES" ] && [ ! -t 0 ] && { : < /dev/tty; } 2>/dev/null; then
    "$SHIM" install "${args[@]+"${args[@]}"}" < /dev/tty || warn "geumul install didn't finish; run it again any time"
  else
    "$SHIM" install "${args[@]+"${args[@]}"}" || warn "geumul install didn't finish; run it again any time"
  fi
fi

echo
echo "${BOLD}${GREEN}geumul $VERSION is ready.${NC}"
case ":$ORIGINAL_PATH:" in
  *":$BIN:"*) ;;
  *) echo "Open a new terminal, or run: ${BOLD}export PATH=\"$BIN:\$PATH\"${NC}" ;;
esac
