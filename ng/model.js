// ng/model.js — pure normalization of z13ctl-plus state/telemetry into a
// UI-neutral model, plus command builders. No GJS imports: this module is
// unit-testable under plain node (tests/model.test.mjs).
//
// Wire shapes are taken verbatim from z13ctl-plus internal/daemon/server.go
// and api/types.go (see docs/NG-PORT.md). Only trust those sources.

export const PROFILES = ['quiet', 'balanced', 'performance'];

// Default capabilities when the daemon omits the field: older daemons report
// no "capabilities" object, and api/types.go says clients should then assume
// everything is present.
const ALL_CAPABILITIES = {
    profile: true,
    fan_curve: true,
    tdp: true,
    battery: true,
    battery_limit: true,
    boot_sound: true,
    panel_overdrive: true,
    display: true,
    camera: true,
};

/**
 * Normalize a raw get-state response body (resp.state) into the UI model.
 * Returns null when raw is not a usable object (daemon down / malformed).
 *
 * The model:
 *  - never throws on missing fields (defensive defaults),
 *  - surfaces a `features` map for UI visibility decisions,
 *  - keeps telemetry numbers plus explicit availability flags.
 */
export function normalizeState(raw) {
    if (!raw || typeof raw !== 'object')
        return null;

    const caps = { ...ALL_CAPABILITIES, ...(raw.capabilities ?? {}) };

    const features = {
        profile: !!caps.profile,
        fanCurve: !!caps.fan_curve,
        tdp: !!caps.tdp,
        batteryLimit: !!caps.battery && !!caps.battery_limit,
        lightingKeyboard: raw.device_presence?.keyboard === true,
        lightingLightbar: raw.device_presence?.lightbar === true,
        // Per api/types.go: nil cpu_power / false undervolt_available mean
        // the control is not offered; nil capabilities never reaches here.
        cpuPower: raw.cpu_power != null,
        undervolt: raw.undervolt_available === true,
        bootSound: !!caps.boot_sound,
        panelOverdrive: !!caps.panel_overdrive,
        display: !!caps.display,
        camera: !!caps.camera,
    };

    const model = {
        profile: PROFILES.includes(raw.profile) ? raw.profile : null,
        batteryLimit: intOrNull(raw.battery_limit),
        lighting: normalizeLighting(raw.lighting, raw.devices ?? {}),
        fanCurve: normalizeFanCurve(raw.fan_curve, raw.fan_curve_active === true,
            raw.fan_safety_active === true),
        tdp: normalizeTDP(raw.tdp, raw.tdp_active === true),
        undervolt: raw.undervolt ? {
            cpuCO: Number.isFinite(raw.undervolt.cpu_co) ? raw.undervolt.cpu_co : 0,
            active: raw.undervolt.active === true,
        } : null,
        cpuPower: raw.cpu_power ? {
            minFrequencyKHz: raw.cpu_power.min_frequency_khz ?? 0,
            minLimitKHz: raw.cpu_power.min_limit_khz ?? 0,
            maxLimitKHz: raw.cpu_power.max_limit_khz ?? 0,
            epp: raw.cpu_power.epp ?? '',
            eppChoices: Array.isArray(raw.cpu_power.epp_choices)
                ? raw.cpu_power.epp_choices : [],
            boost: raw.cpu_power.boost === true,
        } : null,
        powerSource: raw.power_source === 'ac' || raw.power_source === 'battery'
            ? raw.power_source : null,
        activePreset: typeof raw.active_preset === 'string' ? raw.active_preset : '',
        powerPolicy: raw.power_policy ? {
            enabled: raw.power_policy.enabled === true,
            acPreset: raw.power_policy.ac_preset ?? '',
            batteryPreset: raw.power_policy.battery_preset ?? '',
        } : null,
        // Raw passthrough of simple firmware fields the UI reads directly
        // (capability gating still comes from features).
        raw: {
            boot_sound: intOrNull(raw.boot_sound),
            panel_overdrive: intOrNull(raw.panel_overdrive),
        },
        presets: raw.presets && typeof raw.presets === 'object'
            ? Object.keys(raw.presets) : [],
        telemetry: normalizeTelemetry(raw.telemetry, raw),
        features,
    };
    return model;
}

/** Merge global lighting state with per-device overrides (zones). */
export function normalizeLighting(lighting, devices) {
    const base = pickLighting(lighting);
    const zones = {};
    for (const name of ['keyboard', 'lightbar']) {
        zones[name] = devices && devices[name]
            ? { ...base, ...pickLighting(devices[name]) }
            : base;
    }
    return { base, zones };
}

// Valid Aura values, per z13ctl-plus internal/aura/modes.go.
const LightingModes = ['static', 'breathe', 'cycle', 'rainbow', 'strobe'];
const LightingSpeeds = ['slow', 'normal', 'fast'];

function pickLighting(l) {
    if (!l || typeof l !== 'object')
        return { enabled: false, mode: 'static', color: 'ffffff', color2: 'ffffff', speed: 'normal', brightness: 0 };
    // The daemon rejects unknown/empty mode+speed strings on `apply`, and a
    // fresh daemon state can carry empty fields — fall back to valid values.
    return {
        enabled: l.enabled === true,
        mode: LightingModes.includes(l.mode) ? l.mode : 'static',
        color: hexColor(l.color) ?? 'ffffff',
        color2: hexColor(l.color2) ?? 'ffffff',
        speed: LightingSpeeds.includes(l.speed) ? l.speed : 'normal',
        brightness: clampInt(l.brightness, 0, 3, 0),
    };
}

export function normalizeFanCurve(fc, active, safetyActive) {
    if (!fc || typeof fc !== 'object')
        return { active: false, safetyActive: false, mode: 2, points: [] };
    const points = Array.isArray(fc.points)
        ? fc.points
            .filter(p => p && Number.isFinite(p.temp) && Number.isFinite(p.pwm))
            .map(p => ({
                temp: clampInt(p.temp, 0, 120, 0),
                pwm: clampInt(p.pwm, 0, 255, 0),
            }))
        : [];
    return {
        active,
        safetyActive,
        mode: Number.isFinite(fc.mode) ? fc.mode : 2,
        points,
    };
}

export function normalizeTDP(tdp, active) {
    if (!tdp || typeof tdp !== 'object')
        return { active: false, values: null };
    const v = k => Number.isFinite(tdp[k]) ? tdp[k] : null;
    return {
        active,
        values: {
            pl1SPL: v('pl1_spl'),
            pl2SPPT: v('pl2_sppt'),
            fppt: v('fppt'),
            apuSPPT: v('apu_sppt'),
            platformSPPT: v('platform_sppt'),
        },
    };
}

/**
 * Telemetry with availability flags. Legacy top-level fields
 * (temperature, fan_rpm) are fallbacks when telemetry is absent.
 */
export function normalizeTelemetry(t, raw) {
    const has = !!t && typeof t === 'object';
    const num = (x, avail) => avail && Number.isFinite(x) ? x : null;
    return {
        cpuTemp: has ? num(t.cpu_temp, true) : intOrNull(raw?.temperature),
        gpuTemp: has ? num(t.gpu_temp, true) : null,
        cpuFanRPM: has ? num(t.cpu_fan_rpm, t.fans_available === true)
            : intOrNull(raw?.fan_rpm),
        gpuFanRPM: has ? num(t.gpu_fan_rpm, t.fans_available === true) : null,
        fansAvailable: has ? t.fans_available === true : raw?.fan_rpm > 0,
        cpuUtil: has ? num(t.cpu_util, true) : null,
        gpuUtil: has ? num(t.gpu_util, true) : null,
        npu: has && t.npu_available === true ? {
            util: num(t.npu_util, true),
            powerW: num(t.npu_power_w, true),
            clockMHz: num(t.npu_clock_mhz, true),
        } : null,
        cpuClockMHz: has ? num(t.cpu_clock_mhz, true) : null,
        gpuClockMHz: has ? num(t.gpu_clock_mhz, true) : null,
        apuPowerW: has ? num(t.apu_power_w, t.apu_power_available === true) : null,
        gpuPowerW: has ? num(t.gpu_power_w, true) : null,
        battery: normalizeBattery(raw?.battery_detail),
    };
}

export function normalizeBattery(b) {
    if (!b || typeof b !== 'object')
        return null;
    // Field names per api/types.go BatteryState (capacity_pct, status,
    // health_pct, power_watts as string, threshold_pct, charging, ...).
    const powerW = parseFloat(b.power_watts);
    return {
        percent: intOrNull(b.capacity_pct),
        healthPct: intOrNull(b.health_pct),
        status: typeof b.status === 'string' ? b.status : '',
        charging: b.charging === true,
        thresholdPct: intOrNull(b.threshold_pct),
        powerW: Number.isFinite(powerW) ? powerW : null,
        energyNowWh: numOrNull(b.energy_now_wh),
        energyFullWh: numOrNull(b.energy_full_wh),
        energyDesignWh: numOrNull(b.energy_design_wh),
    };
}

function numOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Command builders: model values → z13ctl-plus request objects.
// Wire format verified against internal/daemon/server.go handlers.
// ---------------------------------------------------------------------------

export function cmdSetProfile(profile) {
    return { cmd: 'profile', set: String(profile) };
}

/** values: {pl1?, pl2?, pl3?} in watts; strings per wire format. */
export function cmdSetTDP(values, force = false) {
    const req = { cmd: 'tdp' };
    if (values.pl1 != null) req.pl1 = String(values.pl1);
    if (values.pl2 != null) req.pl2 = String(values.pl2);
    if (values.pl3 != null) req.pl3 = String(values.pl3);
    if (force) req.force = true;
    return req;
}

export function cmdTDPReset() {
    return { cmd: 'tdp-reset' };
}

/** points: array of {temp, pwm}; serialized as "t:p,t:p,…" (exactly 8). */
export function cmdSetFanCurve(points) {
    return { cmd: 'fancurve', set: points.map(p => `${p.temp}:${p.pwm}`).join(',') };
}

export function cmdFanCurveReset() {
    return { cmd: 'fancurve-reset' };
}

/** lighting: normalized zone; device: 'keyboard' | 'lightbar' | undefined. */
export function cmdApplyLighting(lighting, device) {
    const req = {
        cmd: 'apply',
        mode: lighting.mode,
        color: lighting.color,
        color2: lighting.color2,
        speed: lighting.speed,
        brightness: clampInt(lighting.brightness, 0, 3, 0),
    };
    if (device) req.device = device;
    return req;
}

export function cmdLightingOff(device) {
    const req = { cmd: 'off' };
    if (device) req.device = device;
    return req;
}

/** limit in percent (40–100 per daemon validation). */
export function cmdSetBatteryLimit(limit) {
    return { cmd: 'batterylimit', set: String(limit) };
}

// --- helpers ----------------------------------------------------------------

function clampInt(v, lo, hi, dflt) {
    const n = Number(v);
    if (!Number.isFinite(n))
        return dflt;
    return Math.min(hi, Math.max(lo, Math.round(n)));
}

function intOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : null;
}

// ---------------------------------------------------------------------------
// Response interpretation: raw daemon response → { status, model, error }.
// Pure, so the full error matrix (daemon down, malformed, rejected command,
// ok with/without state) is unit-testable without a socket.
// ---------------------------------------------------------------------------

/**
 * status: 'offline'  — no response object (daemon unreachable)
 *         'error'    — daemon answered with ok=false
 *         'rejected' — response unusable (not an object)
 *         'ok'       — success; model present when a state was included
 */
export function interpretResponse(resp) {
    if (resp == null)
        return { status: 'offline', model: null, error: null };
    if (typeof resp !== 'object' || Array.isArray(resp))
        return { status: 'rejected', model: null, error: 'malformed response' };
    if (resp.ok !== true)
        return { status: 'error', model: null,
            error: typeof resp.error === 'string' && resp.error ? resp.error : 'unknown error' };
    return { status: 'ok', model: normalizeState(resp.state), error: null };
}

function hexColor(s) {
    return typeof s === 'string' && /^[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : null;
}
