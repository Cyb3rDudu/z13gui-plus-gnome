#!/usr/bin/env bash
# Build the Z13 Control NG extension bundle (z13gui-plus-gnome@aic0d3r.local).
#
# Produces dist/z13gui-plus-gnome@aic0d3r.local.zip containing exactly the files a
# GNOME Shell extension needs (no dev files, no upstream reference copy).
#
# Install: unzip into ~/.local/share/gnome-shell/extensions/ and enable via
# the Extensions app or `gnome-extensions enable z13gui-plus-gnome@aic0d3r.local`.
set -euo pipefail

cd "$(dirname "$0")/.."   # repo root; files are zipped flat into the bundle
UUID='z13gui-plus-gnome@aic0d3r.local'
OUT="dist/${UUID}.zip"

mkdir -p dist
rm -f "$OUT"

# -j: junk paths — GNOME expects the files at the top level of the extension dir.
zip -q -j "$OUT" \
    ng/extension.js \
    ng/indicator.js \
    ng/widgets.js \
    ng/overview.js \
    ng/sleep.js \
    ng/backend.js \
    ng/intents.js \
    ng/model.js \
    ng/socket.js \
    ng/framing.js \
    ng/stylesheet.css \
    ng/metadata.json \
    ng/ATTRIBUTION.md

echo "built $OUT"unzip -l "$OUT"
