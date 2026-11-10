// Regression tests for ng/backend.js — polls, refresh coalescing,
// offline/online transitions, destroy during in-flight request, intent
// results. Uses the production class with injected fake transport + timers.

import test from 'node:test';
import assert from 'node:assert/strict';

import { Z13Backend } from '../ng/backend.js';

// A wire-shaped get-state response (subset per api/types.go).
const okState = {
    ok: true,
    state: {
        profile: 'balanced',
        battery_limit: 80,
        capabilities: { profile: true, fan_curve: true, tdp: true,
            battery: true, battery_limit: true, boot_sound: false,
            panel_overdrive: false, display: true, camera: true },
        device_presence: { keyboard: true, lightbar: false },
        power_source: 'ac',
        telemetry: { cpu_temp: 55, fans_available: true, cpu_fan_rpm: 1800 },
    },
};

/** Minimal deterministic fake timer pool. */
function fakeTimers() {
    const timers = new Map();
    let next = 1;
    return {
        addSeconds(fn, s) {
            const id = next++;
            timers.set(id, { fn, s });
            return id;
        },
        remove(id) {
            timers.delete(id);
        },
        fire(id) {
            const t = timers.get(id);
            assert.ok(t, `timer ${id} not scheduled`);
            timers.delete(id);
            t.fn();
        },
        entries() {
            return [...timers.entries()];
        },
    };
}

/** Scriptable fake transport. */
function fakeTransport(script = {}) {
    const t = {
        requestCalls: [],
        subscribers: [],
        async request(req) {
            t.requestCalls.push(req);
            const h = t.requestHandler;
            return h ? h(req) : okState;
        },
        subscribe(handlers) {
            t.subscribers.push(handlers);
            let cancelled = false;
            // Simulate ack asynchronously like the real socket.
            queueMicrotask(() => { if (!cancelled) handlers.onUp?.(); });
            return () => {
                cancelled = true;
                handlers.onDown?.('cancelled');
            };
        },
        requestHandler: script.requestHandler ?? null,
        emit(event) {
            for (const h of t.subscribers) h.onEvent(event);
        },
        drop() {
            for (const h of t.subscribers) h.onDown?.('eof');
        },
    };
    return t;
}

const settle = () => new Promise(r => setTimeout(r, 0));
const settleN = n => new Promise(r => setTimeout(r, n));

test('backend: first refresh pushes model and online state', async () => {
    const t = fakeTransport();
    const models = [];
    const b = new Z13Backend({ onModel: m => models.push(m) },
        { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);
    // The initial fetch plus the subscription-ack refresh may both push;
    // both must carry the same online model.
    assert.ok(models.length >= 1 && models.length <= 2);
    for (const m of models) {
        assert.equal(m.profile, 'balanced');
    }
    assert.equal(b.isOnline, true);
    b.destroy();
});

test('backend: start offline (daemon down) → model null; later daemon start works', async () => {
    const t = fakeTransport({ requestHandler: () => null });
    const models = [];
    const errors = [];
    const b = new Z13Backend({
        onModel: m => models.push(m),
        onError: e => errors.push(e),
    }, { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);
    assert.ok(models.length >= 1);
    assert.equal(models.every(m => m === null), true, 'only offline pushes while daemon down');
    assert.equal(b.isOnline, false);

    // daemon comes up later: poll fires → online
    t.requestHandler = () => okState;
    b._schedulePoll(); // re-arm with closed rate (5 s fake) …
    // fire whatever poll timer exists
    const timers = b._timers;
    const id = timers.entries()[0][0];
    timers.fire(id);
    await settleN(5);
    assert.equal(b.isOnline, true);
    assert.equal(models.at(-1)?.profile, 'balanced');
    b.destroy();
});

test('backend: connection drop → offline push; reconnect onUp → fresh state', async () => {
    const t = fakeTransport();
    const models = [];
    const b = new Z13Backend({ onModel: m => models.push(m) },
        { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);
    assert.equal(b.isOnline, true);

    t.drop(); // daemon goes away
    assert.equal(models.at(-1), null);
    assert.equal(b.isOnline, false);

    // While the daemon is really down, get-state must also fail (offline
    // verdicts come from the transport, not from the dropped event stream).
    t.requestHandler = () => null;
    t.emit('state-changed'); // stale event while down
    await settleN(5);
    assert.equal(b.isOnline, false);

    t.requestHandler = () => okState;
    t.subscribers[0].onUp(); // reconnect path
    await settleN(5);
    assert.equal(b.isOnline, true);
    assert.equal(models.at(-1)?.profile, 'balanced');
    b.destroy();
});

test('backend: state-changed event triggers refresh', async () => {
    const t = fakeTransport();
    const b = new Z13Backend({}, { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);
    const before = t.requestCalls.length;
    t.emit('state-changed');
    await settleN(5);
    assert.equal(t.requestCalls.length, before + 1);
    b.destroy();
});

test('backend: refresh coalescing — no overlap, follow-up not lost', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    const t = fakeTransport();
    let n = 0;
    t.requestHandler = async () => {
        n++;
        if (n === 1) {
            await gate; // first call hangs until released
        }
        return okState;
    };
    const b = new Z13Backend({}, { transport: t, timers: fakeTimers() });
    b.start();           // refresh #1 (in flight, hanging)
    await settle();
    b.refresh();         // arrives during #1 → queued
    b.refresh();         // also queued (still exactly one follow-up)
    b.refresh();
    await settle();
    assert.equal(t.requestCalls.length, 1, 'no overlapping requests');
    release();
    await settleN(5);
    assert.equal(t.requestCalls.length, 2, 'exactly one follow-up refresh');
    b.destroy();
});

test('backend: telemetry polling at open/closed rates', async () => {
    const t = fakeTransport();
    const timers = fakeTimers();
    const b = new Z13Backend({}, { transport: t, timers });
    b.start();
    await settleN(5);
    const afterStart = t.requestCalls.length;

    const closed = timers.entries().find(([, v]) => v.s === 5);
    assert.ok(closed, 'closed-rate poll scheduled (5 s)');
    timers.fire(closed[0]);
    await settleN(5);
    assert.equal(t.requestCalls.length, afterStart + 1);

    b.setMenuOpen(true);
    const open = timers.entries().find(([, v]) => v.s === 2);
    assert.ok(open, 'open-rate poll scheduled (2 s)');
    b.destroy();
});

test('backend: destroy during in-flight request is silent and stops callbacks', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    const t = fakeTransport();
    t.requestHandler = async () => { await gate; return okState; };
    const models = [];
    const timers = fakeTimers();
    const b = new Z13Backend({ onModel: m => models.push(m) },
        { transport: t, timers });
    b.start();
    await settle();
    b.destroy(); // while get-state is hanging
    release();
    await settleN(5);
    assert.deepEqual(models, [], 'no model push after destroy');
    // all timers released
    assert.deepEqual(timers.entries(), []);
    assert.equal(t.subscribers.length, 1); // cancel() called, not undefined
});

test('backend: sendIntent maps through intents and reports results', async () => {
    const t = fakeTransport();
    const b = new Z13Backend({}, { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);

    t.requestHandler = req => req.cmd === 'profile' ? { ok: true } : okState;
    assert.equal(await b.sendIntent('SetProfile', ['performance']), 'ok');
    assert.deepEqual(t.requestCalls.at(-2), { cmd: 'profile', set: 'performance' });
    assert.equal(t.requestCalls.at(-1).cmd, 'get-state', 'refresh after action');

    t.requestHandler = req => req.cmd === 'profile'
        ? { ok: false, error: 'profile must be quiet, balanced, or performance' }
        : okState;
    assert.equal(await b.sendIntent('SetProfile', ['turbo']),
        'error:profile must be quiet, balanced, or performance');

    t.requestHandler = () => null;
    assert.equal(await b.sendIntent('SetBatteryLimit', [80]), 'offline');

    assert.equal(await b.sendIntent('SetGpu', ['high']), 'unsupported');
    b.destroy();
});

test('backend: sendIntent surfaces thrown transport errors as error:<msg>', async () => {
    const t = fakeTransport();
    t.requestHandler = async () => { throw new Error('EOF before a complete response line'); };
    const errors = [];
    const b = new Z13Backend({ onError: e => errors.push(e) },
        { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);
    const r = await b.sendIntent('SetProfile', ['quiet']);
    assert.match(r, /^error:/);
    assert.ok(errors.length >= 1, 'error surfaced to UI handler');
    b.destroy();
});

test('backend: daemon error response keeps online but reports error', async () => {
    const t = fakeTransport();
    t.requestHandler = () => ({ ok: false, error: 'not supported on this machine: no fan_curve' });
    const errors = [];
    const b = new Z13Backend({ onError: e => errors.push(e) },
        { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);
    assert.equal(b.isOnline, true, 'daemon answered → online');
    assert.ok(errors.some(e => e.includes('fan_curve')));
    b.destroy();
});

test('backend: gui-toggle debounced 250 ms', async () => {
    const t = fakeTransport();
    const events = [];
    const b = new Z13Backend({ onEvent: e => events.push(e) },
        { transport: t, timers: fakeTimers() });
    b.start();
    await settleN(5);
    t.emit('gui-toggle');
    t.emit('gui-toggle'); // duplicate within 250 ms
    assert.equal(events.filter(e => e === 'gui-toggle').length, 1);
    b.destroy();
});
