#!/bin/sh
# Rebuild every logo asset from build.py. About a minute on a 6-core CPU.
#   BLENDER=~/opt/blender-5.2.5-linux-x64/blender assets/logo/make.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
B=${BLENDER:-blender}

# compose.py needs Pillow and fontTools (with brotli): use uv if it's there,
# else a python3 that has them. The banner's type comes from npm's Plex package.
if [ ! -d "$here/../../node_modules/@fontsource-variable/ibm-plex-sans" ]; then
  echo "make.sh: run npm ci first (the banner uses its IBM Plex Sans)" >&2
  exit 2
fi
if command -v uv >/dev/null 2>&1; then
  py() { uv run -q --with pillow --with fonttools --with brotli python3 "$@"; }
elif python3 -c 'import PIL, fontTools, brotli' 2>/dev/null; then
  py() { python3 "$@"; }
else
  echo "make.sh: needs uv, or these for python3: pip install pillow fonttools brotli" >&2
  exit 2
fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
run() { "$B" -b --factory-startup --python "$here/build.py" -- --az 30 --el 10 "$@"; }

run --out "$tmp/hero.png" --size 1024 --samples 128 --glb "$here/geumul-logo.glb"
run --out "$tmp/hero-light-ink.png" --size 1024 --samples 128 --ink '#e8ebee'
"$B" -b --factory-startup --python "$here/banner_bg.py" -- --out "$tmp/banner-bg.png" --size 2400x600 --samples 64
run --out "$tmp/tt.png" --size 512 --samples 48 --turntable 8 --swing 35
run --out "$tmp/ttd.png" --size 512 --samples 48 --turntable 8 --swing 35 --ink '#e8ebee'
cp "$tmp/hero.png" "$here/geumul-logo-3d.png"
py "$here/compose.py" "$tmp" "$here"
