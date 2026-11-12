# z13gui-plus-gnome

GNOME Shell top-bar extension for the **ASUS ROG Flow Z13** (2025) that talks to the
[`z13ctl-plus`](https://github.com/aic0d3r/z13ctl-plus) daemon over its Unix socket.

Fork of the z13-control UI against the z13ctl-plus service. Author: **cyb3rdudu**.
(UI portions derived from wabibito/z13-control v0.1.3, Apache-2.0 — see ATTRIBUTION.md.)

## Features

- **Profile switching** — Silent / Balanced / Performance (one click)
- **RGB lighting** — Mode selector, brightness, color picker, power toggle
- **Live telemetry** — CPU/GPU temp, fan RPM, utilization, APU power draw
- **TDP / CPU policy / undervolt / fan curves**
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
./deploy.sh
```

Builds the bundle (`build.sh`), installs it into
`~/.local/share/gnome-shell/extensions/z13gui-plus-gnome@cyb3rdudu.local/`
and hot-reloads it (no logout needed on Wayland).

## Development

```sh
./verify.sh    # unit tests + syntax checks + bundle build
./build.sh     # build dist/z13gui-plus-gnome@cyb3rdudu.local.zip
./deploy.sh    # build + install + reload
```

## Architecture

```
┌─────────────────┐     JSON over Unix socket      ┌─────────────────┐
│  GNOME Shell    │ ◄─────────────────────────────► │  z13ctl-plus   │
│  Extension      │     get-state / subscribe       │  Daemon         │
└─────────────────┘                                 └─────────────────┘
```

| File | Role |
|------|------|
| `extension.js` | Lifecycle (enable/disable), Armoury Crate button |
| `indicator.js` | Panel indicator + menu UI |
| `backend.js` | Polling, refresh coalescing, event subscription |
| `socket.js` | Async Unix-socket client |
| `framing.js` | Line framing / UTF-8 message assembly |
| `intents.js` | UI intent → daemon protocol translation |
| `model.js` | Daemon state → normalized UI model |
| `widgets.js`, `overview.js`, `sleep.js` | Menu widgets and tiles |

Protocol reference: [`z13ctl-plus PROTOCOL.md`](https://github.com/aic0d3r/z13ctl-plus/blob/main/PROTOCOL.md)
