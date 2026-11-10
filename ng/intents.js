// ng/intents.js — pure translation of UI intents (named after the upstream
// z13-control D-Bus methods they replace) into z13ctl-plus socket commands.
// Pure JS, no GJS imports: unit-tested in tests/intents.test.mjs.
//
// Unsupported intents resolve to { unsupported: true, reason } so the UI can
// hide or disable the control instead of offering a dead button.
//
// Wire formats verified against internal/daemon/server.go (see docs/NG-PORT.md).
// Fan preset curves reuse the values already shipped in this repository's
// ui.js (mirroring z13gui-plus fanPresetPoints); 'auto' is the daemon reset.

export const FAN_PRESET_CURVES = {
    balanced: '30:13,45:25,55:51,65:89,75:140,82:191,88:229,95:255',
    turbo: '30:76,45:128,55:178,65:216,75:242,80:255,85:255,90:255',
};

export function intentSetProfile(profile) {
    return { cmd: 'profile', set: String(profile) };
}

/**
 * TDP in watts: [pl1, pl2, pl3]. force=true allows values above the
 * daemon's safety threshold (validated there, not here).
 */
export function intentSetTDP([pl1, pl2, pl3], force = false) {
    const req = { cmd: 'tdp', pl1: String(pl1), pl2: String(pl2), pl3: String(pl3) };
    if (force) req.force = true;
    return req;
}

export function intentResetTDP() {
    return { cmd: 'tdp-reset' };
}

export function intentSetBatteryLimit(pct) {
    return { cmd: 'batterylimit', set: String(pct) };
}

/**
 * Lighting for one zone ('keyboard' | 'lightbar') or 'all'.
 * cfg: { enabled, mode, color, color2, speed, brightness }
 * enabled=false emits the cheaper `off` command.
 */
export function intentSetLighting(zone, cfg) {
    const device = zone === 'all' ? undefined : zone;
    if (cfg.enabled === false)
        return device ? { cmd: 'off', device } : { cmd: 'off' };
    const req = {
        cmd: 'apply',
        mode: cfg.mode,
        color: cfg.color,
        color2: cfg.color2,
        speed: cfg.speed,
        brightness: cfg.brightness,
    };
    if (device) req.device = device;
    return req;
}

/** Standalone brightness change (0–3), mirrors daemon `brightness` cmd. */
export function intentSetBrightness(zone, value) {
    const req = { cmd: 'brightness', brightness: value };
    if (zone && zone !== 'all') req.device = zone;
    return req;
}

/** Fan preset: 'auto' resets to firmware control, otherwise a named curve. */
export function intentSetFanPreset(name) {
    if (name === 'auto')
        return { cmd: 'fancurve-reset' };
    const curve = FAN_PRESET_CURVES[name];
    if (!curve)
        return { unsupported: true, reason: `unknown fan preset "${name}"` };
    return { cmd: 'fancurve', set: curve };
}

/** CPU policy. epp: one of state.cpu_power.epp_choices; boost boolean. */
export function intentSetCpuEPP(epp) {
    return { cmd: 'cpu-epp', set: String(epp) };
}

export function intentSetCpuBoost(on) {
    return { cmd: 'cpu-boost', set: on ? '1' : '0' };
}

export function intentSetCpuMinKHz(khz) {
    return { cmd: 'cpu-min', set: String(khz) };
}

/** Undervolt (Curve Optimizer): CPU offset in mV, −40…0 (0 = stock). */
export function intentSetUndervolt(cpuCO) {
    return { cmd: 'undervolt', set: String(Math.round(cpuCO)) };
}

export function intentResetUndervolt() {
    return { cmd: 'undervolt-reset' };
}

/** Firmware toggles: 0/1 as set-string (bootsound, paneloverdrive). */
export function intentSetBootSound(on) {
    return { cmd: 'bootsound', set: on ? '1' : '0' };
}

export function intentSetPanelOverdrive(on) {
    return { cmd: 'paneloverdrive', set: on ? '1' : '0' };
}

/** Power automation: named presets per power source. */
export function intentSetAutoswitch(enabled, acPreset, batteryPreset) {
    return {
        cmd: 'power-policy-set',
        enabled: !!enabled,
        ac_preset: String(acPreset ?? ''),
        battery_preset: String(batteryPreset ?? ''),
    };
}

/**
 * Intents with no z13ctl-plus equivalent. The UI must hide or visibly
 * disable these — never render a control that does nothing.
 */
export const UNSUPPORTED_INTENTS = {
    // No GPU power-mode control exists in z13ctl-plus (it is an AMD iGPU;
    // power is governed by profile/TDP).
    SetGpu: 'no GPU power-mode control in z13ctl-plus',
    // Upstream per-app GPU memory view: no backend data source.
    GpuApps: 'no per-app GPU stats in z13ctl-plus',
    // Upstream firmware toggles with no matching attribute command here.
    SetAlerts: 'no alert backend in z13ctl-plus',
};

/**
 * Central dispatch used by the ported UI: name + args → request object
 * (or { unsupported, reason }). Keeps every translation in one testable place.
 */
export function translateIntent(name, args = []) {
    switch (name) {
    case 'SetProfile': return intentSetProfile(args[0]);
    case 'SetTdp': return intentSetTDP(args[0] ?? args, args[1]);
    case 'ResetTdp': return intentResetTDP();
    case 'SetBatteryLimit': return intentSetBatteryLimit(args[0]);
    case 'SetLighting': return intentSetLighting(args[0], args[1]);
    // args: [zone, enabled, lastKnownCfg?]; the UI passes the zone's last
    // known lighting config so re-enabling restores it.
    case 'SetZoneEnabled':
        return intentSetLighting(args[0], { ...(args[2] ?? {}), enabled: args[1] === true });
    case 'SetBrightness': return intentSetBrightness(args[0], args[1]);
    case 'SetFanPreset': return intentSetFanPreset(args[0]);
    case 'SetCpuEPP': return intentSetCpuEPP(args[0]);
    case 'SetCpuBoost': return intentSetCpuBoost(args[0]);
    case 'SetCpuMin': return intentSetCpuMinKHz(args[0]);
    case 'SetUndervolt': return intentSetUndervolt(args[0]);
    case 'ResetUndervolt': return intentResetUndervolt();
    case 'SetBootSound': return intentSetBootSound(args[0] === true);
    case 'SetPanelOverdrive': return intentSetPanelOverdrive(args[0] === true);
    case 'SetAutoswitch': return intentSetAutoswitch(args[0], args[1], args[2]);
    default:
        if (UNSUPPORTED_INTENTS[name])
            return { unsupported: true, reason: UNSUPPORTED_INTENTS[name] };
        return { unsupported: true, reason: `unknown intent "${name}"` };
    }
}
