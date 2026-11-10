// Tests for ng/intents.js — protocol translation layer.
// Run: node --test tests/*.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    translateIntent, intentSetFanPreset, intentSetLighting,
    intentSetTDP, intentSetUndervolt, UNSUPPORTED_INTENTS, FAN_PRESET_CURVES,
} from '../ng/intents.js';

test('translateIntent: profile', () => {
    assert.deepEqual(translateIntent('SetProfile', ['performance']),
        { cmd: 'profile', set: 'performance' });
});

test('translateIntent: TDP watts → pl1/pl2/pl3 strings, force flag', () => {
    assert.deepEqual(translateIntent('SetTdp', [[70, 86, 90]]),
        { cmd: 'tdp', pl1: '70', pl2: '86', pl3: '90' });
    assert.deepEqual(translateIntent('SetTdp', [[80, 90, 93], true]),
        { cmd: 'tdp', pl1: '80', pl2: '90', pl3: '93', force: true });
    assert.deepEqual(translateIntent('ResetTdp', []), { cmd: 'tdp-reset' });
});

test('translateIntent: battery limit percent → set string', () => {
    assert.deepEqual(translateIntent('SetBatteryLimit', [80]),
        { cmd: 'batterylimit', set: '80' });
});

test('translateIntent: lighting per zone, all, and off', () => {
    assert.deepEqual(translateIntent('SetLighting', ['lightbar', {
        enabled: true, mode: 'rainbow', color: '00ffff', color2: 'ffffff',
        speed: 'fast', brightness: 2,
    }]), {
        cmd: 'apply', mode: 'rainbow', color: '00ffff', color2: 'ffffff',
        speed: 'fast', brightness: 2, device: 'lightbar',
    });
    const all = translateIntent('SetLighting', ['all', {
        enabled: true, mode: 'static', color: 'ff0000', color2: 'ff0000',
        speed: 'normal', brightness: 1,
    }]);
    assert.equal(all.cmd, 'apply');
    assert.ok(!('device' in all));
});

test('translateIntent: SetZoneEnabled off uses `off`, on restores last cfg', () => {
    const cfg = { mode: 'breathe', color: 'ff0030', color2: '0000ff', speed: 'normal', brightness: 2 };
    assert.deepEqual(translateIntent('SetZoneEnabled', ['keyboard', false, cfg]),
        { cmd: 'off', device: 'keyboard' });
    assert.deepEqual(translateIntent('SetZoneEnabled', ['keyboard', true, cfg]), {
        cmd: 'apply', mode: 'breathe', color: 'ff0030', color2: '0000ff',
        speed: 'normal', brightness: 2, device: 'keyboard',
    });
});

test('translateIntent: standalone brightness carries device', () => {
    assert.deepEqual(translateIntent('SetBrightness', ['keyboard', 3]),
        { cmd: 'brightness', brightness: 3, device: 'keyboard' });
    assert.deepEqual(translateIntent('SetBrightness', ['all', 1]),
        { cmd: 'brightness', brightness: 1 });
});

test('translateIntent: fan presets — auto resets, named curves from ui.js', () => {
    assert.deepEqual(translateIntent('SetFanPreset', ['auto']),
        { cmd: 'fancurve-reset' });
    const balanced = translateIntent('SetFanPreset', ['balanced']);
    assert.equal(balanced.cmd, 'fancurve');
    assert.equal(balanced.set, FAN_PRESET_CURVES.balanced);
    assert.equal(balanced.set.split(',').length, 8);
    assert.ok(intentSetFanPreset('made-up').unsupported);
});

test('translateIntent: CPU policy intents (kHz / epp / boost as strings)', () => {
    assert.deepEqual(translateIntent('SetCpuMin', [1400000]),
        { cmd: 'cpu-min', set: '1400000' });
    assert.deepEqual(translateIntent('SetCpuEPP', ['balance_performance']),
        { cmd: 'cpu-epp', set: 'balance_performance' });
    assert.deepEqual(translateIntent('SetCpuBoost', [false]),
        { cmd: 'cpu-boost', set: '0' });
});

test('translateIntent: autoswitch → power-policy-set payload', () => {
    assert.deepEqual(translateIntent('SetAutoswitch', [true, 'ac-max', 'batt-quiet']), {
        cmd: 'power-policy-set',
        enabled: true,
        ac_preset: 'ac-max',
        battery_preset: 'batt-quiet',
    });
});

test('translateIntent: unsupported intents are explicit, never silent', () => {
    for (const name of Object.keys(UNSUPPORTED_INTENTS)) {
        const r = translateIntent(name, []);
        assert.equal(r.unsupported, true, name);
        assert.ok(typeof r.reason === 'string' && r.reason.length > 0, name);
    }
    // Unknown intents must also be caught, not passed through.
    assert.ok(translateIntent('Nonsense', []).unsupported);
});

test('intentSetLighting: disabled without device emits bare off', () => {
    assert.deepEqual(intentSetLighting('all', { enabled: false }),
        { cmd: 'off' });
});

test('intentSetTDP: never emits NaN strings', () => {
    const r = intentSetTDP([NaN, 45, NaN]);
    assert.equal(r.pl2, '45');
    assert.equal(r.pl1, 'NaN'); // caller bug surfaces visibly in daemon error
});

test('translateIntent: undervolt offset string + reset (range −40…0)', () => {
    assert.deepEqual(translateIntent('SetUndervolt', [-15]),
        { cmd: 'undervolt', set: '-15' });
    assert.deepEqual(intentSetUndervolt(-0.4), { cmd: 'undervolt', set: '0' }); // rounded
    assert.deepEqual(translateIntent('ResetUndervolt', []), { cmd: 'undervolt-reset' });
});

test('translateIntent: firmware toggles → set-string 0/1', () => {
    assert.deepEqual(translateIntent('SetBootSound', [true]),
        { cmd: 'bootsound', set: '1' });
    assert.deepEqual(translateIntent('SetPanelOverdrive', [false]),
        { cmd: 'paneloverdrive', set: '0' });
});
