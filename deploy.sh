#!/bin/sh
# Deploy the extension to the GNOME Shell extensions dir (then log out/in on Wayland)
rsync -a --delete --delete-excluded \
  --exclude '.git' --exclude 'README.md' --exclude 'deploy.sh' \
  "$(dirname "$0")/" ~/.local/share/gnome-shell/extensions/z13ctl@aic0d3r.local/
echo "Deployed. Wayland: log out/in. X11: Alt+F2 -> r"
