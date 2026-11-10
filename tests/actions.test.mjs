// UI-action → intent → z13ctl-plus request matrix.
//
// Every action the ported menu (ng/indicator.js) offers must translate into
// the exact wire request the daemon dispatches (internal/daemon/server.go).
// This pins the whole chain without touching hardware.

import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import { translateIntent } from '../ng/intents.js';

// [section, UI gesture, intent name, args as indicator.js passes them,
//  expected daemon request]
const MATRIX = [
    // --- Profile
    ['profile', 'pick "performance"', 'SetProfile', ['performance'],
        { cmd: 'profile', set: 'performance' }],
    // --- Power limits
    ['power', 'preset "Balanced"', 'SetTdp', [[55, 70, 80], false],
        { cmd: 'tdp', pl1: '55', pl2: '70', pl3: '80' }],
    ['power', 'preset above safe ceiling (force)', 'SetTdp', [[80, 90, 93], true],
        { cmd: 'tdp', pl1: '80', pl2: '90', pl3: '93', force: true }],
    ['power', 'sliders settle (rounding by SliderItem)', 'SetTdp', [[60, 70, 80], false],
        { cmd: 'tdp', pl1: '60', pl2: '70', pl3: '80' }],
    ['power', 'Firmware preset', 'ResetTdp', [], { cmd: 'tdp-reset' }],
    // --- CPU
    ['cpu', 'EPP pick', 'SetCpuEPP', ['balance_performance'],
        { cmd: 'cpu-epp', set: 'balance_performance' }],
    ['cpu', 'boost off', 'SetCpuBoost', [false], { cmd: 'cpu-boost', set: '0' }],
    ['cpu', 'min clock slider (kHz)', 'SetCpuMin', [1400000],
        { cmd: 'cpu-min', set: '1400000' }],
    ['cpu', 'leave to firmware', 'SetCpuMin', [0], { cmd: 'cpu-min', set: '0' }],
    // --- Undervolt
    ['undervolt', 'offset slider', 'SetUndervolt', [-15], { cmd: 'undervolt', set: '-15' }],
    ['undervolt', 'reset to stock', 'ResetUndervolt', [], { cmd: 'undervolt-reset' }],
    // --- Fans
    ['fans', 'preset turbo', 'SetFanPreset', ['turbo'],
        { cmd: 'fancurve', set: '30:76,45:128,55:178,65:216,75:242,80:255,85:255,90:255' }],
    ['fans', 'preset firmware', 'SetFanPreset', ['auto'], { cmd: 'fancurve-reset' }],
    // --- Lighting
    ['lighting', 'mode chips', 'SetLighting', ['all',
        { enabled: true, mode: 'rainbow', color: '00ffff', color2: 'ffffff', speed: 'fast', brightness: 2 }],
        { cmd: 'apply', mode: 'rainbow', color: '00ffff', color2: 'ffffff',
            speed: 'fast', brightness: 2 }],
    ['lighting', 'zone toggle off (with last cfg)', 'SetZoneEnabled',
        ['keyboard', false, { mode: 'static', color: 'ffffff', color2: 'ffffff', speed: 'normal', brightness: 1 }],
        { cmd: 'off', device: 'keyboard' }],
    ['lighting', 'zone toggle on', 'SetZoneEnabled',
        ['lightbar', true, { mode: 'breathe', color: 'ff0030', color2: '0000ff', speed: 'normal', brightness: 2 }],
        { cmd: 'apply', mode: 'breathe', color: 'ff0030', color2: '0000ff',
            speed: 'normal', brightness: 2, device: 'lightbar' }],
    ['lighting', 'brightness slider', 'SetBrightness', ['all', 3],
        { cmd: 'brightness', brightness: 3 }],
    // --- Battery
    ['battery', 'preset 80 %', 'SetBatteryLimit', [80], { cmd: 'batterylimit', set: '80' }],
    // --- Auto-switch
    ['autoswitch', 'enable with presets', 'SetAutoswitch', [true, 'ac-max', 'batt-quiet'],
        { cmd: 'power-policy-set', enabled: true, ac_preset: 'ac-max', battery_preset: 'batt-quiet' }],
    // --- System firmware toggles
    ['system', 'boot sound on', 'SetBootSound', [true], { cmd: 'bootsound', set: '1' }],
    ['system', 'panel overdrive off', 'SetPanelOverdrive', [false],
        { cmd: 'paneloverdrive', set: '0' }],
];

test(`UI action → intent → request matrix (${MATRIX.length} actions)`, () => {
    for (const [section, gesture, intent, args, expected] of MATRIX) {
        const req = translateIntent(intent, args);
        assert.deepEqual(req, expected,
            `${section}: ${gesture} — ${intent}(${JSON.stringify(args)})`);
    }
});

test('matrix covers every intent the indicator can emit', () => {
    // Intents actually referenced in ng/indicator.js source.
    const src = readFileSync(new URL('../ng/indicator.js', import.meta.url), 'utf8');
    const used = [...src.matchAll(/_sendIntent\('([A-Za-z]+)'/g)].map(m => m[1]);
    assert.ok(used.length > 0, 'indicator emits intents');
    const covered = new Set(MATRIX.map(([, , intent]) => intent));
    for (const name of used)
        assert.ok(covered.has(name), `indicator intent "${name}" missing from test matrix`);
});

test('intents with no backend are not emitted by the indicator', () => {
    const src = readFileSync(new URL('../ng/indicator.js', import.meta.url), 'utf8');
    for (const banned of ['SetGpu', 'SetAlerts', 'SetFlickerFix', 'SetPowerSaving',
        'SetTouchpadWithMouse', 'SetLightingAuto', 'SetTablet']) {
        assert.ok(!src.includes(`'${banned}'`),
            `unsupported intent ${banned} must not appear in the ported UI`);
    }
});
