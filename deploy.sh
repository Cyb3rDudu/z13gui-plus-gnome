#!/bin/sh
# Build + install the z13gui-plus-gnome extension and reload it in place.
# (Wayland: gnome-extensions disable/enable reloads the JS, no logout needed.)
set -e
cd "$(dirname "$0")"
UUID='z13gui-plus-gnome@cyb3rdudu.github.com'

./build.sh >/dev/null

EXTDIR="$HOME/.local/share/gnome-shell/extensions/$UUID"
rm -rf "$EXTDIR"
unzip -q "dist/${UUID}.zip" -d "$EXTDIR"

if gnome-extensions info "$UUID" >/dev/null 2>&1 &&
   gnome-extensions info "$UUID" | grep -q 'State: ACTIVE'; then
    gnome-extensions disable "$UUID"
    gnome-extensions enable "$UUID"
    echo "Deployed + reloaded $UUID"
else
    gnome-extensions enable "$UUID" 2>/dev/null || true
    echo "Deployed $UUID (enable via Extensions app, then log out/in on Wayland)"
fi
