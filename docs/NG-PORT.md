# z13ctl-plus Socket-Protokoll — NG-Port-Referenz

Verbindliche Quelle: Repository-Klon von `aic0d3r/z13ctl-plus`
(`internal/daemon/server.go`, `api/types.go`). Achtung: `PROTOCOL.md` im
Upstream-Repo beschreibt das **Aura-HID-Hardwareprotokoll**, nicht den Socket.

## Transport
- Unix-Socket: `$XDG_RUNTIME_DIR/z13ctl-plus/z13ctl-plus.sock`
- Ein JSON-Objekt pro Zeile; Request → eine JSON-Response-Zeile.
- `subscribe` hält die Verbindung offen und streamt `{"event":"..."}`-Zeilen.

## Response
```json
{ "ok": bool, "error"?: string, "value"?: string, "state"?: State, "event"?: string }
```

## Befehle (aus server.go dispatch)
`apply`, `off`, `brightness`, `profile`, `profile-get`, `batterylimit`,
`batterylimit-get`, `bootsound(-get)`, `paneloverdrive(-get)`, `camera(-get)`,
`cpu-min`, `cpu-epp`, `cpu-boost`, `refresh-rate(-get)`, `fancurve(-get, -reset)`,
`tdp(-get, -reset)`, `undervolt(-get, -reset)`, `tuning-reset`,
`preset-save/set/rename/apply/delete`, `restore-recommended`,
`power-policy-set`, `display-posture`, `display-rotation`,
`tablet-settings-set`, `tablet-integration-report`, `get-state`, `subscribe`.

## State (Auszug, api/types.go)
- `lighting` LightingState; `devices` per-device overrides; `device_presence` {keyboard,lightbar}
- `profile`, `battery_limit`, `boot_sound`, `panel_overdrive`, `camera_off`
- `fan_curve` FanCurveState, `tdp` TDPState, `undervolt` UndervoltState + `*_active` Flags, `fan_safety_active`
- `presets` map, `active_preset`, `power_policy`, `power_source` ("ac"|"battery"|"")
- `undervolt_available`, `cpu_power` CPUPowerState, `refresh_rate`, `panel_off`, `external_display`
- `battery_detail` BatteryState, `capabilities` Capabilities (nil bei alten Daemons → alles annehmen)
- `temperature`, `fan_rpm` (Legacy), `telemetry` TelemetryState
- `tablet_settings`, `posture_scales`, `tablet_integration`

## Capabilities (bool) — steuert Sichtbarkeit in der NG-UI
`profile`, `fan_curve`, `tdp`, `battery`, `battery_limit`, `boot_sound`,
`panel_overdrive`, `display`, `camera`.
Beleuchtung: via `device_presence`; CPU-Policy: via `cpu_power != null`;
Undervolt: via `undervolt_available`.

## Telemetry (Auszug)
`cpu_temp`, `gpu_temp`, `cpu_fan_rpm`, `gpu_fan_rpm`, `fans_available`,
`cpu_util`, `gpu_util`, `npu_util`, `npu_power_w`, `npu_clock_mhz`,
`npu_available`, `cpu_clock_mhz`, `gpu_clock_mhz`, `apu_power_w`,
`apu_power_available`, `gpu_power_w`. Nullwerte = nicht verfügbar; die
`*_available`-Flags unterscheiden „echte 0“ von „nicht lesbar“.

---

# Z13 Control NG — Status, Build & Installation

Branch `feat/z13-control-ng` · UUID `z13ctl-ng@aic0d3r.local` · UI-Basis: wabibito/z13-control v0.1.3 (Apache-2.0)

## Build & Installation

```sh
./ng/build.sh          # baut dist/z13ctl-ng@aic0d3r.local.zip (flaches Bundle)
cd ~/.local/share/gnome-shell/extensions/
mkdir -p z13ctl-ng@aic0d3r.local && cd z13ctl-ng@aic0d3r.local
unzip ~/Code/z13-gnome-extension/dist/z13ctl-ng@aic0d3r.local.zip
gnome-extensions enable z13ctl-ng@aic0d3r.local   # ggf. nach Abmeldung/Neustart der Shell
```

Voraussetzung: der z13ctl-plus-Dienst läuft und lauscht auf
`$XDG_RUNTIME_DIR/z13ctl-plus/z13ctl-plus.sock`. Ohne Daemon zeigt die
Extension einen Offline-Zustand, blockiert aber nie.

**Parallelinstallation** zur Alt-Extension (`z13ctl@aic0d3r.local`) ist wegen
der getrennten UUID möglich; gleichzeitige Aktivierung beider Varianten wird
nicht unterstützt (doppelte Panel-Indikatoren, konkurrierende Zustands­schreib­vorgänge).

## Unterstützt / Nicht unterstützt / Ungetestet

### Unterstützt (implementiert, gegen Daemon-Quellcode verifiziert, ohne Hardware-Test)
| Funktion | Backend-Cmds | Tests |
|---|---|---|
| Profile (quiet/balanced/performance) | `profile` | intents ✔ |
| TDP PL1/PL2/PL3 (5–75 W safe, bis 93 W mit force) + Reset | `tdp`, `tdp-reset` | intents ✔ |
| Lüfter: Presets auto/balanced/turbo + Reset | `fancurve`, `fancurve-reset` | intents ✔ |
| Beleuchtung: Zonen (keyboard/lightbar), Modus, Speed, Helligkeit, Farben, an/aus | `apply`, `off`, `brightness` | intents/model ✔ |
| Akkulimit 40–100 % | `batterylimit` | intents ✔ |
| CPU-Policy: EPP, Boost, Mindestfrequenz | `cpu-epp`, `cpu-boost`, `cpu-min` | intents ✔ |
| Basis-Telemetrie (CPU/GPU-Temp, Lüfter, Load, Akku) mit Verfügbarkeits-Flags | `get-state` | model ✔ |
| Live-Updates + Reconnect + gui-toggle (debounced) | `subscribe` | (Transport aus z13client.js, im Alt-Betrieb erprobt) |
| Capability-Gating (Sektionen verschwinden ohne Hardware) | `capabilities`, `device_presence`, `cpu_power`, `undervolt_available` | model ✔ |

### Nicht unterstützt (bewusst nicht eingebaut — kein Backend in z13ctl-plus)
- GPU-Power-Mode (SetGpu), per-App-GPU-Statistik (GpuApps), Alarme (SetAlerts)
- z13-control-Update/Install-Funktionen (Auftragsregel)
- Upstream-Fan-Presets „silent/aggressive“ (Kurven nicht verifizierbar)

### Noch ungetestet / offen
- **Interaktiver GNOME-Shell-Test** (Menü öffnen, Regler bedienen, Reconnect
  bei Daemon-Restart) — bewusst nicht ohne Rückfrage durchgeführt.
- Undervolt-, Preset-/Autoswitch- (power-policy) UI: Backend-Intents existieren
  (`undervolt`, `preset-*`, `power-policy-set`), UI noch nicht portiert.
- Upstream-Feinwidgets (Telemetrie-Ringe, Fan-Curve-Editor, Cairo-Karten) —
  NG nutzt bislang einfachere PopupMenu-Elemente.

## Architektur
`ng/extension.js` (Lifecycle) → `ng/ui.js` (Model+Intents) → `ng/backend.js`
(Adapter/Seam) → `ng/intents.js` (Übersetzung) + `ng/model.js` (Normalisierung)
→ `ng/socket.js` (Transport, async-only). Reine Module sind node-testbar
(`node --test tests/*.test.mjs`, 36 Tests).

## Cleanup-Review bei disable (Code-Review, Iteration 5)

Pfad beim Deaktivieren: `extension.disable()` → `backend.destroy()` →
`indicator.destroy()`.

- `backend.destroy()`: setzt `_destroyed`, beendet die Subscribe-Verbindung
  (`socket.js` cancel schließt die Connection **und** entfernt den
  GLib-Reconnect-Timer via `source_remove`), entfernt den eigenen Poll-Timer
  und ersetzt die Callbacks durch Noops. Idempotent (mehrfacher Aufruf safe).
- In-Flight-`refresh()` nach destroy: geprüft via `_destroyed` nach dem Await —
  kein UI-Update mehr nach disable.
- Offene Einzel-Requests (`request()`) schließen sich im `finally` selbst und
  sind zusätzlich durch den 2-s-Socket-Timeout begrenzt.
- UI: keine eigenen Timer; Slider-/Toggle-/Menu-Handler sterben mit dem
  zerstörten Menü. Keine Signal-Handler an globalen Objekten.
- `gui-toggle` nach destroy: Callbacks sind Noops → kein Zugriff auf zerstörte
  Menüs.

## Verify

Ausführbarer Gesamtcheck: `./ng/verify.sh` (Tests, ESM-Syntax, metadata,
Build). Interaktiver GNOME-Shell-Test bleibt offen (nur mit Rückfrage).

---

# UI-Port-Inventar: Upstream-Bereiche → NG-Zuordnung (Runde 2)

Grundlage: `ng/extension.upstream.js` (wabibito/z13-control v0.1.3, Apache-2.0).
Status-Spalte: ✅ portiert · 🖥 Desktop-Schnittstelle · ❌ nicht unterstützt (bewusst weg) · ⏳ noch offen

## Widgets (→ `ng/widgets.js`, treu übernommen)
| Upstream-Widget | Status | Anmerkung |
|---|---|---|
| SliderItem, Chips, ChipsItem, SwatchesItem | ✅ | unverändert |
| Bar, Ring, CoreStrip (Cairo-Diagramme) | ✅ | unverändert |
| Tile, SensorsCard | ✅ | unverändert |
| GpuAppsCard | ❌ | keine per-App-GPU-Stats im Plus-Dienst |
| IconPicker, FanCurveArea, LightPreview | ✅ | unverändert; FanCurveArea auf Plus-fancurve umzubauen (⏳ Verdrahtung) |
| heading/grid + Format-Helfer | ✅ | unverändert |

## Menü-Bereiche (Z13Indicator)
| Bereich | Upstream-D-Bus | Status | NG-Umsetzung |
|---|---|---|---|
| Hero/Readout: Ringe (CPU/APU/GPU), Tiles, SensorsCard | GetTelemetry/GetState | ⏳ | Port gegen normalisiertes Modell (Backend-Poll liefert Telemetrie in get-state) |
| Profile | SetProfile | ✅ (bestand schon) | intent SetProfile |
| Power/TDP (Slider+Presets+Warnung) | SetTdp/ResetTdp | ⏳ | intents SetTdp/ResetTdp (force >75 W) |
| CPU (min/EPP/boost) | SetCpuRange/ResetCpu | ✅ (bestand schon) | intents SetCpuMin/SetCpuEPP/SetCpuBoost |
| GPU-Modus | SetGpu | ❌ | kein Backend |
| Fans (Presets + Kurve) | SetFanPreset/FanCurve | ⏳ | intents SetFanPreset + fancurve (Kurven-Editor folgt) |
| Lighting (Zonen/Modi/Farben/Preview) | SetLighting/SetZoneEnabled/SetBrightness | ⏳ | intents wie gehabt + LightPreview/Swatches aus Upstream |
| Battery charge limit | SetBatteryLimit | ✅ (bestand schon) | intent SetBatteryLimit (40–100) |
| Touchpad-with-mouse | SetTouchpadWithMouse | ❌/⏳ | kein direktes Plus-Äquivalent (tablet_settings prüfen) |
| Sleep settings | GNOME-Settings (GSettings) | 🖥 | direkt behalten (Desktop-Schnittstelle, kein Daemon) |
| Autoswitch | SetAutoswitch | ⏳ | power-policy-set (Intent existiert) |
| System: Boot sound, Panel overdrive | SetBootSound/SetPanelOverdrive | ⏳ | Plus-Cmds bootsound/paneloverdrive vorhanden |
| System: Overdrive-off-on-battery, FlickerFix, Alerts | SetPowerSaving/SetFlickerFix/SetAlerts | ❌ | kein Backend im Plus-Dienst |
| Tablet mode (Detach-Report, Folio-Touchpad) | SetTablet | ⏳ | tablet-settings-set (prüfenswert) |
| Footer: Open App / Quit App / Install-Update | — | ❌ | bewusst nicht übernommen (kein z13-control-Dienst; kein Installer) |

## Mapping-Regeln für den Port
- `this._call('X', sig, args)` → `this._sendIntent('X', args)` (Namen gleich, Argumente entpackt)
- `GetState`/`GetTelemetry`/`StateChanged` → Backend: `update(model)`/`setOffline()` + Poll
- `this._syncing`-Muster (UI-Update löst keine Schreibaktion aus) bleibt erhalten
- Fehler aus `_call` (Main.notifyError) → onError der Extension (sichtbar)

---

# Finale Feature-Matrix vs. Upstream (Runde 2, Abschlussstand)

Legende: ✅ portiert (Produktivcode, gegen Daemon-Quelle verifiziert, Unit-getestet soweit ohne GNOME-Runtime möglich) · 🖥 Desktop-Schnittstelle · ❌ nicht unterstützt (kein Plus-Backend, bewusst nicht angeboten) · ⏳ offen

| Upstream-Bereich | Status | NG |
|---|---|---|
| Hero-Ringe (CPU/APU/GPU) + Paketleistung | ✅ | Mittelring = Paketleistung (kein zweiter Paket-Sensor im Plus-Dienst) |
| Overview-Tiles temp/power/fans/battery/cpu/gpu/npu | ✅ | ng/overview.js, Daten aus Plus-Telemetrie |
| Tiles memory/gpu_mem/model_room/sensors/gpu_apps | ❌ | keine Datenquelle im Plus-Dienst |
| Profile | ✅ | quiet/balanced/performance |
| Power/TDP (Presets, geordnete Slider, Warnung) | ✅ | + force jenseits 75 W PL1 (Plus-Funktion) |
| CPU (EPP/Boost/Min-Takt/Firmware-Reset) | ✅ | Min-Takt ohne Max-Slider (Plus kennt keine Max-Grenze) |
| GPU-Modus | ❌ | kein Backend |
| Undervolt (Curve Optimizer) | ✅ | Plus-exklusiv, −40…0 mV, `undervolt_available`-gegate |
| Fans (Kurve, Presets, Sicherheitskurve) | ✅ | Presets auto/balanced/turbo; Sicherheitskurve sichtbar im Menü |
| Lighting (Zonen/Modi/Farben/Speed/Helligkeit/Preview) | ✅ | Zonen nach `device_presence` |
| Lighting-Automatik (Akku/Idle/Detach) | ❌ | kein Backend |
| Battery-Limit | ✅ | 40–100 % |
| Auto-Switch | ✅ | power-policy-set mit Preset-Chips |
| Sleep/Blank/Keep-awake | 🖥 | GSettings (SleepSettings unverändert portiert) |
| System: Boot-Sound, Panel-Overdrive | ✅ | capability-gegate Toggles |
| System: Overdrive-aus-bei-Akku, FlickerFix, Alerts | ❌ | kein Backend |
| Tablet-Modus (Detach/Folio) | ⏳ | Plus hat tablet-settings-set; UI nicht portiert |
| Touchpad (Folio/Maus) | ⏳ | Teil von tablet-settings; offen |
| Refresh-Rate eDP | 🖥✅ | Mutter DisplayConfig unverändert portiert |
| Footer (App öffnen/Customize/Beenden/Update) | ❌ | bewusst: kein z13-control-Dienst, kein Installer |
| gui-toggle (Armoury-Taste) | ✅ | subscribe-Event, 250 ms Debounce |

**Laufzeitprüfungen, die noch ausstehen (nur mit Zustimmung):** Extension in
einer GNOME-Session aktivieren, Menü öffnen, Slider/Chips bedienen,
Daemon-Neustart beobachten (Offline→Reconnect→frischer State), Parallelinstallation
zur Alt-Extension. Bis dahin gilt der Port als statisch geprüft
(Tests + Syntax + Quellenabgleich), nicht interaktiv erprobt.

---

# Abschlussbericht Runde 2 (Review-Behebung)

## Behobene Befunde (mit Dateipfaden)
1. **UI-Port statt Neuentwicklung** — `ng/widgets.js` (Upstream-Widgets treu),
   `ng/indicator.js` (vollständiger Menü-Port), `ng/overview.js` (Tiles gegen
   Plus-Telemetrie), `ng/sleep.js` (GSettings); alte ErsatzUI `ng/ui.js` gelöscht.
2. **Sync-Socket-I/O** — `ng/socket.js` komplett async (write/read_bytes_async,
   3-s-Timeout + Cancellable, Freigabe auf allen Pfaden); Framing in
   `ng/framing.js` (EOF=Fehler, UTF-8 über Chunk-Grenzen, 1-MiB-Limit).
3. **Telemetrie/Reconnect** — `ng/backend.js`: Poll 2 s/5 s, Coalescing mit
   Folge-Refresh, onUp→frischer State, destroy-Reihenfolge gefixt,
   injizierbare Deps für Node-Tests.
4. **GNOME-50-API** — Audit gegen /tmp/gs-src (Shell 50.4): keine problematischen
   Muster im Port; gettext bereinigt; `_fanSafety` ins Menü integriert;
   `_syncing`/`.busy` entkoppeln UI-Updates von Schreibaktionen; Fehler via
   `Main.notifyError` sichtbar; enable() teilfehlersicher.
5. **Tests** — 63 Tests: Framing (10), Backend (11), Modell/Response-Matrix (24),
   Intents (15), UI-Aktionsmatrix mit Quelltext-Guards (3). `ng/verify.sh`
   prüft Tests, Syntax, metadata und exakten Bundle-Inhalt.

## Übernommene UI-Bereiche
Hero-Ringe + Paketleistung; Overview-Tiles (temp/power/fans/battery/cpu/gpu/npu);
Profile; Power/TDP; CPU; Undervolt (Plus-exklusiv); Fans; Lighting; Battery;
Auto-switch; Sleep (Desktop); System (Boot-Sound/Overdrive); Refresh-Rate (Desktop).

## Bewusst nicht unterstützt (kein Plus-Backend)
GPU-Modus, GPU-Apps-Karte, Sensoren-/Speicher-Tiles, Lighting-Automatik,
Overdrive-aus-bei-Akku, FlickerFix, Alerts, App-Footer/Installer.
Offen: Tablet-/Touchpad-UI (tablet-settings existiert, nicht portiert).

## Verbleibende Laufzeitprüfungen (ausstehend, nur mit Zustimmung)
1. Extension aktivieren (z. B. `gnome-extensions enable z13ctl-ng@aic0d3r.local`
   nach Installation des Zip in `~/.local/share/gnome-shell/extensions/…`),
   Shell-Neustart/Abmeldung nötig.
2. Menü öffnen: Ringe/Tiles/Telemetrie-Update im 2-s-Takt; Sektionen je nach
   Hardware verschwinden.
3. Je eine Aktion pro Sektion ausführen (Profil, TDP-Slider, EPP, Fan-Preset,
   RGB-Modus, Akkulimit) — Erfolg + sichtbarer Fehler bei unplausiblen Werten.
4. Daemon stoppen → Offline-Banner + deaktivierte Controls; Daemon starten →
   automatischer Reconnect ohne Re-Aktivierung.
5. Disable → Re-Enable der Extension ohne Leaks (Journal prüfen).

## Installierbares Bundle
`dist/z13ctl-ng@aic0d3r.local.zip` via `./ng/build.sh` (13 Dateien).
