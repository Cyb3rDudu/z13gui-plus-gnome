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
