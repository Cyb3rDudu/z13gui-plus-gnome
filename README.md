# z13-gnome-extension

GNOME Shell top-bar extension for the **ASUS ROG Flow Z13** (2025) that talks to the
[`z13ctl-plus`](https://github.com/aic0d3r/z13ctl-plus) daemon over its Unix socket.

## Features

- **Profile switching** — Silent / Balanced / Performance (one click)
- **RGB lighting** — Mode selector, brightness, color picker, power toggle
- **Live telemetry** — CPU/GPU temp, fan RPM, utilization, APU power draw
- **Battery charge limit** — Slider to set charge threshold (40–100 %)
- **Event-driven** — Subscribes to `state-changed` and `gui-toggle` events
- **Capability-aware** — Shows/hides controls based on what the daemon reports

## Installation

### 1. Install z13ctl-plus

```sh
yay -S z13ctl-plus-bin    # Arch AUR
# or download a release tarball
```

### 2. Enable the daemon socket

```sh
systemctl --user enable --now z13ctl-plus.socket z13ctl-plus.service
```

### 3. Install the extension

```sh
# Symlink into GNOME extensions directory
ln -sf ~/Code/z13-gnome-extension ~/.local/share/gnome-shell/extensions/z13ctl@aic0d3r.local

# Or copy (if you prefer):
cp -r ~/Code/z13-gnome-extension ~/.local/share/gnome-shell/extensions/z13ctl@aic0d3r.local
```

### 4. Restart GNOME Shell

- **Wayland**: Log out and back in
- **X11**: Press `Alt+F2`, type `r`, press Enter

### 5. Enable the extension

```sh
gsettings set org.gnome.shell enabled-extensions \
  "$(gsettings get org.gnome.shell enabled-extensions | tr -d "['']" | sed "s/\$/', 'z13ctl@aic0d3r.local'/")"
```

Or use `gnome-extensions app z13ctl@aic0d3r.local` if you have an extension manager like
[Extension Manager](https://github.com/mjakewatson/Extension-Manager).

## Architecture

```
┌─────────────────┐     JSON over Unix socket      ┌─────────────────┐
│  GNOME Shell    │ ◄─────────────────────────────► │  z13ctl-plus   │
│  Extension      │     get-state / subscribe       │  Daemon         │
│                 │     profile / apply / off       │  (:z13ctl-plus) │
│  - Z13PanelButton│                                └─────────────────┘
│  - PopoverContent│        /run/user/<uid>/
│  - ColorDialog  │        z13ctl-plus/z13ctl-plus.sock
└─────────────────┘
```

### Protocol

The extension communicates via newline-delimited JSON:

```json
// Request
{"cmd":"get-state"}

// Response
{"ok":true,"state":{"profile":"balanced","lighting":{...},"telemetry":{...},"capabilities":{...}}}

// Subscribe (long-lived)
{"cmd":"subscribe","events":["state-changed","gui-toggle"]}

// Event stream
{"event":"state-changed"}
{"event":"gui-toggle"}
```

### Commands

| Command | Purpose |
|---------|---------|
| `get-state` | Full state snapshot (lighting, profile, telemetry, capabilities…) |
| `profile` | Set performance profile: `{"profile":"balanced"}` |
| `apply` | Apply lighting: `{"mode":"static","color":"ff0000","brightness":3}` |
| `off` | Turn off lighting |
| `batterylimit` | Set charge limit: `{"Set":"60"}` |
| `subscribe` | Stream events (keeps connection open) |

Full command list: see [`z13ctl-plus PROTOCOL.md`](https://github.com/aic0d3r/z13ctl-plus/blob/main/PROTOCOL.md)
and [`api/client.go`](https://github.com/aic0d3r/z13ctl-plus/blob/main/api/client.go).

## Development

```sh
# After editing, reload in GNOME Shell
# Wayland: log out/in; X11: Alt+F2 → r

# Watch for syntax errors in GJS
# (extension must be in ~/.local/share/gnome-shell/extensions/)

# Enable debug logging in GNOME
# journalctl --user -f | grep -i z13ctl
```

## File structure

```
extension.js        # Extension entry point (enable/disable)
ui.js               # Panel button, popover, color dialog (pure Clutter)
z13client.js        # Unix-socket JSON client (Promise-based)
style.css           # GTK/Clutter styles
metadata.json       # Extension metadata (uuid, version, shell versions)
```

## License

Apache 2.0 (same as z13ctl-plus)
