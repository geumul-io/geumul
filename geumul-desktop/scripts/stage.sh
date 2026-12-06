#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Julia Valenti
#
# Put the geumul the app carries in src-tauri/resources/geumul/: this
# machine's release build (scripts/package.sh, PyInstaller --onedir, the web
# app and the skill inside), unpacked. The app always runs this copy, so the
# app and its server are one version.
#
# Usage: bash scripts/stage.sh [version]     (default 0.0.0-dev)
# SKIP_WEB_BUILD=1 is passed on to package.sh (use the dist/web already built).

set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
root="$(cd "$here/.." && pwd)"
version="${1:-0.0.0-dev}"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) target=darwin-arm64 ;;
  Linux-x86_64) target=linux-x64 ;;
  *) echo "the desktop app is built for macOS arm64 and Linux x86-64 only" >&2; exit 1 ;;
esac

out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
OUT_DIR="$out" bash "$root/scripts/package.sh" "$target" "$version" >/dev/null

dest="$here/src-tauri/resources"
rm -rf "$dest/geumul"
mkdir -p "$dest"
tar -xzf "$out/geumul-$target.tar.gz" -C "$dest"
[ -x "$dest/geumul/geumul" ] || { echo "the tarball has no geumul/geumul" >&2; exit 1; }
echo "staged geumul $("$dest/geumul/geumul" --version) in $dest/geumul ($(du -sh "$dest/geumul" | cut -f1))"
