#!/usr/bin/env bash
# Build the z13gui-plus-gnome extension bundle.
#
# Produces dist/z13gui-plus-gnome@aic0d3r.local.zip with the runtime files at
# the top level of the extension dir and the logo assets under assets/.
#
# Install: unzip into ~/.local/share/gnome-shell/extensions/<uuid>/ and enable
# via the Extensions app or `gnome-extensions enable z13gui-plus-gnome@aic0d3r.local`.
set -euo pipefail

cd "$(dirname "$0")/.."
UUID='z13gui-plus-gnome@aic0d3r.local'
OUT="dist/${UUID}.zip"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/assets" dist
rm -f "$OUT"

for f in extension.js indicator.js widgets.js overview.js sleep.js \
         backend.js intents.js model.js socket.js framing.js \
         stylesheet.css metadata.json ATTRIBUTION.md; do
    cp "ng/$f" "$STAGE/$f"
done
cp ng/assets/rog-black.png ng/assets/rog-white.png "$STAGE/assets/"

(cd "$STAGE" && zip -q -r "$OLDPWD/$OUT" .)

echo "built $OUT"
unzip -l "$OUT"
