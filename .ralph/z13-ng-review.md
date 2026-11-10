Behebung des unabhängigen Code-Reviews am Z13-Control-NG-Port in ~/Code/z13-gnome-extension auf Branch feat/z13-control-ng. Details, verifizierte Befunde und Checkliste: .ralph/z13-ng-review.md (jede Iteration lesen und fortschreiben). Kernaufgaben: (1) echten UI-Port der wabibito/z13-control-Oberfläche (ng/extension.upstream.js als Grundlage, modular; Dashboard/Widgets/Menüstruktur; D-Bus→Backend-Intents) statt der reduzierten Neuentwicklung; (2) ng/socket.js vollständig async (write/read_bytes_async, Framing, EOF=Fehler, UTF-8, Cancellable+Timeout, destroy-Abbruch, Freigabe auf allen Pfaden); (3) backend.js Telemetrie-Poll + Refresh-Coalescing + offline/online/Reconnect; (4) GNOME-Shell-50-API-Fehler fixen (setIcon nur auf PopupImageMenuItem, lastMenuItem existiert nicht, St.Align→Clutter.ActorAlign, gettext-Import, _fanSafety einhängen, Slider/notify-Entkopplung, Fehler sichtbar, enable-Aufräumung); (5) Regressionstests auf produktivem Code; verify.sh + Bundle-Check erweitern; Feature-Matrix vs. Upstream dokumentieren. Referenzen: /tmp/gs-src (GNOME Shell 50.4 Quellen), /tmp/pi-gh-hFHjue/z13ctl-plus (Daemon; sendet nur state-changed/gui-toggle — Telemetrie nur via get-state-Poll). Kein Merge nach main, keine Shell-Restarts/Dienständerungen ohne Rückfrage; interaktiver Test bleibt offen. COMPLETE erst wenn alle Befunde behoben und der echte UI-Port umgesetzt ist — sonst konkrete Blocker melden.
---

## Checkliste Runde 2 (rekonstruiert nach Überschreiben durch ralph_start)
- [x] socket.js vollständig async + getestet (ng/framing.js pure; 21 neue Tests; Commit 34c5056)
- [x] backend.js Poll-Timer (2s offen/5s geschlossen) + Coalescing (queued follow-up) + onUp→fresh state + destroy-Reihenfolge gefixt + 11 Tests
- [x] UI-Port Schritt 1: ng/widgets.js — Upstream-Widgets treu übernommen (nur Imports/Exports ergänzt; Commit 325f4a9)
- [x] Inventar-Matrix in docs/NG-PORT.md (Bereich→Status→NG-Umsetzung + Mapping-Regeln)
- [x] UI-Port Schritt 2 (f0f82c8): ng/indicator.js vollständiger Port (Hero/Ringe/Overview/alle Sektionen), ng/overview.js (Tiles gegen Plus-Telemetrie), ng/sleep.js (GSettings), ng/ui.js entfernt; _syncing-Muster + .busy-Slider-Schutz; 60/60 Tests
- [x] UI-Port Schritt 3: Autoswitch (power-policy-set), System (bootsound/paneloverdrive, capability-gegate), Sleep (Desktop), Refresh-Rate (Mutter DisplayConfig, unverändert); Footer bewusst ohne App-Launch/Installer. Tablet-Modus als offen dokumentiert.
- [x] GNOME-50-API-Audit am Port: keine der problematischen Muster im portierten Code (grep-Audit); gettext-Import bereinigt; SliderItem.busy/setValue gegen widgets.js verifiziert; _fanSafety im Fans-Submenü sichtbar
- [x] _syncing/.busy überall im Ported-Code; onError→indicator.showError→Main.notifyError; enable() teilfehlersicher (disable() räumt in jeder Reihenfolge)
- [x] tests/actions.test.mjs: 22 Aktionen → exakte Daemon-Requests + Abdeckungs-Guard + Verbot unsupporteter Intents; verify.sh prüft Bundle-Inhalt exakt (13 Dateien; fand framing.js-Lücke) — 63/63 Tests (2ed3cc9)
- [x] Finale Feature-Matrix + Abschlussbericht in docs/NG-PORT.md (behobene Befunde, übernommene Bereiche, nicht unterstützte Funktionen, ausstehende Laufzeitprüfungen, Bundle-Pfad)

## Final Verification
- Exact monitor-rerunnable command: `./ng/verify.sh`
- Working directory: `/home/dudu/Code/z13-gnome-extension`
- Required preserved artifacts: node ≥20, zip/unzip, python3; Repository mit ng/, tests/, package.json, .gitignore
- Result (R2-Iter4): 63/63 Tests, 0 fail; 11× node --check OK; metadata.json OK; Bundle exakt 13 Runtime-Dateien; ALL CHECKS GREEN
- Ausstehend (bewusst nicht COMPLETE-relevant, dokumentiert): interaktiver GNOME-Test — Schritte in docs/NG-PORT.md Abschlussbericht; nur mit Zustimmung ausführbar

## Verification (Runde 2)
- R2-Iter4 (a72c019 + Bericht): ungenutzte Imports entfernt; Final Verification durchgeführt.
- R2-Iter3 (2ed3cc9): `./ng/verify.sh` → 63/63 Tests, 12× node --check OK, Bundle-Inhalt exakt 13 Dateien, ALL CHECKS GREEN. Verbleibend: Abschlussbericht + finale Evidenz; interaktiver GNOME-Test offen (nur mit Rückfrage).
- R2-Iter2 (f0f82c8): echter UI-Port umgesetzt. `./ng/verify.sh` → 60/60 Tests, 11× node --check OK, Bundle 12 Dateien. Verbleibend: GNOME-50-API-Detailprüfung am Ported-Code (gettext-Import ✓, sub.icon.icon_name statt setIcon ✓, Clutter.ActorAlign ✓), UI-Aktion→Intent→Request-Testmatrix, Feature-Matrix final, interaktiver Test offen.
- R2-Iter1: Befunde 2+3 behoben (socket/backend async+poll+coalescing, 58/58 Tests; 34c5056). Widgets treu portiert + Inventar-Matrix (325f4a9). node --check ng/*.js OK.

## Referenzen
- Shell-Quelle: /tmp/gs-src (50.4) · Daemon-Klon: /tmp/pi-gh-hFHjue/z13ctl-plus · Upstream-UI: ng/extension.upstream.js
- Daemon sendet NUR state-changed/gui-toggle; Telemetrie ausschließlich via get-state → Pollen Pflicht (Upstream-Quoten 2s/5s übernommen).
- alte Loop-Dateien (.ralph/z13-control-ng.*) bleiben unangetastet.
