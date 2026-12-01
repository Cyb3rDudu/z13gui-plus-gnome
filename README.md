# Z13 Control (z13gui-plus-gnome)

GNOME Shell top-bar extension for the **ASUS ROG Flow Z13** (2025).
Live telemetry, power profiles, TDP, fan curves, CPU policy, undervolt,
RGB lighting and battery charge limit — in one top-bar menu.

Author: **cyb3rdudu**. UI portions derived from
[wabibito/z13-control](https://github.com/wabibito/z13-control) v0.1.3 (Apache-2.0).

![menu screenshot](docs/screenshot.png)

More views: telemetry & presets ([menu detail](docs/screenshot-2.png),
[fans & curve](docs/screenshot-3.png)).

## ⚠️ Hard dependency: z13ctl-plus

**This extension does nothing on its own.** It is purely a frontend — every
control and telemetry value comes from the [`z13ctl-plus`](https://github.com/aic0d3r/z13ctl-plus)
daemon, which it talks to over a Unix socket. Without the daemon running, the
extension shows an offline marker (✕) and an empty menu.

You need z13ctl-plus **installed, enabled and running** before the extension
can do anything. See [Installation](#installation).

## Features

- **Power profiles** — Silent / Balanced / Performance, one click in the panel
- **Live telemetry** — CPU/GPU temperature, fan RPM, utilization, APU power draw
- **TDP** — PL1/PL2/FPPT sliders with safety thresholds
- **Fan curves** — custom PWM curve with live temperature marker, plus
  Firmware / Balanced / Turbo presets
- **CPU policy** — frequency limits, EPP, turbo boost
- **Undervolt** — CPU core offset
- **RGB lighting** — keyboard/lightbar mode, brightness, colors
- **Battery charge limit** — 40–100 % threshold slider
- **Auto-switching** — separate presets on AC vs. battery
- **Capability-aware** — controls appear only for features your device reports

## Installation

### 1. Install and enable z13ctl-plus (required!)

**Arch / AUR:**

```sh
yay -S z13ctl-plus-bin
```

**Other distributions (from source):**

```sh
git clone https://github.com/aic0d3r/z13ctl-plus.git
cd z13ctl-plus
go build -o ~/.local/bin/z13ctl-plus .
```

The daemon is a single Go binary with no runtime dependencies; place it anywhere
in `$PATH` (e.g. `~/.local/bin`). For the systemd units below, copy the shipped
`z13ctl-plus.socket` / `z13ctl-plus.service` user units into
`~/.config/systemd/user/` if your package did not install them, then
`systemctl --user daemon-reload`.

**Enable the systemd socket + service:**

```sh
systemctl --user enable --now z13ctl-plus.socket z13ctl-plus.service
```

Verify the daemon is alive (you should see JSON state):

```sh
systemctl --user status z13ctl-plus.service
```

### 2. Install the extension

**From source (this repo):**

```sh
git clone https://github.com/Cyb3rDudu/z13gui-plus-gnome.git
cd z13gui-plus-gnome
./deploy.sh
```

`deploy.sh` builds the bundle, installs it into
`~/.local/share/gnome-shell/extensions/z13gui-plus-gnome@cyb3rdudu.github.com/`
and enables it. On Wayland, log out and back in once to load it.

**From a release zip:**

```sh
unzip z13gui-plus-gnome@cyb3rdudu.github.com.zip \
  -d ~/.local/share/gnome-shell/extensions/z13gui-plus-gnome@cyb3rdudu.github.com/
gnome-extensions enable z13gui-plus-gnome@cyb3rdudu.github.com
```

(Or install via the Extensions app / `gnome-extensions` once published on
[extensions.gnome.org](https://extensions.gnome.org).)

### 3. Verify

After logging back in, the ROG logo appears in the top bar. Click it:
telemetry values should populate within a couple of seconds. If you see an ✕
next to the logo, the daemon is not reachable — re-check step 1.

Quick daemon check without the extension:

```sh
systemctl --user status z13ctl-plus.service
# or talk to the socket directly:
echo '{"id":"t","cmd":"get-state"}' | socat - UNIX-CONNECT:/run/user/$(id -u)/z13ctl-plus/z13ctl-plus.sock
```

(Without `socat`: `nc -U` or any Unix-socket client works too.)

## Usage notes

- **Armoury Crate button**: the extension listens to the Z13's Armoury Crate
  button and toggles the menu.
- **Fan safety floor**: at high power limits the daemon enforces a safety fan
  floor; the menu shows a warning when your custom curve is overridden.

## Development

```sh
./verify.sh    # unit tests + syntax checks + bundle build
./build.sh     # build dist/z13gui-plus-gnome@cyb3rdudu.github.com.zip
./deploy.sh    # build + install + reload
```

> On Wayland, `deploy.sh`'s hot-reload only covers lifecycle changes.
> Changes to widget classes require one logout/login.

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

## Disclaimer

This extension is, by and large, the product of a **human-guided slop machine**
— written by a coding agent, iterated on with another agent, and reviewed by a
sleep-deprived human with a screwdriver. It does what it should do: it controls
the machine it was built for, on the daemon it was built against. Beyond that,
no warranties of any kind — however it remains, proudly, slop that works.

## License

Apache-2.0 — see [LICENSE](LICENSE) and [ATTRIBUTION.md](ATTRIBUTION.md).
