# Z13 Control NG — Port der wabibito/z13-control-UI auf z13ctl-plus

Repo: `~/Code/z13-gnome-extension` (cwd). Neue NG-Variante auf Branch `feat/z13-control-ng`; bestehende Extension auf `main` unverändert lassen. Working Tree war beim Start clean — falls trotzdem uncommittete Änderungen auftauchen: nicht überschreiben, nicht ungefragt stashen.

## Quellen / Referenzen
- UI-Basis: `/tmp/z13rev/extracted/usr/share/gnome-shell/extensions/z13-control@z13control.github.io/` (Release v0.1.3 von wabibito/z13-control; extension.js, metadata.json, stylesheet.css). Lizenz Apache-2.0 — Hinweise + Attribution in übernommenen Dateien erhalten. Unveränderte Kopie liegt im Repo: `ng/extension.upstream.js`.
- Backend-API: z13ctl-plus geklont unter `/tmp/pi-gh-hFHjue/z13ctl-plus` — **internal/daemon/server.go** (cmd-Dispatch) und **api/types.go** (State/Capabilities/Telemetry) sind die verbindliche Referenz. Achtung: upstream `PROTOCOL.md`/`docs/protocol.md` beschreiben das Aura-HID-Protokoll, NICHT den Socket. Zusammenfassung: `docs/NG-PORT.md`.
- Funktionierende Service-Anbindung vorhanden: `z13client.js` (Unix-Socket `$XDG_RUNTIME_DIR/z13ctl-plus/z13ctl-plus.sock`, JSON-lines, `get-state`/`subscribe` mit Auto-Reconnect, alles async). Wiederverwenden.
- Bestehende Extension: `extension.js`, `ui.js`, `metadata.json` (uuid `z13ctl@aic0d3r.local`), `deploy.sh`, `stylesheet.css` — Referenz für Naming/Packaging und bereits gelöste z13ctl-plus-UI-Muster.

## Anforderungen (aus Auftrag)
- Kein z13-control-Python/Rust-Dienst, kein direkter Hardwarezugriff, kein sudo aus der Extension.
- Async-only: GNOME Shell niemals blockieren (connect_async/read_bytes_async; read_nonblocking nicht introspectable — nicht verwenden).
- Verbindungsabbrüche/Dienstneustarts: Reconnect (in z13client.js vorhanden), UI-Offline-Zustand.
- Fehlende Hardwarefunktionen: ausblenden oder sichtbar deaktivieren — Capabilities aus Backend-State (`capabilities`, `device_presence`, `cpu_power`, `undervolt_available`), nil-Capabilities = alles annehmen.
- Disable: alle Verbindungen, Timer (GLib.source_remove), Signal-Handler freigeben.
- Kernfunklichkeiten zuerst: Profile, TDP, Lüfter, Beleuchtung (RGB), Akkulimit, Basis-Telemetrie.
- Backend-Adapter klar getrennt (`ng/backend.js`): Protokollübersetzung + Normalisierung Zustand/Telemetrie → UI-Modell.
- Keine Update/Install-Funktionen aus z13-control übernehmen.
- GNOME-Desktop-Funktionen weiterhin über Desktop-Schnittstellen.
- NG-Naming/UUID/Packaging: uuid `z13ctl-ng@aic0d3r.local`, Verzeichnis `ng/`. Parallelinstallation möglich, gleichzeitige Aktivierung nicht unterstützt (nur dokumentieren).
- Apache-2.0-Attribution: `ng/ATTRIBUTION.md` + Datei-Header.

## Prozessregeln
- Kleine überprüfbare Schritte, aussagekräftige Commits auf `feat/z13-control-ng`, kein Merge nach main.
- Jede Iteration: vorhandene Tests + statische Checks ausführen.
- Neue Tests für: Protokollübersetzung (cmd-Mapping), Normalisierung, Fehlerfälle (Daemon weg, EOF, malformed JSON, fehlende Felder, Capabilities aus/nil).
- **Keine** Shell-Restarts, Logouts, Dienständerungen ohne Rückfrage. Interaktive GNOME-Tests als „noch offen“ dokumentieren.
- Fortschritt hier festhalten; Checkliste ehrlich führen.

## Ziele / Definition of Done
- [x] Branch `feat/z13-control-ng` erstellt (commit ce36da8)
- [x] UI-Basis importiert mit Attribution (`ng/extension.upstream.js` unverändert, `ng/stylesheet.css` mit Header, `ng/ATTRIBUTION.md`)
- [x] Protokollreferenz `docs/NG-PORT.md`
- [ ] NG-Skelett: `ng/extension.js` + `ng/metadata.json` (uuid z13ctl-ng@aic0d3r.local) → eigenständiges Bundle
- [x] Backend-Adapter-Basis: `ng/socket.js` (Transport aus z13client.js kopiert, verifizierte GJS-Bindings)
- [x] Normalisierung `ng/model.js` mit Unit-Tests (18/18 grün, `node --test tests/*.test.mjs`)
- [x] UI-Einstieg `ng/extension.js` + Backend-Klasse `ng/backend.js` (get-state/sendIntent/subscribe, destroy() räumt Verbindung+Timer+Callbacks)
- [x] Intent-Übersetzung `ng/intents.js` (Upstream-D-Bus-Namen → Socket-Cmds, UNSUPPORTED-Set) + Tests (12 neue, gesamt 30/30)
- [x] Erste UI-Port-Scheibe `ng/ui.js` (Indicator-Shell, Offline, Profile, Telemetrie-Headline) + `package.json` (type:module für node --check)
- [x] UI-Port fortsetzen: TDP, Lüfter, Beleuchtung (RGB), Akkulimit, CPU-Policy aus extension.upstream.js — Kernsektoren portiert (CPU-Policy-UI noch offen)
- [x] Kernfunktionen verdrahtet: Profile, TDP, Lüfter, RGB, Akkulimit, Basis-Telemetrie (UI → intents → backend → socket)
- [x] Nicht unterstützte Features ausblenden je nach Capabilities (Sektionen visible=features.*; SetGpu/GpuApps/SetAlerts gar nicht eingebaut)
- [x] Packaging (zip) via ng/build.sh; Build-/Installationsweg in docs noch dokumentieren
- [x] Fehlerfälle behandelt + getestet (interpretResponse-Matrix: offline/error/rejected/malformed state; 6 neue Tests, gesamt 36/36)
- [x] Cleanup bei disable geprüft (Code-Review dokumentiert in docs/NG-PORT.md; destroy() idempotent, Timer+Verbindung+Callbacks freigegeben, in-flight refresh abgesichert)
- [x] Packaging (zip) + Build-/Installationsweg dokumentiert (docs/NG-PORT.md)
- [x] Unterstützt/Nicht-unterstützt/Ungetestet-Matrix + Einschränkungen in docs/NG-PORT.md
- [x] CPU-Policy-UI (EPP dynamisch aus epp_choices, Boost-Switch, Min-Freq-Slider)
- [ ] Interaktiver GNOME-Test (dokumentiert als offen, nur mit Rückfrage)
- [x] Undervolt-UI (−40…0 mV, gated on undervolt_available; SetUndervolt/ResetUndervolt + Tests)
- [ ] Presets/Autoswitch-UI — zurückgestellt (Backend-Intents vorhanden, UI bewusst offen; siehe docs)
- [x] Alle ausführbaren Checks grün via `./ng/verify.sh` (37/37 Tests, ESM-Syntax, metadata, Build)

## Verification
- Iter 1: Branch erstellt; Import + Attribution + docs/NG-PORT.md committed (ce36da8). cmd-Liste und State-/Capabilities-/Telemetry-Felder verifiziert gegen server.go/api/types.go.
- Iter 2: `ng/socket.js` (1:1 aus z13client.js), `ng/model.js` (normalizeState/Lighting/FanCurve/TDP/Telemetry/Battery + cmd-Builder; BatteryState-Feldnamen gegen api/types.go korrigiert: capacity_pct/health_pct/power_watts als String/threshold_pct), `tests/model.test.mjs`. Verify: `node --test tests/*.test.mjs` → 18 pass / 0 fail; `node --check ng/model.js` → OK. Commit 0991c53.
- Iter 3 (loop-iter 2): `ng/intents.js` + `tests/intents.test.mjs`, `ng/backend.js`, `ng/extension.js`, `ng/ui.js` (erste Scheibe), `package.json`. Verify: `node --test tests/*.test.mjs` → 30 pass/0 fail; `node --check ng/*.js` → alle OK (gjs -c kann kein ESM). Commit e4b5518.
  - Fan-Presets: nur auto/balanced/turbo (Kurven aus eigenem ui.js, gespiegelt aus z13gui-plus fanPresetPoints) — upstream silent/aggressive-Kurven nicht verifizierbar, daher weggelassen.
- Iter 5 (loop-iter 4): CPU-Policy-UI, interpretResponse + 6 Fehlerfall-Tests (36/36), docs-Matrix + Installationsweg. Verify: `node --test tests/*.test.mjs` → 36/0; `node --check ng/*.js` OK. Commit e0f88d7.

## Final Verification
- Exact monitor-rerunnable command: `./ng/verify.sh`
- Working directory: `/home/dudu/Code/z13-gnome-extension`
- Required preserved artifacts: `node` (v24), `zip`/`unzip`, `python3`; Repository inkl. `ng/`, `tests/`, `package.json`
- Result: ALL CHECKS GREEN — 37/37 Tests, 6× ESM-Syntax OK, metadata OK, Bundle mit 9 Dateien

## Notes
- Iter 6 (loop-iter 5): Undervolt-UI + Intents, verify.sh, Cleanup-Review. Commit 1a7a9c9. Verbleibend: interaktiver GNOME-Test (nur mit Rückfrage), Autoswitch/Presets-UI zurückgestellt.
- Iteration 0/1: Repo erkundet (clean tree), Branch + Import + Protokoll-Doku committed.
- Upstream-UI (2552 Zeilen) hängt an io.github.Z13Control D-Bus; Port = Transportaustausch + Cmd-Mapping. Alt-`ui.js` als Anhalt für gelöste z13ctl-plus-Muster.
- Nächste Schritte: `ng/backend.js` + `ng/model.js` (reine Funktionen → gut testbar mit node) + Tests `tests/`, danach UI-Port in `ng/extension.js`.
