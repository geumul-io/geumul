#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Mycelium Contributors
# Copyright 2026 Julia Valenti
#
# From mycelium-desktop's package-linux.sh: Tauri's AppImage built without
# the PyInstaller program, which is then put in as it was built, and the
# AppImage made again with appimagetool, pinned by hash; its update
# manifest. geumul's: one program.
#
# Build geumul for Linux: one AppImage that runs on any recent distribution
# without installing. Inside it, usr/bin/geumul-desktop (the app) sits beside
# usr/lib/geumul/geumul/ (the geumul it carries), which is where the app looks.
#
# Needs Tauri's Linux build dependencies (webkit2gtk 4.1 and friends; see
# https://v2.tauri.app/start/prerequisites/#linux), and downloads
# appimagetool and the AppImage runtime, pinned by hash.
#
# Usage: bash scripts/package-linux.sh [out.AppImage]
# Run after: bash scripts/stage.sh

set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
arch="$(uname -m)"
out="${1:-$here/src-tauri/target/release/bundle/geumul-linux-$arch.AppImage}"
if [ "$arch" != x86_64 ]; then
  echo "only x86_64 is packaged so far" >&2
  exit 1
fi
if [ ! -x "$here/src-tauri/resources/geumul/geumul" ]; then
  echo "nothing staged in src-tauri/resources/geumul (scripts/stage.sh)" >&2
  exit 1
fi

APPIMAGETOOL_URL="https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage"
APPIMAGETOOL_SHA256="ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0"
RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64"
RUNTIME_SHA256="2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d"

# linuxdeploy and appimagetool are themselves AppImages; without FUSE (a
# container, a CI runner) they have to unpack themselves to run.
export APPIMAGE_EXTRACT_AND_RUN=1
# linuxdeploy's own strip predates the sections newer toolchains write.
export NO_STRIP=1

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fetch() {
  curl -fsSL "$1" -o "$tmp/$3"
  echo "$2  $tmp/$3" | sha256sum -c --quiet
  chmod +x "$tmp/$3"
}

# Tauri builds the AppImage with linuxdeploy, which walks every program and
# library in it and rewrites their library paths. geumul (a PyInstaller
# build, with Playwright's Node inside) already carries its own, so the
# AppImage is built without it, then geumul is put in as it was built.
cd "$here"
rm -rf src-tauri/target/release/bundle/appimage
npx tauri build --bundles appimage
built="$(ls -t src-tauri/target/release/bundle/appimage/*.AppImage 2>/dev/null | head -n 1)"
if [ -z "$built" ]; then
  echo "tauri build made no AppImage" >&2
  exit 1
fi

echo "adding geumul…"
(cd "$tmp" && "$here/$built" --appimage-extract >/dev/null)
mkdir -p "$tmp/squashfs-root/usr/lib/geumul"
cp -R src-tauri/resources/geumul "$tmp/squashfs-root/usr/lib/geumul/geumul"
"$tmp/squashfs-root/usr/lib/geumul/geumul/geumul" --version >/dev/null
fetch "$APPIMAGETOOL_URL" "$APPIMAGETOOL_SHA256" appimagetool
fetch "$RUNTIME_URL" "$RUNTIME_SHA256" runtime
mkdir -p "$(dirname "$out")"
rm -f "$out"
ARCH=x86_64 "$tmp/appimagetool" --no-appstream --runtime-file "$tmp/runtime" \
  "$tmp/squashfs-root" "$out" >/dev/null
chmod +x "$out"
echo "made $out"

# The updater replaces the AppImage itself: it is signed as it is, and its
# manifest written beside it. Without the key this says so and does nothing.
source "$here/scripts/updater.sh"
updater_manifest "$out" "linux-$arch"
