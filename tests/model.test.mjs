// Unit tests for ng/model.js — run with: node --test tests/
// Shapes verified against z13ctl-plus api/types.go + internal/daemon/server.go.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    normalizeState, normalizeTelemetry, normalizeFanCurve, normalizeTDP,
    normalizeLighting, normalizeBattery, interpretResponse,
    cmdSetProfile, cmdSetTDP, cmdTDPReset, cmdSetFanCurve, cmdFanCurveReset,
    cmdApplyLighting, cmdLightingOff, cmdSetBatteryLimit,
} from '../ng/model.js';

// A realistic get-state body matching api/types.go State JSON.
const fullState = {
    schema_version: 2,
    lighting: {
        enabled: true, mode: 'breathe', color: 'FF0030', color2: '0000ff',
        speed: 'fast', brightness: 2,
    },
    devices: {
        keyboard: { enabled: false, mode: 'static', color: '00ff00', color2: '00ff00', speed: 'slow', brightness: 1 },
    },
    device_presence: { keyboard: true, lightbar: false },
    profile: 'balanced',
    battery_limit: 80,
    boot_sound: 1,
    panel_overdrive: 0,
    camera_off: false,
    fan_curve: {
        mode: 1,
        points: Array.from({ length: 8 }, (_, i) => ({ temp: 30 + i * 10, pwm: i * 30 })),
    },
    tdp: { pl1_spl: 45, pl2_sppt: 65, fppt: 70, apu_sppt: 55, platform_sppt: 90 },
    undervolt: { cpu_co: -15, active: true },
    fan_curve_active: true,
    tdp_active: true,
    undervolt_active: true,
    fan_safety_active: false,
    power_source: 'ac',
    undervolt_available: true,
    cpu_power: { min_frequency_khz: 1400000, min_limit_khz: 400000, max_limit_khz: 5100000, epp: 'balance_performance', epp_choices: ['performance', 'balance_performance'], boost: true },
    battery_detail: { capacity_pct: 77, health_pct: 98, status: 'Charging', power_watts: '12.3', threshold_pct: 80, charging: true, energy_now_wh: 40.5, energy_full_wh: 52.6, energy_design_wh: 56.0 },
    capabilities: { profile: true, fan_curve: true, tdp: true, battery: true, battery_limit: true, boot_sound: true, panel_overdrive: false, display: true, camera: true },
    telemetry: {
        cpu_temp: 62, gpu_temp: 55, cpu_fan_rpm: 2100, gpu_fan_rpm: 1900,
        fans_available: true, cpu_util: 33, gpu_util: 12,
        npu_available: false,
        cpu_clock_mhz: 3800, gpu_clock_mhz: 900,
        apu_power_available: true, apu_power_w: 28.4, gpu_power_w: 6.1,
    },
    temperature: 62, fan_rpm: 2100,
};

test('normalizeState: null/garbage input never throws', () => {
    assert.equal(normalizeState(null), null);
    assert.equal(normalizeState(undefined), null);
    assert.equal(normalizeState('nope'), null);
    // An empty object is still an object: yields a defensive default model,
    // not null (null is reserved for "nothing usable arrived").
    const empty = normalizeState({});
    assert.ok(empty);
    assert.equal(empty.profile, null);
    assert.equal(empty.batteryLimit, null);
    assert.equal(empty.features.profile, true); // assume-everything default
});

test('normalizeState: full state round-trips core fields', () => {
    const m = normalizeState(fullState);
    assert.ok(m);
    assert.equal(m.profile, 'balanced');
    assert.equal(m.batteryLimit, 80);
    assert.equal(m.powerSource, 'ac');
    assert.equal(m.fanCurve.active, true);
    assert.equal(m.fanCurve.points.length, 8);
    assert.deepEqual(m.fanCurve.points[0], { temp: 30, pwm: 0 });
    assert.equal(m.tdp.active, true);
    assert.equal(m.tdp.values.pl1SPL, 45);
    assert.equal(m.tdp.values.platformSPPT, 90);
    assert.equal(m.undervolt.cpuCO, -15);
    assert.equal(m.cpuPower.epp, 'balance_performance');
    assert.deepEqual(m.cpuPower.eppChoices, ['performance', 'balance_performance']);
});

test('normalizeState: capability gating (features map)', () => {
    const m = normalizeState(fullState);
    assert.equal(m.features.profile, true);
    assert.equal(m.features.panelOverdrive, false); // explicitly off in capabilities
    assert.equal(m.features.lightingKeyboard, true);
    assert.equal(m.features.lightingLightbar, false); // not present
    assert.equal(m.features.undervolt, true);
});

test('normalizeState: nil capabilities means assume-everything (older daemons)', () => {
    const raw = { ...fullState, capabilities: undefined };
    const m = normalizeState(raw);
    assert.equal(m.features.profile, true);
    assert.equal(m.features.panelOverdrive, true); // assumed
    assert.equal(m.features.tdp, true);
});

test('normalizeState: missing cpu_power/undervolt disables features', () => {
    const raw = { ...fullState, cpu_power: undefined, undervolt_available: false };
    const m = normalizeState(raw);
    assert.equal(m.features.cpuPower, false);
    assert.equal(m.features.undervolt, false);
    assert.equal(m.cpuPower, null);
});

test('normalizeLighting: per-device override merges over base', () => {
    const { base, zones } = normalizeLighting(fullState.lighting, fullState.devices);
    assert.equal(base.mode, 'breathe');
    assert.equal(base.color, 'ff0030'); // normalized to lowercase
    assert.equal(zones.keyboard.enabled, false); // override wins
    assert.equal(zones.keyboard.mode, 'static');
    assert.equal(zones.lightbar.mode, 'breathe'); // falls back to base
});

test('normalizeLighting: garbage lighting yields safe defaults', () => {
    const { base } = normalizeLighting(null, {});
    assert.equal(base.enabled, false);
    assert.equal(base.mode, 'static');
    assert.equal(base.color, 'ffffff');
});

test('normalizeFanCurve: invalid points dropped, temps/pwm clamped', () => {
    const fc = normalizeFanCurve(
        { mode: 1, points: [{ temp: 200, pwm: 30 }, { temp: 'x', pwm: 1 }, { temp: 40, pwm: 999 }, null ] },
        true, false);
    assert.deepEqual(fc.points, [{ temp: 120, pwm: 30 }, { temp: 40, pwm: 255 }]);
});

test('normalizeTDP: missing object → inactive', () => {
    const t = normalizeTDP(undefined, false);
    assert.equal(t.active, false);
    assert.equal(t.values, null);
});

test('normalizeTelemetry: availability flags respected', () => {
    const t = normalizeTelemetry(fullState.telemetry, fullState);
    assert.equal(t.cpuTemp, 62);
    assert.equal(t.cpuFanRPM, 2100);
    assert.equal(t.fansAvailable, true);
    assert.equal(t.apuPowerW, 28.4);
    assert.equal(t.npu, null); // npu_available false
    assert.equal(t.battery.percent, 77);
    assert.equal(t.battery.powerW, 12.3);
});

test('normalizeTelemetry: legacy fallback when telemetry absent', () => {
    const t = normalizeTelemetry(undefined, { temperature: 58, fan_rpm: 0 });
    assert.equal(t.cpuTemp, 58);
    assert.equal(t.cpuFanRPM, 0); // legacy field carries the raw 0 …
    assert.equal(t.fansAvailable, false); // … and the flag says "sensor not confirmed"
});

test('normalizeTelemetry: null telemetry object, zero fan = not available', () => {
    const t = normalizeTelemetry({ cpu_temp: 50, cpu_fan_rpm: 0, fans_available: false }, {});
    assert.equal(t.cpuTemp, 50);
    assert.equal(t.cpuFanRPM, null); // zero fan without flag stays null
});

test('normalizeBattery: field names per BatteryState wire format', () => {
    const b = normalizeBattery(fullState.battery_detail);
    assert.equal(b.percent, 77);
    assert.equal(b.healthPct, 98);
    assert.equal(b.status, 'Charging');
    assert.equal(b.charging, true);
    assert.equal(b.thresholdPct, 80);
    assert.equal(b.powerW, 12.3);
    assert.equal(b.energyDesignWh, 56.0);
    assert.equal(normalizeBattery(undefined), null);
});

// --- command builders -------------------------------------------------------

test('cmdSetProfile', () => {
    assert.deepEqual(cmdSetProfile('performance'), { cmd: 'profile', set: 'performance' });
});

test('cmdSetTDP: watt values serialized as strings, force optional', () => {
    assert.deepEqual(cmdSetTDP({ pl1: 45, pl2: 65, pl3: 70 }),
        { cmd: 'tdp', pl1: '45', pl2: '65', pl3: '70' });
    assert.deepEqual(cmdSetTDP({ pl1: 45 }, true), { cmd: 'tdp', pl1: '45', force: true });
    const partial = cmdSetTDP({ pl2: 65 });
    assert.ok(!('pl1' in partial) && !('pl3' in partial));
    assert.deepEqual(cmdTDPReset(), { cmd: 'tdp-reset' });
});

test('cmdSetFanCurve: exactly 8 serialized points', () => {
    const points = Array.from({ length: 8 }, (_, i) => ({ temp: 30 + i * 10, pwm: i * 30 }));
    const req = cmdSetFanCurve(points);
    assert.equal(req.cmd, 'fancurve');
    assert.equal(req.set.split(',').length, 8);
    assert.equal(req.set.split(',')[0], '30:0');
    assert.deepEqual(cmdFanCurveReset(), { cmd: 'fancurve-reset' });
});

test('cmdApplyLighting: full zone with device, off variant', () => {
    const req = cmdApplyLighting(
        { mode: 'cycle', color: '00ffff', color2: 'ffffff', speed: 'slow', brightness: 3 },
        'lightbar');
    assert.deepEqual(req, {
        cmd: 'apply', mode: 'cycle', color: '00ffff', color2: 'ffffff',
        speed: 'slow', brightness: 3, device: 'lightbar',
    });
    // Out-of-range brightness is clamped before hitting the daemon (0–3).
    const clamped = cmdApplyLighting({ mode: 'static', color: 'ff0000', color2: 'ff0000', speed: 'normal', brightness: 9 });
    assert.equal(clamped.brightness, 3);
    assert.deepEqual(cmdLightingOff('keyboard'), { cmd: 'off', device: 'keyboard' });
    assert.deepEqual(cmdLightingOff(), { cmd: 'off' });
});

test('cmdSetBatteryLimit: percent as string', () => {
    assert.deepEqual(cmdSetBatteryLimit(80), { cmd: 'batterylimit', set: '80' });
});

// --- interpretResponse: full error matrix ----------------------------------

test('interpretResponse: daemon down → offline', () => {
    const r = interpretResponse(null);
    assert.deepEqual(r, { status: 'offline', model: null, error: null });
});

test('interpretResponse: malformed non-object responses → rejected', () => {
    assert.equal(interpretResponse('ok').status, 'rejected');
    assert.equal(interpretResponse(42).status, 'rejected');
    assert.equal(interpretResponse([1, 2]).status, 'rejected');
});

test('interpretResponse: daemon error with and without message', () => {
    const r = interpretResponse({ ok: false, error: 'PL1 90W exceeds safe sustained max' });
    assert.equal(r.status, 'error');
    assert.equal(r.error, 'PL1 90W exceeds safe sustained max');
    const bare = interpretResponse({ ok: false });
    assert.equal(bare.status, 'error');
    assert.equal(bare.error, 'unknown error');
    // ok:false with a non-string error must not leak objects to the UI.
    assert.equal(interpretResponse({ ok: false, error: 7 }).error, 'unknown error');
});

test('interpretResponse: ok with state yields normalized model', () => {
    const r = interpretResponse({ ok: true, state: fullState });
    assert.equal(r.status, 'ok');
    assert.equal(r.model.profile, 'balanced');
});

test('interpretResponse: ok without state yields model null, still ok', () => {
    const r = interpretResponse({ ok: true });
    assert.equal(r.status, 'ok');
    assert.equal(r.model, null);
});

test('interpretResponse: ok with garbage state degrades, never throws', () => {
    const r = interpretResponse({ ok: true, state: 'nonsense' });
    assert.equal(r.status, 'ok');
    assert.equal(r.model, null);
});

test('normalizeState: powerPolicy + raw firmware fields', () => {
    const m = normalizeState({ ...fullState,
        power_policy: { enabled: true, ac_preset: 'ac-max', battery_preset: 'batt-quiet' },
        boot_sound: 1, panel_overdrive: 0 });
    assert.deepEqual(m.powerPolicy,
        { enabled: true, acPreset: 'ac-max', batteryPreset: 'batt-quiet' });
    assert.equal(m.raw.boot_sound, 1);
    assert.equal(m.raw.panel_overdrive, 0);
    assert.equal(normalizeState({}).powerPolicy, null);
    assert.equal(normalizeState({}).raw.boot_sound, null);
});

test('normalizeLighting: empty/garbage mode+speed fall back to daemon-valid values', () => {
    const { base } = normalizeLighting(
        { enabled: true, mode: '', color: '', color2: '', speed: '', brightness: 1 }, {});
    assert.equal(base.mode, 'static');
    assert.equal(base.speed, 'normal');
    assert.equal(base.color, 'ffffff');
    // unknown strings also degrade instead of reaching the daemon
    const { base: bad } = normalizeLighting({ mode: 'disco', speed: 'warp' }, {});
    assert.equal(bad.mode, 'static');
    assert.equal(bad.speed, 'normal');
});
