// ng/backend.js — the single seam between the ported UI and z13ctl-plus.
//
// Responsibilities:
//  - own the transport lifecycle (request/subscribe from socket.js),
//  - normalize every raw state into the UI model (model.js),
//  - dispatch translated intents (intents.js),
//  - poll telemetry at an adaptive rate (the daemon pushes `state-changed`
//    only when *settings* change — live telemetry is only in get-state),
//  - coalesce refreshes so requests never overlap, without losing a
//    follow-up refresh that arrives while one is in flight,
//  - expose destroy() that releases everything (connection, timers,
//    callbacks, in-flight requests).
//
// The UI never sees wire formats: it gets model objects and intent names.
//
// For unit tests the transport and timer functions are injectable; the
// defaults are the GJS implementations (plain node tests inject fakes).

import { interpretResponse } from './model.js';
import { translateIntent } from './intents.js';

const DEFAULTS = {
    // upstream z13-control polls telemetry at these rates; keep them.
    POLL_OPEN_S: 2,    // menu open
    POLL_CLOSED_S: 5,  // menu closed
    RECONNECT_HINT_S: 1, // extra refresh nudge after connection comes up
};

async function defaultDeps() {
    // Lazy dynamic imports keep plain-node unit tests free of gi:// modules
    // when deps are injected (GJS supports dynamic ESM imports).
    const [{ request, subscribe }, GLib] = await Promise.all([
        import('./socket.js'),
        import('gi://GLib').then(m => m.default),
    ]);
    return {
        transport: {
            request,
            subscribe: handlers => subscribe(handlers),
        },
        timers: {
            addSeconds: (fn, s) => GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
                s, () => fn() ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE),
            remove: id => GLib.source_remove(id),
        },
    };
}

export class Z13Backend {
    /**
     * @param {object}   handlers
     * @param {function} handlers.onModel       - normalized model or null (offline)
     * @param {function} [handlers.onEvent]     - daemon/UI events ('gui-toggle', …)
     * @param {function} [handlers.onError]     - user-visible error text
     * @param {object}   [deps]                 - injected for tests
     * @param {object}   [deps.transport]       - { request, subscribe }
     * @param {object}   [deps.timers]          - { addSeconds(fn,s)->id, remove(id) }
     */
    constructor({ onModel, onEvent, onError } = {}, deps = {}) {
        this._onModel = onModel ?? (() => {});
        this._onEvent = onEvent ?? (() => {});
        this._onError = onError ?? (() => {});
        this._transport = deps.transport ?? null; // lazily defaulted in start()
        this._timers = deps.timers ?? null;
        this._opts = { ...DEFAULTS, ...(deps.opts ?? {}) };

        this._destroyed = false;
        this._subCancel = null;
        this._pollTimer = 0;
        this._inFlight = false;
        this._refreshQueued = false;
        this._online = false;
        this._menuOpen = false;
        this._lastToggleAt = 0;
    }

    get isOnline() {
        return this._online;
    }

    _t() {
        return this._timers;
    }

    /** Connect subscription, fetch first state, start telemetry polling. */
    start() {
        if (this._destroyed)
            return;
        if (!this._transport || !this._timers) {
            defaultDeps().then(deps => {
                if (this._destroyed)
                    return;
                if (!this._transport) this._transport = deps.transport;
                if (!this._timers) this._timers = deps.timers;
                this._wireSubscription();
                this.refresh();
                this._schedulePoll();
            });
            return;
        }
        this._wireSubscription();
        this.refresh();
        this._schedulePoll();
    }

    _wireSubscription() {
        this._subCancel = this._transport.subscribe({
            onEvent: event => this._handleEvent(event),
            onUp: () => {
                // (Re)connection established: fetch a fresh state immediately
                // (covers daemon restarts and late service starts).
                this.refresh();
            },
            onDown: () => {
                if (this._destroyed)
                    return;
                this._setOnline(false);
            },
        });
    }

    /** Menu open/closed → telemetry poll rate. */
    setMenuOpen(open) {
        this._menuOpen = !!open;
        this._schedulePoll();
    }

    /** Release every connection, timer and callback. Safe to call twice. */
    destroy() {
        this._destroyed = true;
        // Detach handlers first: cancelling the subscription synchronously
        // invokes onDown, which must not reach a destroyed UI anymore.
        this._onModel = () => {};
        this._onEvent = () => {};
        this._onError = () => {};
        this._subCancel?.();
        this._subCancel = null;
        if (this._pollTimer) {
            this._t().remove(this._pollTimer);
            this._pollTimer = 0;
        }
    }

    _schedulePoll() {
        if (this._destroyed)
            return;
        if (this._pollTimer) {
            this._t().remove(this._pollTimer);
            this._pollTimer = 0;
        }
        const seconds = this._menuOpen ? this._opts.POLL_OPEN_S : this._opts.POLL_CLOSED_S;
        this._pollTimer = this._t().addSeconds(() => {
            this._pollTimer = 0;
            if (this._destroyed)
                return false;
            this.refresh();
            this._schedulePoll();
            return false;
        }, seconds);
    }

    /**
     * Fetch get-state and push the normalized model. Concurrent calls
     * coalesce; a call that arrives while one is in flight queues exactly
     * one follow-up refresh (a flag, not an unbounded queue).
     */
    async refresh() {
        if (this._destroyed)
            return;
        if (this._inFlight) {
            this._refreshQueued = true;
            return;
        }
        this._inFlight = true;
        let model = null;
        let sawDaemon = false;
        try {
            const resp = await this._transport.request({ cmd: 'get-state' });
            const r = interpretResponse(resp);
            sawDaemon = r.status !== 'offline';
            if (r.status === 'error') {
                this._onError(r.error);
                model = null;
            } else {
                model = r.model;
            }
        } catch (e) {
            console.warn(`[z13-ng] get-state failed: ${e.message}`);
            this._onError(e.message);
        }
        this._inFlight = false;
        if (this._destroyed)
            return;
        // Any daemon answer (even an error) proves the daemon is alive.
        this._setOnline(sawDaemon);
        this._onModel(model);
        if (this._refreshQueued) {
            this._refreshQueued = false;
            this.refresh();
        }
    }

    _setOnline(up) {
        if (this._destroyed || this._online === up)
            return;
        this._online = up;
        if (!up)
            this._onModel(null); // explicit offline push
    }

    /**
     * Send a UI intent. Returns 'ok' | 'error:<msg>' | 'offline' |
     * 'unsupported'; errors are surfaced to the caller for visible UI
     * feedback (and still logged).
     */
    async sendIntent(name, args) {
        if (this._destroyed)
            return 'offline';
        const req = translateIntent(name, args);
        if (req.unsupported) {
            console.warn(`[z13-ng] unsupported intent ${name}: ${req.reason}`);
            return 'unsupported';
        }
        let resp;
        try {
            resp = await this._transport.request(req);
        } catch (e) {
            console.warn(`[z13-ng] ${req.cmd} failed: ${e.message}`);
            this._onError(e.message);
            await this.refresh();
            return `error:${e.message}`;
        }
        await this.refresh();
        if (resp == null)
            return 'offline';
        if (resp.ok !== true) {
            const err = typeof resp.error === 'string' ? resp.error : 'unknown error';
            this._onError(`${req.cmd}: ${err}`);
            return `error:${err}`;
        }
        return 'ok';
    }

    _handleEvent(event) {
        if (this._destroyed)
            return;
        if (event === 'state-changed') {
            this.refresh();
        } else if (event === 'gui-toggle') {
            // Armoury Crate button; debounce duplicated hardware events
            // (same policy as the existing extension and z13gui-plus).
            const mono = Date.now();
            if (mono - this._lastToggleAt < 250)
                return;
            this._lastToggleAt = mono;
            this._onEvent('gui-toggle');
        } else {
            this._onEvent(event);
        }
    }
}
